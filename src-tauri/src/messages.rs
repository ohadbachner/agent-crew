//! Panel messages and room notices are independent of the short-lived permission inbox.
use crate::{approvals, privacy::redact, procs};
use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::os::unix::fs::{FileTypeExt, MetadataExt};
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;
use tauri::WebviewWindow;

pub(crate) mod history;
#[cfg(test)]
mod tests;
mod worker;
type Result<T> = std::result::Result<T, &'static str>;
const STALE: &str = "This session changed. Reopen the message from the mission list.";
const UNKNOWN: &str = "Delivery unconfirmed. Check the session before resending.";
const UNAVAILABLE: &str = "No verified inbox. Open this session in its original app.";
const NO_CLI: &str = "Install the provider’s native CLI to continue this session.";

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub(crate) struct Session {
    pub(crate) provider: String,
    pub(crate) id: String,
    pub(crate) cwd: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Route {
    Inbox,
    Queue,
    Resume,
}

fn route(session: &Session, home: &Path) -> Result<(Route, Option<u32>)> {
    if session.provider == "claude" {
        if let Some(live) = procs::running_claude_sessions().get(&session.id) {
            return Ok((Route::Inbox, Some(live.pid.ok_or(UNAVAILABLE)?)));
        }
    } else if session.provider == "codex" {
        // A loaded thread has a writer even when it is between turns. Only
        // the owning app should consume new work for it.
        let lock = home
            .join(".codex/thread-writer-locks")
            .join(format!("{}.lock", session.id));
        match lock.try_exists() {
            Ok(true) => return Ok((Route::Queue, None)),
            Ok(false) => (),
            Err(_) => return Err(UNAVAILABLE),
        }
    } else {
        return Err(STALE);
    }
    if !Path::new(&session.cwd).is_dir() {
        return Err("The session folder is unavailable. Open it in the original app.");
    }
    Ok((Route::Resume, None))
}

fn frame(session: &str, text: &str) -> Value {
    json!({"msgV":1,"session_id":session,"type":"user","message":{"role":"user","content":text}})
}

fn owned(path: &Path) -> Result<fs::Metadata> {
    let m = path.symlink_metadata().map_err(|_| UNAVAILABLE)?;
    if m.uid() != unsafe { libc::geteuid() } || m.is_symlink() {
        return Err(UNAVAILABLE);
    }
    Ok(m)
}

fn matches_inbox(info: &Value, session: &Session, pid: u32) -> bool {
    // Desktop can explicitly record an empty folder. In that case rely on
    // the verified live owner and current transcript, never a caller's path.
    info["sessionId"] == session.id
        && info["pid"] == pid
        && info["peerProtocol"] == 1
        && (info["cwd"] == "" || info["cwd"] == session.cwd)
}

fn live_claude(session: &Session, home: &Path, pid: u32, text: &str) -> Result<&'static str> {
    let record = home.join(".claude/sessions").join(format!("{pid}.json"));
    let meta = owned(&record)?;
    if !meta.is_file() || meta.len() > 65536 {
        return Err(UNAVAILABLE);
    }
    let info: Value = serde_json::from_slice(&fs::read(record).map_err(|_| UNAVAILABLE)?)
        .map_err(|_| UNAVAILABLE)?;
    if !matches_inbox(&info, session, pid) {
        return Err(STALE);
    }
    if info["cwd"] == "" {
        history::verify(home, session)?;
        if procs::running_claude_sessions()
            .get(&session.id)
            .and_then(|s| s.pid)
            != Some(pid)
        {
            return Err(STALE);
        }
    }
    let path = Path::new(info["messagingSocketPath"].as_str().ok_or(UNAVAILABLE)?);
    if !path.is_absolute()
        || !owned(path)?.file_type().is_socket()
        || owned(path.parent().ok_or(UNAVAILABLE)?)?.mode() & 0o077 != 0
    {
        return Err(UNAVAILABLE);
    }
    let mut stream = UnixStream::connect(path).map_err(|_| UNAVAILABLE)?;
    if !approvals::peer::claude_inbox(&stream, pid) {
        return Err(UNAVAILABLE);
    }
    stream
        .set_write_timeout(Some(Duration::from_secs(2)))
        .map_err(|_| UNAVAILABLE)?;
    writeln!(stream, "{}", frame(&session.id, text)).map_err(|_| UNKNOWN)?;
    Ok("Submitted to Claude’s inbox. Claude may hold the message for review.")
}

fn validate(text: &str) -> Result<()> {
    if text.trim().is_empty() || text.len() > 16000 || text.contains('\0') || redact(text) != text {
        return Err("Use 1–16,000 bytes of text without credentials.");
    }
    Ok(())
}

// Manage crew opens the same session picker as the mini panel. Selecting
// a session never grants the dashboard access to its transcript or composer.
#[derive(Clone, Copy)]
enum Access {
    Picker,
    Conversation,
}

