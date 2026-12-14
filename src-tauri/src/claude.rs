//! Reads Claude Code session logs: ~/.claude/projects/<project>/<session>.jsonl
//! plus subagents in <session>/subagents/agent-*.jsonl (+ .meta.json).

use crate::model::{clip, parse_ts, project_of, summarize_input, Agent, ParseState};
use crate::procs::LiveSession;
use crate::status::Request;
use crate::tail;
use serde_json::Value;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

pub fn scan(
    store: &mut HashMap<PathBuf, ParseState>,
    since_ms: i64,
    now: i64,
    running: &HashMap<String, LiveSession>,
) -> Vec<Agent> {
    let Some(home) = dirs::home_dir() else { return vec![] };
    let root = home.join(".claude/projects");
    let projects = std::fs::read_dir(&root).into_iter().flatten();

    let mut out = Vec::new();
    for p in projects.flatten() {
        let Ok(files) = std::fs::read_dir(p.path()) else { continue };
        for f in files.flatten() {
            let path = f.path();
            if path.extension().and_then(|e| e.to_str()) != Some("jsonl") {
                continue;
            }
            let Some(mtime) = tail::mtime_ms(&path) else { continue };
            let session_dir = path.with_extension("");
            let children = subagents(store, &session_dir, since_ms, now);
            if mtime < since_ms && children.is_empty() {
                continue;
            }
            let id = path.file_stem().and_then(|s| s.to_str()).unwrap_or("").to_string();
            let st = refresh(store, &path, mtime, |st, v| apply(st, v));
            let mut agent = st.agent.clone();
            agent.issue_ids = st.issue_ids();
            agent.id = id.clone();
            agent.source = "claude".into();
            agent.kind = "session".into();

            if agent.title.is_empty() {
                agent.title = read_custom_title(&session_dir)
                    .or_else(|| st.first_prompt.clone())
                    .or_else(|| agent.last_prompt.as_deref().map(|p| clip(p, 60)))
                    .unwrap_or_else(|| crate::privacy::redact(&id).chars().take(8).collect());
            }
            st.activity.report(&mut agent, now, mtime, false);
            attach_children(&mut agent, children, mtime < since_ms);
            let live = running.get(&id);
            if mtime >= since_ms || live.and_then(|s| s.working_since).is_some_and(|t| t >= since_ms) {
                apply_live_status(&mut agent, live, now);
            }
            if let Some(cwd) = &agent.cwd {
                agent.project = project_of(cwd);
            }
            out.push(agent);
        }
    }
    // A new turn can start before its first log write. Do not pull a
    // previous turn's files or issue references into the selected window.
    for (id, live) in running {
        let Some(ts) = live.working_since.filter(|ts| (since_ms..=now).contains(ts)) else { continue };
        if out.iter().any(|a| a.id == *id) {
            continue;
        }
        let mut agent = Agent {
            id: id.clone(),
            source: "claude".into(),
            kind: "session".into(),
            title: "Claude Code".into(),
            started_at: ts,
            ..Agent::default()
        };
        apply_live_status(&mut agent, Some(live), now);
        out.push(agent);
    }
    out
}

fn apply_live_status(agent: &mut Agent, live: Option<&LiveSession>, now: i64) {
    agent.running = live.is_some();
    let Some(ts) = live.and_then(|s| s.working_since) else { return };
    // A busy process can be silent during a long tool run. Never override an
    // outstanding question or a later completion, cancellation or error.
    if ts <= 0 || ts > now || agent.status == "waiting" {
        return;
    }
    if ts > agent.updated_at || agent.status == "idle" {
        agent.status = "active".into();
        agent.status_reason = "Claude Code reports active work";
        agent.error = None;
        if ts > agent.updated_at {
            agent.last_activity = None;
            agent.updated_at = ts;
        }
    }
}

// An older lead can still have a live child. Retain its identity and cwd
// for the tree, but do not bring its old edits or branch into this window.
fn attach_children(agent: &mut Agent, children: Vec<Agent>, context_only: bool) {
    agent.children = children;
    if context_only {
        agent.files.clear();
        agent.branch = None;
        agent.status = "done".into();
        agent.status_reason = "Outside the selected window";
        agent.error = None;
    }
}

