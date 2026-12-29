//! Mission traffic has a separate socket from approvals. The app owns all
//! room state. Stdio helpers only forward individual, provider-bound calls.
mod agent_starts;
mod automatic;
mod brief;
mod codex_call;
mod coordination;
pub mod connections;
mod images;
pub mod launch;
pub mod link_setup;
mod linked_work;
mod links;
mod mcp;
#[cfg(target_os = "macos")]
mod mcp_refresh;
mod names;
pub mod tracking;
pub use links::bot_command;
pub use links::stdio as link_stdio;
mod merge_github;
pub mod merge_review;
pub mod merges;
pub mod panel_chat;
mod pipeline;
mod plan;
mod recovery;
mod state;
mod store;
mod subcrews;
mod team;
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
    collections::{HashMap, VecDeque},
    io::{self, BufRead, BufReader, Read, Write},
    os::unix::net::{UnixListener, UnixStream},
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{Manager, State, WebviewWindow};

enum Job {
    Notify(Vec<Notice>),
    /// This chat read the room, so its older notices may be done.
    Tidy(Chat),
}
type Outbox = HashMap<String, VecDeque<Job>>;
#[derive(Clone, Default)]
pub struct Hub(
    Arc<Mutex<Rooms>>,
    Arc<Mutex<Outbox>>,
    Arc<Mutex<connections::Monitor>>,
);
struct Ready;
struct LinkReady;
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

