use crate::privacy::{mask, mask_key, redact};
use serde::Serialize;

pub const MAX_EVENTS: usize = 20;

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tokens {
    pub input: u64,
    pub output: u64,
    pub cache_read: u64,
    pub cache_write: u64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolEvent {
    pub name: String,
    pub summary: String,
    pub ts: i64,
}

/// One agent card. Children are subagents.
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Agent {
    pub id: String,
    pub source: String, // "claude" | "codex"
    pub kind: String,   // "session" | subagent type
    pub title: String,
    pub status: String, // active | waiting | idle | done | failed
    pub status_reason: &'static str,
    pub model: Option<String>,
    pub cwd: Option<String>,
    pub project: String,
    pub branch: Option<String>,
    pub pr_url: Option<String>,
    pub pr_number: Option<u64>,
    pub last_prompt: Option<String>,
    pub last_input_at: i64,
    pub last_activity: Option<String>,
    pub events: Vec<ToolEvent>,
    pub tokens: Tokens,
    pub context_tokens: u64,
    pub cost_usd: Option<f64>,
    pub started_at: i64,
    pub updated_at: i64,
    pub error: Option<String>,
    pub running: bool,
    /// Files this agent edited (absolute paths; made repo-relative in `finish`).
    pub files: Vec<String>,
    /// Main repository path (worktrees resolve to their repo) and its name.
    pub repo: Option<String>,
    pub repo_name: Option<String>,
    /// Linear-style issue ids this agent works on, best first (from Linear tool calls, then mentions).
    pub issue_ids: Vec<String>,
    pub children: Vec<Agent>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub name: String,
    pub agents: Vec<Agent>,
}

/// Mutable parse state kept between refreshes so files are read incrementally.
#[derive(Clone, Debug, Default)]
pub struct ParseState {
    pub agent: Agent,
    pub first_prompt: Option<String>,
    pub activity: crate::status::Activity,
    pub last_msg_id: String,
    /// Issue ids passed to Linear tools (latest last) and ids mentioned in text, with counts.
    pub linear_ids: Vec<String>,
    pub mentions: std::collections::HashMap<String, u32>,
    pub offset: u64,
    pub mtime_ms: i64,
}

// Consume the P- prefix too. A Linear project and an unrelated issue can share a suffix.
static ISSUE_RE: once_cell::sync::Lazy<regex::Regex> = once_cell::sync::Lazy::new(|| {
    regex::Regex::new(r"\b(?P<project>[Pp]-)?(?P<team>[A-Z][A-Z0-9]{1,5})-\d{1,5}\b").unwrap()
});
const NOT_ISSUES: &[&str] = &[
    "UTF", "SHA", "ISO", "GPT", "RFC", "CVE", "HTTP", "TLS", "SSL", "PEP", "ES", "IE", "AES", "RSA", "MD", "COVID", "ID",
    "PR", "OS", "V", "X", "K", "AM", "PM", "UTC", "GMT", "Q", "H", "P", "T", "W", "XL", "XS", "S", "M", "L", "CO", "A", "B",
];

/// Issue ids in a piece of text, e.g. "OHA-132".
pub fn issue_ids_in(text: &str) -> Vec<String> {
    ISSUE_RE
        .captures_iter(&redact(text))
        .filter(|c| c.name("project").is_none() && !NOT_ISSUES.contains(&&c["team"]))
        .map(|c| c[0].to_owned())
        .collect()
}

impl ParseState {
    /// Ids from a Linear tool call's input: the strongest signal of what it works on.
    pub fn note_linear_call(&mut self, input: &serde_json::Value) {
        for id in issue_ids_in(&input.to_string()) {
            self.linear_ids.retain(|x| x != &id);
            self.linear_ids.push(id);
        }
        if self.linear_ids.len() > 20 {
            self.linear_ids.remove(0);
        }
    }

    pub fn note_text(&mut self, text: &str) {
        for id in issue_ids_in(text) {
            *self.mentions.entry(id).or_default() += 1;
        }
    }

    /// Best ids first: Linear tool calls (most recent first), then most-mentioned.
    pub fn issue_ids(&self) -> Vec<String> {
        let mut out: Vec<String> = self.linear_ids.iter().rev().cloned().collect();
        let mut m: Vec<(&String, &u32)> = self.mentions.iter().collect();
        m.sort_by(|a, b| b.1.cmp(a.1));
        for (id, _) in m {
            if !out.contains(id) {
                out.push(id.clone());
            }
        }
        out.truncate(5);
        out
    }

    pub fn add_file(&mut self, path: &str) {
        let p = path.trim().to_string();
        if p.is_empty() {
            return;
        }
        if let Some(i) = self.agent.files.iter().position(|f| f == &p) {
            self.agent.files.remove(i);
        }
        self.agent.files.push(p);
        if self.agent.files.len() > 200 {
            self.agent.files.remove(0);
        }
    }

    pub fn push_event(&mut self, name: &str, summary: String, ts: i64) {
        self.agent.events.push(ToolEvent { name: name.to_string(), summary, ts });
        let n = self.agent.events.len();
        if n > MAX_EVENTS {
            self.agent.events.drain(0..n - MAX_EVENTS);
        }
    }
}

pub fn clip(s: &str, n: usize) -> String {
    // Clipping first can leave just the beginning of a key, too short to recognize.
    let t = redact(s).trim().replace('\n', " ");
    if t.chars().count() <= n {
        t
    } else {
        let mut out: String = t.chars().take(n).collect();
        out.push('…');
        out
    }
}

pub fn parse_ts(v: Option<&serde_json::Value>) -> Option<i64> {
    let s = v?.as_str()?;
    chrono::DateTime::parse_from_rfc3339(s).ok().map(|d| d.timestamp_millis())
}

/// Project name from a working directory; worktrees map back to their repo.
pub fn project_of(cwd: &str) -> String {
    for marker in ["/.claude/worktrees/", "/.orca/worktrees/"] {
        if let Some(i) = cwd.find(marker) {
            return base(&cwd[..i]);
        }
    }
    if let Some(i) = cwd.find("/.codex/worktrees/") {
        // ~/.codex/worktrees/<n>/<Repo>
        let rest = &cwd[i + "/.codex/worktrees/".len()..];
        if let Some(repo) = rest.split('/').nth(1) {
            return repo.to_string();
        }
    }
    base(cwd)
}

fn base(p: &str) -> String {
    p.trim_end_matches('/').rsplit('/').next().unwrap_or(p).to_string()
}

/// Short human summary of a tool input object or string.
pub fn summarize_input(v: &serde_json::Value) -> String {
    if let Some(s) = v.as_str() {
        // Codex often passes a JSON object as a string.
        if s.trim_start().starts_with('{') {
            if let Ok(inner) = serde_json::from_str::<serde_json::Value>(s) {
                if inner.is_object() {
                    let out = summarize_input(&inner);
                    if !out.is_empty() {
                        return out;
                    }
                }
            }
        }
        return clip(s, 140);
    }
    for k in ["description", "title", "command", "file_path", "path", "pattern", "url", "query", "prompt", "cmd", "code"] {
        if let Some(s) = v.get(k).and_then(|x| x.as_str()) {
            return clip(s, 140);
        }
    }
    String::new()
}

// Deleted files may no longer exist. Normalize their logged path lexically,
// and canonicalize only the existing repository root used for comparison.
fn normalized(path: &std::path::Path) -> std::path::PathBuf {
    use std::path::{Component, PathBuf};
    let mut out = PathBuf::new();
    for component in path.components() {
        if component == Component::ParentDir {
            out.pop();
        } else {
            out.push(component);
        }
    }
    out
}

#[cfg(test)]
mod checkout_tests;

/// (work tree root, main repo root) for a path inside a git checkout.
pub fn git_roots(path: &str) -> Option<(String, String)> {
    use std::path::Path;
    if !Path::new(path).is_absolute() {
        return None;
    }
    roots_for(&normalized(Path::new(path)))
}

fn roots_for(path: &std::path::Path) -> Option<(String, String)> {
    use std::path::Path;
    let mut dir = path;
    if !dir.is_dir() {
        dir = dir.parent()?;
    }
    loop {
        let git = dir.join(".git");
        let main = if git.is_dir() {
            dir.to_owned()
        } else if git.is_file() {
            let s = std::fs::read_to_string(&git).ok()?;
            let gitdir = normalized(&dir.join(s.trim().strip_prefix("gitdir: ")?));
            // Linked worktrees use <main>/.git/worktrees/<id>. Other git
            // files (e.g. submodules) must retain their own repository identity.
            match gitdir.parent().filter(|p| p.ends_with("worktrees")).and_then(Path::parent) {
                Some(common) if common.ends_with(".git") => common.parent()?.to_owned(),
                _ => dir.to_owned(),
            }
        } else {
            dir = dir.parent()?;
            continue;
        };
        let main = main.canonicalize().unwrap_or(main);
        return Some((dir.to_string_lossy().into_owned(), main.to_string_lossy().into_owned()));
    }
}

/// Resolve repo and turn edited files into repo-relative paths.
pub fn finish(a: &mut Agent) {
    let roots = a.cwd.as_deref().and_then(git_roots);
    if let Some((_, main)) = &roots {
        a.repo = Some(main.clone());
        a.repo_name = Some(main.trim_end_matches('/').rsplit('/').next().unwrap_or(main).to_string());
    }
    let files = std::mem::take(&mut a.files);
    a.files = files
        .into_iter()
        .map(|f| {
            let abs = if f.starts_with('/') {
                f
            } else if let Some(c) = &a.cwd {
                format!("{}/{}", c.trim_end_matches('/'), f)
            } else {
                f
            };
            if !abs.starts_with('/') {
                return abs;
            }
            let path = normalized(std::path::Path::new(&abs));
            match roots_for(&path) {
                Some((top, main)) if a.repo.as_deref() == Some(main.as_str()) || a.repo.is_none() => {
                    if a.repo.is_none() {
                        a.repo_name = Some(main.trim_end_matches('/').rsplit('/').next().unwrap_or(&main).to_string());
                        a.repo = Some(main);
                    }
                    path.strip_prefix(top).map(|p| p.to_string_lossy().into_owned()).unwrap_or(abs)
                }
                _ => abs,
            }
        })
        .collect();
    for c in &mut a.children {
        if c.cwd.is_none() {
            c.cwd = a.cwd.clone();
        }
        finish(c);
    }

    // The UI and --dump both finish a copy of the parsed agent. Resolve paths
    // and inherited child directories first, while the original names are intact.
    mask_key(&mut a.id);
    mask_key(&mut a.project);
    for key in [&mut a.repo, &mut a.branch].into_iter().flatten().chain(&mut a.files) {
        mask_key(key);
    }
    mask(&mut a.title);
    mask(&mut a.kind);
    for text in [
        &mut a.model, &mut a.cwd, &mut a.repo_name, &mut a.last_prompt,
        &mut a.last_activity, &mut a.error,
    ].into_iter().flatten() {
        mask(text);
    }
    for event in &mut a.events {
        mask(&mut event.name);
        mask(&mut event.summary);
    }
    // Never open a link rewritten by masking.
    if a.pr_url.as_ref().is_some_and(|url| redact(url) != *url) {
        a.pr_url = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn linear_projects_never_override_issue_references() {
        let mut st = ParseState::default();
        st.note_linear_call(&json!({"issueId": "ENG-166"}));
        st.note_linear_call(&json!({"projectId": "P-ENG-15"}));
        st.note_text("See P-ENG-15 for ENG-165");
        assert_eq!(st.issue_ids(), ["ENG-166", "ENG-165"]);
        assert_eq!(issue_ids_in("app-ENG-15"), ["ENG-15"]);
    }

    #[test]
    fn masks_before_clipping_even_when_only_part_of_a_key_would_fit() {
        let input = format!("{}sk-{}", "a ".repeat(67), "synthetic".repeat(40));
        let summary = summarize_input(&json!({ "command": input }));
        assert!(!summary.contains("sk-"));
        assert!(summary.ends_with("••••"));
        assert_eq!(clip("  normal\nwords  ", 6), "normal…");
    }

    #[test]
    fn protects_nested_display_fields_without_breaking_navigation_or_matching() {
        let secret = "ghp_SYNTHETIC_EXAMPLE";
        let mut a = Agent {
            id: "session-1".into(),
            title: format!("Fix OHA-161 {secret}"),
            issue_ids: vec!["OHA-161".into()],
            branch: Some("feature/oha-161".into()),
            pr_url: Some("https://github.com/example/demo/pull/1".into()),
            files: vec!["src/main.ts".into()],
            children: vec![Agent {
                id: "child-1".into(),
                title: secret.into(),
                kind: secret.into(),
                model: Some(secret.into()),
                last_prompt: Some(secret.into()),
                last_activity: Some(secret.into()),
                error: Some(secret.into()),
                pr_url: Some(format!("https://example.org/?token={secret}")),
                events: vec![ToolEvent { name: secret.into(), summary: secret.into(), ts: 1 }],
                ..Agent::default()
            }],
            ..Agent::default()
        };
        finish(&mut a);
        let dump = serde_json::to_string_pretty(&crate::group(vec![a.clone()])).unwrap();
        assert!(!dump.contains(secret));
        assert_eq!(a.title, "Fix OHA-161 ••••");
        assert_eq!(a.children[0].id, "child-1");
        assert!(a.children[0].pr_url.is_none());
        assert_eq!(a.issue_ids, ["OHA-161"]);
        assert_eq!(a.branch.as_deref(), Some("feature/oha-161"));
        assert_eq!(a.files, ["src/main.ts"]);
        assert_eq!(a.pr_url.as_deref(), Some("https://github.com/example/demo/pull/1"));
    }
}
