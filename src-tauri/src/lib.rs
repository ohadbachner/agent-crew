mod approvals;
mod claude;
mod codex;
mod cursor;
mod daily;
mod follow;
mod local;
mod linear;
mod model;
mod messages;
mod rooms;
pub use rooms::stdio as mission_mcp;
pub use rooms::bot_command;
pub use rooms::link_stdio as mission_link;
#[cfg(debug_assertions)]
pub use rooms::fixture_host;
mod privacy;
mod procs;
mod session_files;
mod status;
mod tail;
mod windows;

use tauri::Manager;
use model::{Agent, ParseState, Project};
use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

#[derive(Default)]
struct Store {
    files: HashMap<PathBuf, ParseState>,
}

type Shared = Arc<Mutex<Store>>;

/// All agents seen in the last `hours`, grouped by project, busiest first.
#[tauri::command]
async fn get_crew(state: tauri::State<'_, Shared>, hours: Option<u32>) -> Result<Vec<Project>, String> {
    let shared = state.inner().clone();
    let hours = hours.unwrap_or(24).clamp(1, 24 * 14) as i64;
    tauri::async_runtime::spawn_blocking(move || {
        let now = chrono::Utc::now().timestamp_millis();
        let since = now - hours * 3_600_000;
        let running = procs::running_claude_sessions();
        let mut store = shared.lock().unwrap();
        let mut agents: Vec<Agent> = claude::scan(&mut store.files, since, now, &running);
        agents.extend(codex::scan(&mut store.files, since, now));
        agents.extend(cursor::scan(since, now));
        agents.extend(local::scan(now));
        agents.iter_mut().for_each(model::finish);
        group(agents)
    })
    .await
    .map_err(|e| privacy::redact(&e.to_string()).into_owned())
}

fn rank(status: &str) -> u8 {
    match status {
        "active" => 0,
        "failed" => 1,
        "waiting" => 2,
        "idle" => 3,
        _ => 4,
    }
}

fn group(agents: Vec<Agent>) -> Vec<Project> {
    let mut by: BTreeMap<String, Vec<Agent>> = BTreeMap::new();
    for a in agents {
        let p = if a.project.is_empty() { "Other".to_string() } else { a.project.clone() };
        by.entry(p).or_default().push(a);
    }
    let mut out: Vec<Project> = by
        .into_iter()
        .map(|(name, mut agents)| {
            agents.sort_by(|a, b| rank(&a.status).cmp(&rank(&b.status)).then(b.updated_at.cmp(&a.updated_at)));
            Project { name, agents }
        })
        .collect();
    out.sort_by_key(|p| {
        let best = p.agents.iter().map(|a| rank(&a.status)).min().unwrap_or(9);
        let last = p.agents.iter().map(|a| a.updated_at).max().unwrap_or(0);
        (best, -last)
    });
    out
}

#[tauri::command]
async fn linear_issue(id: Option<String>, branch: Option<String>) -> Result<Option<linear::Issue>, String> {
    linear::lookup(id, branch).await.map_err(|e| privacy::redact(&e).into_owned())
}

#[tauri::command]
async fn get_sources() -> Vec<serde_json::Value> {
    tauri::async_runtime::spawn_blocking(local::sources).await.unwrap_or_default()
}

#[tauri::command]
async fn app_icon(app: String) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || local::app_icon(&app)).await.ok().flatten()
}

#[tauri::command]
fn toggle_mini(app: tauri::AppHandle) {
    windows::toggle_mini(&app)
}

#[tauri::command]
fn open_main(app: tauri::AppHandle, agent: Option<String>) {
    windows::show_main(&app, agent)
}

#[tauri::command]
fn set_tray_status(app: tauri::AppHandle, working: u32, waiting: u32, failed: u32, hours: u32) {
    windows::set_tray_status(&app, working, waiting, failed, hours)
}

#[tauri::command]
fn linear_connected() -> bool {
    linear::is_connected()
}

#[tauri::command]
async fn linear_connect() -> Result<(), String> {
    linear::connect().await.map_err(|e| privacy::redact(&e).into_owned())
}

#[tauri::command]
fn linear_disconnect() {
    linear::disconnect()
}

