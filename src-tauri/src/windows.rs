//! The side panel ("mini" window), the menu bar icon and the ⌥⌘J shortcut.

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, Runtime, WebviewWindow};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

const TRAY_ID: &str = "agent-crew";
// Work in physical pixels so the edge stays on screen on scaled and offset displays.
fn right_edge(origin: i32, extent: u32, span: u32, inset: u32) -> i32 {
    origin.saturating_add(extent.saturating_sub(span.saturating_add(inset)) as i32)
}

fn dock<R: Runtime>(w: &WebviewWindow<R>, edge: bool) {
    let monitor = w.cursor_position().ok().and_then(|pt| w.monitor_from_point(pt.x, pt.y).ok().flatten())
        .or_else(|| w.current_monitor().ok().flatten()).or_else(|| w.primary_monitor().ok().flatten());
    let Some(m) = monitor else { return };
    let area = m.work_area();
    let Ok(mut size) = w.outer_size() else { return };
    let margin = if edge { 0 } else { (10.0 * m.scale_factor()) as u32 };
    if !edge {
        let height = area.size.height.saturating_sub(2 * margin);
        if height > 0 && size.height > height {
            size.height = height;
            let _ = w.set_size(size);
        }
    }
    let x = right_edge(area.position.x, area.size.width, size.width, margin);
    let y = area.position.y + (area.size.height.saturating_sub(size.height) / 2) as i32;
    let _ = w.set_position(PhysicalPosition::new(x, y));
}

fn show_edge<R: Runtime>(app: &AppHandle<R>) {
    if let Some(edge) = app.get_webview_window("edge") {
        dock(&edge, true);
        let _ = edge.show();
    }
}

pub fn collapse<R: Runtime>(app: &AppHandle<R>) {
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
        dock(&w, false);
        if w.show().is_ok() {
            if let Some(edge) = app.get_webview_window("edge") { let _ = edge.hide(); }
            let _ = w.set_focus();
        }
    }
}

#[test]
fn dock_uses_visible_bounds_on_offset_displays() {
    assert_eq!(right_edge(-1920, 1920, 38, 0), -38);
    assert_eq!(right_edge(1080, 2880, 752, 20), 3188);
    assert_eq!(right_edge(10, 200, 300, 10), 10);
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
