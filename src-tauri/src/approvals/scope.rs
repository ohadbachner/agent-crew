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
                op.kind = "patch";
            }
        }
        ("claude", "Edit" | "Write") => {
            let path = input.get("file_path")?.as_str()?;
            if !folder(path) {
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