/// `agent-crew --dump [hours]`: print what the app sees as JSON (for debugging).
pub fn dump(hours: i64) {
    let now = chrono::Utc::now().timestamp_millis();
    let since = now - hours * 3_600_000;
    let running = procs::running_claude_sessions();
    let mut files = HashMap::new();
    let mut agents = claude::scan(&mut files, since, now, &running);
    agents.extend(codex::scan(&mut files, since, now));
    agents.extend(cursor::scan(since, now));
    agents.extend(local::scan(now));
    agents.iter_mut().for_each(model::finish);
    println!("{}", serde_json::to_string_pretty(&group(agents)).unwrap());
}

/// `agent-crew --linear-test`: sign in to Linear (browser) and fetch one issue, printing each step.
pub fn linear_test() {
    tauri::async_runtime::block_on(async {
        if linear::is_connected() {
            println!("1. already signed in");
        } else {
            println!("1. opening Linear sign-in in your browser…");
            match linear::connect().await {
                Ok(()) => println!("2. signed in, login saved"),
                Err(e) => {
                    println!("2. sign-in FAILED: {}", privacy::redact(&e));
                    return;
                }
            }
        }
        match linear::lookup(Some("OHA-83".into()), None).await {
            Ok(Some(i)) => println!("3. lookup OK: {} · {} ({})", i.identifier, i.title, i.state),
            Ok(None) => println!("3. lookup returned nothing for OHA-83"),
            Err(e) => println!("3. lookup FAILED: {}", privacy::redact(&e)),
        }
        match linear::lookup(None, Some("feat/sizo-mcp-internal".into())).await {
            Ok(v) => println!("4. branch match: {:?}", v.map(|i| i.identifier)),
            Err(e) => println!("4. branch lookup FAILED: {}", privacy::redact(&e)),
        }
    });
}

pub fn run() {
    let mut context = tauri::generate_context!();
    if std::env::args().nth(1).as_deref() == Some("--rooms") {
        if let Some(main) = context
            .config_mut()
            .app
            .windows
            .iter_mut()
            .find(|w| w.label == "main")
        {
            main.url = tauri::WebviewUrl::App("index.html?rooms".into());
        }
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(Shared::default())
        .manage(approvals::Inbox::default())
        .manage(rooms::Hub::default())
        .setup(|app| {
            windows::setup(app.handle())?;
            #[cfg(target_os = "macos")]
            follow::start(app.handle());
            approvals::listen(app.handle());
            rooms::listen(app.handle());
            Ok(())
        })
        // Closing the main window hides it, so the side panel and menu bar icon keep running.
        .on_window_event(|w, e| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = e {
                if w.label() == "mini" {
                    api.prevent_close();
                    windows::collapse(w.app_handle());
                } else if w.label() == "edge" || w.label() == "main" {
                    api.prevent_close();
                    let _ = w.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_crew, daily::daily_report, get_sources, app_icon, toggle_mini, windows::move_edge, windows::fold_panel, windows::set_panel_edge, windows::panel_state, open_main, set_tray_status,
            rooms::tracking::linear_tracking, rooms::tracking::track_room,
            linear_issue, linear_connected, linear_connect, linear_disconnect,
            rooms::merge_review::mission_merge_review,
            approvals::pending_approvals,
            approvals::answer_approval,
            approvals::review_count,
            rooms::panel_chat::panel_chat,
            rooms::panel_chat::panel_codex_link,
            rooms::mission_rooms,
            rooms::connections::mission_connections,
            rooms::launch::mission_open_agent,
            rooms::link_setup::mission_link_setup,
            rooms::merges::mission_decide_merge,
            rooms::mission_create,
            rooms::mission_action,
            rooms::mission_bot_pickup,
            rooms::mission_share_image,
            rooms::mission_image,
            rooms::mission_restart_block,
            rooms::mission_rendered,
            approvals::review_command,
            approvals::setup::approval_links,
            messages::message_history,
            messages::message_conversation,
            messages::message_target,
            messages::send_message
        ])
        .build(context)
        .expect("error while building Agent Crew")
        .run(|app, e| {
            // Clicking the Dock icon brings the main window back.
            if let tauri::RunEvent::Reopen { .. } = e {
                windows::show_main(app, None);
            }
        });
}

// No output lets the provider follow its normal prompt or policy.
pub fn permission_hook() {
    let _ = approvals::hook();
}