// Resolve a writer for an explicit Start or Reconnect. A lock file alone
// cannot identify a session. Require one live, signed Codex process holding
// this user's exact thread lock. The helper still authenticates over MCP.
fn replacement_writer(chat: &Chat) -> Option<i32> {
    #[cfg(target_os = "macos")]
    if chat.name() == "codex" && (chat.pid == 0 || !running(chat)) {
        let lock = dirs::home_dir()?
            .join(".codex/thread-writer-locks")
            .join(format!("{}.lock", chat.session.id));
        if !crate::session_files::owned_file(&lock) {
            return None;
        }
        let output = std::process::Command::new("/usr/sbin/lsof")
            .args(["-nP", "-a", "-c", "/^codex$/", "-Fp", "--"])
            .arg(lock)
            .output()
            .ok()?;
        let stdout = std::str::from_utf8(&output.stdout).ok()?;
        let mut writers = stdout.lines().filter_map(|line| line.strip_prefix('p'));
        let pid = writers.next()?.parse::<i32>().ok()?;
        if output.status.success()
            && writers.next().is_none()
            && pid > 1
            && pid != chat.pid
            && peer::process_info(pid)?.pbi_uid == unsafe { libc::geteuid() }
            && peer::signed_parent(pid) == Some("codex")
        {
            return Some(pid);
        }
    }
    None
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
    fn agent(
        &self,
        chat: &Chat,
        request: mcp::Request,
        recovery: Option<recovery::SavedSeat>,
    ) -> Result<Value, &'static str> {
        // Called only after provider, session, and tool-use verification.
        if request.action.action == "test_connection" {
            if let Some(seat) = recovery {
                let rooms = self.0.lock().map_err(|_| OFFLINE)?;
                if !seat.allows(&rooms, chat, "test_connection") {
                    return Err(UNVERIFIED);
                }
            }
            let code = &request.action.code;
            if request.action
                != (Action {
                    action: "test_connection".into(),
                    code: code.clone(),
                    ..Default::default()
                })
            {
                return Err("Use only test_connection and the test code.");
            }
            return self
                .2
                .lock()
                .map_err(|_| OFFLINE)?
                .answer(chat.name(), code, chat.helper);
        }
        if request.action.action == "join" && recovery.is_none() {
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
        let current = request.tool == mcp::revision();
        let action = pipeline::compatible_update(
            merges::compatible_request(request.action, current),
            current,
        )?;
        let requesting_merge = action.action == "request_merge";
        let jobs;
        let wake;
        let (mut result, notices, tidy) = {
            let mut rooms = self.0.lock().map_err(|_| OFFLINE)?;
            if recovery.is_some_and(|seat| !seat.allows(&rooms, chat, &action.action)) {
                return Err(UNVERIFIED);
            }
            if let Ok(mut monitor) = self.2.lock() {
                monitor.observe(chat.name(), chat.helper);
            }
            // A reconnected chat is saved even when its action is refused.
            let action = rooms.compatible_mission(chat, action, current)?;
            let guard = rooms.guard_mission(&action);
            let outcome = rooms.process(chat, request.call, action);
            rooms.mark_tool(chat, current);
            rooms.commit_mission(guard)?;
            let (result, notices) = outcome?;
            wake = links::wake::take_review(&mut rooms,chat);
            jobs = automatic::agent_jobs(&mut rooms, chat);
            let tidy = rooms
                .0
                .iter()
                .find(|r| r.still_needed(chat).is_some())
                .map(|r| r.id.clone());
            (result, notices, tidy)
        };
        if let Some(wake) = wake { wake.launch(self.clone()); }
        for job in jobs {
            job.launch(self.clone());
        }
        if requesting_merge {
            self.start_merge_lookup(chat);
        }
        self.dispatch(notices);
        if let Some(room) = tidy {
            self.enqueue(room, Job::Tidy(chat.clone()));
        }
        // An outdated tool passes replies on unchanged, so the chat can tell
        // the user why some reports are refused.
        if !current {
            if let Some(reply) = result.as_object_mut() {
                if !coordination::describe_compatibility(reply) {
                    reply.insert("connector".into(), json!(mcp::OUTDATED));
                }
            }
        }
        Ok(result)
    }

    fn notice_project(&self, room: &str, session: &Session) -> Option<PathBuf> {
        self.0
            .lock()
            .ok()?
            .0
            .iter()
            .find(|r| r.id == room)?
            .notice_project(session)
    }

    // A window click can request a fresh check from the original open
    // sessions. No user-controlled text, transcript or task goes with it.
    // The normal verified MCP handshake is still required before sharing continues.
    fn request_checks(
        &self,
        id: &str,
        mut notify: impl FnMut(&Session, String) -> bool,
    ) -> Result<(), &'static str> {
        let missing = || {
            let rooms = self.0.lock().map_err(|_| OFFLINE)?;
            let room = rooms
                .0
                .iter()
                .find(|r| r.id == id && r.paused && r.ready())
                .ok_or(OFFLINE)?;
            Ok::<_, &'static str>(
                room.members
                    .iter()
                    .filter(|m| !m.connected)
                    .map(|m| m.chat.session.clone())
                    .collect::<Vec<_>>(),
            )
        };
        let mut failed = false;
        for session in missing()? {
            if missing()?.contains(&session) {
                failed |= !notify(&session, "[Agent Crew] The user clicked Reconnect. Use agent_crew mission action check once. Do not start work or send a message.".into());
            }
        }
        if failed {
            return Err(
                "Couldn’t reach every chat. Open the missing chat and try Reconnect again.",
            );
        }
        Ok(())
    }

    fn dispatch(&self, notices: Vec<Notice>) {
        // Native inbox delivery requires exclusive access to a session. Drain
        // each room in order, without holding the state lock during I/O.
        if let Some(key) = notices.first().map(|n| n.room.clone()) {
            self.enqueue(key, Job::Notify(notices));
        }
    }

    fn enqueue(&self, key: String, job: Job) {
        {
            let Ok(mut outbox) = self.1.lock() else {
                return;
            };
            if let Some(queue) = outbox.get_mut(&key) {
                queue.push_back(job);
                return;
            }
            outbox.insert(key.clone(), VecDeque::from([job]));
        }
        let hub = self.clone();
        std::thread::spawn(move || loop {
            let job = {
                let Ok(mut outbox) = hub.1.lock() else { return };
                let Some(next) = outbox.get_mut(&key).and_then(VecDeque::pop_front) else {
                    outbox.remove(&key);
                    return;
                };
                next
            };
            let notices = match job {
                Job::Notify(notices) => notices,
                Job::Tidy(chat) => {
                    hub.tidy(&key, &chat);
                    continue;
                }
            };
            for n in notices {
                let mut writer = n.target.clone();
                if let Some(pid) = n.replacement_writer {
                    writer.pid = pid;
                }
                let still_open = running(&writer)
                    && hub
                        .0
                        .lock()
                        .is_ok_and(|s| s.0.iter().any(|r| r.accepts_notice(&n)));
                // The chat may have read and answered this while it waited here.
                let known = hub
                    .0
                    .lock()
                    .is_ok_and(|s| s.0.iter().any(|r| r.already_knows(&n)));
                let receipt = if known {
                    "room"
                } else if still_open {
                    messages::notify_open(
                        &n.target.session,
                        n.text,
                        n.mark,
                        hub.notice_project(&n.room, &n.target.session),
                    )
                    .unwrap_or("unconfirmed")
                } else {
                    "room"
                };
                if let Ok(mut state) = hub.0.lock() {
                    if let Some(room) = state.0.iter_mut().find(|r| r.id == n.room) {
                        if let Some(m) = room.members.iter_mut().find(|m| m.chat == n.target) {
                            m.queued |= receipt != "room";
                        }
                        if let Some(entry) = room.entries.iter_mut().find(|e| e.id == n.entry) {
                            // Recovery can combine different entries. Replace only this
                            // recipient's receipt, preserving the others on that entry.
                            let mut parts: Vec<_> = entry
                                .delivery
                                .split(", ")
                                .filter(|part| {
                                    part.split_once(" · ").is_some_and(|(who, _)| who != n.name)
                                })
                                .map(str::to_owned)
                                .collect();
                            parts.push(format!("{} · {receipt}", n.name));
                            entry.delivery = parts.join(", ");
                        }
                        if !still_open {
                            room.starts
                                .retain(|s| s.entry != n.entry || s.chat != n.target);
                        }
                    }
                    state.save();
                }
            }
        });
    }
}

