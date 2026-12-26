//! The side panel ("mini" window), the menu bar icon and the ⌥⌘J shortcut.

use crate::follow::{self, Edge, Rect};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Monitor, Runtime, WebviewWindow};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

/// The user opened the panel. It can still be hidden while another app is used.
static OPEN: AtomicBool = AtomicBool::new(false);

pub(crate) fn panel_open() -> bool {
    OPEN.load(Ordering::Relaxed)
}

const TRAY_ID: &str = "agent-crew";

fn right_edge(origin: f64, extent: f64, span: f64, inset: f64) -> f64 {
    origin + (extent - span - inset).max(0.0)
}

// Persist a fraction of the available travel so changing displays, resolution
// or Dock size can't strand the tab outside the work area.
fn edge_height(origin: f64, height: f64, tab: f64, top: Option<f64>, saved: Option<f64>) -> (f64, f64) {
    let travel = (height - tab).max(0.0);
    let fraction = top.filter(|y| y.is_finite() && travel > 0.0)
        .map(|y| ((y - origin) / travel).clamp(0.0, 1.0))
        .or_else(|| saved.filter(|v| (0.0..=1.0).contains(v)))
        .unwrap_or(0.5);
    (origin + (travel * fraction).round(), fraction)
}

fn place<R: Runtime>(w: &WebviewWindow<R>, monitor: &Monitor, top: Option<f64>, save: bool) {
    let (Ok(size), Ok(scale)) = (w.outer_size(), w.scale_factor()) else { return };
    // Pointer screen coordinates and macOS window positions are in points.
    let mut size = size.to_logical::<f64>(scale);
    let area = monitor.work_area();
    let origin = area.position.to_logical::<f64>(monitor.scale_factor());
    let bounds = area.size.to_logical::<f64>(monitor.scale_factor());
    if w.label() == "mini" {
        let height = bounds.height - 20.0;
        if height > 0.0 && size.height > height {
            size.height = height;
            let _ = w.set_size(size);
        }
        let x = right_edge(origin.x, bounds.width, size.width, 10.0);
        let y = origin.y + (bounds.height - size.height).max(0.0) / 2.0;
        let _ = w.set_position(LogicalPosition::new(x, y));
        return;
    }

    let path = || w.path().app_config_dir().ok().map(|d| d.join("edge-height"));
    let saved = if top.is_none() {
        path().and_then(|p| std::fs::read_to_string(p).ok()).and_then(|s| s.trim().parse().ok())
    } else { None };
    let (y, fraction) = edge_height(origin.y, bounds.height, size.height, top, saved);
    let x = right_edge(origin.x, bounds.width, size.width, 0.0);
    if w.set_position(LogicalPosition::new(x, y)).is_ok() && save {
        if let Some(file) = path() {
            if let Some(dir) = file.parent() { let _ = std::fs::create_dir_all(dir); }
            let _ = std::fs::write(file, fraction.to_string());
        }
    }
}

#[tauri::command]
pub fn move_edge(window: WebviewWindow, top: f64, save: bool) {
    if window.label() != "edge" || !top.is_finite() { return; }
    // Keep the tab on its own display even if the pointer strays past the bezel.
    if let Ok(Some(monitor)) = window.current_monitor() {
        place(&window, &monitor, Some(top), save);
    }
}

fn dock<R: Runtime>(w: &WebviewWindow<R>) {
    let monitor = w.cursor_position().ok().and_then(|pt| {
        // On macOS Tao scales cursor coordinates by the primary display's
        // factor, but looks up a display using Core Graphics points.
        #[cfg(target_os = "macos")]
        let pt = pt.to_logical::<f64>(w.primary_monitor().ok().flatten()?.scale_factor());
        w.monitor_from_point(pt.x, pt.y).ok().flatten()
    })
        .or_else(|| w.current_monitor().ok().flatten()).or_else(|| w.primary_monitor().ok().flatten());
    if let Some(m) = monitor { place(w, &m, None, false); }
}

fn show_edge<R: Runtime>(app: &AppHandle<R>) {
    if let Some(edge) = app.get_webview_window("edge") {
        dock(&edge);
        let _ = edge.show();
    }
}

/// Where the panel is attached, and the user's own choice to fold or open it.
/// The choice lasts until the window gains or loses room for an open panel.
struct Dock {
    host: Option<Rect>,
    tight: bool,
    folded: Option<bool>,
    edge: Edge,
}
static DOCK: Mutex<Dock> = Mutex::new(Dock {
    host: None,
    tight: false,
    folded: None,
    edge: Edge::Right,
});

