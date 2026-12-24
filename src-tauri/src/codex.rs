//! Reads Codex session logs: ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl

use crate::claude::refresh;
use crate::model::{clip, parse_ts, project_of, summarize_input, Agent, ParseState};
use crate::status::Request;
use crate::tail;
use serde_json::Value;
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};

pub fn scan(store: &mut HashMap<PathBuf, ParseState>, since_ms: i64, now: i64) -> Vec<Agent> {
    let Some(home) = dirs::home_dir() else {
        return vec![];
    };
    scan_home(&home, store, since_ms, now)
}

fn scan_home(
    home: &Path,
    store: &mut HashMap<PathBuf, ParseState>,
    since_ms: i64,
    now: i64,
) -> Vec<Agent> {
    let mut out = Vec::new();
    let names = crate::session_files::codex_names(home);
    // Codex keeps a resumed chat in the folder where it started. Filter by
    // the last write, even if that folder is outside the selected window.
    crate::session_files::visit(home, "codex", |path, file_id| {
        let Some(mtime) = tail::mtime_ms(path) else {
            return;
        };
        if mtime < since_ms {
            return;
        }
        // Large rollouts are tailed on first read. Keep the identity and
        // parentage from the first line even when it falls outside that tail.
        if !store.contains_key(path)
            && path
                .metadata()
                .is_ok_and(|m| m.len() > tail::MAX_INITIAL_BYTES)
        {
            if let Some(header) = session_header(path) {
                apply(store.entry(path.to_owned()).or_default(), &header);
            }
        }
        let st = refresh(store, path, mtime, apply);
        // Never attribute a mismatched or copied header to another chat.
        if !st.agent.id.is_empty() && st.agent.id != file_id {
            return;
        }
        let mut a = st.agent.clone();
        a.issue_ids = st.issue_ids();
        a.source = "codex".into();
        if a.kind.is_empty() {
            a.kind = "session".into();
        }
        if a.id.is_empty() {
            a.id = path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_string();
        }
        if let Some(name) = names.get(&a.id) {
            a.title = name.clone();
        } else if a.title.is_empty() {
            a.title = a
                .last_prompt
                .as_deref()
                .map(|p| clip(p, 60))
                .unwrap_or_else(|| "Codex session".into());
        }
        if let Some(cwd) = &a.cwd {
            a.project = project_of(cwd);
            if a.branch.is_none() {
                a.branch = git_branch(cwd);
            }
        }
        st.activity.report(&mut a, now, mtime, false);
        out.push(a);
    });
    out
}

fn session_header(path: &std::path::Path) -> Option<Value> {
    let file = std::fs::File::open(path).ok()?;
    let mut line = String::new();
    BufReader::new(file.take(256 * 1024)).read_line(&mut line).ok()?;
    let v: Value = serde_json::from_str(&line).ok()?;
    (v["type"] == "session_meta").then_some(v)
}

fn git_branch(cwd: &str) -> Option<String> {
    // Read .git/HEAD directly (works for worktrees via the gitdir file too).
    let git = std::path::Path::new(cwd).join(".git");
    let head_path = if git.is_file() {
        let s = std::fs::read_to_string(&git).ok()?;
        PathBuf::from(s.trim().strip_prefix("gitdir: ")?).join("HEAD")
    } else {
        git.join("HEAD")
    };
    let head = std::fs::read_to_string(head_path).ok()?;
    head.trim().strip_prefix("ref: refs/heads/").map(String::from)
}