impl Hub {
    // Runs in the same order as deliveries to this room. A message that came
    // in after the chat last read the room keeps its notice.
    fn tidy(&self, id: &str, chat: &Chat) {
        let needed = self
            .0
            .lock()
            .ok()
            .and_then(|s| s.0.iter().find(|r| r.id == id)?.still_needed(chat));
        let Some(keep) = needed else { return };
        let waiting = !keep.is_empty();
        // The next notice for this chat triggers another look if this fails.
        let _ = messages::clear_open(&chat.session, keep, self.notice_project(id, &chat.session));
        if !waiting {
            if let Ok(mut state) = self.0.lock() {
                let members = state.0.iter_mut().filter(|r| r.id == id);
                for m in members.flat_map(|r| &mut r.members) {
                    if m.chat == *chat {
                        m.queued = false;
                    }
                }
            }
        }
    }
}

fn serve(hub: Hub, listener: UnixListener, _lock: std::fs::File) {
    for mut stream in listener.incoming().flatten() {
        let Some((provider, pid, helper, recovery)) = recovery::mission_peer(&stream) else {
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
                .and_then(|chat| hub.agent(&chat, req, recovery))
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
    if links::listen(hub.clone()).is_ok() {
        app.manage(LinkReady);
    }
    tracking::start(hub.clone());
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
    let mut work_pipe = None;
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
        let plan = serde_json::from_value(json!({
            "revision":0,"outcome":"Verify the discount total",
            "stages":[{"step":"build","lead":"codex"},{"step":"review","lead":"claude"}]
        }))?;
        let id = rooms
            .create_with_plan("Test discounts".into(), manager, Some(plan))
            .map_err(io::Error::other)?;
        let setup = &rooms.0[0].snapshot()["setup"];
        writeln!(pipe, "{}", json!({"ready":true,"room":id,"setup":setup}))?;
        if std::env::var_os("AGENT_CREW_TEST_START").is_some() {
            work_pipe = Some((id, pipe));
        }
    } else {
        println!("ready");
    }
    let hub = Hub(
        Arc::new(Mutex::new(rooms)),
        Default::default(),
        Default::default(),
    );
    links::listen(hub.clone())?;
    // Exercise the same UI action, real delivery and MCP pickup in disposable
    // profiles. Only the local deterministic test models need a copy of the
    // notifications while their CLI turn is still running.
    if let Some((id, mut pipe)) = work_pipe {
        let host = hub.clone();
        std::thread::spawn(move || {
            for line in io::stdin().lines().map_while(Result::ok) {
                if let Some(target) = line.trim().strip_prefix("connection-") {
                    let mut monitor = host.2.lock().unwrap();
                    if target != "status" {
                        monitor.start(target).unwrap();
                    }
                    let _ = writeln!(pipe, "{}", monitor.view());
                    continue;
                }
                if line.trim() == "chat-listeners" {
                    let links = host.0.lock().unwrap().0[0].link_view();
                    let count = links
                        .as_array()
                        .unwrap()
                        .iter()
                        .filter(|l| l["work"]["chatListening"] == true)
                        .count();
                    let _ = writeln!(pipe, "{count}");
                    continue;
                }
                if let Some(binding) = line.strip_prefix("bind-fixture ") {
                    let action: Action = serde_json::from_str(binding).unwrap();
                    assert_eq!(action.action, "bind_session");
                    host.0.lock().unwrap().human(&id, action).unwrap();
                    let _ = writeln!(pipe, "true");
                    continue;
                }
                let (action, target, text) = match line.trim() {
                    "coordinate-fixture" => ("begin_mission", "claude", "Test the discount total"),
                    "start-fixture" => ("start_work", "both", "Test the discount total"),
                    "helper-fixture" => ("invite_helper", "", ""),
                    "grok" => ("link_app", "grok", ""),
                    "devin" => ("link_app", "devin", ""),
                    "antigravity" => ("link_app", "antigravity", ""),
                    "linked-start" => ("start_link_work", "", "Check the receipt totals"),
                    "devin-chat" => ("link_chat", "devin", ""),
                    "antigravity-chat" => ("link_chat", "antigravity", ""),
                    "everyone-message" => ("message", "both", "Is everyone here?"),
                    "devin-message" => ("message", "devin", "Did checkout pass?"),
                    "pause-fixture" => ("pause", "", ""),
                    _ => return,
                };
                let mut rooms = host.0.lock().unwrap();
                let linked_targets = if action == "start_link_work" {
                    rooms.0[0]
                        .link_view()
                        .as_array()
                        .unwrap()
                        .iter()
                        .filter(|l| l["app"] == "devin" || l["app"] == "antigravity")
                        .map(|l| {
                            (
                                l["app"].as_str().unwrap().to_owned(),
                                l["work"]["revision"].as_str().unwrap().to_owned(),
                            )
                        })
                        .collect()
                } else {
                    vec![]
                };
                let (_, notices) = rooms
                    .human(
                        &id,
                        Action {
                            action: action.into(),
                            chat_targets: if action == "begin_mission" {
                                vec!["claude".into(), "codex".into()]
                            } else {
                                vec![]
                            },
                            tests: (action == "begin_mission").then(|| "Total equals 42".into()),
                            next: (action == "begin_mission").then(|| "Read only".into()),
                            linked_targets,
                            target: target.into(),
                            text: text.into(),
                            ..Default::default()
                        },
                    )
                    .unwrap();
                let invite = if action == "link_app" {
                    rooms.0[0]
                        .link_view()
                        .as_array()
                        .unwrap()
                        .last()
                        .unwrap()
                        .clone()
                } else {
                    rooms.0[0].snapshot()["helperInvite"].clone()
                };
                rooms.save();
                drop(rooms);
                let alerts: HashMap<_, _> = notices
                    .iter()
                    .map(|n| (n.name.clone(), n.text.clone()))
                    .collect();
                host.dispatch(notices);
                let answer = if invite.is_null() {
                    json!(alerts)
                } else {
                    invite
                };
                let _ = writeln!(pipe, "{answer}");
            }
        });
    }
    if let Ok(path) = std::env::var("AGENT_CREW_TEST_IMAGE") {
        share_fixture(hub.clone(), std::fs::read(path)?);
    }
    serve(hub, listener, lock);
    Ok(())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)] // Keep the optional Tauri fields backwards compatible.