fn subagents(store: &mut HashMap<PathBuf, ParseState>, session_dir: &Path, since_ms: i64, now: i64) -> Vec<Agent> {
    let dir = session_dir.join("subagents");
    // Do not follow a link back to a parent while walking nested logs.
    if !dir.is_dir() || dir.is_symlink() || session_dir.is_symlink() {
        return vec![];
    }
    let Ok(files) = std::fs::read_dir(&dir) else { return vec![] };
    let mut out = Vec::new();
    for f in files.flatten() {
        let path = f.path();
        if path.extension().and_then(|e| e.to_str()) != Some("jsonl") {
            continue;
        }
        let Some(mtime) = tail::mtime_ms(&path) else { continue };
        let children = subagents(store, &path.with_extension(""), since_ms, now);
        if mtime < since_ms && children.is_empty() {
            continue;
        }
        let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("").to_string();
        let st = refresh(store, &path, mtime, |st, v| apply(st, v));
        let mut a = st.agent.clone();
        a.issue_ids = st.issue_ids();
        a.id = stem.clone();
        a.source = "claude".into();
        a.kind = "subagent".into();

        let meta: Option<Value> = std::fs::read_to_string(dir.join(format!("{stem}.meta.json")))
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok());
        let finished = meta.as_ref().and_then(|m| m.get("finished")).and_then(|v| v.as_bool()).unwrap_or(false);
        if let Some(m) = &meta {
            if let Some(t) = m.get("agentType").and_then(|v| v.as_str()) {
                a.kind = t.to_string();
            }
            if let Some(d) = m.get("description").and_then(|v| v.as_str()) {
                a.title = d.to_string();
            }
            if a.model.is_none() {
                a.model = m.get("model").and_then(|v| v.as_str()).map(String::from);
            }
        }
        if a.title.is_empty() {
            a.title = a.last_prompt.as_deref().map(|p| clip(p, 60)).unwrap_or_else(|| stem.clone());
        }
        st.activity.report(&mut a, now, mtime, finished);
        attach_children(&mut a, children, mtime < since_ms);
        out.push(a);
    }
    out.sort_by_key(|a| a.started_at);
    out
}

/// Parses whatever is new in `path` into its cached state.
pub fn refresh<'a>(
    store: &'a mut HashMap<PathBuf, ParseState>,
    path: &Path,
    mtime: i64,
    apply: impl Fn(&mut ParseState, &Value),
) -> &'a ParseState {
    let st = store.entry(path.to_path_buf()).or_default();
    if st.mtime_ms != mtime {
        if let Ok((lines, off)) = tail::read_new(path, st.offset) {
            if off < st.offset {
                *st = ParseState::default();
            }
            for v in &lines {
                apply(st, v);
            }
            st.offset = off;
        }
        st.mtime_ms = mtime;
    }
    st
}

fn read_custom_title(session_dir: &Path) -> Option<String> {
    let s = std::fs::read_to_string(session_dir.join("custom-title.json")).ok()?;
    let v: Value = serde_json::from_str(&s).ok()?;
    v.get("customTitle")?.as_str().map(String::from)
}