/// Shows the panel next to a window without taking the keyboard from it.
pub(crate) fn attach_panel<R: Runtime>(app: &AppHandle<R>, host: Rect) {
    let Some(panel) = app.get_webview_window("mini") else { return };
    let centre = (host.x + host.w / 2.0, host.y + host.h / 2.0);
    let Ok(Some(monitor)) = panel.monitor_from_point(centre.0, centre.1) else { return };
    let area = monitor.work_area();
    let at = area.position.to_logical::<f64>(monitor.scale_factor());
    let room = area.size.to_logical::<f64>(monitor.scale_factor());
    let area = Rect { x: at.x, y: at.y, w: room.width, h: room.height };
    let to = {
        let mut dock = DOCK.lock().unwrap_or_else(|e| e.into_inner());
        let tight = follow::no_room(host, area, dock.edge);
        if dock.host.is_some() && dock.tight != tight {
            dock.folded = None;
        }
        (dock.host, dock.tight) = (Some(host), tight);
        follow::attach(host, area, dock.edge, dock.folded)
    };
    let _ = panel.set_size(LogicalSize::new(to.w, to.h));
    let _ = panel.set_position(LogicalPosition::new(to.x, to.y));
    // The user may have closed it since this check began.
    if panel_open() && !panel.is_visible().unwrap_or(true) && panel.show().is_ok() {
        if let Some(edge) = app.get_webview_window("edge") { let _ = edge.hide(); }
    }
}

/// The fold button in the panel. The page picks its layout from its own size.
#[tauri::command]
pub fn fold_panel(window: WebviewWindow, folded: bool) {
    if window.label() != "mini" { return; }
    DOCK.lock().unwrap_or_else(|e| e.into_inner()).folded = Some(folded);
    refit(&window);
}

#[tauri::command]
pub fn panel_state(window: WebviewWindow) -> Result<(&'static str, bool), String> {
    if window.label() != "main" { return Err("Open the dashboard.".into()); }
    let panel = window.get_webview_window("mini").ok_or("Panel unavailable.")?;
    let edge = DOCK.lock().unwrap_or_else(|e| e.into_inner()).edge;
    Ok((match edge { Edge::Top => "top", Edge::Right => "right" }, panel.is_visible().map_err(|e| e.to_string())?))
}

/// Which side of the agent window the panel sits on. Changing it drops the fold
/// choice, because the other side has its own amount of room.
#[tauri::command]
pub fn set_panel_edge(window: WebviewWindow, edge: String) -> Result<(), String> {
    let window = match window.label() {
        "mini" => window,
        "main" => window.get_webview_window("mini").ok_or("Panel unavailable.")?,
        _ => return Err("Open the dashboard to move the panel.".into()),
    };
    let edge = Edge::parse(&edge).ok_or("Choose top or right.")?;
    {
        let mut dock = DOCK.lock().unwrap_or_else(|e| e.into_inner());
        if dock.edge == edge { return Ok(()); }
        (dock.edge, dock.folded) = (edge, None);
    }
    refit(&window);
    Ok(())
}

fn refit<R: Runtime>(panel: &WebviewWindow<R>) {
    let host = DOCK.lock().unwrap_or_else(|e| e.into_inner()).host;
    match host {
        Some(host) => attach_panel(panel.app_handle(), host),
        None => alone(panel),
    }
}

/// No Claude or Codex window to attach to: the panel sits at the screen edge.
fn alone<R: Runtime>(panel: &WebviewWindow<R>) {
    let (edge, folded) = {
        let dock = DOCK.lock().unwrap_or_else(|e| e.into_inner());
        (dock.edge, dock.folded.unwrap_or(false))
    };
    let (w, h) = match edge {
        Edge::Right => (if folded { follow::FOLDED } else { follow::OPEN }, 780.0),
        Edge::Top => (follow::TOP_INSET, if folded { follow::TOP_FOLDED } else { follow::TOP_OPEN }),
    };
    let _ = panel.set_size(LogicalSize::new(w, h));
    dock(panel);
    if edge == Edge::Top {
        if let Ok(Some(monitor)) = panel.current_monitor() {
            let scale = monitor.scale_factor();
            let area = monitor.work_area();
            let at = area.position.to_logical::<f64>(scale);
            let room = area.size.to_logical::<f64>(scale);
            let _ = panel.set_position(LogicalPosition::new(at.x + (room.width - w) / 2.0, at.y));
        }
    }
}

/// Another app covers Claude and Codex. The panel returns with them.
pub(crate) fn detach_panel<R: Runtime>(app: &AppHandle<R>) {
    if let Some(panel) = app.get_webview_window("mini") {
        let _ = panel.hide();
    }
    show_edge(app);
}

pub fn collapse<R: Runtime>(app: &AppHandle<R>) {
    OPEN.store(false, Ordering::Relaxed);
    DOCK.lock().unwrap_or_else(|e| e.into_inner()).host = None;
    if let Some(panel) = app.get_webview_window("mini") {
        let _ = panel.hide();
    }
    show_edge(app);
}