pub async fn mission_create(
    expected_room: Option<String>,
    window: WebviewWindow,
    hub: State<'_, Hub>,
    goal: String,
    manager: String,
    plan: Option<plan::Plan>,
    lead: Option<String>,
    aliases: Option<std::collections::BTreeMap<String, String>>,
    extras: Option<Vec<String>>,
    providers: Option<Vec<String>>,
    apps: Option<Vec<String>>,
    project: Option<String>,
    pickup: Option<Vec<String>>,
) -> Result<String, &'static str> {
    if !approvals::trusted_window(&window) || window.try_state::<Ready>().is_none() {
        return Err(OFFLINE);
    }
    let providers = providers.unwrap_or_else(|| vec!["codex".into(), "claude".into()]);
    let apps = apps.unwrap_or_default();
    for app in &apps {
        match links::App::parse(app)?.provider() {
            links::App::Grokbot => {
                if !std::path::Path::new("/Applications/Grok Bot.app").is_dir() {
                    return Err("Install Grok Bot in Applications first.");
                }
                continue;
            }
            links::App::Custom => continue,
            _ => {}
        }
        if link_setup::mission_link_setup(window.clone(), links::setup_target(app)?, false)?
            ["state"]
            != "ready"
        {
            return Err("Finish setting up the selected apps in Settings first.");
        }
    }
    if let Some(id) = expected_room {
        panel_chat::verify(&window, &hub, &id).await?;
    }
    let mut rooms = hub.0.lock().map_err(|_| OFFLINE)?;
    let id = rooms.create_roster(goal, manager, plan, &providers, apps.clone())?;
    let room = rooms.0.last_mut().unwrap();
    let configure = || {
        let folder = project.as_deref().unwrap_or("").trim();
        let pickup = pickup.unwrap_or_default();
        if !folder.is_empty() || !pickup.is_empty() {
            room.project = Some(automatic::workspace(&id, folder)?);
        }
        for target in pickup {
            if !providers.is_empty() || !apps.contains(&target) {
                return Err("Choose a selected task agent.");
            }
            room.automatic_mode(&Action {
                action: "automatic_on".into(),
                target,
                file: room.project.as_ref().map(|p| p.to_string_lossy().into_owned()),
                ..Default::default()
            })?;
        }
        Rooms::configure_roster(
        room,
        &providers,
        &apps,
        &extras.unwrap_or_default(),
        aliases.unwrap_or_default(),
        lead,
        )
    };
    if let Err(error) = configure() {
        rooms.0.pop();
        return Err(error);
    }
    rooms.save();
    Ok(id)
}

