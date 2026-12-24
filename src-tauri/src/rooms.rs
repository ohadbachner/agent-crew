//! Mission traffic has a separate socket from approvals. The app owns all
//! room state. Stdio helpers only forward individual, provider-bound calls.
mod codex_call;
mod images;
mod mcp;
mod state;
mod store;
#[cfg(test)]
mod tests;
mod work;

use crate::{
    approvals::{self, peer},
    messages::{self, Session},
    privacy::redact,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use state::{Action, Chat, Notice, Rooms};
use std::{
    io::{self, BufRead, BufReader, Read, Write},
    os::unix::net::{UnixListener, UnixStream},
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{Manager, State, WebviewWindow};

#[derive(Clone, Default)]
pub struct Hub(Arc<Mutex<Rooms>>);
struct Ready;
const UNVERIFIED: &str =
    "Cannot verify this open chat. Use a saved, independent session in the local client.";
const OFFLINE: &str = "Open the same installed copy of Agent Crew on your Mac and try again.";
const MAX_BYTES: u64 = 512 * 1024;
// The app's own replies may carry one encoded image.
const MAX_REPLY: u64 = 4 * 1024 * 1024;
const TIMEOUT: Duration = Duration::from_secs(5);

fn path() -> io::Result<PathBuf> {
    Ok(dirs::data_dir()
        .ok_or(io::ErrorKind::NotFound)?
        .join("com.sizo.agentcrew/rooms/m.sock"))
}

fn running(chat: &Chat) -> bool {
    if chat.name() == "claude" {
        return crate::procs::running_claude_sessions()
            .get(&chat.session.id)
            .is_some_and(|s| s.pid == Some(chat.pid as u32));
    }
    // One Codex desktop process can host multiple threads. Verify the actual
    // writer's open file as well as the thread ID in each MCP request.
    let Some(home) = dirs::home_dir() else {
        return false;
    };
    let lock = home
        .join(".codex/thread-writer-locks")
        .join(format!("{}.lock", chat.session.id));
    crate::session_files::owned_file(&lock)
        && std::process::Command::new("/usr/sbin/lsof")
            .args(["-nP", "-a", "-p", &chat.pid.to_string(), "-Fp", "--"])
            .arg(lock)
            .output()
            .is_ok_and(|o| {
                o.status.success()
                    && String::from_utf8_lossy(&o.stdout)
                        .lines()
                        .any(|l| l == format!("p{}", chat.pid))
            })
}

fn identify(
    provider: &str,
    pid: i32,
    helper: i32,
    id: &str,
    request: Option<&mcp::Request>,
) -> Result<Chat, &'static str> {
    let home = dirs::home_dir().ok_or(UNVERIFIED)?;
    let mut hits = vec![];
    crate::session_files::visit(&home, provider, |p, found| {
        if found == id {
            hits.push(p.to_owned())
        }
    });
    let [path] = hits.as_slice() else {
        return Err(UNVERIFIED);
    };
    // A provider may create its transcript just before flushing the first
    // prompt. Wait briefly for the real header. Never infer cwd from input.
    let session = (0..6)
        .find_map(|attempt| {
            if attempt > 0 {
                std::thread::sleep(Duration::from_millis(60));
            }
            messages::history::candidate(path, provider, id)
        })
        .ok_or(UNVERIFIED)?
        .session;
    let chat = Chat {
        session,
        pid,
        helper,
    };
    if !running(&chat) {
        return Err(UNVERIFIED);
    }
    if provider == "codex" && request.is_some_and(|req| !codex_call::verified(path, req)) {
        return Err("No matching active mission call in this Codex thread. Retry with the mission tool directly.");
    }
    Ok(chat)
}

impl Hub {
    fn agent(&self, chat: &Chat, request: mcp::Request) -> Result<Value, &'static str> {
        if request.action.action == "join" {
            let origin = self
                .0
                .lock()
                .map_err(|_| OFFLINE)?
                .0
                .iter()
                // The first participant must still be live when the second
                // joins, regardless of who originally created the room.
                .find(|r| r.members.len() == 1 && r.matches(chat.name(), &request.action.code))
                .map(|r| r.members[0].chat.clone());
            if origin.is_some_and(|origin| {
                identify(
                    origin.name(),
                    origin.pid,
                    origin.helper,
                    &origin.session.id,
                    None,
                )
                .as_ref()
                    != Ok(&origin)
            }) {
                return Err(
                    "The inviting chat closed or changed project. Create a new invitation.",
                );
            }
        }
        let (result, notices) = {
            let mut rooms = self.0.lock().map_err(|_| OFFLINE)?;
            // A reconnected chat is saved even when its action is refused.
            let outcome = rooms.process(chat, request.call, request.action);
            rooms.save();
            outcome?
        };
        self.dispatch(notices);
        Ok(result)
    }

    fn dispatch(&self, notices: Vec<Notice>) {
        if notices.is_empty() {
            return;
        }
        let hub = self.clone();
        std::thread::spawn(move || {
            let mut receipts = vec![];
            for n in notices {
                let still_open = running(&n.target)
                    && hub
                        .0
                        .lock()
                        .is_ok_and(|s| s.0.iter().any(|r| r.accepts_notice(&n)));
                let receipt = if still_open {
                    messages::notify_open(&n.target.session, n.text).unwrap_or("unconfirmed")
                } else {
                    "room"
                };
                receipts.push(format!("{} · {receipt}", n.target.name()));
                if let Ok(mut state) = hub.0.lock() {
                    if let Some(entry) = state
                        .0
                        .iter_mut()
                        .find(|r| r.id == n.room)
                        .and_then(|r| r.entries.iter_mut().find(|e| e.id == n.entry))
                    {
                        entry.delivery = receipts.join(", ");
                    }
                    state.save();
                }
            }
        });
    }
}

