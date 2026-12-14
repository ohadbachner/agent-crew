//! Reads Cursor's agent chats ("composers") from its local state database,
//! read-only. Re-queried only when the database changes.

use crate::claude::ACTIVE_MS;
use crate::model::{clip, Agent};
use once_cell::sync::Lazy;
use rusqlite::{Connection, OpenFlags};
use serde_json::Value;
use std::path::PathBuf;
use std::sync::Mutex;

static CACHE: Lazy<Mutex<(i64, i64, Vec<Agent>)>> = Lazy::new(|| Mutex::new((0, 0, vec![])));

fn db_path() -> Option<PathBuf> {
    Some(dirs::home_dir()?.join("Library/Application Support/Cursor/User/globalStorage/state.vscdb"))
}

fn stamp(p: &PathBuf) -> i64 {
    let m = |q: &PathBuf| crate::tail::mtime_ms(q).unwrap_or(0);
    m(p).max(m(&PathBuf::from(format!("{}-wal", p.display()))))
}

pub fn scan(since_ms: i64, now: i64) -> Vec<Agent> {
    let Some(path) = db_path() else { return vec![] };
    if !path.exists() {
        return vec![];
    }
    let st = stamp(&path);
    {
        let c = CACHE.lock().unwrap();
        if c.0 == st && c.1 == since_ms / 60_000 {
            return restatus(c.2.clone(), now);
        }
    }
    let agents = read(&path, since_ms).unwrap_or_default();
    *CACHE.lock().unwrap() = (st, since_ms / 60_000, agents.clone());
    restatus(agents, now)
}

fn restatus(mut v: Vec<Agent>, now: i64) -> Vec<Agent> {
    for a in &mut v {
        if a.status != "active" && a.status != "failed" {
            a.status = if now - a.updated_at < 30 * 60_000 { "waiting" } else { "done" }.into();
        }
        if a.status == "active" && now - a.updated_at > 10 * ACTIVE_MS {
            a.status = "idle".into();
        }
    }
    v
}

fn read(path: &PathBuf, since_ms: i64) -> rusqlite::Result<Vec<Agent>> {
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    conn.busy_timeout(std::time::Duration::from_millis(300))?;
    let mut stmt = conn.prepare(
        "SELECT value FROM cursorDiskKV WHERE key LIKE 'composerData:%' \
         AND json_valid(value) AND json_extract(value, '$.lastUpdatedAt') >= ?1",
    )?;
    let rows = stmt.query_map([since_ms], |r| r.get::<_, String>(0))?;
    let mut out = Vec::new();
    for row in rows.flatten() {
        let Ok(v) = serde_json::from_str::<Value>(&row) else { continue };
        if v["isDraft"].as_bool().unwrap_or(false) {
            continue;
        }
        let mut a = Agent::default();
        a.id = format!("cursor-{}", v["composerId"].as_str().unwrap_or(""));
        a.source = "cursor".into();
        a.kind = v["unifiedMode"].as_str().unwrap_or("agent").to_string();
        a.title = v["name"].as_str().filter(|s| !s.is_empty()).unwrap_or("Cursor chat").to_string();
        a.model = v["modelConfig"]["modelName"].as_str().map(String::from);
        a.started_at = v["createdAt"].as_i64().unwrap_or(0);
        a.updated_at = v["lastUpdatedAt"].as_i64().unwrap_or(a.started_at);
        a.context_tokens = v["contextTokensUsed"].as_u64().unwrap_or(0);
        let generating = v["generatingBubbleIds"].as_array().map(|x| !x.is_empty()).unwrap_or(false);
        let status = v["status"].as_str().unwrap_or("");
        a.status = if generating || status == "generating" {
            "active"
        } else if status == "error" {
            "failed"
        } else {
            "done"
        }
        .into();
        let added = v["totalLinesAdded"].as_u64().unwrap_or(0);
        let removed = v["totalLinesRemoved"].as_u64().unwrap_or(0);
        if added + removed > 0 {
            a.last_activity = Some(format!("Changed code: +{added} −{removed} lines"));
        }
        let mut files: Vec<String> = Vec::new();
        if let Some(m) = v["originalFileStates"].as_object() {
            files.extend(m.keys().cloned());
        }
        if let Some(arr) = v["newlyCreatedFiles"].as_array() {
            files.extend(arr.iter().filter_map(|f| f["uri"]["fsPath"].as_str().or(f.as_str()).map(String::from)));
        }
        let files: Vec<String> = files
            .into_iter()
            .map(|f| urldecode(f.strip_prefix("file://").unwrap_or(&f)))
            .collect();
        // Cursor has no cwd per chat; use the checkout of the first edited file.
        if let Some(first) = files.first() {
            a.cwd = crate::model::git_roots(first).map(|(top, _)| top);
        }
        a.files = files;
        if a.last_activity.is_none() {
            a.last_activity = Some(clip(&a.title, 120));
        }
        if let Some(c) = &a.cwd {
            a.project = crate::model::project_of(c);
        }
        out.push(a);
    }
    Ok(out)
}

fn urldecode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Ok(h) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(h);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}
