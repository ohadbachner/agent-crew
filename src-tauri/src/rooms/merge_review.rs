//! Read-only view of the exact commit a merge card would submit. Only the
//! verified local window can ask, and only for a request that is on screen.
//! Code and comments stay in that window. They never enter the room.
use super::merge_github::{gh_up_to, Details, Pull, CHANGED};
use super::*;
mod contributors;

const LOOKUP: &str = "Could not read the changes. Review them on GitHub.";
const NO_PREVIEW: &str = "No preview for this file. Open it on GitHub.";
const TOO_LARGE: &str = "Too large to show here. Open it on GitHub.";
const INCOMPLETE: &str = "GitHub returned only part of this file. Open it on GitHub.";
const PAGE: usize = 100;
const PAGES: usize = 3;
const PAGE_BYTES: u64 = 8 << 20;
const FILE_LINES: usize = 3000;
const ALL_LINES: usize = 20_000;
const LINE_CHARS: usize = 1000;

#[derive(Serialize, PartialEq, Debug)]
struct Line {
    kind: &'static str,
    old: Option<u64>,
    new: Option<u64>,
    text: String,
}

#[derive(Serialize, PartialEq, Debug)]
struct File {
    // Never match commits using a shortened or escaped display name.
    #[serde(skip)]
    raw_path: String,
    path: String,
    previous: Option<String>,
    status: String,
    additions: u64,
    deletions: u64,
    lines: Option<Vec<Line>>,
    note: Option<&'static str>,
}

#[derive(Serialize, PartialEq, Debug)]
pub(super) struct Check {
    pub name: String,
    pub state: &'static str,
}

#[derive(Serialize, PartialEq, Debug)]
struct Comment {
    by: String,
    path: Option<String>,
    line: Option<u64>,
    text: String,
}

#[derive(Serialize, Debug)]
pub struct Review {
    sha: String,
    files: Vec<File>,
    /// Files left out of the list. None when GitHub did not say how many.
    more: Option<u64>,
    checks: Option<Vec<Check>>,
    comments: Option<Vec<Comment>>,
    people: Option<contributors::People>,
}

// Reviewed code can hide its meaning with direction marks and invisible
// characters, or push it past the edge of a very long line. Show both.
fn visible(s: &str, max: usize, newlines: bool) -> String {
    let mut out = String::with_capacity(s.len().min(max));
    let mut chars = s.chars();
    for c in chars.by_ref().take(max) {
        if c == '\t' || (newlines && c == '\n') {
            out.push(c);
        } else if c.is_control()
            || matches!(c, '\u{ad}' | '\u{61c}' | '\u{180e}' | '\u{200b}'..='\u{200f}'
                | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}'
                | '\u{e0000}'..='\u{e007f}')
        {
            out.push_str(&format!("⟨U+{:04X}⟩", c as u32));
        } else {
            out.push(c);
        }
    }
    let hidden = chars.count();
    if hidden > 0 {
        out.push_str(&format!(" … {hidden} more characters"));
    }
    out
}

fn start(range: &str, sign: char) -> Option<u64> {
    range
        .strip_prefix(sign)?
        .split(',')
        .next()?
        .parse::<u64>()
        .ok()
}

// Returns None for anything that is not a well-formed patch.
fn parse_patch(patch: &str) -> Option<Vec<Line>> {
    let (mut old, mut new, mut lines) = (0, 0, vec![]);
    for (i, raw) in patch.split('\n').enumerate() {
        let mut line = |kind, o: Option<u64>, n: Option<u64>, text: &str| {
            lines.push(Line {
                kind,
                old: o,
                new: n,
                text: visible(text, LINE_CHARS, false),
            })
        };
        match raw.chars().next() {
            Some('@') => {
                let mut parts = raw.strip_prefix("@@ ")?.split(' ');
                old = start(parts.next()?, '-')?;
                new = start(parts.next()?, '+')?;
                line("hunk", None, None, raw);
            }
            _ if i == 0 => return None,
            Some('+') => {
                line("add", None, Some(new), &raw[1..]);
                new += 1;
            }
            Some('-') => {
                line("del", Some(old), None, &raw[1..]);
                old += 1;
            }
            Some(' ') => {
                line("same", Some(old), Some(new), &raw[1..]);
                old += 1;
                new += 1;
            }
            Some('\\') => {}
            _ => return None,
        }
    }
    Some(lines)
}

