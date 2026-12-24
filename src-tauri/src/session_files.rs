//! Enumerate independent local transcripts. Never descend through symlinks.
use crate::model::clip;
use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::os::unix::fs::MetadataExt;
use std::path::Path;

fn files(dir: &Path, depth: usize, include_root: bool, visit: &mut impl FnMut(&Path)) {
    let Ok(meta) = dir.symlink_metadata() else {
        return;
    };
    if !meta.is_dir() || meta.uid() != unsafe { libc::geteuid() } {
        return;
    }
    for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if depth > 0 && kind.is_dir() {
            files(&entry.path(), depth - 1, false, visit);
        } else if (depth == 0 || include_root) && kind.is_file() {
            visit(&entry.path());
        }
    }
}

pub fn owned_file(path: &Path) -> bool {
    path.symlink_metadata()
        .is_ok_and(|meta| meta.is_file() && meta.uid() == unsafe { libc::geteuid() })
}

pub fn visit(home: &Path, provider: &str, mut callback: impl FnMut(&Path, &str)) {
    static ID: Lazy<Regex> =
        Lazy::new(|| Regex::new(r"^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$").unwrap());
    let (root, depth) = match provider {
        "claude" => (".claude/projects", 1),
        "codex" => (".codex/sessions", 3),
        _ => return,
    };
    let root = home.join(root);
    if !root
        .parent()
        .and_then(|dir| dir.symlink_metadata().ok())
        .is_some_and(|m| m.is_dir() && m.uid() == unsafe { libc::geteuid() })
    {
        return;
    }
    // Claude Desktop also writes independent transcripts directly under
    // projects/. Never descend further into session or subagent folders.
    files(&root, depth, provider == "claude", &mut |path| {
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
        if ID.is_match(id) {
            callback(path, id)
        }
    });
}

// Both indexes are append-only. The latest recorded name takes precedence
// over the conversation opener, which can contain setup text or a bare URL.
fn recent_lines(path: &Path, limit: u64, mut on_record: impl FnMut(&[u8])) {
    let Ok(meta) = path.symlink_metadata() else {
        return;
    };
    if !meta.is_file() || meta.uid() != unsafe { libc::geteuid() } {
        return;
    }
    let Ok(mut file) = fs::File::open(path) else {
        return;
    };
    let offset = meta.len().saturating_sub(limit);
    if file.seek(SeekFrom::Start(offset)).is_err() {
        return;
    }
    let lines = BufReader::new(file.take(limit))
        .split(b'\n')
        .map_while(Result::ok);
    for line in lines.skip(usize::from(offset > 0)) {
        if line.len() < 16_384 {
            on_record(&line)
        }
    }
}

pub fn codex_names(home: &Path) -> HashMap<String, String> {
    let mut names = HashMap::new();
    recent_lines(
        &home.join(".codex/session_index.jsonl"),
        2 * 1024 * 1024,
        |line| {
            let Ok(v) = serde_json::from_slice::<Value>(line) else {
                return;
            };
            if let (Some(id), Some(name)) = (v["id"].as_str(), v["thread_name"].as_str()) {
                if !name.trim().is_empty() {
                    names.insert(id.to_owned(), clip(name, 120));
                }
            }
        },
    );
    names
}

pub fn claude_name(path: &Path, id: &str) -> Option<String> {
    let mut name = None;
    recent_lines(path, 128 * 1024, |line| {
        if !line.windows(11).any(|w| w == b"customTitle") {
            return;
        }
        let Ok(v) = serde_json::from_slice::<Value>(line) else {
            return;
        };
        if v["sessionId"] == id && v["type"] == "custom-title" {
            if let Some(t) = v["customTitle"].as_str().filter(|t| !t.trim().is_empty()) {
                name = Some(clip(t, 120));
            }
        }
    });
    name
}

#[test]
fn prefers_latest_exact_names_and_redacts_before_clipping() {
    let home = std::env::temp_dir().join(format!("crew-names-{:032x}", rand::random::<u128>()));
    fs::create_dir_all(home.join(".codex")).unwrap();
    fs::write(
        home.join(".codex/session_index.jsonl"),
        r#"{"id":"a","thread_name":"First"}
{"id":"a","thread_name":"Current"}
{"id":"b","thread_name":"token=example-only"}
"#,
    )
    .unwrap();
    let names = codex_names(&home);
    assert_eq!(names["a"], "Current");
    assert_eq!(names["b"], "token=••••");
    let path = home.join("title.jsonl");
    fs::write(
        &path,
        r#"{"type":"custom-title","sessionId":"a","customTitle":"Chosen name"}
{"type":"custom-title","sessionId":"other","customTitle":"Other name"}
"#,
    )
    .unwrap();
    assert_eq!(claude_name(&path, "a").as_deref(), Some("Chosen name"));
    fs::remove_dir_all(home).unwrap();
}
