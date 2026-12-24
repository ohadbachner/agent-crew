//! Approval traffic is independent of log parsing. A provider owns one waiting
//! hook process and one private stream for each decision. Nothing is persisted.
mod describe;
pub(crate) mod peer;
mod scope;
pub(crate) mod setup;
#[cfg(test)]
mod tests;

use crate::privacy::redact;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::os::unix::net::{UnixListener, UnixStream};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{Manager, State, WebviewWindow};

const TTL: Duration = Duration::from_secs(45);
const IO_LIMIT: Duration = Duration::from_secs(2);
const MAX_INPUT: u64 = 64 * 1024;
const GONE: &str = "Request closed. Check the original session.";
const UNKNOWN: &str = "Delivery unconfirmed. Check the original session.";

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    id: String,
    provider: String,
    session: String,
    cwd: String,
    kind: &'static str,
    command: String,
    timeout_ms: Option<u64>,
    path: Option<String>,
    original: Option<String>,
    replace_all: bool,
    summary: String,
    files: Vec<String>,
    file_count: usize,
    reason: Option<String>,
    flags: Vec<&'static str>,
    remaining_ms: u64,
}

fn visible(s: &str, max: usize) -> bool {
    !s.trim().is_empty()
        && s.len() <= max
        && s.bytes().all(|b| (32..=126).contains(&b))
        && redact(s) == s
}

impl Request {
    fn parse(provider: &str, v: &Value) -> Option<Self> {
        let session = v["session_id"].as_str()?;
        let cwd = v["cwd"].as_str()?;
        if !matches!(provider, "claude" | "codex")
            || !v["agent_id"].is_null()
            || !scope::folder(cwd)
            || !visible(session, 80)
            || !session
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'-')
        {
            return None;
        }
        if v["hook_event_name"] != "PermissionRequest" {
            return None;
        }
        // Even Auto or acceptEdits can produce explicit requests. Do
        // nothing when a provider makes its own decision.
        let supported_mode = v["permission_mode"] == "default"
            || (provider == "claude"
                && matches!(v["permission_mode"].as_str(), Some("auto" | "acceptEdits")));
        if !supported_mode
            || !v["network_approval_context"].is_null()
            || !v["additional_permissions"].is_null()
        {
            return None;
        }
        let op = scope::parse(provider, v)?;
        let words = describe::describe(cwd, &op, v);
        Some(Self {
            id: format!("{:032x}", rand::random::<u128>()),
            provider: provider.into(),
            session: session.into(),
            cwd: cwd.into(),
            kind: op.kind,
            command: op.command,
            path: op.path,
            original: op.original,
            replace_all: op.replace_all,
            timeout_ms: op.timeout_ms,
            summary: words.summary,
            files: words.files,
            file_count: words.file_count,
            reason: words.reason,
            flags: words.flags,
            remaining_ms: TTL.as_millis() as u64,
        })
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Decision {
    Allow,
    Deny,
    Original,
}

fn response(decision: Decision, message: &str) -> Option<Value> {
    let text = message.trim();
    if text.len() > 2000 || text.contains('\0') || redact(text) != text {
        return None;
    }
    if matches!(decision, Decision::Original) && text.is_empty() {
        return Some(json!({}));
    }
    let body = match decision {
        Decision::Allow if text.is_empty() => json!({"behavior":"allow"}),
        Decision::Deny if text.is_empty() => json!({"behavior":"deny"}),
        Decision::Deny => json!({"behavior":"deny","message":text}),
        _ => return None,
    };
    Some(json!({"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":body}}))
}

struct Waiting {
    request: Request,
    socket: UnixStream,
    since: Instant,
}

#[derive(Clone, Default)]
pub struct Inbox(Arc<Mutex<Vec<Waiting>>>);

impl Inbox {
    fn insert(&self, socket: UnixStream, request: Request) {
        let mut queue = self.0.lock().unwrap();
        queue.retain(Waiting::live);
        if queue.len() < 16 {
            queue.push(Waiting {
                request,
                socket,
                since: Instant::now(),
            });
        }
    }

    fn list(&self) -> Vec<Request> {
        let mut queue = self.0.lock().unwrap();
        queue.retain(Waiting::live);
        queue
            .iter()
            .map(|item| Request {
                remaining_ms: TTL.saturating_sub(item.since.elapsed()).as_millis() as u64,
                ..item.request.clone()
            })
            .collect()
    }

    fn take(
        &self,
        id: &str,
        session: &str,
        provider: &str,
        decision: Decision,
        message: &str,
    ) -> Result<(Waiting, Value), &'static str> {
        let mut queue = self.0.lock().unwrap();
        queue.retain(Waiting::live);
        let pos = queue
            .iter()
            .position(|item| {
                let r = &item.request;
                r.id == id && r.session == session && r.provider == provider
            })
            .ok_or(GONE)?;
        let value = response(decision, message)
            .ok_or("Check the action and reply. Avoid secrets and use at most 2,000 bytes.")?;
        Ok((queue.remove(pos), value))
    }
}

impl Waiting {
    fn live(&self) -> bool {
        self.since.elapsed() < TTL && peer::connected(&self.socket)
    }