fn parse_file(v: &Value, sha: &str, budget: &mut usize) -> Result<File, &'static str> {
    // GitHub names the commit each file was read from. A push between the
    // card and this lookup must never show other code under the old commit.
    // A removed file carries its last commit instead. The identity read after
    // the list vouches for it.
    if v["ref"] != sha && v["status"] != "removed" {
        return Err(CHANGED);
    }
    let path = |v: &Value| v.as_str().map(|s| visible(s, 1000, false));
    let (additions, deletions) = (
        v["additions"].as_u64().ok_or(LOOKUP)?,
        v["deletions"].as_u64().ok_or(LOOKUP)?,
    );
    let (lines, note) = match v["patch"].as_str() {
        None => (None, Some(NO_PREVIEW)),
        Some(p) => {
            let count = p.split('\n').count();
            if count > FILE_LINES || count > *budget {
                (None, Some(TOO_LARGE))
            } else {
                let lines = parse_patch(p);
                let total = |kind| lines.iter().flatten().filter(|l| l.kind == kind).count() as u64;
                if total("add") == additions && total("del") == deletions {
                    *budget -= count;
                    (lines, None)
                } else {
                    (None, Some(INCOMPLETE))
                }
            }
        }
    };
    Ok(File {
        raw_path: v["filename"].as_str().ok_or(LOOKUP)?.into(),
        path: path(&v["filename"]).ok_or(LOOKUP)?,
        previous: path(&v["previous"]),
        status: path(&v["status"]).ok_or(LOOKUP)?,
        additions,
        deletions,
        lines,
        note,
    })
}

fn check(v: &Value) -> Option<Check> {
    let (name, state) = match v["__typename"].as_str()? {
        "CheckRun" => (
            v["name"].as_str()?,
            if v["status"] != "COMPLETED" {
                "running"
            } else {
                match v["conclusion"].as_str() {
                    Some("SUCCESS") => "passed",
                    Some("NEUTRAL" | "SKIPPED") => "skipped",
                    _ => "failed",
                }
            },
        ),
        "StatusContext" => (
            v["context"].as_str()?,
            match v["state"].as_str()? {
                "SUCCESS" => "passed",
                "PENDING" | "EXPECTED" => "running",
                _ => "failed",
            },
        ),
        _ => return None,
    };
    Some(Check {
        name: visible(name, 200, false),
        state,
    })
}

// A partial list would look complete, so it counts as unread.
fn nodes(v: &Value) -> Option<&Vec<Value>> {
    if v["pageInfo"]["hasNextPage"] != false {
        return None;
    }
    v["nodes"].as_array()
}

fn checks(pr: &Value, sha: &str) -> Option<Vec<Check>> {
    let commit = &pr["commits"]["nodes"][0]["commit"];
    if commit["oid"] != sha {
        return None;
    }
    match commit.get("statusCheckRollup")? {
        Value::Null => Some(vec![]),
        rollup => nodes(&rollup["contexts"])?.iter().map(check).collect(),
    }
}

fn comments(pr: &Value) -> Option<Vec<Comment>> {
    let by = |v: &Value| visible(v["author"]["login"].as_str().unwrap_or("ghost"), 80, false);
    let mut found = vec![];
    for r in nodes(&pr["latestReviews"])? {
        let text = r["body"].as_str()?.trim();
        let asked = r["state"] == "CHANGES_REQUESTED";
        if !text.is_empty() || asked {
            found.push(Comment {
                by: by(r),
                path: None,
                line: None,
                text: match (asked, text) {
                    (true, "") => "Requested changes.".into(),
                    (true, t) => format!("Requested changes. {}", visible(t, 4000, true)),
                    (_, t) => visible(t, 4000, true),
                },
            });
        }
    }
    for t in nodes(&pr["reviewThreads"])? {
        if t["isResolved"] == true {
            continue;
        }
        for c in nodes(&t["comments"])? {
            found.push(Comment {
                by: by(c),
                path: Some(visible(t["path"].as_str()?, 1000, false)),
                line: t["line"].as_u64(),
                text: visible(c["body"].as_str()?, 4000, true),
            });
        }
    }
    Some(found)
}

