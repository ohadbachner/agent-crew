//! Search the local history only on demand, independently of the Board's
//! time filter. Re-read the exact matching header before sending.
use super::*;
use crate::model::clip;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Candidate {
    #[serde(flatten)]
    pub session: Session,
    title: String,
    updated_at: i64,
}

// Claude can change workspaces during a session. Read backwards, including
// after a large tool result. A truncated tail without a current folder is
// inconclusive, never a reason to fall back to the initial project.
fn claude_folder(path: &Path, id: &str) -> Option<String> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Location<'a> {
        session_id: &'a str,
        is_sidechain: Option<bool>,
        cwd: String,
    }
    let mut file = fs::File::open(path).ok()?;
    let size = file.metadata().ok()?.len();
    for limit in [32 * 1024, 2 * 1024 * 1024] {
        let offset = size.saturating_sub(limit);
        file.seek(SeekFrom::Start(offset)).ok()?;
        let mut buf = Vec::new();
        (&mut file).take(size - offset).read_to_end(&mut buf).ok()?;
        let mut lines = buf.split(|b| *b == b'\n');
        if offset != 0 {
            lines.next();
        }
        for line in lines.rev() {
            if let Ok(location) = serde_json::from_slice::<Location>(line) {
                if location.session_id == id && location.is_sidechain != Some(true) {
                    return Some(location.cwd);
                }
            }
        }
        if offset == 0 {
            break;
        }
    }
    None
}

pub(crate) fn candidate(path: &Path, provider: &str, id: &str) -> Option<Candidate> {
    if !owned(path).ok()?.is_file() {
        return None;
    }
    let file = fs::File::open(path).ok()?;
    let mut title = None;
    let mut cwd = if provider == "claude" {
        Some(claude_folder(path, id)?)
    } else {
        None
    };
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
    let mut out = HashMap::new();
    let names = target
        .is_none()
        .then(|| crate::session_files::codex_names(home));
    for provider in ["claude", "codex"] {
        if target.is_some_and(|s| s.provider != provider) {
            continue;
        }
        crate::session_files::visit(home, provider, |path, id| {
            if target.is_some_and(|s| s.id != id) {
                return;
            }
            // Refuse ambiguous IDs even if only one file has the expected cwd.
            out.entry((provider, id.to_string()))
                .and_modify(|v| *v = None)
                .or_insert_with(|| {
                    let mut row = candidate(path, provider, id)?;
                    if let Some(names) = &names {
                        let title = if provider == "claude" {
                            crate::session_files::claude_name(path, id)
                        } else {
                            names.get(id).cloned()
                        };
                        if let Some(title) = title {
                            row.title = title;
                        }
                    }
                    Some(row)
                });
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
