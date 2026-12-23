//! Mission traffic has a separate socket from approvals. The app owns all
//! room state. Stdio helpers only forward individual, provider-bound calls.
mod mcp;
mod state;
#[cfg(test)]
mod tests;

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

fn identify(provider: &str, pid: i32, id: &str) -> Result<Chat, &'static str> {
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
    let chat = Chat { session, pid };
    if !running(&chat) {
        return Err(UNVERIFIED);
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
                .find(|r| r.members.len() == 1 && r.matches(&request.action.code))
                .map(|r| r.members[0].chat.clone());
            if origin.is_some_and(|origin| {
                identify(origin.name(), origin.pid, &origin.session.id).as_ref() != Ok(&origin)
            }) {
                return Err(
                    "The inviting chat closed or changed project. Create a new invitation.",
                );
            }
        }
        let (result, notices) =
            self.0
                .lock()
                .map_err(|_| OFFLINE)?
                .process(chat, request.call, request.action)?;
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
                        .is_ok_and(|s| s.0.iter().any(|r| r.id == n.room && !r.paused));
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
                }
            }
        });
    }
}

fn serve(hub: Hub, listener: UnixListener, _lock: std::fs::File) {
    for mut stream in listener.incoming().flatten() {
        let Some((provider, pid)) = peer::provider_process(&stream) else {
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
            identify(provider, pid, &req.session).and_then(|chat| hub.agent(&chat, req))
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
    app.manage(Ready);
    std::thread::spawn(move || serve(hub, listener, lock));
}

#[cfg(debug_assertions)]
pub fn fixture_host() -> io::Result<()> {
    let (listener, lock) = peer::bind(&path()?)?;
    println!("ready");
    serve(Hub::default(), listener, lock);
    Ok(())
}

#[tauri::command]
pub fn mission_rooms(window: WebviewWindow, hub: State<'_, Hub>) -> Result<Value, &'static str> {
    if !approvals::trusted_window(&window) || window.try_state::<Ready>().is_none() {
        return Err(OFFLINE);
    }
    let mut rooms = hub.0.lock().map_err(|_| OFFLINE)?;
    rooms.expire();
    let exe = std::env::current_exe().map_err(|_| OFFLINE)?;
    Ok(json!({"command":exe,"rooms":rooms.0}))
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
    let (_, notices) = hub.0.lock().map_err(|_| OFFLINE)?.human(&id, action)?;
    hub.dispatch(notices);
    Ok(())
}

#[tauri::command]
pub fn mission_count(hub: State<'_, Hub>) -> usize {
    let Ok(mut rooms) = hub.0.lock() else {
        return 0;
    };
    rooms.expire();
    rooms.0.len()
}

pub use mcp::stdio;