const QUERY: &str = "query=query($owner:String!, $name:String!, $number:Int!) {
    repository(owner:$owner,name:$name) { pullRequest(number:$number) {
        changedFiles headRefOid baseRefName author {login}
        history:commits(last:100) { pageInfo {hasPreviousPage} nodes { commit {
            oid messageHeadline parents {totalCount}
            authors(first:10) { pageInfo {hasNextPage} nodes {name user {login}} }
            signature {isValid state signer {login}}
        } } }
        commits(last:1) { nodes { commit { oid statusCheckRollup { contexts(first:100) {
            pageInfo {hasNextPage}
            nodes { __typename ... on CheckRun {name status conclusion} ... on StatusContext {context state} }
        } } } } }
        latestReviews(first:50) { pageInfo {hasNextPage} nodes { author {login} state body commit {oid} } }
        reviewThreads(first:100) { pageInfo {hasNextPage} nodes { isResolved path line
            comments(first:20) { pageInfo {hasNextPage} nodes { author {login} body } }
        } }
    } }
}";
const FILES: &str = "[.[]|{filename,previous:.previous_filename,status,additions,deletions,patch,ref:(.contents_url|split(\"ref=\")[1])}]";

const IDENTITY: &str =
    "{id,repo_id:.base.repo.id,base:.base.ref,sha:.head.sha,open:(.state==\"open\")}";

fn graph(pull: &Pull, get: &impl Fn(&[&str]) -> Option<String>) -> Option<Value> {
    let (owner, name) = pull.repo.split_once('/')?;
    let raw = get(&[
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
    serde_json::from_str(&raw).ok()
}

/// Nothing if GitHub did not answer in full, or about another commit.
pub(super) fn read_checks(pull: &Pull, sha: &str) -> Option<Vec<Check>> {
    let answer = graph(pull, &|args: &[&str]| gh_up_to(args, PAGE_BYTES))?;
    checks(&answer["data"]["repository"]["pullRequest"], sha)
}

fn list(
    pull: &Pull,
    sha: &str,
    get: &impl Fn(&[&str]) -> Option<String>,
) -> Result<(Vec<File>, bool), &'static str> {
    let (mut files, mut budget) = (vec![], ALL_LINES);
    for page in 1..=PAGES {
        let route = format!("{}/files?per_page={PAGE}&page={page}", pull.api());
        let raw = get(&[&route, "--jq", FILES]).ok_or(LOOKUP)?;
        let items: Vec<Value> = serde_json::from_str(&raw).map_err(|_| LOOKUP)?;
        for item in &items {
            files.push(parse_file(item, sha, &mut budget)?);
        }
        if items.len() < PAGE {
            return Ok((files, false));
        }
    }
    Ok((files, true))
}

fn read(
    pull: &Pull,
    card: &Details,
    get: impl Fn(&[&str]) -> Option<String> + Sync,
) -> Result<Review, &'static str> {
    let (listed, graph) = std::thread::scope(|s| {
        let graph = s.spawn(|| graph(pull, &get));
        (
            list(pull, &card.sha, &get),
            graph.join().ok().flatten().unwrap_or_default(),
        )
    });
    let (files, full) = listed?;
    let pr = &graph["data"]["repository"]["pullRequest"];
    let people = if graph["errors"].is_null() {
        contributors::read(pr, pull, card, &files, &get)
    } else {
        None
    };
    // The same head shows other changes once the pull request targets another
    // branch. Confirm the card's identity last, after everything was read.
    let now = get(&[&pull.api(), "--jq", IDENTITY]).ok_or(LOOKUP)?;
    let now: Value = serde_json::from_str(&now).map_err(|_| LOOKUP)?;
    if now
        != json!({"id":card.pr_id,"repo_id":card.repo_id,"base":card.base,"sha":card.sha,"open":true})
    {
        return Err(CHANGED);
    }
    let more = if full {
        pr["changedFiles"]
            .as_u64()
            .map(|n| n.saturating_sub(files.len() as u64))
    } else {
        Some(0)
    };
    Ok(Review {
        sha: card.sha.clone(),
        files,
        more,
        checks: checks(pr, &card.sha),
        comments: comments(pr),
        people,
    })
}

