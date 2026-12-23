//! An app-server can hold writer locks for multiple conversations. Require
//! the requested tool use to be pending in this thread's own rollout too.
use super::*;
use std::io::{Seek, SeekFrom};
use std::path::Path;

const TAIL: u64 = 256 * 1024;
const MAX_AGE: i64 = 120;

// Code mode records the enclosing exec item, while MCP gets a fresh exec-
// UUID for the nested call. Identify that item by the client's itemId.
// Parse just the literal argument. Do not execute or interpolate JavaScript.
fn literal_action(input: &str) -> Option<Action> {
    use regex::{Captures, Regex};
    use std::sync::LazyLock;
    static CALL: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
        r"^\s*(?:(?:const|let|var)\s+\w+\s*=\s*)?(?:text\s*\(\s*\(?\s*)?await\s+tools\.mcp__agent_crew__mission\s*\(\s*"
    ).unwrap()
    });
    static TOKEN: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#""(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|([a-z_]+)\s*:"#).unwrap()
    });
    if input.len() > 16384 || input.matches("tools.").count() != 1 {
        return None;
    }
    let args = &input[CALL.find(input)?.end()..];
    let json = TOKEN.replace_all(args, |c: &Captures| {
        if let Some(key) = c.get(1) {
            format!("\"{}\":", key.as_str())
        } else if c[0].starts_with('\'') {
            let body = &c[0][1..c[0].len() - 1];
            format!("\"{}\"", body.replace("\\'", "'").replace('"', "\\\""))
        } else {
            c[0].to_owned()
        }
    });
    let mut values = serde_json::Deserializer::from_str(&json).into_iter::<Action>();
    let action = values.next()?.ok()?;
    json[values.byte_offset()..]
        .trim_start()
        .starts_with(')')
        .then_some(action)
}

fn matches_item(item: &Value, call: &str, item_id: Option<&str>, action: &Action) -> bool {
    let Some(id) = item["call_id"].as_str().filter(|s| !s.is_empty()) else {
        return false;
    };
    let matches_action =
        |args: &str| serde_json::from_str::<Action>(args).as_ref().ok() == Some(action);
    match item["type"].as_str() {
        Some("function_call") => {
            id == call
                && ((item["name"] == "mission" && item["namespace"] == "mcp__agent_crew")
                    || item["name"] == "mcp__agent_crew__mission")
                && item["arguments"].as_str().is_some_and(matches_action)
        }
        Some("custom_tool_call") if item["name"] == "exec" => {
            let Some(key) = item_id.filter(|s| !s.is_empty()) else {
                return false;
            };
            item["id"] == key
                && call.starts_with("exec-")
                && item["input"].as_str().and_then(literal_action).as_ref() == Some(action)
        }
        _ => false,
    }
}

fn pending(tail: &[u8], call: &str, item_id: Option<&str>, action: &Action, now: i64) -> bool {
    let mut completed = std::collections::HashSet::new();
    for line in tail.rsplit(|b| *b == b'\n') {
        let Ok(record) = serde_json::from_slice::<Value>(line) else {
            continue;
        };
        let p = &record["payload"];
        if record["type"] == "event_msg"
            && matches!(
                p["type"].as_str(),
                Some("task_started" | "task_complete" | "turn_aborted")
            )
        {
            return false;
        }
        if record["type"] != "response_item" {
            continue;
        }
        if matches!(
            p["type"].as_str(),
            Some("function_call_output" | "custom_tool_call_output")
        ) {
            if let Some(id) = p["call_id"].as_str() {
                completed.insert(id.to_owned());
            }
        }
        if matches_item(p, call, item_id, action) {
            let stamp = record["timestamp"]
                .as_str()
                .and_then(|v| chrono::DateTime::parse_from_rfc3339(v).ok());
            return !completed.contains(p["call_id"].as_str().unwrap_or_default())
                && stamp.is_some_and(|t| (-5..=MAX_AGE).contains(&(now - t.timestamp())));
        }
    }
    false
}