fn serve(hub: Hub, listener: UnixListener, _lock: std::fs::File) {
    for mut stream in listener.incoming().flatten() {
        let Some((provider, pid, helper)) = peer::provider_process(&stream) else {
            continue;
        };
        if stream.set_read_timeout(Some(TIMEOUT)).is_err()
            || stream.set_write_timeout(Some(TIMEOUT)).is_err()
        {
            continue;
        }
        let mut buf = Vec::new();
        if BufReader::new((&stream).take(16384))
            .read_until(b'\n', &mut buf)
            .is_err()
            || buf.last() != Some(&b'\n')
        {
            continue;
        }
        let Ok(req) = serde_json::from_slice::<mcp::Request>(&buf) else {
            continue;
        };
        let result = if req.provider != provider {
            Err(UNVERIFIED)
        } else {
            identify(provider, pid, helper, &req.session, Some(&req))
                .and_then(|chat| hub.agent(&chat, req))
        };
        let _ = writeln!(
            stream,
            "{}",
            match result {
                Ok(v) => json!({"data":v}),
                Err(e) => json!({"error":e}),
            }
        );
    }
}

pub fn listen(app: &tauri::AppHandle) {
    if tauri::is_dev() {
        return;
    }
    let Ok(path) = path() else { return };
    let Ok((listener, lock)) = peer::bind(&path) else {
        return;
    };
    let hub = app.state::<Hub>().inner().clone();
    // Holding the listener's lock means no other copy is using this file.
    if let Ok(mut rooms) = hub.0.lock() {
        *rooms = Rooms::open(path.with_file_name("rooms.json"));
    }
    app.manage(Ready);
    std::thread::spawn(move || serve(hub, listener, lock));
}

// Stands in for the user attaching a file once both test chats have joined.
#[cfg(debug_assertions)]
fn share_fixture(hub: Hub, data: Vec<u8>) {
    use base64::Engine;
    let data = base64::engine::general_purpose::STANDARD.encode(data);
    let target = std::env::var("AGENT_CREW_TEST_IMAGE_TARGET").unwrap_or("both".into());
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(50));
        let Ok(mut rooms) = hub.0.lock() else { return };
        let Some(id) = rooms
            .0
            .iter()
            .find(|r| r.members.len() == 2)
            .map(|r| r.id.clone())
        else {
            continue;
        };
        let image = images::Image::decode(&data).unwrap();
        let (_, notices) = rooms
            .share(&id, target, "What is wrong here?".into(), image)
            .unwrap();
        rooms.save();
        drop(rooms);
        return hub.dispatch(notices);
    });
}

