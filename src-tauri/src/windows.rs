//! The side panel ("mini" window), the menu bar icon and the ⌥⌘J shortcut.

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, Runtime, WebviewWindow};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

const TRAY_ID: &str = "agent-crew";
const MARGIN: f64 = 12.0;

/// Dock the panel to the right edge of the screen it is on, just under the menu bar.
fn dock<R: Runtime>(w: &WebviewWindow<R>) {
    let Ok(Some(m)) = w.current_monitor().or_else(|_| w.primary_monitor()) else { return };
    let scale = m.scale_factor();
    let Ok(size) = w.outer_size() else { return };
    let area = m.size();
    let origin = m.position();
    let x = origin.x as f64 + area.width as f64 - size.width as f64 - MARGIN * scale;
    let y = origin.y as f64 + 38.0 * scale;
    let _ = w.set_position(PhysicalPosition::new(x as i32, y as i32));
}

pub fn toggle_mini<R: Runtime>(app: &AppHandle<R>) {
    let Some(w) = app.get_webview_window("mini") else { return };
    if w.is_visible().unwrap_or(false) {
        let _ = w.hide();
    } else {
        dock(&w);
        let _ = w.show();
        let _ = w.set_always_on_top(true);
    }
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
    // Menu bar icon: click toggles the side panel; menu has the rest.
    let panel = MenuItem::with_id(app, "panel", "Show / hide side panel  ⌥⌘J", true, None::<&str>)?;
    let open = MenuItem::with_id(app, "open", "Open Agent Crew", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&panel, &open, &PredefinedMenuItem::separator(app)?, &quit])?;
    let icon = app.default_window_icon().cloned();
    let mut tray = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("Agent Crew")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| match e.id.as_ref() {
            "panel" => toggle_mini(app),
            "open" => show_main(app, None),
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