pub fn toggle_mini<R: Runtime>(app: &AppHandle<R>) {
    let Some(w) = app.get_webview_window("mini") else { return };
    if w.is_visible().unwrap_or(false) {
        collapse(app);
    } else {
        if let Some(host) = follow::host() {
            attach_panel(app, host);
        } else {
            alone(&w);
        }
        if w.show().is_ok() {
            OPEN.store(true, Ordering::Relaxed);
            if let Some(edge) = app.get_webview_window("edge") { let _ = edge.hide(); }
            let _ = w.set_focus();
        }
    }
}

#[test]
fn edge_drag_clamps_to_the_work_area_and_restores_proportionally() {
    assert_eq!(edge_height(25., 864., 64., None, None), (425., 0.5));
    assert_eq!(edge_height(25., 864., 64., Some(-10.), None), (25., 0.));
    assert_eq!(edge_height(25., 864., 64., Some(1000.), None), (825., 1.));
    let (y, fraction) = edge_height(-900., 864., 64., Some(-700.), None);
    assert_eq!((y, fraction), (-700., 0.25));
    assert_eq!(edge_height(32., 1064., 64., None, Some(fraction)), (282., 0.25));
    assert_eq!(edge_height(0., 32., 64., Some(10.), None), (0., 0.5));
    for invalid in [f64::NAN, f64::INFINITY, -0.1, 1.1] {
        assert_eq!(edge_height(0., 864., 64., None, Some(invalid)), (400., 0.5));
    }
}

#[test]
fn dock_uses_visible_bounds_on_offset_displays() {
    assert_eq!(right_edge(-1920., 1920., 38., 0.), -38.);
    assert_eq!(right_edge(1080., 2880., 752., 20.), 3188.);
    assert_eq!(right_edge(10., 200., 300., 10.), 10.);
}

pub fn show_main<R: Runtime>(app: &AppHandle<R>, agent: Option<String>) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        if let Some(id) = agent {
            let _ = w.emit("select-agent", id);
        }
    }
}

pub fn setup<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    show_edge(app);
    // Menu bar icon: click toggles the side panel; menu has the rest.
    let panel = MenuItem::with_id(app, "panel", "Show / hide side panel  ⌥⌘J", true, None::<&str>)?;
    let open = MenuItem::with_id(app, "open", "Open Agent Crew", true, None::<&str>)?;
    let edge = MenuItem::with_id(app, "edge", "Show / hide edge button", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&panel, &edge, &open, &PredefinedMenuItem::separator(app)?, &quit])?;
    let icon = app.default_window_icon().cloned();
    let mut tray = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("Agent Crew")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| match e.id.as_ref() {
            "panel" => toggle_mini(app),
            "open" => show_main(app, None),
            "edge" => {
                if let Some(edge) = app.get_webview_window("edge") {
                    if edge.is_visible().unwrap_or(false) { let _ = edge.hide(); }
                    else { collapse(app); }
                }
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, e| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                toggle_mini(tray.app_handle());
            }
        });
    if let Some(i) = icon {
        tray = tray.icon(i);
    }
    tray.build(app)?;

    // ⌥⌘J anywhere toggles the side panel.
    let sc = Shortcut::new(Some(Modifiers::ALT | Modifiers::SUPER), Code::KeyJ);
    app.plugin(
        tauri_plugin_global_shortcut::Builder::new()
            .with_handler(move |app, s, e| {
                if s == &sc && e.state() == ShortcutState::Pressed {
                    toggle_mini(app);
                }
            })
            .build(),
    )?;
    let _ = app.global_shortcut().register(sc);
    Ok(())
}

fn tray_labels(working: u32, waiting: u32, failed: u32, hours: u32) -> (String, String) {
    let title = [(working, "▶"), (waiting, "!"), (failed, "×")]
        .into_iter()
        .filter(|(count, _)| *count > 0)
        .map(|(count, symbol)| format!("{count}{symbol}"))
        .collect::<Vec<_>>()
        .join(" ");
    let tip = format!("Agent Crew · Last {hours} hours · {working} working · {waiting} need you · {failed} failed");
    (title, tip)
}

pub fn set_tray_status<R: Runtime>(app: &AppHandle<R>, working: u32, waiting: u32, failed: u32, hours: u32) {
    if let Some(t) = app.tray_by_id(TRAY_ID) {
        let (title, tip) = tray_labels(working, waiting, failed, hours);
        let _ = t.set_title(Some(title));
        let _ = t.set_tooltip(Some(tip));
    }
}

#[test]
fn tray_distinguishes_failed_agents_from_requests() {
    assert_eq!(tray_labels(0, 0, 0, 24).0, "");
    assert_eq!(tray_labels(0, 0, 2, 24).0, "2×");
    let (title, tip) = tray_labels(3, 2, 1, 72);
    assert_eq!(title, "3▶ 2! 1×");
    assert!(tip.contains("Last 72 hours"));
}
