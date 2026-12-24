//! The window can authorize exactly one GitHub operation. Neither a chat nor
//! the webview supplies a command, API route, remote URL or authentication.
use serde::Serialize;
use serde_json::Value;
use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

type Result<T> = std::result::Result<T, &'static str>;
const INVALID: &str = "Use the GitHub pull request URL for this project, or test for a simulation.";
const ORIGIN: &str = "The pull request must belong to this project’s GitHub origin.";
const LOOKUP: &str = "Could not verify the pull request. Check GitHub CLI access on this Mac.";
pub(super) const CHANGED: &str = "The pull request changed. Ask for a fresh merge request.";
const UNKNOWN: &str = "Merge not confirmed. Check the pull request on GitHub before trying again.";

// Only github.com, with canonical path components. No redirects supplied by
// the caller, query strings, alternate endpoints or CLI arguments.
#[derive(Clone, PartialEq, Eq, Debug, Serialize)]
pub(super) struct Pull {
    pub repo: String,
    pub number: u64,
}

#[derive(Clone, PartialEq, Eq, Debug, Serialize)]
pub(super) struct Details {
    pub title: String,
    pub base: String,
    pub sha: String,
    pub branch: String,
    pub account: String,
    pub repo_id: u64,
    pub pr_id: u64,
    pub github_state: String,
    pub user_exception: Option<u64>,
}

impl Details {
    pub(super) fn allowed(&self) -> bool {
        self.github_state == "clean"
            || (self.github_state == "blocked" && self.user_exception.is_some())
    }
}

fn repo_name(s: &str) -> Result<String> {
    let (owner, name) = s.split_once('/').ok_or(INVALID)?;
    if owner.is_empty()
        || owner.len() > 39
        || name.is_empty()
        || name.len() > 100
        || matches!(name, "." | "..")
        || owner.starts_with('-')
        || owner.ends_with('-')
        || !owner
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-')
        || !name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.'))
    {
        return Err(INVALID);
    }
    Ok(s.to_ascii_lowercase())
}

impl Pull {
    pub fn parse(url: &str) -> Result<Self> {
        let (repo, number) = url
            .strip_prefix("https://github.com/")
            .and_then(|s| s.split_once("/pull/"))
            .ok_or(INVALID)?;
        let n = number.parse::<u64>().map_err(|_| INVALID)?;
        if n == 0 || n.to_string() != number {
            return Err(INVALID);
        }
        Ok(Self {
            repo: repo_name(repo)?,
            number: n,
        })
    }
    pub(super) fn api(&self) -> String {
        format!("repos/{}/pulls/{}", self.repo, self.number)
    }
    fn verify_remote(&self, remote: &str) -> Result<()> {
        let path = [
            "https://github.com/",
            "git@github.com:",
            "ssh://git@github.com/",
        ]
        .iter()
        .find_map(|prefix| remote.strip_prefix(prefix))
        .ok_or(ORIGIN)?;
        let path = path.strip_suffix('/').unwrap_or(path);
        if repo_name(path.strip_suffix(".git").unwrap_or(path)).map_err(|_| ORIGIN)? != self.repo {
            return Err(ORIGIN);
        }
        Ok(())
    }
}

// Restrict both executables and the working directory. Never inherit repo
// hooks, CLI options, shell commands or tokens from a provider's environment.
fn run(bin: &str, args: &[&str]) -> Option<String> {
    run_up_to(bin, args, 32768)
}

fn run_up_to(bin: &str, args: &[&str], max: u64) -> Option<String> {
    let mut child = Command::new(bin)
        .args(args)
        .current_dir("/")
        .env_clear()
        .env("HOME", dirs::home_dir()?)
        .env("PATH", "/usr/bin:/bin:/usr/sbin:/sbin")
        .env("GH_PROMPT_DISABLED", "1")
        .env("GH_NO_UPDATE_NOTIFIER", "1")
        .env("GH_NO_EXTENSION_UPDATE_NOTIFIER", "1")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let stdout = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut s = String::new();
        stdout.take(max + 1).read_to_string(&mut s).ok()?;
        (s.len() as u64 <= max).then_some(s)
    });
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                return if status.success() {
                    reader
                        .join()
                        .ok()?
                        .map(|s| s.trim_end_matches('\n').to_string())
                } else {
                    None
                }
            }
            Ok(None) if started.elapsed() < Duration::from_secs(20) => {
                std::thread::sleep(Duration::from_millis(60))
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
}