fn open_card(
    hub: &Hub,
    id: &str,
    audience: &[(String, String)],
    request: &str,
    sha: &str,
) -> Result<(Pull, Details), &'static str> {
    let mut rooms = hub.0.lock().map_err(|_| OFFLINE)?;
    rooms.expire();
    verify_audience(&rooms, id, audience)?;
    let room = rooms.0.iter().find(|r| r.id == id).ok_or(OFFLINE)?;
    room.reviewable(request, sha)
}

// The room stays usable while GitHub answers, so the card can be paused,
// expired, decided or handed to another chat meanwhile. Check it again.
fn review_card(
    hub: &Hub,
    id: &str,
    audience: &[(String, String)],
    request: &str,
    sha: &str,
    get: impl Fn(&[&str]) -> Option<String> + Sync,
) -> Result<Review, &'static str> {
    let card = open_card(hub, id, audience, request, sha)?;
    let review = read(&card.0, &card.1, get)?;
    if open_card(hub, id, audience, request, sha)? != card {
        return Err(CHANGED);
    }
    if let (Some(list), Ok(mut rooms)) = (&review.checks, hub.0.lock()) {
        if let Some(room) = rooms.0.iter_mut().find(|r| r.id == id) {
            room.card_checks(request, sha, list);
            rooms.save();
        }
    }
    Ok(review)
}

#[tauri::command]
pub async fn mission_merge_review(
    window: WebviewWindow,
    hub: State<'_, Hub>,
    id: String,
    audience: Vec<(String, String)>,
    request: String,
    sha: String,
) -> Result<Review, &'static str> {
    if !approvals::trusted_window(&window) || window.try_state::<Ready>().is_none() {
        return Err(OFFLINE);
    }
    let hub = hub.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        review_card(&hub, &id, &audience, &request, &sha, |args| {
            gh_up_to(args, PAGE_BYTES)
        })
    })
    .await
    .map_err(|_| LOOKUP)?
}

#[cfg(test)]
mod tests {
    use super::*;

