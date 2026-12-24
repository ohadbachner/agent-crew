//! Only explicit PermissionRequest events are eligible. Keep the complete
//! operation in the local decision window, never in a room snapshot or log.
use super::{redact, Value};
use once_cell::sync::Lazy;
use regex::Regex;

// Reject direction overrides, invisible formatting and non-standard line
// boundaries rather than displaying a misleading version of a command.
static INVISIBLE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"[\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]").unwrap());
const MAX_ACTION: usize = 16 * 1024;

fn readable(s: &str, multiline: bool) -> bool {
    s.len() <= MAX_ACTION
        && redact(s) == s
        && !INVISIBLE.is_match(s)
        && s.chars().all(|c| {
            (multiline && matches!(c, '\n' | '\t'))
                || (!c.is_control() && (!c.is_whitespace() || c == ' '))
        })
}

pub(super) fn one_line(s: &str) -> bool {
    readable(s, false)
}

pub(super) fn folder(path: &str) -> bool {
    path.starts_with('/') && path.len() <= 1024 && readable(path, false)
}

pub(super) struct Operation {
    pub kind: &'static str,
    pub command: String,
    pub timeout_ms: Option<u64>,
    pub path: Option<String>,
    pub original: Option<String>,
    pub replace_all: bool,
}

pub(super) fn parse(provider: &str, v: &Value) -> Option<Operation> {
    let cwd = v["cwd"].as_str()?;
    let input = v["tool_input"].as_object()?;
    let tool = v["tool_name"].as_str()?;
    let only = |keys: &[&str]| input.keys().all(|k| keys.contains(&k.as_str()));
    let field = |key: &str| input.get(key)?.as_str().filter(|s| readable(s, true));
    let mut op = Operation {
        kind: "shell",
        command: String::new(),
        timeout_ms: None,
        path: None,
        original: None,
        replace_all: false,
    };
    match (provider, tool) {
        (_, "Bash") | ("codex", "apply_patch") => {
            let timeout = provider == "claude" && input.contains_key("timeout");
            if timeout {
                op.timeout_ms = Some(
                    input
                        .get("timeout")?
                        .as_u64()
                        .filter(|n| (1..=600_000).contains(n))?,
                );
            }
            if !(only(&["command", "description"])
                || (timeout && only(&["command", "description", "timeout"])))
                || input
                    .get("description")
                    .is_some_and(|s| !s.is_null() && !s.is_string())
            {
                return None;
            }
            op.command = field("command")?.to_owned();
            if op.command.trim().is_empty() {
                return None;
            }
            if tool == "apply_patch" {
                if !project_patch(cwd, &op.command) {
                    return None;
                }
                op.kind = "patch";
            }
        }
        ("claude", "Edit" | "Write") => {
            let path = input.get("file_path")?.as_str()?;
            if !folder(path) || !project_file(cwd, path) {
                return None;
            }
            op.path = Some(path.into());
            if tool == "Edit" && only(&["file_path", "old_string", "new_string", "replace_all"]) {
                op.kind = "edit";
                op.replace_all = match input.get("replace_all") {
                    Some(value) => value.as_bool()?,
                    None => false,
                };
                op.original = Some(field("old_string")?.into());
                op.command = field("new_string")?.into();
            } else if tool == "Write" && only(&["file_path", "content"]) {
                op.kind = "write";
                op.command = field("content")?.into();
            } else {
                return None;
            }
        }
        _ => return None,
    }
    Some(op)
}

// This is a narrow UI eligibility check, never a filesystem permission. The
// original provider still owns enforcement and any final state changes.
fn project_file(cwd: &str, path: &str) -> bool {
    use std::{os::unix::fs::MetadataExt, path::Path};
    let base = Path::new(cwd);
    let target = Path::new(path);
    if !readable(path, false)
        || path.contains('\\')
        || path.trim() != path
        || path.len() > 1024
        || path.split('/').any(|s| s.starts_with('.'))
    {
        return false;
    }
    let relative = if target.is_absolute() {
        let Ok(rel) = target.strip_prefix(base) else {
            return false;
        };
        rel
    } else {
        target
    };
    if relative.as_os_str().is_empty() || base == Path::new("/") || !base.is_dir() {
        return false;
    }
    let mut current = base.to_owned();
    for component in relative.iter() {
        let lower = component.to_string_lossy().to_ascii_lowercase();
        if lower.starts_with('.')
            || matches!(
                lower.as_str(),
                "agents.md"
                    | "claude.md"
                    | "settings.json"
                    | "settings.local.json"
                    | "hooks.json"
                    | "config.toml"
                    | "launchagents"
                    | "launchdaemons"
                    | "authorized_keys"
                    | "sudoers"
                    | "credentials"
            )
        {
            return false;
        }
        current.push(component);
        match current.symlink_metadata() {
            Ok(m) if m.is_dir() || (m.is_file() && m.nlink() == 1) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            _ => return false,
        }
    }
    true
}

fn project_patch(cwd: &str, patch: &str) -> bool {
    let mut count = 0;
    let mut lines = patch.lines();
    if lines.next() != Some("*** Begin Patch") || lines.next_back() != Some("*** End Patch") {
        return false;
    }
    for line in lines {
        if line.trim_start().starts_with("***") {
            let Some(path) = [
                "*** Update File: ",
                "*** Delete File: ",
                "*** Add File: ",
                "*** Move to: ",
            ]
            .iter()
            .find_map(|prefix| line.strip_prefix(prefix)) else {
                return false;
            };
            if !project_file(cwd, path) {
                return false;
            }
            count += 1;
        }
    }
    count > 0
}