fn gh(args: &[&str]) -> Option<String> {
    gh_up_to(args, 32768)
}

pub(super) fn gh_up_to(args: &[&str], max: u64) -> Option<String> {
    let bin = ["/opt/homebrew/bin/gh", "/usr/local/bin/gh"]
        .into_iter()
        .find(|s| Path::new(s).is_file())?;
    run_up_to(
        bin,
        &[&["api", "--hostname", "github.com"][..], args].concat(),
        max,
    )
}

fn safe_name(v: &Value, max: usize) -> Result<String> {
    let s = v.as_str().ok_or(LOOKUP)?;
    if !super::state::clean(s, max)
        || s.chars()
            .any(|c| matches!(c,'\u{200b}'..='\u{200f}'|'\u{2060}'..='\u{206f}'|'\u{feff}'))
    {
        return Err("Could not display the pull request safely. Review it on GitHub.");
    }
    Ok(s.into())
}

fn sha(v: &Value) -> Option<String> {
    let s = v.as_str()?;
    (s.len() == 40 && s.bytes().all(|c| c.is_ascii_hexdigit())).then(|| s.to_owned())
}

fn details(pull: &Pull, data: &Value, login: String) -> Result<Details> {
    if data["number"] != pull.number
        || !data["repo"]
            .as_str()
            .is_some_and(|r| r.eq_ignore_ascii_case(&pull.repo))
    {
        return Err(ORIGIN);
    }
    if data["state"] != "open" || data["merged"] != false {
        return Err("This pull request is no longer open.");
    }
    if data["draft"] != false {
        return Err("This is a draft. Mark it ready on GitHub before requesting a merge.");
    }
    if data["mergeable"] == false {
        return Err("Resolve the merge conflict before asking again.");
    }
    let status = match data["mergeable_state"].as_str() {
        Some(
            s @ ("clean" | "blocked" | "behind" | "dirty" | "unstable" | "draft" | "has_hooks"),
        ) if data["mergeable"] == true => s,
        _ => "unknown",
    };
    Ok(Details {
        github_state: status.into(),
        user_exception: None,
        repo_id: data["repo_id"].as_u64().ok_or(LOOKUP)?,
        pr_id: data["id"].as_u64().ok_or(LOOKUP)?,
        title: safe_name(&data["title"], 600)?,
        base: safe_name(&data["base"], 255)?,
        branch: safe_name(&data["branch"], 400)?,
        sha: sha(&data["sha"]).ok_or(LOOKUP)?,
        account: safe_name(&Value::String(login), 80)?,
    })
}

// GitHub reports BLOCKED even when updates are restricted to one named
// maintainer. Recognize only a direct, already configured user exception to
// an update restriction. Never infer one from admin or write access.
fn update_rule(rules: &Value) -> Option<u64> {
    let rules = rules.as_array()?;
    if rules.is_empty() || rules.len() >= 30 {
        return None;
    }
    let id = rules[0]["ruleset_id"].as_u64()?;
    (rules.iter().all(|r| {
        r["ruleset_id"] == id
            && r["ruleset_source_type"] == "Repository"
            && matches!(r["type"].as_str(), Some("creation" | "deletion" | "update"))
    }) && rules.iter().any(|r| r["type"] == "update"))
    .then_some(id)
}

fn matches_exception(d: &Details, id: u64, rule: &Value, graph: &Value) -> bool {
    let pr = &graph["data"]["repository"]["pullRequest"];
    let viewer = &graph["data"]["viewer"];
    let commit = &pr["commits"]["nodes"][0]["commit"];
    !graph["errors"].is_array()
        && viewer["login"] == d.account
        && viewer["databaseId"].is_u64()
        && rule["id"] == id
        && rule["enforcement"] == "active"
        && rule["bypass_actors"].as_array().is_some_and(|actors| {
            actors.iter().any(|a| {
                a["actor_type"] == "User"
                    && a["actor_id"] == viewer["databaseId"]
                    && a["bypass_mode"] == "always"
            })
        })
        && pr["mergeStateStatus"] == "BLOCKED"
        && pr["baseRefName"] == d.base
        && pr["headRefOid"] == d.sha
        && pr["baseRef"].get("branchProtectionRule") == Some(&Value::Null)
        && (pr.get("reviewDecision") == Some(&Value::Null) || pr["reviewDecision"] == "APPROVED")
        && commit["oid"] == d.sha
        && (commit.get("statusCheckRollup") == Some(&Value::Null)
            || commit["statusCheckRollup"]["state"] == "SUCCESS")
}

