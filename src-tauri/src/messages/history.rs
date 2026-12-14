//! Search the local history only on demand, independently of the Board's
//! time filter. Re-read the exact matching header before sending.
use super::*;
use crate::model::clip;
use std::io::{BufRead, BufReader, Read};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Candidate {
    #[serde(flatten)]
    pub session: Session,
    title: String,
    updated_at: i64,
}

fn files(dir: &Path, depth: usize, visit: &mut impl FnMut(&Path)) {
    if !owned(dir).is_ok_and(|m| m.is_dir()) {
        return;
    }
    for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if depth > 0 && kind.is_dir() {
            files(&entry.path(), depth - 1, visit);
        } else if depth == 0 && kind.is_file() {
            visit(&entry.path());
        }
    }
}

fn candidate(path: &Path, provider: &str, id: &str) -> Option<Candidate> {
    if !owned(path).ok()?.is_file() {
        return None;
    }
    let file = fs::File::open(path).ok()?;
    let mut title = None;
    let mut cwd = None;
    // A short prefix is sufficient for the provider header and first prompt.
    // Do not load whole conversations or return raw logs to the webview.
    for line in BufReader::new(file.take(256 * 1024))
        .split(b'\n')
        .map_while(|v| v.ok())
    {
        let Ok(v) = serde_json::from_slice::<Value>(&line) else {
            continue;
        };
        let prompt = if provider == "claude" {
            if v["sessionId"] != id || v["isSidechain"] == true {
                continue;
            }
            if let Some(dir) = v["cwd"].as_str() {
                cwd.get_or_insert_with(|| dir.to_string());
            }
            if v["type"] == "user" && v["isMeta"] != true {
                let content = &v["message"]["content"];
                content.as_str().or_else(|| content[0]["text"].as_str())
            } else {
                v["customTitle"].as_str()
            }
        } else {
            let p = &v["payload"];
            if v["type"] == "session_meta" {
                if p["id"] != id || !p["source"]["subagent"].is_null() {
                    return None;
                }
                cwd = Some(p["cwd"].as_str()?.to_string());
            }
            if v["type"] == "event_msg"
                && p["type"] == "item_completed"
                && p["item"]["type"] == "UserMessage"
            {
                p["item"]["content"]
                    .as_array()
                    .and_then(|content| content.iter().find_map(|item| item["text"].as_str()))
            } else if v["type"] == "event_msg" && p["type"] == "user_message" {
                p["message"].as_str()
            } else {
                None
            }
        };
        if let Some(text) = prompt
            .map(str::trim)
            .filter(|t| !t.is_empty() && !t.starts_with('<'))
        {
            title = Some(clip(text, 90));
        }
        if title.is_some() && cwd.is_some() {
            break;
        }
    }
    let cwd = cwd?;
    if !cwd.starts_with('/')
        || cwd.chars().any(char::is_control)
        || cwd.contains('•')
        || redact(&cwd) != cwd
    {
        return None;
    }
    Some(Candidate {
        title: title.unwrap_or_else(|| clip(cwd.rsplit('/').next().unwrap_or("Session"), 90)),
        session: Session {
            provider: provider.into(),
            id: id.into(),
            cwd,
        },
        updated_at: crate::tail::mtime_ms(path)?,
    })
}

pub(super) fn scan(home: &Path, target: Option<&Session>) -> Vec<Candidate> {
    static ID: Lazy<Regex> =
        Lazy::new(|| Regex::new(r"^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$").unwrap());
    let mut out = HashMap::new();
    for (provider, root, depth) in [
        ("claude", ".claude/projects", 1),
        ("codex", ".codex/sessions", 3),
    ] {
        if target.is_some_and(|s| s.provider != provider) {
            continue;
        }
        files(&home.join(root), depth, &mut |path| {
            let Some(name) = path
                .file_name()
                .and_then(|n| n.to_str())
                .and_then(|n| n.strip_suffix(".jsonl"))
            else {
                return;
            };
            let id = if provider == "codex" {
                if !name.starts_with("rollout-") {
                    return;
                }
                let Some(id) = name.get(name.len().saturating_sub(36)..) else {
                    return;
                };
                id
            } else {
                name
            };
            if target.is_some_and(|s| s.id != id) || !ID.is_match(id) {
                return;
            }
            // Refuse ambiguous IDs even if only one file has the expected cwd.
            out.entry((provider, id.to_string()))
                .and_modify(|v| *v = None)
                .or_insert_with(|| candidate(path, provider, id));
        });
    }
    let mut rows: Vec<_> = out.into_values().flatten().collect();
    rows.sort_unstable_by_key(|c| std::cmp::Reverse(c.updated_at));
    rows
}

pub(super) fn verify(home: &Path, session: &Session) -> Result<()> {
    if scan(home, Some(session)).first().map(|c| &c.session) != Some(session) {
        return Err(STALE);
    }
    Ok(())
}