#[tauri::command]
pub fn mission_rooms(window: WebviewWindow, hub: State<'_, Hub>) -> Result<Value, &'static str> {
    if !approvals::trusted_window(&window) || window.try_state::<Ready>().is_none() {
        return Err(OFFLINE);
    }
    let mut rooms = hub.0.lock().map_err(|_| OFFLINE)?;
    rooms.expire();
    rooms.save();
    let linking = window.try_state::<LinkReady>().is_some();
    let exe = std::env::current_exe().map_err(|_| OFFLINE)?;
    let automatic = automatic::available();
    let snapshot = rooms
        .0
        .iter()
        .map(|room| {
            let mut row = room.snapshot();
            if room.ready() {
                row["tracking"] = tracking::view(room);
                row["chatAudience"] = json!(room.chat_audience());
                if linking {
                    row["links"] = room.link_view();
                    row["automaticApps"] = json!(automatic);
                }
                row["brief"] = rooms.1.briefs.view(room, rooms.storage_warning().is_none());
            }
            row
        })
        .collect::<Vec<_>>();
    let warning = rooms.storage_warning().or_else(|| rooms.1.briefs.cleanup_failed.then_some(
        "Agent Crew couldn’t sync the local mission documents. Check the missions folder in room storage."
    ));
    Ok(json!({"command":exe,"rooms":snapshot,"storageWarning":warning}))
}

// A helper name can be reused. Compare the window's exact audience under
// the same lock as the send, including for group tasks and screenshots.
fn verify_audience(
    rooms: &Rooms,
    id: &str,
    expected: &[(String, String)],
) -> Result<(), &'static str> {
    let room = rooms.0.iter().find(|room| room.id == id).ok_or(OFFLINE)?;
    if room
        .members
        .iter()
        .map(|m| (m.name.clone(), m.chat.session.id.clone()))
        .chain(room.chat_audience())
        .eq(expected.iter().cloned())
    {
        return Ok(());
    }
    Err("The team changed. Check the recipients before trying again.")
}