fn user_exception(pull: &Pull, d: &Details) -> Option<u64> {
    if !d
        .base
        .bytes()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
    {
        return None;
    }
    let rules = gh(&[&format!("repos/{}/rules/branches/{}", pull.repo, d.base)])?;
    let id = update_rule(&serde_json::from_str(&rules).ok()?)?;
    let rule = gh(&[
        &format!("repos/{}/rulesets/{id}", pull.repo),
        "--jq",
        "{id,enforcement,bypass_actors}",
    ])?;
    let (owner, name) = pull.repo.split_once('/')?;
    const QUERY:&str = "query=query($owner:String!, $name:String!, $number:Int!) {
        viewer { login databaseId }
        repository(owner:$owner,name:$name) {
            pullRequest(number:$number) {
                baseRefName baseRef { branchProtectionRule {id} } headRefOid mergeStateStatus reviewDecision
                commits(last:1) { nodes { commit { oid statusCheckRollup {state} } } }
            }
        }
    }";
    let graph = gh(&[
        "graphql",
        "-f",
        QUERY,
        "-f",
        &format!("owner={owner}"),
        "-f",
        &format!("name={name}"),
        "-F",
        &format!("number={}", pull.number),
    ])?;
    matches_exception(
        d,
        id,
        &serde_json::from_str(&rule).ok()?,
        &serde_json::from_str(&graph).ok()?,
    )
    .then_some(id)
}

// A newly pushed head can still be waiting on GitHub's mergeability check.
// Retry the read once. Never repeat a merge or retry a denied operation.
fn resolve_status(mut read: impl FnMut() -> Result<Details>, delay: Duration) -> Result<Details> {
    let first = read()?;
    if first.github_state != "unknown" {
        return Ok(first);
    }
    std::thread::sleep(delay);
    read()
}

pub(super) fn inspect(cwd: &str, pull: &Pull) -> Result<Details> {
    resolve_status(|| inspect_once(cwd, pull), Duration::from_secs(3))
}

fn inspect_once(cwd: &str, pull: &Pull) -> Result<Details> {
    if !Path::new(cwd).is_absolute() {
        return Err(ORIGIN);
    }
    let remote = run(
        "/usr/bin/git",
        &[
            "-C",
            cwd,
            "config",
            "--local",
            "--no-includes",
            "--get-all",
            "remote.origin.url",
        ],
    )
    .ok_or(ORIGIN)?;
    pull.verify_remote(&remote)?;
    let login = gh(&["user", "--jq", ".login"]).ok_or(LOOKUP)?;
    let projection="{id,number,state,merged,draft,mergeable,mergeable_state,title,repo:.base.repo.full_name,repo_id:.base.repo.id,base:.base.ref,branch:.head.label,sha:.head.sha}";
    let raw = gh(&[&pull.api(), "--jq", projection]).ok_or(LOOKUP)?;
    let mut d = details(
        pull,
        &serde_json::from_str(&raw).map_err(|_| LOOKUP)?,
        login,
    )?;
    if d.github_state == "blocked" {
        d.user_exception = user_exception(pull, &d);
    }
    Ok(d)
}

fn submit(
    pull: &Pull,
    expected: &Details,
    current: Details,
    send: impl FnOnce(&[&str]) -> Option<String>,
) -> Result<String> {
    if expected != &current || !current.allowed() {
        return Err(CHANGED);
    }
    // GitHub enforces the exact head SHA even if a push races the PUT.
    let result = send(&[
        "--method",
        "PUT",
        &format!("{}/merge", pull.api()),
        "-f",
        "merge_method=merge",
        "-f",
        &format!("sha={}", expected.sha),
    ])
    .ok_or(UNKNOWN)?;
    let response: Value = serde_json::from_str(&result).map_err(|_| UNKNOWN)?;
    if response["merged"] != true {
        return Err(UNKNOWN);
    }
    sha(&response["sha"]).ok_or(UNKNOWN)
}

