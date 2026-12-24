//! Attribution is for display only. Author names are commit metadata.
//! GitHub's signature check applies to the commit, never to individual credits.
use super::*;

// Limit both GitHub requests and concurrent CLI processes. The rest of the
// commit list is useful even when file history cannot be retrieved.
const FILE_LOOKUPS: usize = 12;
const CONCURRENT: usize = 4;

#[derive(Serialize, Debug)]
pub(super) struct People {
    opened: Option<String>,
    reviewers: Option<Vec<Reviewer>>,
    commits: Vec<Commit>,
    earlier: bool,
}

#[derive(Serialize, Debug)]
struct Reviewer {
    by: String,
    state: String,
    current: bool,
}

#[derive(Serialize, Debug)]
struct Commit {
    sha: String,
    title: String,
    authors: Vec<String>,
    signature: &'static str,
    signer: Option<String>,
    // Indices in this exact diff. None means unknown, not zero matches.
    files: Option<Vec<usize>>,
    #[serde(skip)]
    merge: bool,
}

fn login(actor: &Value) -> Option<String> {
    Some(format!("@{}", visible(actor["login"].as_str()?, 80, false)))
}

fn commit(node: &Value) -> Option<Commit> {
    let v = &node["commit"];
    let sha = v["oid"].as_str()?;
    if sha.len() != 40 || !sha.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let mut authors = Vec::new();
    for a in v["authors"]["nodes"].as_array()? {
        authors.push(
            login(&a["user"])
                .or_else(|| {
                    let name = a["name"].as_str()?.trim();
                    (!name.is_empty() && !name.contains('@')).then(|| visible(name, 80, false))
                })
                .unwrap_or_else(|| "Unknown author".into()),
        );
    }
    if v["authors"]["pageInfo"]["hasNextPage"] != false {
        authors.push("Other contributors".into());
    }
    let sig = &v["signature"];
    let signature = match v.get("signature") {
        Some(Value::Null) => "unsigned",
        Some(_) if sig["isValid"] == true && sig["state"] == "VALID" => "verified",
        Some(_) if sig["isValid"].is_boolean() => "unverified",
        _ => "unknown",
    };
    Some(Commit {
        sha: sha.into(),
        title: visible(v["messageHeadline"].as_str()?, 240, false),
        authors,
        signature,
        signer: if signature == "verified" {
            login(&sig["signer"])
        } else {
            None
        },
        merge: v["parents"]["totalCount"].as_u64()? > 1,
        files: None,
    })
}

fn paths(
    pull: &Pull,
    sha: &str,
    files: &[File],
    get: &impl Fn(&[&str]) -> Option<String>,
) -> Option<Vec<usize>> {
    let route = format!("repos/{}/commits/{sha}?per_page=100", pull.repo);
    let raw = get(&[&route, "--jq", "{sha,paths:[.files[]|.filename]}"])?;
    let data: Value = serde_json::from_str(&raw).ok()?;
    let changed = data["paths"].as_array()?;
    // Exactly a full page might be truncated. Don't suggest it was complete.
    if data["sha"] != sha || changed.len() >= 100 {
        return None;
    }
    let paths: std::collections::HashSet<&str> =
        changed.iter().map(Value::as_str).collect::<Option<_>>()?;
    Some(
        files
            .iter()
            .enumerate()
            .filter_map(|(i, f)| paths.contains(f.raw_path.as_str()).then_some(i))
            .collect(),
    )
}

