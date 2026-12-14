//! Reads Claude Code session logs: ~/.claude/projects/<project>/<session>.jsonl
//! plus subagents in <session>/subagents/agent-*.jsonl (+ .meta.json).

use crate::model::{clip, parse_ts, project_of, summarize_input, Agent, ParseState};
use crate::tail;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

pub const ACTIVE_MS: i64 = 90_000;

pub fn scan(
    store: &mut HashMap<PathBuf, ParseState>,
    since_ms: i64,
    now: i64,
    running: &HashSet<String>,
) -> Vec<Agent> {
    let Some(home) = dirs::home_dir() else { return vec![] };
    let root = home.join(".claude/projects");
    let Ok(projects) = std::fs::read_dir(&root) else { return vec![] };

    let mut out = Vec::new();
    for p in projects.flatten() {
        let Ok(files) = std::fs::read_dir(p.path()) else { continue };
        for f in files.flatten() {
            let path = f.path();
            if path.extension().and_then(|e| e.to_str()) != Some("jsonl") {
                continue;
            }
            let Some(mtime) = tail::mtime_ms(&path) else { continue };
            if mtime < since_ms {
                continue;
            }
            let id = path.file_stem().and_then(|s| s.to_str()).unwrap_or("").to_string();
            let st = refresh(store, &path, mtime, |st, v| apply(st, v));
            let mut agent = st.agent.clone();
            agent.issue_ids = st.issue_ids();
            agent.id = id.clone();
            agent.source = "claude".into();
            agent.kind = "session".into();
            agent.running = running.contains(&id);

            let session_dir = path.with_extension("");
            if agent.title.is_empty() {
                agent.title = read_custom_title(&session_dir)
                    .or_else(|| agent.last_prompt.as_deref().map(|p| clip(p, 60)))
                    .unwrap_or_else(|| crate::privacy::redact(&id).chars().take(8).collect());
            }
            agent.status = status(&agent, st.turn_ended, mtime, now);
            agent.children = subagents(store, &session_dir, since_ms, now);
            if let Some(cwd) = &agent.cwd {
                agent.project = project_of(cwd);
            }
            out.push(agent);
        }
    }
    out
}

fn status(a: &Agent, turn_ended: bool, mtime: i64, now: i64) -> String {
    let recent = now - mtime < ACTIVE_MS;
    if a.error.is_some() {
        "failed"
    } else if recent && !turn_ended {
        "active"
    } else if a.running {
        if turn_ended { "waiting" } else { "idle" }
    } else if recent {
        "waiting"
    } else {
        "done"
    }
    .into()
}

fn subagents(store: &mut HashMap<PathBuf, ParseState>, session_dir: &Path, since_ms: i64, now: i64) -> Vec<Agent> {
    let dir = session_dir.join("subagents");
    let Ok(files) = std::fs::read_dir(&dir) else { return vec![] };
    let mut out = Vec::new();
    for f in files.flatten() {
        let path = f.path();
        if path.extension().and_then(|e| e.to_str()) != Some("jsonl") {
            continue;
        }
        let Some(mtime) = tail::mtime_ms(&path) else { continue };
        if mtime < since_ms {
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
        a.status = if a.error.is_some() {
            "failed"
        } else if finished {
            "done"
        } else if now - mtime < ACTIVE_MS {
            "active"
        } else {
            "idle"
        }
        .into();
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
    if let Some(ts) = parse_ts(v.get("timestamp")) {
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
            if v.get("isMeta").and_then(|x| x.as_bool()).unwrap_or(false) {
                return;
            }
            let content = &v["message"]["content"];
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
                if !t.trim_start().starts_with('<') {
                    st.note_text(&t);
                    let a = &mut st.agent;
                    a.last_prompt = Some(clip(&t, 400));
                    st.turn_ended = false;
                }
            }
        }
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
            let ts = parse_ts(v.get("timestamp")).unwrap_or(0);
            if let Some(items) = msg["content"].as_array() {
                for it in items {
                    match it["type"].as_str() {
                        Some("tool_use") => {
                            let name = it["name"].as_str().unwrap_or("tool");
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
            let a = &mut st.agent;
            if is_err {
                let t = msg["content"][0]["text"].as_str().unwrap_or("API error");
                a.error = Some(clip(t, 200));
            } else {
                a.error = None;
            }
            match msg["stop_reason"].as_str() {
                Some("end_turn") | Some("stop_sequence") => st.turn_ended = true,
                Some("tool_use") => st.turn_ended = false,
                _ => {}
            }
        }
        _ => {}
    }
}