fn apply(st: &mut ParseState, v: &Value) {
    // A fork can replay its parent's session_meta after its own header.
    // Only the first identified session owns this log. Replacing its ID
    // would make the room see several matches for the parent and hide it.
    if v["type"] == "session_meta" && !st.agent.id.is_empty() {
        return;
    }
    let ts = parse_ts(v.get("timestamp"));
    if let Some(ts) = ts {
        st.agent.updated_at = st.agent.updated_at.max(ts);
        if st.agent.started_at == 0 {
            st.agent.started_at = ts;
        }
    }
    // Some rollouts only persist user_message, without an item_completed
    // record. Keep the most recent prompt available for Linear matching.
    if v["type"] == "event_msg" && v["payload"]["type"] == "user_message" {
        if let Some(text) = v["payload"]["message"].as_str() {
            if ts.is_none_or(|t| t >= st.agent.updated_at) {
                st.agent.last_prompt = Some(clip(text, 400));
                if !text.trim_start().starts_with('<') {
                    st.agent.last_input_at = st.agent.last_input_at.max(ts.unwrap_or(0));
                }
                st.note_text(text);
            }
        }
    }
    let ts = ts.unwrap_or(0);
    let ty = v["type"].as_str().unwrap_or("");
    let p = &v["payload"];
    let pty = p["type"].as_str().unwrap_or("");
    let turn = p["turn_id"].as_str();
    let call = p["call_id"].as_str().or_else(|| p["request_id"].as_str()).unwrap_or("");
    let starts = matches!(pty, "task_started" | "turn_started");
    if ty == "event_msg" && !starts && !st.activity.matches_turn(turn) {
        return;
    }
    match (ty, pty) {
        ("session_meta", _) => {
            if !p["source"]["subagent"].is_null() {
                st.agent.kind = "subagent".into();
            }
            if let Some(id) = p["id"].as_str() {
                st.agent.id = id.to_string();
            }
            if let Some(c) = p["cwd"].as_str() {
                st.agent.cwd = Some(c.to_string());
            }
            if let Some(b) = p["git"]["branch"].as_str() {
                st.agent.branch = Some(b.to_string());
            }
        }
        ("turn_context", _) => {
            if let Some(c) = p["cwd"].as_str() {
                st.agent.cwd = Some(c.to_string());
            }
            if let Some(m) = p["model"].as_str() {
                st.agent.model = Some(m.to_string());
            }
        }
        ("event_msg", "thread_settings_applied") => {
            if let Some(m) = p["thread_settings"]["model"].as_str() {
                st.agent.model = Some(m.to_string());
            }
        }
        ("event_msg", "token_count") => {
            let t = &p["info"]["total_token_usage"];
            let g = |k: &str| t[k].as_u64().unwrap_or(0);
            if !t.is_null() {
                let cached = g("cached_input_tokens");
                st.agent.tokens.input = g("input_tokens").saturating_sub(cached);
                st.agent.tokens.cache_read = cached;
                st.agent.tokens.output = g("output_tokens");
            }
            if let Some(c) = p["info"]["last_token_usage"]["input_tokens"].as_u64() {
                st.agent.context_tokens = c;
            }
        }
        ("event_msg", "task_started" | "turn_started") => st.activity.start(ts, turn),
        ("event_msg", "task_complete" | "turn_complete") => {
            st.activity.complete(ts);
            if let Some(m) = p["last_agent_message"].as_str() {
                st.agent.last_activity = Some(clip(m, 220));
            }
        }
        ("event_msg", "turn_aborted" | "task_cancelled") => st.activity.cancel(ts),
        ("event_msg", "error") => {
            st.activity.fail(ts, clip(p["message"].as_str().unwrap_or("error"), 200));
        }
        ("event_msg", "user_message") => st.activity.user_message(ts),
        ("event_msg", "agent_message" | "agent_reasoning") => st.activity.progress(ts),
        // Some recorders include explicit requests. Standard rollouts often only
        // keep the corresponding tool call and output. Never infer one from prose.
        ("event_msg", "request_user_input") => st.activity.request(ts, call, Request::Input),
        ("event_msg", "exec_approval_request" | "apply_patch_approval_request" | "request_permissions") => {
            st.activity.request(ts, call, Request::Permission);
        }
        ("event_msg", "exec_command_begin" | "patch_apply_begin" | "request_resolved" | "request_cancelled")
        | ("response_item", "function_call_output" | "custom_tool_call_output") => st.activity.resolve(ts, call),
        ("event_msg", "item_completed") => {
            let item = &p["item"];
            if item["type"] == "UserMessage" {
                st.activity.user_message(ts);
                if let Some(arr) = item["content"].as_array() {
                    if let Some(t) = arr.iter().find_map(|c| c["text"].as_str()) {
                        if st.agent.title.is_empty() {
                            st.agent.title = clip(t, 60);
                        }
                        st.note_text(t);
                        st.agent.last_prompt = Some(clip(t, 400));
                        if !t.trim_start().starts_with('<') {
                            st.agent.last_input_at = st.agent.last_input_at.max(ts);
                        }
                    }
                }
            }
        }
        ("response_item", "custom_tool_call") | ("response_item", "function_call") => {
            let name = p["name"].as_str().unwrap_or("tool").to_string();
            match name.as_str() {
                "request_user_input" => st.activity.request(ts, call, Request::Input),
                "request_permissions" => st.activity.request(ts, call, Request::Permission),
                _ => st.activity.progress(ts),
            }
            let s = summarize_input(if p["input"].is_null() { &p["arguments"] } else { &p["input"] });
            st.agent.last_activity = Some(if s.is_empty() { name.clone() } else { format!("{name} · {s}") });
            if name.to_lowercase().contains("linear") || raw_has_linear(p) {
                st.note_linear_call(if p["input"].is_null() { &p["arguments"] } else { &p["input"] });
            }
            // apply_patch carries "*** Update File: path" headers.
            let raw = p["input"].as_str().or(p["arguments"].as_str()).unwrap_or("");
            for line in raw.lines() {
                for pre in ["*** Update File: ", "*** Add File: ", "*** Delete File: "] {
                    if let Some(f) = line.trim().strip_prefix(pre) {
                        st.add_file(f.trim_end_matches(['"', '\\', ',']));
                    }
                }
            }
            // Codex runs most tools inside one "exec" step. Name the real ones.
            let inner = if name == "exec" {
                inner_tools(p)
            } else {
                vec![]
            };
            if inner.is_empty() {
                st.push_event(&name, s, ts);
            } else {
                for tool in inner.iter().take(4) {
                    st.push_event(tool, s.clone(), ts);
                }
            }
        }
        ("response_item", "message") => {
            if p["role"] == "assistant" {
                st.activity.progress(ts);
                if let Some(arr) = p["content"].as_array() {
                    if let Some(t) = arr.iter().find_map(|c| c["text"].as_str()) {
                        st.note_text(t);
                        st.agent.last_activity = Some(clip(t, 220));
                    }
                }
            }
        }
        _ => {}
    }
}