fn read_tail(path: &Path) -> Option<Vec<u8>> {
    if !crate::session_files::owned_file(path) {
        return None;
    }
    let mut file = std::fs::File::open(path).ok()?;
    let start = file.metadata().ok()?.len().saturating_sub(TAIL);
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut buf = Vec::new();
    file.take(TAIL).read_to_end(&mut buf).ok()?;
    if start > 0 {
        let split = buf.iter().position(|b| *b == b'\n')?;
        buf.drain(..=split);
    }
    Some(buf)
}

pub(super) fn verified(path: &Path, request: &mcp::Request) -> bool {
    let Some(call) = request.call.strip_prefix("codex:") else {
        return false;
    };
    // The provider flushes asynchronously. Bound both the wait and read size.
    for attempt in 0..10 {
        if attempt > 0 {
            std::thread::sleep(Duration::from_millis(85));
        }
        if let Some(buf) = read_tail(path) {
            if pending(
                &buf,
                call,
                request.item_id.as_deref(),
                &request.action,
                chrono::Utc::now().timestamp(),
            ) {
                return true;
            }
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    fn row(item: Value) -> String {
        json!({"type":"response_item","timestamp":"2026-01-01T00:00:00Z","payload":item})
            .to_string()
    }

    #[test]
    fn require_a_current_unfinished_matching_call_for_the_target_thread() {
        let now = 1767225600;
        let ask = Action {
            action: "ask".into(),
            text: "Hello".into(),
            ..Action::default()
        };
        let body = json!({"action":"ask","text":"Hello"}).to_string();
        let item = json!({"type":"function_call","call_id":"active","namespace":"mcp__agent_crew","name":"mission","arguments":body});
        let valid = row(item.clone());
        assert!(pending(valid.as_bytes(), "active", None, &ask, now));
        assert!(!pending(valid.as_bytes(), "other", None, &ask, now));
        assert!(!pending(valid.as_bytes(), "active", None, &ask, now + 121));
        assert!(!pending(
            valid.as_bytes(),
            "active",
            None,
            &Action {
                action: "check".into(),
                ..Default::default()
            },
            now
        ));
        let done = row(json!({"type":"function_call_output","call_id":"active"}));
        assert!(!pending(
            format!("{valid}\n{done}").as_bytes(),
            "active",
            None,
            &ask,
            now
        ));
        let mut other = item;
        other["namespace"] = json!("different");
        assert!(!pending(row(other).as_bytes(), "active", None, &ask, now));
        let end = json!({"type":"event_msg","payload":{"type":"turn_aborted"}});
        assert!(!pending(
            format!("{valid}\n{end}").as_bytes(),
            "active",
            None,
            &ask,
            now
        ));
    }

    #[test]
    fn nested_calls_bind_to_the_correct_unfinished_item_and_literal_arguments() {
        let now = 1767225600;
        let ask = Action {
            action: "ask".into(),
            text: "Hello".into(),
            ..Default::default()
        };
        let item = json!({"type":"custom_tool_call","name":"exec","id":"enclosing","call_id":"outer",
            "input":r#"const result = await tools.mcp__agent_crew__mission({action: "ask", text: 'Hello'}); text(result.content)"#});
        let valid = row(item.clone());
        let check = |input: &str, id| pending(input.as_bytes(), "exec-123", id, &ask, now);
        assert!(check(&valid, Some("enclosing")));
        assert!(!check(&valid, None));
        assert!(!check(&valid, Some("unrelated")));
        let done = row(json!({"type":"custom_tool_call_output","call_id":"outer"}));
        assert!(!check(&format!("{valid}\n{done}"), Some("enclosing")));
        assert_eq!(
            literal_action(
                r#"text((await tools.mcp__agent_crew__mission({"action":"ask","text":"Hello"})).content)"#
            ).as_ref(),
            Some(&ask)
        );
        assert!(literal_action(r#"await tools.mcp__agent_crew__mission(args)"#).is_none());
        assert!(
            literal_action(r#"text("await tools.mcp__agent_crew__mission({action:'ask'})")"#)
                .is_none()
        );
        let wrong = valid.replace("Hello", "Different");
        assert!(!check(&wrong, Some("enclosing")));
    }
}