pub(super) fn read(
    pr: &Value,
    pull: &Pull,
    card: &Details,
    files: &[File],
    get: &(impl Fn(&[&str]) -> Option<String> + Sync),
) -> Option<People> {
    if pr["headRefOid"] != card.sha || pr["baseRefName"] != card.base {
        return None;
    }
    let history = &pr["history"];
    let earlier = history["pageInfo"]["hasPreviousPage"].as_bool()?;
    let mut commits: Vec<_> = history["nodes"]
        .as_array()?
        .iter()
        .rev()
        .map(commit)
        .collect::<Option<_>>()?;
    if commits.first()?.sha != card.sha {
        return None;
    }
    let reviewers = nodes(&pr["latestReviews"]).and_then(|list| {
        list.iter()
            .map(|r| {
                Some(Reviewer {
                    by: login(&r["author"]).unwrap_or_else(|| "Unknown reviewer".into()),
                    state: visible(r["state"].as_str()?, 40, false),
                    current: r["commit"]["oid"] == card.sha,
                })
            })
            .collect()
    });
    // Merge commits compare whole branches. Don't credit their author with
    // all the work on the other branch. Keep the per-file lookup optional.
    if !files.is_empty() {
        let start = std::time::Instant::now();
        for batch in commits
            .chunks_mut(CONCURRENT)
            .take(FILE_LOOKUPS / CONCURRENT)
        {
            if start.elapsed() >= Duration::from_secs(4) {
                break;
            }
            std::thread::scope(|s| {
                for c in batch.iter_mut().filter(|c| !c.merge) {
                    s.spawn(|| c.files = paths(pull, &c.sha, files, get));
                }
            });
        }
    }
    Some(People {
        opened: login(&pr["author"]),
        reviewers,
        commits,
        earlier,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sha() -> String {
        "a".repeat(40)
    }
    fn pull() -> Pull {
        Pull::parse("https://github.com/team/store/pull/1").unwrap()
    }
    fn card() -> Details {
        Details {
            title: "Change".into(),
            base: "main".into(),
            sha: sha(),
            branch: "patch".into(),
            account: "merger".into(),
            repo_id: 3,
            pr_id: 4,
            github_state: "clean".into(),
            user_exception: None,
        }
    }
    fn node() -> Value {
        json!({"commit":{"oid":sha(),"parents":{"totalCount":1},"messageHeadline":"Change\u{202e} totals",
            "authors":{"pageInfo":{"hasNextPage":false},"nodes":[
                {"name":"Sam","user":{"login":"sam"}},{"name":"Claude","user":{"login":"claude"}},
                {"name":"me@example.org","user":null} ]},
            "signature":{"state":"VALID","isValid":true,"signer":{"login":"bot"}}}})
    }
    fn pr() -> Value {
        json!({"headRefOid":sha(),"baseRefName":"main","author":{"login":"opener"},
            "history":{"pageInfo":{"hasPreviousPage":false},"nodes":[node()]},
            "latestReviews":{"pageInfo":{"hasNextPage":false},"nodes":[
                {"author":{"login":"reviewer"},"state":"APPROVED","commit":{"oid":"b".repeat(40)}},
                {"author":null,"state":"COMMENTED","commit":{"oid":sha()}}]}})
    }
    fn file(path: &str) -> File {
        parse_file(
            &json!({"filename":path,"status":"modified","ref":sha(),"additions":1,"deletions":0}),
            &sha(),
            &mut 10,
        )
        .unwrap()
    }

    #[test]
    fn git_credits_reviewers_and_verified_signers_are_distinct() {
        let files = [file("src/total.ts"), file("src/order.ts")];
        let people = read(&pr(), &pull(), &card(), &files, &|args| {
            assert_eq!(
                args[0],
                format!("repos/team/store/commits/{}?per_page=100", sha())
            );
            Some(json!({"sha":sha(),"paths":["src/order.ts"]}).to_string())
        })
        .unwrap();
        let c = &people.commits[0];
        assert_eq!(c.files, Some(vec![1]));
        assert_eq!(c.authors, ["@sam", "@claude", "Unknown author"]);
        assert_eq!(c.title, "Change⟨U+202E⟩ totals");
        assert_eq!(c.signature, "verified");
        assert_eq!(c.signer.as_deref(), Some("@bot"));
        assert_eq!(people.opened.as_deref(), Some("@opener"));
        let reviewers = people.reviewers.unwrap();
        assert_eq!(reviewers[0].by, "@reviewer");
        assert!(!reviewers[0].current);
        assert!(reviewers[1].current);
        assert!(!serde_json::to_string(&files).unwrap().contains("raw_path"));
    }

    #[test]
    fn absent_invalid_or_incomplete_signatures_never_name_a_signer() {
        let mut n = node();
        for (sig, expected) in [
            (Value::Null, "unsigned"),
            (json!({}), "unknown"),
            (
                json!({"isValid":false,"state":"VALID","signer":{"login":"bot"}}),
                "unverified",
            ),
            (
                json!({"isValid":true,"state":"EXPIRED_KEY","signer":{"login":"bot"}}),
                "unverified",
            ),
        ] {
            n["commit"]["signature"] = sig;
            let c = commit(&n).unwrap();
            assert_eq!(c.signature, expected);
            assert_eq!(c.signer, None);
        }
    }

    #[test]
    fn mismatched_heads_and_untrusted_routes_never_start_lookups() {
        let mut p = pr();
        for key in ["baseRefName", "headRefOid"] {
            let old = p[key].take();
            p[key] = json!("other");
            assert!(read(&p, &pull(), &card(), &[file("a")], &|_| panic!()).is_none());
            p[key] = old;
        }
        for oid in ["../another/route".into(), "b".repeat(40)] {
            p["history"]["nodes"][0]["commit"]["oid"] = json!(oid);
            assert!(read(&p, &pull(), &card(), &[file("a")], &|_| panic!()).is_none());
        }
    }

    #[test]
    fn partial_paths_and_merge_commits_cannot_claim_files() {
        let files = [file("a\u{202e}b"), file("a⟨U+202E⟩b")];
        assert_eq!(
            paths(&pull(), &sha(), &files, &|_| Some(
                json!({"sha":sha(),"paths":["a⟨U+202E⟩b"]}).to_string()
            )),
            Some(vec![1])
        );
        for response in [
            json!({"sha":"b".repeat(40),"paths":["a"]}),
            json!({"sha":sha(),"paths":vec!["a";100]}),
            Value::Null,
        ] {
            assert!(paths(&pull(), &sha(), &files, &|_| Some(response.to_string())).is_none());
        }
        let mut p = pr();
        p["history"]["nodes"][0]["commit"]["parents"]["totalCount"] = json!(2);
        let people = read(&p, &pull(), &card(), &files, &|_| panic!()).unwrap();
        assert_eq!(people.commits[0].files, None);
    }

    #[test]
    fn long_history_keeps_credits_when_path_lookups_are_capped_or_offline() {
        let mut p = pr();
        p["history"]["nodes"] = json!(vec![node(); 30]);
        let count = std::sync::atomic::AtomicUsize::new(0);
        let people = read(&p, &pull(), &card(), &[file("a")], &|_| {
            count.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            None
        })
        .unwrap();
        assert_eq!(people.commits.len(), 30);
        assert!(people.commits.iter().all(|c| c.files.is_none()));
        assert_eq!(count.into_inner(), FILE_LOOKUPS);
    }
}