#[test]
fn editing_linear_code_is_not_a_linear_tool_call() {
    use serde_json::json;
    assert!(raw_has_linear(&json!({"input": "await tools.mcp__codex_apps__linear_get_issue({id:'ENG-1'})"})));
    assert!(raw_has_linear(&json!({"arguments": "tools.mcp__linear__get_issue({id:'ENG-1'})"})));
    assert!(!raw_has_linear(&json!({"input": "rg ENG-1 tests/linear.test.mjs"})));
    assert!(!raw_has_linear(&json!({"input": r#"run("tools.mcp__linear__get_issue({id:'ENG-1'})")"#})));
    assert!(!raw_has_linear(&json!({"input": "run(`await tools.mcp__codex_apps__linear_get_issue({id:'ENG-1'})`)" })));
    assert!(!raw_has_linear(&json!({"input": "// await tools.mcp__linear__get_issue({id:'ENG-1'})"})));
    assert!(raw_has_linear(&json!({"input": "const id = 'ENG-1'; await tools.mcp__linear__get_issue({id})"})));
}

/// Codex can call tools through JavaScript. Skip quoted examples, shell scripts
/// and comments before looking for a call, so they don't override real issue IDs.
fn inner_tools(p: &Value) -> Vec<String> {
    static TOKENS: once_cell::sync::Lazy<regex::Regex> = once_cell::sync::Lazy::new(|| {
        regex::Regex::new(
            r#"(?xs)
            "(?:\\.|[^"\\])*" | '(?:\\.|[^'\\])*' | `(?:\\.|[^`\\])*`
            | //[^\n]* | /\*.*?\*/
            | \btools\.(?P<call>\w+(?:\.\w+)?)\s*\(
        "#,
        )
        .unwrap()
    });
    let Some(raw) = p["input"].as_str().or(p["arguments"].as_str()) else {
        return vec![];
    };
    if !raw.contains("tools.") {
        return vec![];
    }
    let args = serde_json::from_str::<Value>(raw).ok();
    let code = args
        .as_ref()
        .and_then(|v| v["code"].as_str())
        .unwrap_or(raw);
    let mut names: Vec<String> = vec![];
    for token in TOKENS.captures_iter(code) {
        if let Some(name) = token.name("call").map(|c| c.as_str()) {
            if !names.iter().any(|n| n == name) {
                names.push(name.into());
            }
        }
    }
    names
}

fn raw_has_linear(p: &Value) -> bool {
    inner_tools(p).iter().any(|name| {
        let name = name.strip_prefix("mcp__").unwrap_or(name);
        let name = name.strip_prefix("codex_apps__").unwrap_or(name);
        name.starts_with("linear_") || name.starts_with("linear.")
    })
}

#[test]
fn steps_run_through_exec_show_the_tools_inside_without_their_input() {
    use serde_json::json;
    let names = |input: &str| {
        let mut st = ParseState::default();
        apply(
            &mut st,
            &json!({"timestamp":"2026-12-24T10:00:00Z","type":"response_item","payload":{
            "type":"custom_tool_call","name":"exec","call_id":"c","input":input}}),
        );
        st.agent
            .events
            .iter()
            .map(|e| e.name.clone())
            .collect::<Vec<_>>()
    };
    assert_eq!(
        names(r#"await tools.exec_command({cmd:"tools.fake()"})"#),
        ["exec_command"]
    );
    assert_eq!(names("await tools.apply_patch(`*** Begin Patch`); await tools.exec_command({}); tools.exec_command({})"),
        ["apply_patch", "exec_command"]);
    assert_eq!(
        names("tools.mcp__agent_crew__mission({action:'check'})"),
        ["mcp__agent_crew__mission"]
    );
    // Without a recognizable call, say no more than that a step ran.
    for unknown in ["await eval(load('rc'))(`ls`)", "// tools.apply_patch()", ""] {
        assert_eq!(names(unknown), ["exec"]);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn report(events: &[Value]) -> Agent {
        let mut st = ParseState::default();
        for event in events {
            apply(&mut st, event);
        }
        let mut a = st.agent;
        st.activity.report(&mut a, 1000, 999, false);
        a
    }

    fn event(kind: &str) -> Value {
        json!({"type":"event_msg","payload":{"type":kind}})
    }

    #[test]
    fn recent_writes_in_old_folders_count_but_mismatched_headers_do_not() {
        let home = std::env::temp_dir().join(format!("crew-scan-{:032x}", rand::random::<u128>()));
        let dir = home.join(".codex/sessions/2000/01/01");
        std::fs::create_dir_all(&dir).unwrap();
        let owner = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
        let helper = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
        let other = "cccccccc-cccc-cccc-cccc-cccccccccccc";
        let path = |id: &str| dir.join(format!("rollout-2000-01-01T00-00-00-{id}.jsonl"));
        let header = |id: &str| json!({"type":"session_meta","payload":{"id":id,"cwd":"/project"}});
        let main = format!("{}\n", header(owner));
        std::fs::write(path(owner), &main).unwrap();
        std::fs::write(path(helper), format!("{}\n{main}", header(helper))).unwrap();
        std::fs::write(path(other), &main).unwrap();
        let mut store = HashMap::new();
        let now = chrono::Utc::now().timestamp_millis();
        let mut ids: Vec<_> = scan_home(&home, &mut store, now - 60_000, now)
            .into_iter()
            .map(|a| a.id)
            .collect();
        ids.sort();
        assert_eq!(ids, [owner, helper]);
        assert!(scan_home(&home, &mut store, now + 1_000, now + 2_000).is_empty());
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn forked_logs_do_not_take_the_room_session_identity() {
        let parent = json!({"type":"session_meta","payload":{
            "id":"parent","cwd":"/project","git":{"branch":"main"}
        }});
        let fork = json!({"type":"session_meta","payload":{
            "id":"child","cwd":"/project","git":{"branch":"feature"},
            "source":{"subagent":{"thread_spawn":{"parent_thread_id":"parent"}}}
        }});
        let step = |name: &str| {
            json!({"type":"response_item","payload":{
                "type":"function_call","name":name,"arguments":"{}"
            }})
        };
        let owner = report(&[parent.clone(), step("apply_patch")]);
        let helper = report(&[fork, parent, step("exec_command")]);
        assert_eq!(helper.kind, "subagent");
        assert_eq!(helper.branch.as_deref(), Some("feature"));
        assert_eq!(helper.id, "child");
        let agents = [owner, helper];
        let matches: Vec<_> = agents
            .iter()
            .filter(|a| a.id == "parent" && a.cwd.as_deref() == Some("/project"))
            .collect();
        assert_eq!(matches.len(), 1);
        assert_eq!(matches[0].events.last().unwrap().name, "apply_patch");
    }

    #[test]
    fn incremental_replay_keeps_the_original_header_but_tracks_real_folder_changes() {
        let mut st = ParseState::default();
        apply(
            &mut st,
            &json!({"type":"session_meta","payload":{"id":"mine","cwd":"/a"}}),
        );
        apply(
            &mut st,
            &json!({"type":"session_meta","payload":{"id":"old","cwd":"/b"}}),
        );
        assert_eq!(st.agent.id, "mine");
        assert_eq!(st.agent.cwd.as_deref(), Some("/a"));
        apply(
            &mut st,
            &json!({"type":"turn_context","payload":{"cwd":"/c"}}),
        );
        assert_eq!(st.agent.cwd.as_deref(), Some("/c"));
    }

    #[test]
    fn incremental_refresh_waits_for_complete_lines_then_finishes_and_resumes() {
        use std::io::Write;

        let path = std::env::temp_dir().join(format!("agent-crew-{}.jsonl", rand::random::<u64>()));
        let mut log = std::fs::File::create_new(&path).unwrap();
        let mut store = HashMap::new();
        let mut poll = |mtime| {
            let state = refresh(&mut store, &path, mtime, apply);
            let mut agent = state.agent.clone();
            state.activity.report(&mut agent, mtime, mtime, false);
            agent.status
        };
        writeln!(log, "{}", event("request_user_input")).unwrap();
        assert_eq!(poll(1), "waiting");
        write!(log, "{}", event("task_complete")).unwrap();
        assert_eq!(poll(2), "waiting");
        writeln!(log).unwrap();
        assert_eq!(poll(3), "done");
        assert_eq!(poll(3), "done");
        writeln!(log, "{}", event("task_started")).unwrap();
        assert_eq!(poll(4), "active");
        drop(log);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn completion_is_immediate_even_after_a_question_or_metadata_update() {
        let mut done = event("task_complete");
        done["payload"]["last_agent_message"] = json!("All done. Tests passed.");
        let a = report(&[event("request_user_input"), done, event("token_count")]);
        assert_eq!(a.status, "done");
        assert_eq!(a.last_activity.as_deref(), Some("All done. Tests passed."));
        assert_eq!(report(&[event("turn_complete")]).status, "done");
    }

    #[test]
    fn ordinary_calls_are_activity_and_only_the_matching_output_resolves_input() {
        let call = |name: &str| json!({"type":"response_item","payload":{
            "type":"function_call","name":name,"call_id":"q","arguments":"{}"
        }});
        let output = |id: &str| json!({"type":"response_item","payload":{
            "type":"function_call_output","call_id":id
        }});
        assert_eq!(report(&[call("exec_command")]).status, "active");
        let ask = call("request_user_input");
        assert_eq!(report(&[ask.clone(), output("other")]).status, "waiting");
        assert_eq!(report(&[ask, output("q")]).status, "active");
        assert_eq!(report(&[call("request_permissions")]).status, "waiting");
    }

    #[test]
    fn a_new_turn_clears_the_previous_error_and_ignores_a_late_completion() {
        let mut start = event("turn_started");
        start["payload"]["turn_id"] = json!("next");
        let mut old = event("task_complete");
        old["payload"]["turn_id"] = json!("previous");
        let a = report(&[event("error"), start, event("user_message"), old]);
        assert_eq!(a.status, "active");
        assert!(a.error.is_none());
    }

    #[test]
    fn cancellation_withdraws_permission_without_fabricating_success() {
        let a = report(&[event("exec_approval_request"), event("turn_aborted")]);
        assert_eq!(a.status, "done");
        assert_eq!(a.status_reason, "Turn cancelled");
    }
}
