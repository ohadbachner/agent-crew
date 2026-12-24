//! Read only on demand. Return the scope of our own matching entry. The
//! user's configuration, other hook commands and trust settings stay local.
use super::*;
use std::os::unix::fs::OpenOptionsExt;
use std::path::Path;

const MAX_SETTINGS: u64 = 1024 * 1024;

fn scope(path: &Path, expected: &str) -> Option<&'static str> {
    let file = std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path);
    let file = match file {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Some("missing"),
        result => result.ok()?,
    };
    if !file.metadata().ok()?.is_file() || !crate::session_files::owned_file(path) {
        return None;
    }
    let mut data = Vec::new();
    file.take(MAX_SETTINGS + 1).read_to_end(&mut data).ok()?;
    if data.len() as u64 > MAX_SETTINGS {
        return None;
    }
    let config: Value = serde_json::from_slice(&data).ok()?;
    if !config.is_object() {
        return None;
    }
    if config["disableAllHooks"] == true {
        return Some("disabled");
    }
    let mut result = "missing";
    if let Some(entries) = config["hooks"]["PermissionRequest"].as_array() {
        for entry in entries {
            if !entry["hooks"].as_array().is_some_and(|hooks| {
                hooks.iter().any(|h| {
                    h["type"] == "command" && h["command"] == expected && h["async"] != true
                })
            }) {
                continue;
            }
            match entry["matcher"].as_str() {
                Some("Bash|Edit|Write|apply_patch") => return Some("files"),
                Some("Bash") => result = "shell",
                _ if result == "missing" => result = "custom",
                _ => {}
            }
        }
    }
    Some(result)
}

#[tauri::command]
pub fn approval_links(window: WebviewWindow) -> Option<Value> {
    let command = review_command(window)?;
    let home = dirs::home_dir()?;
    Some(json!({
        "codex":scope(&home.join(".codex/hooks.json"),&command),
        "claude":scope(&home.join(".claude/settings.json"),&command)
    }))
}

#[test]
fn reports_only_matching_sync_hook_scope_without_changing_settings() {
    use std::fs;
    let file = std::env::temp_dir().join(format!("hooks-{:032x}.json", rand::random::<u128>()));
    assert_eq!(scope(&file, "ours"), Some("missing"));
    let mut cfg = json!({"hooks":{"PermissionRequest":[{"matcher":"Bash","hooks":[{"type":"command","command":"ours"}]}]}});
    fs::write(&file, cfg.to_string()).unwrap();
    assert_eq!(scope(&file, "ours"), Some("shell"));
    assert_eq!(scope(&file, "other"), Some("missing"));
    cfg["hooks"]["PermissionRequest"][0]["matcher"] = json!("Bash|Edit|Write|apply_patch");
    fs::write(&file, cfg.to_string()).unwrap();
    assert_eq!(scope(&file, "ours"), Some("files"));
    assert_eq!(fs::read_to_string(&file).unwrap(), cfg.to_string());
    cfg["disableAllHooks"] = json!(true);
    fs::write(&file, cfg.to_string()).unwrap();
    assert_eq!(scope(&file, "ours"), Some("disabled"));
    fs::remove_file(&file).unwrap();
}