#[cfg(debug_assertions)]
pub fn fixture_host() -> io::Result<()> {
    let (listener, lock) = peer::bind(&path()?)?;
    let mut rooms = Rooms::open(path()?.with_file_name("rooms.json"));
    if let Ok(manager) = std::env::var("AGENT_CREW_TEST_CREATE_ROOM") {
        // Only seed a fresh, disposable host. The test runner reads this
        // handshake over a private pipe, never from a room or a transcript.
        use std::os::{fd::AsFd, unix::fs::FileTypeExt};
        let mut pipe = std::fs::File::from(io::stdout().as_fd().try_clone_to_owned()?);
        let output = pipe.metadata()?.file_type();
        if !(output.is_socket() || output.is_fifo())
            || !rooms.0.is_empty()
            || rooms.storage_warning().is_some()
        {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let id = rooms
            .create("Test discounts".into(), manager)
            .map_err(io::Error::other)?;
        let setup = &rooms.0[0].snapshot()["setup"];
        writeln!(pipe, "{}", json!({"ready":true,"room":id,"setup":setup}))?;
    } else {
        println!("ready");
    }
    let hub = Hub(Arc::new(Mutex::new(rooms)));
    if let Ok(path) = std::env::var("AGENT_CREW_TEST_IMAGE") {
        share_fixture(hub.clone(), std::fs::read(path)?);
    }
    serve(hub, listener, lock);
    Ok(())
}

#[tauri::command]
pub fn mission_create(
    window: WebviewWindow,
    hub: State<'_, Hub>,
    goal: String,
    manager: String,
) -> Result<String, &'static str> {
    if !approvals::trusted_window(&window) || window.try_state::<Ready>().is_none() {
        return Err(OFFLINE);
    }
    let mut rooms = hub.0.lock().map_err(|_| OFFLINE)?;
    rooms.create(goal, manager)
}

#[tauri::command]
pub fn mission_rooms(window: WebviewWindow, hub: State<'_, Hub>) -> Result<Value, &'static str> {
    if !approvals::trusted_window(&window) || window.try_state::<Ready>().is_none() {
        return Err(OFFLINE);
    }
    let mut rooms = hub.0.lock().map_err(|_| OFFLINE)?;
    rooms.expire();
    rooms.save();
    let exe = std::env::current_exe().map_err(|_| OFFLINE)?;
    let snapshot = rooms
        .0
        .iter()
        .map(state::Room::snapshot)
        .collect::<Vec<_>>();
    Ok(json!({"command":exe,"rooms":snapshot,"storageWarning":rooms.storage_warning()}))
}

#[tauri::command]
pub fn mission_action(
    window: WebviewWindow,
    hub: State<'_, Hub>,
    id: String,
    action: Action,
) -> Result<(), &'static str> {
    if !approvals::trusted_window(&window) {
        return Err(OFFLINE);
    }
    let notices = {
        let mut rooms = hub.0.lock().map_err(|_| OFFLINE)?;
        let outcome = rooms.human(&id, action);
        rooms.save();
        outcome?.1
    };
    hub.dispatch(notices);
    Ok(())
}

#[tauri::command]
pub fn mission_share_image(
    window: WebviewWindow,
    hub: State<'_, Hub>,
    id: String,
    target: String,
    text: String,
    image: String,
) -> Result<(), &'static str> {
    if !approvals::trusted_window(&window) {
        return Err(OFFLINE);
    }
    let image = images::Image::decode(&image)?;
    let notices = {
        let mut rooms = hub.0.lock().map_err(|_| OFFLINE)?;
        let outcome = rooms.share(&id, target, text, image);
        rooms.save();
        outcome?.1
    };
    hub.dispatch(notices);
    Ok(())
}

#[tauri::command]
pub fn mission_image(
    window: WebviewWindow,
    hub: State<'_, Hub>,
    id: String,
    entry: u64,
) -> Result<Option<String>, &'static str> {
    if !approvals::trusted_window(&window) {
        return Err(OFFLINE);
    }
    Ok(hub.0.lock().map_err(|_| OFFLINE)?.image_url(&id, entry))
}

#[tauri::command]
pub fn mission_restart_block(hub: State<'_, Hub>) -> Option<&'static str> {
    match hub.0.lock() {
        Ok(mut rooms) => rooms.restart_block(),
        Err(_) => Some("Agent Crew couldn’t check your saved rooms. Try again before restarting."),
    }
}

// A terminal launch with --rooms reports the last row in the viewport.
// No chat history, text, identifiers or telemetry are logged.
#[tauri::command]
pub fn mission_rendered(window: WebviewWindow, entry: u64) {
    if std::env::args().nth(1).as_deref() == Some("--rooms")
        && window.label() == "main"
        && approvals::trusted_window(&window)
        && window.is_visible().unwrap_or(false)
        && !window.is_minimized().unwrap_or(true)
    {
        eprintln!("Agent Crew displayed room entry #{entry}");
    }
}

pub use mcp::stdio;