    const PATCH: &str =
        "@@ -1,3 +1,3 @@ fn total\n same\n-old\n+new\n end\n\\ No newline at end of file";
    fn sha() -> String {
        "a".repeat(40)
    }
    fn file(patch: Value) -> Value {
        json!({"filename":"src/cart.ts","previous":null,"status":"modified",
            "additions":1,"deletions":1,"patch":patch,"ref":sha()})
    }
    fn pr() -> Value {
        let page = json!({"hasNextPage":false});
        json!({"changedFiles":1,
            "commits":{"nodes":[{"commit":{"oid":sha(),"statusCheckRollup":{"contexts":{"pageInfo":page,"nodes":[
                {"__typename":"CheckRun","name":"test","status":"COMPLETED","conclusion":"SUCCESS"},
                {"__typename":"CheckRun","name":"lint","status":"COMPLETED","conclusion":"TIMED_OUT"},
                {"__typename":"CheckRun","name":"e2e","status":"IN_PROGRESS","conclusion":null},
                {"__typename":"CheckRun","name":"docs","status":"COMPLETED","conclusion":"SKIPPED"},
                {"__typename":"StatusContext","context":"deploy","state":"ERROR"}]}}}}]},
            "latestReviews":{"pageInfo":page,"nodes":[
                {"author":{"login":"dana"},"state":"CHANGES_REQUESTED","body":""},
                {"author":{"login":"lee"},"state":"APPROVED","body":""}]},
            "reviewThreads":{"pageInfo":page,"nodes":[
                {"isResolved":true,"path":"a.ts","line":1,"comments":{"pageInfo":page,"nodes":[{"author":null,"body":"done"}]}},
                {"isResolved":false,"path":"src/cart.ts","line":2,"comments":{"pageInfo":page,"nodes":[{"author":null,"body":"Why?"}]}}]}})
    }
    fn card() -> Details {
        Details {
            title: "Fix cart".into(),
            base: "main".into(),
            sha: sha(),
            branch: "team:fix".into(),
            account: "dana".into(),
            repo_id: 2,
            pr_id: 70,
            github_state: "clean".into(),
            user_exception: None,
        }
    }
    fn identity() -> Value {
        json!({"id":70,"repo_id":2,"base":"main","sha":sha(),"open":true})
    }
    fn github(files: Value, pr: Value, now: Value) -> impl Fn(&[&str]) -> Option<String> + Sync {
        move |args| {
            Some(match args[0] {
                "graphql" => json!({"data":{"repository":{"pullRequest":pr}}}).to_string(),
                "repos/team/shop/pulls/7" => now.to_string(),
                route => {
                    assert!(route.starts_with("repos/team/shop/pulls/7/files?"));
                    files.to_string()
                }
            })
        }
    }
    fn pull() -> Pull {
        Pull::parse("https://github.com/team/shop/pull/7").unwrap()
    }
    fn answer(files: Value, pr: Value) -> Result<Review, &'static str> {
        read(&pull(), &card(), github(files, pr, identity()))
    }

    #[test]
    fn patches_keep_both_line_numbers() {
        let lines = parse_patch(PATCH).unwrap();
        let seen: Vec<_> = lines
            .iter()
            .map(|l| (l.kind, l.old, l.new, l.text.as_str()))
            .collect();
        assert_eq!(
            seen,
            [
                ("hunk", None, None, "@@ -1,3 +1,3 @@ fn total"),
                ("same", Some(1), Some(1), "same"),
                ("del", Some(2), None, "old"),
                ("add", None, Some(2), "new"),
                ("same", Some(3), Some(3), "end"),
            ]
        );
        for bad in ["", "+added", "@@ nonsense @@\n+x", "@@ -1 +1 @@\nplain"] {
            assert_eq!(parse_patch(bad), None);
        }
    }

    #[test]
    fn hidden_characters_and_cut_lines_are_visible() {
        assert_eq!(
            visible("a\u{202e}b\u{200b}\r", 9, false),
            "a⟨U+202E⟩b⟨U+200B⟩⟨U+000D⟩"
        );
        assert_eq!(visible("\tok\n", 9, true), "\tok\n");
        assert_eq!(visible("abcdef", 4, false), "abcd … 2 more characters");
    }

    #[test]
    fn a_push_never_shows_other_code_under_the_requested_commit() {
        let mut moved = file(json!(PATCH));
        moved["ref"] = json!("b".repeat(40));
        assert_eq!(answer(json!([moved]), pr()).unwrap_err(), CHANGED);
    }

    #[test]
    fn a_retargeted_closed_or_unconfirmed_pull_request_is_never_shown() {
        let mut gone = file(json!("@@ -1 +0,0 @@\n-old"));
        gone["status"] = json!("removed");
        gone["additions"] = json!(0);
        gone["ref"] = json!("b".repeat(40));
        let files = json!([gone]);
        assert!(answer(files.clone(), pr()).unwrap().files[0]
            .lines
            .is_some());
        for (key, value) in [
            ("base", json!("release")),
            ("sha", json!("b".repeat(40))),
            ("id", json!(71)),
            ("repo_id", json!(3)),
            ("open", json!(false)),
        ] {
            let mut now = identity();
            now[key] = value;
            let result = read(&pull(), &card(), github(files.clone(), pr(), now));
            assert_eq!(result.unwrap_err(), CHANGED, "{key}");
        }
        let get = github(files, pr(), identity());
        let offline = |args: &[&str]| (args[0] != pull().api()).then(|| get(args)).flatten();
        assert_eq!(read(&pull(), &card(), offline).unwrap_err(), LOOKUP);
    }

    #[test]
    fn a_card_that_closes_during_the_read_returns_nothing() {
        use super::super::tests::paired;
        for change in ["none", "pause", "reject", "seat", "disconnect"] {
            let (mut rooms, _, _) = paired();
            let request = rooms.0[0].ready_card(pull(), card());
            let id = rooms.0[0].id.clone();
            let audience: Vec<_> = rooms.0[0]
                .members
                .iter()
                .map(|m| (m.name.clone(), m.chat.session.id.clone()))
                .collect();
            let hub = Hub(
                Arc::new(Mutex::new(rooms)),
                Arc::default(),
                Default::default(),
            );
            let get = github(json!([file(json!(PATCH))]), pr(), identity());
            let result = review_card(&hub, &id, &audience, &request, &sha(), |args| {
                if args[0] == pull().api() {
                    let room = &mut hub.0.lock().unwrap().0[0];
                    match change {
                        "pause" => room.paused = true,
                        "reject" => drop(room.decide_merge(&request, "", false).unwrap()),
                        "seat" => room.members[0].chat.session.id = "another".into(),
                        "disconnect" => room.members[0].connected = false,
                        _ => {}
                    }
                }
                get(args)
            });
            assert_eq!(result.is_ok(), change == "none", "{change}");
        }
    }

    #[test]
    fn files_that_cannot_be_shown_whole_say_so() {
        let mut short = file(json!(PATCH));
        short["additions"] = json!(9);
        let mut long = file(json!(format!("@@ -0,0 +1 @@{}", "\n+x".repeat(FILE_LINES))));
        long["additions"] = json!(FILE_LINES);
        long["deletions"] = json!(0);
        let review = answer(
            json!([file(Value::Null), short, long, file(json!(PATCH))]),
            pr(),
        )
        .unwrap();
        let notes: Vec<_> = review
            .files
            .iter()
            .map(|f| (f.lines.is_some(), f.note))
            .collect();
        assert_eq!(
            notes,
            [
                (false, Some(NO_PREVIEW)),
                (false, Some(INCOMPLETE)),
                (false, Some(TOO_LARGE)),
                (true, None)
            ]
        );
        assert_eq!(review.more, Some(0));
    }

    #[test]
    fn checks_and_open_comments_are_reported() {
        let review = answer(json!([file(json!(PATCH))]), pr()).unwrap();
        let checks: Vec<_> = review.checks.unwrap().iter().map(|c| c.state).collect();
        assert_eq!(checks, ["passed", "failed", "running", "skipped", "failed"]);
        let comments = review.comments.unwrap();
        assert_eq!(comments.len(), 2);
        assert_eq!(
            (comments[0].by.as_str(), comments[0].text.as_str()),
            ("dana", "Requested changes.")
        );
        assert_eq!(
            (comments[1].by.as_str(), comments[1].line),
            ("ghost", Some(2))
        );
    }

    #[test]
    fn unread_is_never_reported_as_none() {
        let review = answer(json!([]), Value::Null).unwrap();
        assert!(review.checks.is_none() && review.comments.is_none());
        let mut none = pr();
        none["commits"]["nodes"][0]["commit"]["statusCheckRollup"] = Value::Null;
        none["reviewThreads"]["pageInfo"]["hasNextPage"] = json!(true);
        let review = answer(json!([]), none).unwrap();
        assert_eq!(review.checks, Some(vec![]));
        assert_eq!(review.comments, None);
    }

    #[test]
    fn a_very_long_list_says_how_many_files_are_missing() {
        let page = json!(vec![file(json!(PATCH)); PAGE]);
        let mut many = pr();
        many["changedFiles"] = json!(340);
        assert_eq!(answer(page.clone(), many).unwrap().more, Some(40));
        assert_eq!(answer(page, Value::Null).unwrap().more, None);
    }

    // Read only. Run by hand: PULL=<url> SHA=<head> cargo test real_pull -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_pull() {
        let pull = Pull::parse(&std::env::var("PULL").unwrap()).unwrap();
        let sha = std::env::var("SHA").unwrap();
        let started = std::time::Instant::now();
        let get = |args: &[&str]| gh_up_to(args, PAGE_BYTES);
        let now: Value =
            serde_json::from_str(&get(&[&pull.api(), "--jq", IDENTITY]).unwrap()).unwrap();
        let card = Details {
            sha,
            base: std::env::var("BASE")
                .ok()
                .filter(|b| !b.is_empty())
                .unwrap_or(now["base"].as_str().unwrap().into()),
            repo_id: now["repo_id"].as_u64().unwrap(),
            pr_id: now["id"].as_u64().unwrap(),
            ..card()
        };
        let r = read(&pull, &card, get).unwrap();
        println!(
            "{} files, {} shown, {} lines, more {:?}, checks {:?}, comments {:?}, {} KB, {:?}",
            r.files.len(),
            r.files.iter().filter(|f| f.lines.is_some()).count(),
            r.files
                .iter()
                .flat_map(|f| f.lines.iter().flatten())
                .count(),
            r.more,
            r.checks.as_ref().map(Vec::len),
            r.comments.as_ref().map(Vec::len),
            serde_json::to_string(&r).unwrap().len() / 1024,
            started.elapsed()
        );
        for f in r.files.iter().filter(|f| f.lines.is_none()) {
            println!("  {} {:?}", f.path, f.note);
        }
    }
}
