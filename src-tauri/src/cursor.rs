//! Reads Cursor's agent chats ("composers") from its local state database,
//! read-only. Re-queried only when the database changes.

use crate::status::{Activity, Request};
use crate::model::{clip, Agent};
use once_cell::sync::Lazy;
use rusqlite::{Connection, OpenFlags};
use serde_json::Value;
use std::path::PathBuf;
use std::sync::Mutex;

type Snapshot = Vec<(Agent, Activity)>;
static CACHE: Lazy<Mutex<(i64, i64, Snapshot)>> = Lazy::new(|| Mutex::new((0, 0, vec![])));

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
            return restatus(c.2.clone(), since_ms, now);
        }
    }
    let agents = read(&path, since_ms).unwrap_or_default();
    *CACHE.lock().unwrap() = (st, since_ms / 60_000, agents.clone());
    restatus(agents, since_ms, now)
}

fn restatus(snapshot: Snapshot, since_ms: i64, now: i64) -> Vec<Agent> {
    snapshot.into_iter()
        .filter(|(a, _)| a.updated_at >= since_ms)
        .map(|(mut a, activity)| {
            let updated = a.updated_at;
            activity.report(&mut a, now, updated, false);
            a
        })
        .collect()
}

fn activity(v: &Value, ts: i64) -> Activity {
    let mut state = Activity::default();
    let generating = v["generatingBubbleIds"].as_array().is_some_and(|ids| !ids.is_empty());
    match v["status"].as_str().unwrap_or("") {
        "error" | "failed" => state.fail(ts, "Cursor reported an error".into()),
        "aborted" | "cancelled" | "canceled" => state.cancel(ts),
        "completed" | "done" | "finished" => state.complete(ts),
        "waitingForUserInput" | "waiting_for_user_input" => state.request(ts, "", Request::Input),
        "waitingForApproval" | "waiting_for_approval" => state.request(ts, "", Request::Permission),
        "generating" | "running" => state.progress(ts),
        _ if generating => state.progress(ts),
        _ => {}
    }
    state
}

fn read(path: &PathBuf, since_ms: i64) -> rusqlite::Result<Snapshot> {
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
        let state = activity(&v, a.updated_at);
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
        out.push((a, state));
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn explicit_status_wins_over_age_and_stale_generation_flags() {
        for (name, expected) in [
            ("completed", "done"),
            ("cancelled", "done"),
            ("error", "failed"),
            ("waitingForApproval", "waiting"),
            ("waitingForUserInput", "waiting"),
            ("generating", "active"),
        ] {
            let snapshot = json!({"status":name,"generatingBubbleIds":["old"]});
            let mut a = Agent::default();
            activity(&snapshot, 100).report(&mut a, 110, 100, false);
            assert_eq!(a.status, expected, "{name}");
        }
    }

    #[test]
    fn cached_rows_age_to_idle_or_leave_the_window_without_becoming_requests() {
        let a = Agent { updated_at: 100, ..Agent::default() };
        let cached = vec![(a, activity(&json!({"status":"generating"}), 100))];
        assert_eq!(restatus(cached.clone(), 99, 1_000_000)[0].status, "idle");
        assert!(restatus(cached, 101, 1_000_000).is_empty());
        let mut unknown = Agent::default();
        activity(&json!({}), 100).report(&mut unknown, 110, 100, false);
        assert_eq!(unknown.status, "idle");
    }
}