fn apply(st: &mut ParseState, v: &Value) {
    let a = &mut st.agent;
    let timestamp = parse_ts(v.get("timestamp"));
    if let Some(ts) = timestamp {
        a.updated_at = a.updated_at.max(ts);
        if a.started_at == 0 {
            a.started_at = ts;
        }
    }
    if let Some(c) = v.get("cwd").and_then(|x| x.as_str()) {
        a.cwd = Some(c.to_string());
    }
    if let Some(b) = v.get("gitBranch").and_then(|x| x.as_str()) {
        if !b.is_empty() && b != "HEAD" {
            a.branch = Some(b.to_string());
        }
    }
    let ts = timestamp.unwrap_or(0);
    let ty = v.get("type").and_then(|x| x.as_str()).unwrap_or("");
    match ty {
        "custom-title" => {
            if let Some(t) = v.get("customTitle").and_then(|x| x.as_str()) {
                a.title = t.to_string();
            }
        }
        "agent-name" => {
            if a.title.is_empty() {
                if let Some(t) = v.get("agentName").and_then(|x| x.as_str()) {
                    a.title = t.to_string();
                }
            }
        }
        "pr-link" => {
            a.pr_url = v.get("prUrl").and_then(|x| x.as_str()).map(String::from);
            a.pr_number = v.get("prNumber").and_then(|x| x.as_u64());
        }
        "last-prompt" => {
            if let Some(p) = v.get("lastPrompt").and_then(|x| x.as_str()) {
                a.last_prompt = Some(clip(p, 400));
            }
        }
        "cost-state" => {
            a.cost_usd = v.get("totalCostUSD").and_then(|x| x.as_f64());
        }
        "user" => {
            let content = &v["message"]["content"];
            for item in content.as_array().into_iter().flatten() {
                if item["type"] == "tool_result" {
                    st.activity.resolve(ts, item["tool_use_id"].as_str().unwrap_or(""));
                }
            }
            if v.get("isMeta").and_then(|x| x.as_bool()).unwrap_or(false) {
                return;
            }
            let text = if let Some(s) = content.as_str() {
                Some(s.to_string())
            } else {
                content.as_array().and_then(|arr| {
                    arr.iter()
                        .find(|i| i["type"] == "text")
                        .and_then(|i| i["text"].as_str())
                        .map(String::from)
                })
            };
            if let Some(t) = text {
                if t.starts_with("[Request interrupted by user") {
                    st.activity.cancel(ts);
                } else if !t.trim_start().starts_with('<') {
                    st.note_text(&t);
                    if st.first_prompt.is_none() && !t.trim().is_empty() && !t.starts_with("This session is being continued") {
                        st.first_prompt = Some(clip(&t, 120));
                    }
                    let a = &mut st.agent;
                    a.last_prompt = Some(clip(&t, 400));
                    a.last_input_at = a.last_input_at.max(ts);
                    st.activity.user_message(ts);
                }
            }
        }
        "api-request" => st.activity.progress(ts),
        "assistant" => {
            let msg = &v["message"];
            let is_err = v.get("isApiErrorMessage").and_then(|x| x.as_bool()).unwrap_or(false);
            if let Some(m) = msg["model"].as_str() {
                if m != "<synthetic>" {
                    a.model = Some(m.to_string());
                }
            }
            let mid = msg["id"].as_str().unwrap_or("").to_string();
            if !mid.is_empty() && mid != st.last_msg_id {
                st.last_msg_id = mid;
                let u = &msg["usage"];
                let g = |k: &str| u[k].as_u64().unwrap_or(0);
                a.tokens.input += g("input_tokens");
                a.tokens.output += g("output_tokens");
                a.tokens.cache_read += g("cache_read_input_tokens");
                a.tokens.cache_write += g("cache_creation_input_tokens");
                let ctx = g("input_tokens") + g("cache_read_input_tokens") + g("cache_creation_input_tokens");
                if ctx > 0 {
                    a.context_tokens = ctx;
                }
            }
            st.activity.progress(ts);
            if let Some(items) = msg["content"].as_array() {
                for it in items {
                    match it["type"].as_str() {
                        Some("tool_use") => {
                            let name = it["name"].as_str().unwrap_or("tool");
                            let id = it["id"].as_str().unwrap_or("");
                            match name {
                                "AskUserQuestion" => st.activity.request(ts, id, Request::Input),
                                "ExitPlanMode" => st.activity.request(ts, id, Request::Permission),
                                _ => {}
                            }
                            let s = summarize_input(&it["input"]);
                            st.agent.last_activity = Some(if s.is_empty() { name.to_string() } else { format!("{name} · {s}") });
                            if name.to_lowercase().contains("linear") {
                                st.note_linear_call(&it["input"]);
                            }
                            if matches!(name, "Edit" | "Write" | "MultiEdit" | "NotebookEdit") {
                                if let Some(fp) = it["input"]["file_path"].as_str().or(it["input"]["notebook_path"].as_str()) {
                                    st.add_file(fp);
                                }
                            }
                            st.push_event(name, s, ts);
                        }
                        Some("text") => {
                            if let Some(t) = it["text"].as_str() {
                                st.note_text(t);
                                if !t.trim().is_empty() {
                                    st.agent.last_activity = Some(clip(t, 220));
                                }
                            }
                        }
                        _ => {}
                    }
                }
            }
            if is_err {
                let t = msg["content"][0]["text"].as_str().unwrap_or("API error");
                st.activity.fail(ts, clip(t, 200));
            } else if matches!(msg["stop_reason"].as_str(), Some("end_turn" | "stop_sequence")) {
                st.activity.complete(ts);
            }
        }
        "system" if v["subtype"] == "turn_duration" => st.activity.turn_duration(ts),
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn report(st: &ParseState, finished: bool) -> Agent {
        let mut a = st.agent.clone();
        a.running = true;
        st.activity.report(&mut a, 1_000_000, 999_999, finished);
        a
    }

    #[test]
    fn task_name_is_stable_after_a_short_reply_and_tool_outputs_are_not_user_input() {
        let mut st = ParseState::default();
        apply(&mut st, &json!({"type":"user","timestamp":"2026-12-14T12:00:00Z","message":{"content":"Review navigation"}}));
        apply(&mut st, &json!({"type":"user","timestamp":"2026-12-14T12:05:00Z","message":{"content":"Yes"}}));
        let last_input = st.agent.last_input_at;
        apply(&mut st, &json!({"type":"user","timestamp":"2026-12-14T12:06:00Z","message":{"content":[{"type":"tool_result","content":"ok"}]}}));
        assert_eq!(st.first_prompt.as_deref(), Some("Review navigation"));
        assert_eq!(st.agent.last_prompt.as_deref(), Some("Yes"));
        assert!(last_input > 0);
        assert_eq!(st.agent.last_input_at, last_input);
    }

    #[test]
    fn live_process_and_new_title_do_not_reopen_a_completed_turn() {
        let mut st = ParseState::default();
        apply(&mut st, &json!({"type":"assistant","message":{"stop_reason":"end_turn"}}));
        apply(&mut st, &json!({"type":"custom-title","customTitle":"Fresh title"}));
        assert_eq!(report(&st, false).status, "done");
    }

    #[test]
    fn live_work_resumes_before_a_response_and_survives_a_quiet_tool_run() {
        let busy = LiveSession { pid: None, working_since: Some(100) };
        let mut a = Agent { updated_at: 90, status: "done".into(), ..Agent::default() };
        apply_live_status(&mut a, Some(&busy), 110);
        assert_eq!((a.status.as_str(), a.updated_at, a.running), ("active", 100, true));
        a.status = "idle".into();
        a.updated_at = 200;
        apply_live_status(&mut a, Some(&busy), 200_000);
        assert_eq!(a.status, "active");
        let mut st = ParseState::default();
        apply(&mut st, &json!({"type":"assistant","message":{"stop_reason":"end_turn"}}));
        apply(&mut st, &json!({"type":"api-request"}));
        assert_eq!(report(&st, false).status, "active");
    }

    #[test]
    fn presence_alone_and_stale_busy_signals_preserve_terminal_or_pending_status() {
        for status in ["done", "waiting", "failed"] {
            let mut a = Agent { updated_at: 200, status: status.into(), ..Agent::default() };
            for ts in [None, Some(100), Some(200), Some(400)] {
                apply_live_status(&mut a, Some(&LiveSession { pid: None, working_since: ts }), 300);
                assert_eq!(a.status, status);
                assert!(a.running);
            }
            apply_live_status(&mut a, None, 300);
            assert!(!a.running);
        }
    }

    #[test]
    fn track_parallel_questions_and_plan_approval_for_leads_and_children() {
        let mut st = ParseState::default();
        apply(&mut st, &json!({"type":"assistant","message":{
            "stop_reason":"tool_use","content":[
                {"type":"tool_use","name":"AskUserQuestion","id":"a"},
                {"type":"tool_use","name":"ExitPlanMode","id":"b"}
            ]
        }}));
        assert_eq!(report(&st, false).status, "waiting");
        assert_eq!(report(&st, true).status, "done");
        for (id, expected) in [("other", "waiting"), ("a", "waiting"), ("b", "active")] {
            apply(&mut st, &json!({"type":"user","message":{"content":[
                {"type":"tool_result","tool_use_id":id}
            ]}}));
            assert_eq!(report(&st, false).status, expected);
        }
    }

    #[test]
    fn api_failure_stays_visible_until_retry_or_interruption() {
        let mut st = ParseState::default();
        apply(&mut st, &json!({"type":"assistant","isApiErrorMessage":true,
            "message":{"stop_reason":"end_turn","content":[{"type":"text","text":"test error"}]}}));
        apply(&mut st, &json!({"type":"system","subtype":"turn_duration"}));
        assert_eq!(report(&st, false).status, "failed");
        apply(&mut st, &json!({"type":"user","message":{"content":"Try again"}}));
        let retry = report(&st, false);
        assert_eq!(retry.status, "active");
        assert!(retry.error.is_none());
        apply(&mut st, &json!({"type":"user","message":{"content":"[Request interrupted by user]"}}));
        assert_eq!(report(&st, false).status_reason, "Turn cancelled");
    }
}