    fn deliver(mut self, value: Value) -> Result<(), &'static str> {
        if !self.live() {
            return Err(GONE);
        }
        writeln!(self.socket, "{value}").map_err(|_| UNKNOWN)?;
        let mut ack = [0u8];
        self.socket.read_exact(&mut ack).map_err(|_| UNKNOWN)?;
        if ack != [1] {
            return Err(UNKNOWN);
        }
        Ok(())
    }
}

pub(crate) fn trusted_window(window: &WebviewWindow) -> bool {
    matches!(window.label(), "main" | "mini")
        && window
            .url()
            .is_ok_and(|url| url.scheme() == "tauri" && url.host_str() == Some("localhost"))
}

struct ListenerReady;

#[tauri::command]
pub fn review_command(window: WebviewWindow) -> Option<String> {
    if !trusted_window(&window) || window.try_state::<ListenerReady>().is_none() {
        return None;
    }
    let path = std::env::current_exe().ok()?.canonicalize().ok()?;
    let path = path.to_str()?;
    if !visible(path, 1024) {
        return None;
    }
    Some(format!(
        "exec '{}' --permission-hook",
        path.replace('\'', "'\\''")
    ))
}

#[tauri::command]
pub fn review_count(inbox: State<'_, Inbox>) -> usize {
    let mut queue = inbox.0.lock().unwrap();
    queue.retain(Waiting::live);
    queue.len()
}

#[tauri::command]
pub fn pending_approvals(window: WebviewWindow, inbox: State<'_, Inbox>) -> Vec<Request> {
    if !trusted_window(&window) {
        return vec![];
    }
    inbox.list()
}

#[tauri::command]
pub async fn answer_approval(
    window: WebviewWindow,
    inbox: State<'_, Inbox>,
    id: String,
    session: String,
    provider: String,
    decision: Decision,
    message: String,
) -> Result<(), &'static str> {
    if !trusted_window(&window) {
        return Err(GONE);
    }
    let (item, value) = inbox.take(&id, &session, &provider, decision, &message)?;
    tauri::async_runtime::spawn_blocking(move || item.deliver(value))
        .await
        .map_err(|_| UNKNOWN)?
}

fn socket_path() -> io::Result<std::path::PathBuf> {
    let root = dirs::data_dir().ok_or(io::ErrorKind::NotFound)?;
    Ok(root.join("com.sizo.agentcrew/review/request.sock"))
}

fn read_line(s: &UnixStream, limit: u64) -> io::Result<Vec<u8>> {
    let mut line = Vec::new();
    BufReader::new(s.take(limit)).read_until(b'\n', &mut line)?;
    if line.last() != Some(&b'\n') {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(line)
}

pub fn listen(app: &tauri::AppHandle) {
    if tauri::is_dev() {
        return;
    }
    let inbox = app.state::<Inbox>().inner().clone();
    let Ok(path) = socket_path() else { return };
    let Ok((listener, lock)) = peer::bind(&path) else {
        return;
    };
    app.manage(ListenerReady);
    std::thread::spawn(move || serve(inbox, listener, lock));
}

fn serve(inbox: Inbox, listener: UnixListener, _lock: std::fs::File) {
    for socket in listener.incoming().flatten() {
        let Some(provider) = peer::provider(&socket) else {
            continue;
        };
        if socket.set_read_timeout(Some(IO_LIMIT)).is_err()
            || socket.set_write_timeout(Some(IO_LIMIT)).is_err()
        {
            continue;
        }
        let Ok(line) = read_line(&socket, MAX_INPUT) else {
            continue;
        };
        let Ok(event) = serde_json::from_slice(&line) else {
            continue;
        };
        if let Some(request) = Request::parse(provider, &event) {
            inbox.insert(socket, request);
        }
    }
}

// Invoked as an opt-in PermissionRequest hook. A missing app, invalid
// event or closed pipe produces no output and leaves the provider in control.
pub fn hook() -> io::Result<()> {
    let parent = peer::parent();
    let mut input = Vec::new();
    io::stdin().take(MAX_INPUT).read_to_end(&mut input)?;
    if input.len() as u64 >= MAX_INPUT {
        return Ok(());
    }
    let event: Value = serde_json::from_slice(&input)?;
    // Old Stop configurations must return immediately, including during upgrade.
    if event["hook_event_name"] != "PermissionRequest" {
        return Ok(());
    }
    let mut socket = UnixStream::connect(socket_path()?)?;
    if !peer::same_app(&socket) {
        return Ok(());
    }
    socket.set_write_timeout(Some(IO_LIMIT))?;
    socket.set_read_timeout(Some(IO_LIMIT))?;
    writeln!(socket, "{event}")?;
    let since = Instant::now();
    loop {
        if since.elapsed() >= TTL + IO_LIMIT || peer::parent() != parent || parent <= 1 {
            return Ok(());
        }
        if peer::answer_ready(&socket)? {
            break;
        }
    }
    let answer = read_line(&socket, MAX_INPUT)?;
    if peer::parent() != parent || parent <= 1 {
        return Ok(());
    }
    io::stdout().lock().write_all(&answer)?;
    io::stdout().flush()?;
    socket.write_all(&[1])
}