pub(super) fn merge(cwd: &str, pull: &Pull, expected: &Details) -> Result<String> {
    submit(pull, expected, inspect(cwd, pull)?, gh)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn example() -> (Pull, Value) {
        (
            Pull::parse("https://github.com/Owner/Repo/pull/18").unwrap(),
            json!({"id":190,"repo_id":2,"number":18,"repo":"Owner/Repo","title":"Ship rooms",
                "state":"open","draft":false,"merged":false,"mergeable":true,"mergeable_state":"clean","base":"main","branch":"owner:rooms",
                "sha":"a".repeat(40)}),
        )
    }
    #[test]
    fn canonical_urls_require_one_matching_github_origin() {
        let (pull, _) = example();
        for remote in [
            "https://github.com/Owner/Repo.git",
            "git@github.com:owner/repo.git",
            "ssh://git@github.com/owner/repo",
        ] {
            pull.verify_remote(remote).unwrap();
        }
        for remote in [
            "https://github.com/other/repo.git",
            "https://example.com/owner/repo",
            "git@github.com:owner/repo.git\nurl",
            "https://github.com/owner/repo.git?query",
        ] {
            assert!(pull.verify_remote(remote).is_err());
        }
        for path in [
            "owner/repo/pull/0",
            "owner/repo/pull/01",
            "owner/repo/pull/2;echo",
            "owner/repo/pull/3?merge",
            "owner/../pull/1",
            "owner/{repo}/pull/1",
            "owner/repo/pull/2/merge",
            "owner//pull/1",
            "../repo/pull/3",
        ] {
            assert!(Pull::parse(&format!("https://github.com/{path}")).is_err());
        }
        assert!(Pull::parse("https://github.com.fake/owner/repo/pull/1").is_err());
    }
    #[test]
    fn malformed_closed_draft_or_conflicting_pulls_never_offer_a_merge() {
        let (p, data) = example();
        for (k, value) in [
            ("number", json!(19)),
            ("state", json!("closed")),
            ("draft", json!(true)),
            ("draft", Value::Null),
            ("merged", json!(true)),
            ("mergeable", json!(false)),
            ("base", json!("a\u{202e}b")),
            ("repo", json!("other/repo")),
            ("sha", json!("abc")),
        ] {
            let mut bad = data.clone();
            bad[k] = value;
            assert!(details(&p, &bad, "octo".into()).is_err(), "{k}");
        }
    }
    #[test]
    fn stale_revision_account_or_target_stops_before_the_put() {
        let (p, data) = example();
        let expected = details(&p, &data, "octo".into()).unwrap();
        for (key, value) in [
            ("mergeable_state", json!("blocked")),
            ("base", json!("production")),
            ("sha", json!("b".repeat(40))),
            ("repo_id", json!(123)),
            ("id", json!(444)),
            ("title", json!("New title")),
        ] {
            let mut changed = data.clone();
            changed[key] = value;
            let current = details(&p, &changed, "octo".into()).unwrap();
            assert_eq!(
                submit(&p, &expected, current, |_| panic!("sent a changed merge")),
                Err(CHANGED)
            );
        }
        let other = details(&p, &data, "other".into()).unwrap();
        assert_eq!(
            submit(&p, &expected, other, |_| panic!("changed account")),
            Err(CHANGED)
        );
    }
    #[test]
    fn only_an_explicit_exception_for_the_exact_update_rule_is_recognized() {
        let (pull, mut data) = example();
        data["mergeable_state"] = json!("blocked");
        let mut d = details(&pull, &data, "octo".into()).unwrap();
        assert!(!d.allowed());
        assert_eq!(
            submit(&pull, &d, d.clone(), |_| panic!("submitted blocked merge")),
            Err(CHANGED)
        );
        let mut rules =
            json!([{"ruleset_id":42,"ruleset_source_type":"Repository","type":"update"}]);
        assert_eq!(update_rule(&rules), Some(42));
        rules[0]["type"] = json!("required_status_checks");
        assert_eq!(update_rule(&rules), None);
        let rule = json!({"id":42,"enforcement":"active","bypass_actors":[{"actor_type":"User","actor_id":17,"bypass_mode":"always"}]});
        let graph = json!({"data":{"viewer":{"login":"octo","databaseId":17},"repository":{"pullRequest":{
            "mergeStateStatus":"BLOCKED","reviewDecision":null,"headRefOid":d.sha,
            "baseRefName":d.base,"baseRef":{"branchProtectionRule":null},
            "commits":{"nodes":[{"commit":{"oid":d.sha,"statusCheckRollup":null}}]}
        }}}});
        assert!(matches_exception(&d, 42, &rule, &graph));
        assert!(!matches_exception(&d, 43, &rule, &graph));
        for (path, v) in [
            ("/data/viewer/databaseId", json!(18)),
            (
                "/data/repository/pullRequest/baseRef/branchProtectionRule",
                json!({"id":2}),
            ),
            ("/data/repository/pullRequest/headRefOid", json!("z")),
            (
                "/data/repository/pullRequest/reviewDecision",
                json!("REVIEW_REQUIRED"),
            ),
            (
                "/data/repository/pullRequest/commits/nodes/0/commit/statusCheckRollup",
                json!({"state":"FAILURE"}),
            ),
            (
                "/data/repository/pullRequest/commits/nodes/0/commit/statusCheckRollup",
                json!({"state":"PENDING"}),
            ),
        ] {
            let mut changed = graph.clone();
            *changed.pointer_mut(path).unwrap() = v;
            assert!(!matches_exception(&d, 42, &rule, &changed), "{path}");
        }
        let before = d.clone();
        d.user_exception = Some(42);
        assert!(d.allowed());
        assert_eq!(
            submit(&pull, &d, before, |_| panic!(
                "submitted without the exception"
            )),
            Err(CHANGED)
        );
    }

    #[test]
    fn unresolved_or_unhealthy_github_status_fails_closed() {
        let (pull, mut data) = example();
        for status in ["unknown", "behind", "unstable", "draft", "new_status"] {
            data["mergeable_state"] = json!(status);
            assert!(!details(&pull, &data, "octo".into()).unwrap().allowed());
        }
        data["mergeable_state"] = json!("clean");
        data["mergeable"] = Value::Null;
        assert!(!details(&pull, &data, "octo".into()).unwrap().allowed());
    }

    #[test]
    fn retry_only_an_unresolved_read_and_only_once() {
        let (pull, mut data) = example();
        for (initial, second, reads, allowed) in [
            ("unknown", "clean", 2, true),
            ("unknown", "unknown", 2, false),
            ("blocked", "clean", 1, false),
            ("unstable", "clean", 1, false),
            ("clean", "unknown", 1, true),
        ] {
            let mut count = 0;
            let d = resolve_status(
                || {
                    count += 1;
                    data["mergeable_state"] = json!(if count == 1 { initial } else { second });
                    details(&pull, &data, "octo".into())
                },
                Duration::ZERO,
            )
            .unwrap();
            assert_eq!(count, reads);
            assert_eq!(d.allowed(), allowed);
        }
    }

    #[test]
    fn sends_only_a_sha_pinned_put_and_requires_a_confirmed_merge() {
        let (p, data) = example();
        let d = details(&p, &data, "octo".into()).unwrap();
        let merged = "f".repeat(40);
        let response = submit(&p, &d, d.clone(), |args| {
            assert_eq!(
                args,
                [
                    "--method",
                    "PUT",
                    "repos/owner/repo/pulls/18/merge",
                    "-f",
                    "merge_method=merge",
                    "-f",
                    &format!("sha={}", "a".repeat(40))
                ]
            );
            Some(json!({"merged":true,"sha":merged}).to_string())
        });
        assert_eq!(response, Ok(merged));
        for bad in [
            None,
            Some("{}".into()),
            Some(json!({"merged":false}).to_string()),
            Some(json!({"merged":true,"sha":"bad"}).to_string()),
        ] {
            assert_eq!(submit(&p, &d, d.clone(), |_| bad), Err(UNKNOWN));
        }
    }
}