// Only the local window sees invitation codes. Do not let an outdated
// app card change a new connection, invitation or task session.
type LinkRevision = (u64, Option<String>, Option<String>);
fn verify_link(
    rooms: &Rooms,
    id: &str,
    action: &Action,
    shown: Option<LinkRevision>,
) -> Result<(), &'static str> {
    if !matches!(
        action.action.as_str(),
        "link_app"
            | "unlink_app"
            | "revoke_link"
            | "automatic_on"
            | "automatic_off"
            | "link_chat"
            | "unlink_chat"
            | "add_devin"
    ) {
        return Ok(());
    }
    let room = rooms.0.iter().find(|r| r.id == id).ok_or(OFFLINE)?;
    let current = room
        .links
        .iter()
        .find(|l| l.is(&action.target) && l.valid())
        .map(|l| {
            (
                l.card_revision,
                l.pending().map(str::to_owned),
                l.work.revision.clone(),
            )
        });
    if current != shown {
        return Err("The connection changed. Check the current app card and try again.");
    }
    Ok(())
}

#[tauri::command]
pub fn mission_bot_pickup(
    window: WebviewWindow,
    hub: State<'_, Hub>,
    id: String,
    handle: String,
    settings: Option<(String,String)>,
) -> Result<(), &'static str> {
    if !approvals::trusted_window(&window) { return Err(OFFLINE); }
    let mut rooms = hub.0.lock().map_err(|_| OFFLINE)?;
    links::wake::configure(&mut rooms, &id, &handle, settings)
}

#[tauri::command]
pub async fn mission_action(
    follow_chat: Option<bool>,
    window: WebviewWindow,
    hub: State<'_, Hub>,
    id: String,
    action: Action,
    audience: Vec<(String, String)>,
    link_revision: Option<LinkRevision>,
) -> Result<(), &'static str> {
    if !approvals::trusted_window(&window) {
        return Err(OFFLINE);
    }
    if ((action.action == "link_app" && !matches!(links::App::parse(&action.target)?.provider(),
        links::App::Grokbot | links::App::Custom)) || (action.action == "add_devin" && action.file.is_none()))
        && link_setup::mission_link_setup(window.clone(), links::setup_target(&action.target)?, false)?
            ["state"]
            != "ready"
    {
        return Err("Set up this app in Settings before inviting it.");
    }
    if action.action == "reconnect" {
        if follow_chat == Some(true) {
            panel_chat::verify(&window, &hub, &id).await?;
        }
        {
            let rooms = hub.0.lock().map_err(|_| OFFLINE)?;
            verify_audience(&rooms, &id, &audience)?;
        }
        let hub = hub.inner().clone();
        return tauri::async_runtime::spawn_blocking(move || {
            hub.request_checks(&id, |session, text| {
                if session.provider == "codex"
                    && replacement_writer(&Chat {
                        session: session.clone(),
                        pid: 0,
                        helper: 0,
                    })
                    .is_none()
                {
                    return false;
                }
                messages::notify_open(
                    session,
                    text,
                    "reconnect".into(),
                    hub.notice_project(&id, session),
                )
                .is_ok()
            })
        })
        .await
        .map_err(|_| OFFLINE)?;
    }
    if follow_chat == Some(true) {
        panel_chat::verify(&window, &hub, &id).await?;
    }
    let (notices, jobs, wake) = {
        let mut rooms = hub.0.lock().map_err(|_| OFFLINE)?;
        if !matches!(action.action.as_str(), "pause" | "stop_work") {
            verify_audience(&rooms, &id, &audience)?;
        }
        verify_link(&rooms, &id, &action, link_revision)?;
        let starts = matches!(action.action.as_str(), "start_link_work" | "start_panel_mission")
            .then(|| action.linked_targets.clone());
        let guard = rooms.guard_mission(&action);
        let outcome = rooms.human(&id, action);
        rooms.commit_mission(guard)?;
        let notices = outcome?.1;
        let wake = starts.as_ref().and_then(|targets| links::wake::selected(&rooms, &id, targets));
        let jobs = starts
            .map(|targets| automatic::jobs(&rooms, &id, &targets))
            .unwrap_or_default();
        (notices, jobs, wake)
    };
    if let Some(wake) = wake { wake.launch(hub.inner().clone()); }
    for job in jobs {
        job.launch(hub.inner().clone());
    }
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
    audience: Vec<(String, String)>,
) -> Result<(), &'static str> {
    if !approvals::trusted_window(&window) {
        return Err(OFFLINE);
    }
    let image = images::Image::decode(&image)?;
    let notices = {
        let mut rooms = hub.0.lock().map_err(|_| OFFLINE)?;
        verify_audience(&rooms, &id, &audience)?;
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
