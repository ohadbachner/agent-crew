//! Plain words for one waiting request. They sit beside the exact operation
//! in the local window and never replace it. A warning is a hint. Having none
//! does not mean that a command is safe.
use super::{redact, scope::Operation, Value};
use once_cell::sync::Lazy;
use regex::Regex;
use std::path::Path;

const MAX_FILES: usize = 24;
const MAX_REASON: usize = 240;

pub(super) struct Description {
    pub summary: String,
    pub files: Vec<String>,
    pub file_count: usize,
    pub reason: Option<String>,
    pub flags: Vec<&'static str>,
}

static WARNINGS: Lazy<Vec<(&str, Regex)>> = Lazy::new(|| {
    [
        (
            "deletes",
            r"(rm|rmdir|unlink|shred|truncate|git\s+(\S+\s+)*?(clean|rm|restore|reset\s+--hard|checkout\s+--|branch\s+(-D|-d|--delete)))(\s|$)|--?delete\b",
        ),
        (
            "network",
            r"(curl|wget|ssh|scp|sftp|rsync|nc|ftp|npx|gh|git\s+(\S+\s+)*?(clone|fetch|pull|push)|(npm|pnpm|yarn|bun|pip3?|cargo|brew|gem|go)\s+(\S+\s+)*?(i|ci|install|add|get|update|upgrade|publish))(\s|$)",
        ),
        (
            "publishes",
            r"(git\s+(\S+\s+)*?push|(npm|pnpm|yarn|bun|cargo)\s+(\S+\s+)*?publish|gh\s+(pr|release|issue|repo)\s+(create|merge|edit|upload|comment|review)|docker\s+(\S+\s+)*?push|(fly|flyctl|vercel|netlify|wrangler)(\s+\S+)*?\s+(deploy|--prod))(\s|$)",
        ),
        (
            "admin",
            r"(sudo|su|doas|launchctl|osascript|csrutil|spctl|dscl|security)(\s|$)|defaults\s+write\s",
        ),
    ]
    .into_iter()
    // Match a command's name, also after a folder or a quote.
    .map(|(name, re)| (name, Regex::new(&format!(r"(^|[^\w.-])({re})")).unwrap()))
    .collect()
});

fn relative(cwd: &str, path: &str) -> String {
    Path::new(path)
        .strip_prefix(cwd)
        .map_or(path.into(), |p| p.to_string_lossy().into_owned())
}

pub(super) fn describe(cwd: &str, op: &Operation, v: &Value) -> Description {
    let mut files: Vec<String> = vec![];
    let mut flags = vec![];
    let summary = match op.kind {
        "shell" => {
            // A command split over two lines is still one command.
            let command = op.command.replace("\\\n", " ");
            flags.extend(
                WARNINGS
                    .iter()
                    .filter(|(_, re)| re.is_match(&command))
                    .map(|(name, _)| *name),
            );
            "Run a command".into()
        }
        "patch" => {
            let mut only = "";
            for line in op.command.lines() {
                for (prefix, words) in [
                    ("*** Update File: ", "Edit 1 file"),
                    ("*** Add File: ", "Create a file"),
                    ("*** Delete File: ", "Delete a file"),
                    ("*** Move to: ", "Move a file"),
                ] {
                    let Some(path) = line.strip_prefix(prefix) else {
                        continue;
                    };
                    if words == "Delete a file" && flags.is_empty() {
                        flags.push("deletes");
                    }
                    let path = relative(cwd, path);
                    if !files.contains(&path) {
                        files.push(path);
                        only = words;
                    }
                }
            }
            if files.len() == 1 || (files.len() == 2 && only == "Move a file") {
                only.into()
            } else {
                format!("Change {} files", files.len())
            }
        }
        kind => {
            let path = op.path.as_deref().unwrap_or_default();
            files.push(relative(cwd, path));
            match kind {
                "edit" => "Edit 1 file",
                _ if Path::new(path).exists() => "Replace a file",
                _ => "Create a file",
            }
            .into()
        }
    };
    let file_count = files.len();
    files.truncate(MAX_FILES);
    // The agent's own words. Leave them out rather than show a changed version.
    let reason = v["tool_input"]["description"]
        .as_str()
        .map(str::trim)
        .filter(|s| {
            !s.is_empty() && s.len() <= MAX_REASON && redact(s) == *s && super::scope::one_line(s)
        })
        .map(Into::into);
    Description {
        summary,
        files,
        file_count,
        reason,
        flags,
    }
}
