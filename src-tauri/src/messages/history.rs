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

// The header identifies the original seat. Only a live room notification
// may follow a move, and only into its existing project. Never rewrite the
// saved session, invite binding, task folder or direct-message destination.
pub(crate) fn latest_codex_folder(path: &Path) -> Option<String> {
    #[derive(Deserialize)]
    struct Record {
        r#type: String,
        payload: Location,
    }
    #[derive(Deserialize)]
    struct Location {
        cwd: String,
    }
    let mut file = fs::File::open(path).ok()?;
    let size = file.metadata().ok()?.len();
    let start = size.saturating_sub(8 * 1024 * 1024);
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut buf = Vec::new();
    file.take(size - start).read_to_end(&mut buf).ok()?;
    let mut lines = buf.split(|b| *b == b'\n');
    if start != 0 {
        lines.next();
    }
    lines.rev().find_map(|line| {
        let event = serde_json::from_slice::<Record>(line).ok()?;
        (event.r#type == "turn_context").then_some(event.payload.cwd)
    })
}

pub(super) fn verified_move(home: &Path, s: &Session, project: &Path, thread: &Value) -> bool {
    if s.provider != "codex"
        || thread["id"] != s.id
        || !project.is_absolute()
        || !project.is_dir()
        || project.canonicalize().as_deref().ok() != Some(project)
        || thread["cwd"].as_str() != project.to_str()
    {
        return false;
    }
    let mut paths = Vec::new();
    crate::session_files::visit(home, "codex", |path, id| {
        if id == s.id {
            paths.push(path.to_owned());
        }
    });
    let [path] = paths.as_slice() else {
        return false;
    };
    thread["path"].as_str() == path.to_str()
        && path.canonicalize().as_ref().ok() == Some(path)
        && candidate(path, "codex", &s.id).is_some_and(|row| row.session == *s)
        && latest_codex_folder(path).as_deref() == project.to_str()
}

pub(super) fn verify(home: &Path, session: &Session) -> Result<()> {
    if scan(home, Some(session)).first().map(|c| &c.session) != Some(session) {
        return Err(STALE);
    }
    Ok(())
}

// A local, opt-in preview. Never return tool results, internal messages,
// attachments or raw logs. The mission transport has no access to this API.
fn turn(v: &Value, session: &Session) -> Option<(String, String)> {
    let (role, text) = match session.provider.as_str() {
        "claude"
            if v["sessionId"] == session.id && v["isMeta"] != true && v["isSidechain"] != true =>
        {
            let role = v["type"].as_str()?;
            if !matches!(role, "user" | "assistant") || v["message"]["role"] != role {
                return None;
            }
            let content = &v["message"]["content"];
            let text = if let Some(s) = content.as_str() {
                s.to_owned()
            } else {
                content
                    .as_array()?
                    .iter()
                    .filter(|b| b["type"] == "text")
                    .filter_map(|b| b["text"].as_str())
                    .collect::<Vec<_>>()
                    .join(" ")
            };
            (role, text)
        }
        "codex" if v["type"] == "event_msg" => {
            let p = &v["payload"];
            let role = match p["type"].as_str()? {
                "user_message" => "user",
                "agent_message" => "assistant",
                _ => return None,
            };
            (role, p["message"].as_str()?.to_owned())
        }
        _ => return None,
    };
    let text = text.trim();
    if text.is_empty()
        || text.starts_with('<')
        || text.starts_with("[Agent Crew")
        || text.starts_with("Join Agent Crew")
    {
        return None;
    }
    Some((role.into(), clip(text, 1200)))
}
pub(super) fn conversation(home: &Path, session: &Session) -> Result<Vec<(String, String)>> {
    verify(home, session)?;
    let mut matches = vec![];
    crate::session_files::visit(home, &session.provider, |path, id| {
        if id == session.id {
            matches.push(path.to_owned())
        }
    });
    let [path] = matches.as_slice() else {
        return Err(STALE);
    };
    if candidate(path, &session.provider, &session.id)
        .as_ref()
        .map(|x| &x.session)
        != Some(session)
    {
        return Err(STALE);
    }
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
    let mut file = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .map_err(|_| STALE)?;
    let meta = file.metadata().map_err(|_| STALE)?;
    if !meta.is_file() || meta.uid() != unsafe { libc::geteuid() } || meta.nlink() != 1 {
        return Err(STALE);
    }
    let offset = meta.len().saturating_sub(512 * 1024);
    file.seek(SeekFrom::Start(offset)).map_err(|_| STALE)?;
    let mut turns = std::collections::VecDeque::new();
    for line in BufReader::new(file.take(512 * 1024))
        .split(b'\n')
        .skip(usize::from(offset > 0))
        .map_while(|l| l.ok())
    {
        if let Some(row) = serde_json::from_slice(&line)
            .ok()
            .and_then(|v| turn(&v, session))
        {
            if turns.len() == 20 {
                turns.pop_front();
            }
            turns.push_back(row);
        }
    }
    Ok(turns.into())
}

#[test]
fn transcript_preview_only_shows_dialogue() {
    let mut s = Session {
        provider: "claude".into(),
        id: "thread".into(),
        cwd: "/tmp".into(),
    };
    let mut v = json!({"sessionId":"thread","type":"assistant","message":{"role":"assistant","content":[{"type":"thinking","text":"hidden"},{"type":"text","text":"Answer"}]}});
    assert_eq!(turn(&v, &s).unwrap().1, "Answer");
    v["isSidechain"] = json!(true);
    assert!(turn(&v, &s).is_none());
    s.provider = "codex".into();
    for kind in ["reasoning", "function_call_output", "tool_result"] {
        assert!(turn(
            &json!({"type":"event_msg","payload":{"type":kind,"message":"private"}}),
            &s
        )
        .is_none());
    }
    assert!(turn(&json!({"type":"event_msg","payload":{"type":"user_message","message":"[Agent Crew] check"}}),&s).is_none());
}