fn window_access(label: &str, trusted: bool, access: Access) -> Result<()> {
    match (trusted, label, access) {
        (true, "main", Access::Picker) | (true, "mini", _) => Ok(()),
        _ => Err(STALE),
    }
}

fn verify(window: &WebviewWindow, access: Access) -> Result<()> {
    window_access(window.label(), approvals::trusted_window(window), access)
}

#[tauri::command]
pub(crate) async fn message_history(window: WebviewWindow) -> Result<Vec<history::Candidate>> {
    verify(&window, Access::Picker)?;
    tauri::async_runtime::spawn_blocking(move || {
        Ok(history::scan(&dirs::home_dir().ok_or(UNAVAILABLE)?, None))
    })
    .await
    .map_err(|_| UNAVAILABLE)?
}

#[tauri::command]
pub(crate) async fn message_target(window: WebviewWindow, session: Session) -> Result<Route> {
    verify(&window, Access::Picker)?;
    tauri::async_runtime::spawn_blocking(move || {
        let home = dirs::home_dir().ok_or(UNAVAILABLE)?;
        history::verify(&home, &session)?;
        route(&session, &home).map(|(r, _)| r)
    })
    .await
    .map_err(|_| UNAVAILABLE)?
}

static BUSY: Lazy<Mutex<HashSet<(String, String)>>> = Lazy::new(Mutex::default);
struct Sending((String, String));
impl Sending {
    fn claim(s: &Session) -> Result<Self> {
        let key = (s.provider.clone(), s.id.clone());
        if !BUSY.lock().map_err(|_| STALE)?.insert(key.clone()) {
            return Err("Already sending to this session.");
        }
        Ok(Self(key))
    }
}
impl Drop for Sending {
    fn drop(&mut self) {
        if let Ok(mut busy) = BUSY.lock() {
            busy.remove(&self.0);
        }
    }
}

#[tauri::command]
pub(crate) async fn send_message(
    window: WebviewWindow,
    session: Session,
    expected: Route,
    text: String,
) -> Result<&'static str> {
    verify(&window, Access::Conversation)?;
    validate(&text)?;
    let guard = Sending::claim(&session)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = guard;
        let home = dirs::home_dir().ok_or(UNAVAILABLE)?;
        history::verify(&home, &session)?;
        let (current, pid) = route(&session, &home)?;
        // A session that closed while typing needs a new, explicit Resume click.
        if current != expected {
            return Err("The session changed. Review the updated action before sending.");
        }
        if let Some(pid) = pid {
            return live_claude(&session, &home, pid, &text);
        }
        worker::submit(session, home, current, worker::Task::Send(text))
    })
    .await
    .map_err(|_| UNKNOWN)?
}

/// Room notifications are only for a still-open session. Never take the
/// Resume route, even if a session closed while the host was preparing a turn.
/// `mark` names what the notice is about, so Codex never lists it twice.
pub(crate) fn notify_open(
    s: &Session,
    text: String,
    mark: String,
    project: Option<PathBuf>,
) -> Result<&'static str> {
    validate(&text)?;
    let _claim = Sending::claim(s)?;
    let home = dirs::home_dir().ok_or(UNAVAILABLE)?;
    history::verify(&home, s)?;
    match route(s, &home)? {
        (Route::Inbox, Some(pid)) => {
            live_claude(s, &home, pid, &text)?;
            Ok("inbox")
        }
        (Route::Queue, _) => {
            worker::submit_room(
                s.clone(),
                home,
                Route::Queue,
                worker::Task::Notice { text, mark },
                project,
            )?;
            Ok("queued")
        }
        _ => Err(UNAVAILABLE),
    }
}

/// Remove room notices that Codex no longer needs to read. Only our own
/// marked notices are affected, and only while the thread is open.
pub(crate) fn clear_open(s: &Session, keep: Vec<String>, project: Option<PathBuf>) -> Result<()> {
    if s.provider != "codex" {
        return Ok(());
    }
    let _claim = Sending::claim(s)?;
    let home = dirs::home_dir().ok_or(UNAVAILABLE)?;
    history::verify(&home, s)?;
    if route(s, &home)?.0 != Route::Queue {
        return Err(UNAVAILABLE);
    }
    worker::submit_room(
        s.clone(),
        home,
        Route::Queue,
        worker::Task::Clear { keep },
        project,
    )?;
    Ok(())
}

#[tauri::command]
pub(crate) async fn message_conversation(
    window: WebviewWindow,
    session: Session,
) -> Result<Vec<(String, String)>> {
    verify(&window, Access::Conversation)?;
    tauri::async_runtime::spawn_blocking(move || {
        history::conversation(&dirs::home_dir().ok_or(UNAVAILABLE)?, &session)
    })
    .await
    .map_err(|_| UNAVAILABLE)?
}
