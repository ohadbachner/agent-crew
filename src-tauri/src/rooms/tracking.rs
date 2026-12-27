//! Opt-in Linear tracking. The window selects a project through one of its
//! issues. That reference issue is never edited. A single background writer
//! consumes coalesced snapshots after the private room store has saved them.
use super::{state::Room, *};
use crate::linear::{authorize, tracking_login, tracking_tool};
use sha2::{Digest, Sha256};

const UNAVAILABLE: &str = "Check the Linear connection and project access in Settings.";
const VERIFY: &str = "Check the tracker in Linear. Agent Crew couldn’t confirm this change.";
const CHANGED: &str = "The Linear issue was edited or moved. Automatic edits stopped.";
const MAX_QUEUE: usize = 32;

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Tracker {
    login: String,
    team: String,
    project: String,
    name: String,
    source: String,
    after: u64,
    // Never retry an uncertain creation. Locate the issue by its stable tag.
    jobs: Vec<Job>,
    #[serde(skip)]
    error: Option<&'static str>,
    #[serde(skip)]
    retry: Option<std::time::Instant>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Job {
    task: u64,
    title: String,
    body: String,
    attempted: bool,
    id: Option<String>,
    identifier: Option<String>,
    sent: String,
    pending: Option<String>,
}

impl Job {
    fn due(&self) -> bool {
        self.sent != fingerprint(&self.body)
    }
}

fn fingerprint(s: &str) -> String {
    // Linear may serialize the same GitHub URL as an autolink or a
    // Markdown link. Only fold an exact target and its identical label.
    let normalized = s
        .split_whitespace()
        .map(|word| {
            let url = word.trim_start_matches('<').trim_end_matches('>');
            if url.starts_with("https://github.com/") && word == format!("<{url}>") {
                return url;
            }
            if let Some((label, target)) = word
                .strip_prefix('[')
                .and_then(|s| s.strip_suffix(')'))
                .and_then(|s| s.split_once("]("))
            {
                if label.starts_with("https://github.com/")
                    && (target == label || target == format!("<{label}>"))
                {
                    return label;
                }
            }
            word
        })
        .collect::<Vec<_>>()
        .join(" ");
    format!("{:x}", Sha256::digest(normalized))
}

// Never publish a transcript, a local path or a raw MCP response. Keep
// task labels literal so mentions and PR shorthand don't create associations.
fn title(s: &str) -> String {
    if !state::clean(s, 240)
        || s.contains(['/', '\\', '@', '=', ':'])
        || s.split_whitespace().any(|word| word.len() > 36)
    {
        return "Crew task".into();
    }
    s.chars()
        .filter(|c| c.is_alphanumeric() || " .,()-".contains(*c))
        .take(120)
        .collect()
}

fn summary(room: &Room, pipeline: &Value, current: bool) -> String {
    let mut rows = vec![format!(
        "Crew task {} · {}",
        pipeline["task"],
        pipeline["state"].as_str().unwrap_or("unknown")
    )];
    for p in pipeline["people"].as_array().into_iter().flatten() {
        let Some(name) = p["name"].as_str() else {
            continue;
        };
        let status = if p["done"] == true {
            "Reported done"
        } else if pipeline["state"] != "active" {
            "Stopped"
        } else if room.members.iter().any(|m| m.name == name && m.connected) {
            "Working"
        } else {
            "Offline"
        };
        let stages = pipeline["steps"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|step| step["by"] == name)
            .map(|step| {
                format!(
                    "{} {}",
                    step["step"].as_str().unwrap_or(""),
                    step["state"].as_str().unwrap_or("")
                )
            })
            .collect::<Vec<_>>();
        let role = if room.coordinates(name) {
            "manager"
        } else {
            "contributor"
        };
        let mut row = format!("{} ({role}) · {status}", room.agent_label(name));
        if !stages.is_empty() {
            row.push_str(&format!(" · {}", stages.join(", ")));
        }
        rows.push(row);
    }
    if current {
        for link in room.links.iter().filter(|l| l.valid()) {
            if let Some((task, status)) = link.current_work() {
                rows.push(format!(
                    "{} ({status}) · {}",
                    room.agent_label(json!(link.seat.app).as_str().unwrap()),
                    title(task)
                ));
            } else if let Some(task) = &link.seat.task {
                let state = if link.active() {
                    "reported"
                } else {
                    "last reported, offline"
                };
                rows.push(format!(
                    "{} ({state}) · {}",
                    room.agent_label(json!(link.seat.app).as_str().unwrap()),
                    title(task)
                ));
            }
        }
    }
    if let Some(rev) = pipeline["version"]
        .as_str()
        .filter(|v| v.bytes().all(|b| b.is_ascii_hexdigit()))
    {
        rows.push(format!("Build {rev}"));
    }
    let checks = &pipeline["checks"];
    if let (Some(repo), Some(pr)) = (checks["repo"].as_str(), checks["number"].as_u64()) {
        if repo.split('/').count() == 2
            && repo
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._-/".contains(&c))
            && !repo.contains("..")
        {
            rows.push(format!("https://github.com/{repo}/pull/{pr}"));
        }
    }
    rows.join("\n\n")
}

pub(super) fn capture(room: &mut Room) {
    if room.paused || room.tracking.is_none() {
        return;
    }
    let Some(pipeline) = room.pipeline.as_ref().map(|p| p.view()) else {
        return;
    };
    let task = pipeline["task"].as_u64().unwrap();
    if room.tracking.as_ref().is_some_and(|t| task <= t.after) {
        return;
    }
    let body = summary(room, &pipeline, true);
    let last = &pipeline["previous"];
    let previous = last["task"]
        .as_u64()
        .map(|id| (id, summary(room, last, false)));
    let tracker = room.tracking.as_mut().unwrap();
    if let Some((id, final_body)) = previous {
        if let Some(job) = tracker.jobs.iter_mut().find(|j| j.task == id) {
            job.body = final_body;
        }
    }
    tracker
        .jobs
        .retain(|j| j.task == task || last["task"] == j.task || j.due());
    if let Some(job) = tracker.jobs.iter_mut().find(|j| j.task == task) {
        job.body = body;
    } else if tracker.jobs.len() < MAX_QUEUE {
        let tag = tag(&room.id, task);
        let name = title(pipeline["title"].as_str().unwrap_or("Crew task"));
        tracker.jobs.push(Job {
            task,
            title: format!("{name} · {tag}"),
            body,
            ..Default::default()
        });
    } else {
        tracker.error = Some("Linear queue full. Check your connection.");
    }
}

fn tag(room: &str, task: u64) -> String {
    format!("AC{}", &fingerprint(&format!("{room}/{task}"))[..20])
}

pub(super) fn view(room: &Room) -> Value {
    let Some(t) = &room.tracking else {
        return Value::Null;
    };
    let issue = t.jobs.last().and_then(|j| j.identifier.as_ref());
    let state = if room.paused {
        "Paused"
    } else if let Some(e) = t.error {
        e
    } else if t.jobs.iter().any(Job::due) {
        "Sync pending"
    } else if t.after > 0 && t.jobs.is_empty() {
        "Starts with the next task"
    } else if issue.is_some() {
        "Synced"
    } else {
        "Ready"
    };
    json!({"project":t.name,"reference":t.source,"issue":issue,"state":state})
}

fn uuid(s: &str) -> bool {
    s.len() == 36
        && s.bytes().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
}
fn reference(s: &str) -> bool {
    s.split_once('-').is_some_and(|(prefix, num)| {
        !prefix.is_empty()
            && !num.is_empty()
            && s.len() < 40
            && prefix
                .bytes()
                .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
            && num.bytes().all(|b| b.is_ascii_digit())
    })
}
fn issue(v: &Value) -> &Value {
    v.get("issue").unwrap_or(v)
}

fn issue_key(i: &Value) -> Option<&str> {
    i["identifier"]
        .as_str()
        .or_else(|| i["id"].as_str())
        .filter(|s| reference(s))
}
fn issue_handle(i: &Value) -> Option<&str> {
    i["id"]
        .as_str()
        .filter(|s| uuid(s))
        .or_else(|| i["uuid"].as_str().filter(|s| uuid(s)))
        .or_else(|| issue_key(i))
}
fn field<'a>(i: &'a Value, kind: &str) -> Option<&'a str> {
    i[format!("{kind}Id")]
        .as_str()
        .or_else(|| i[kind]["id"].as_str())
        .filter(|s| uuid(s))
}
fn target(login: String, source: String, v: &Value) -> Result<Tracker, &'static str> {
    let i = issue(v);
    if issue_key(i) != Some(source.as_str()) {
        return Err("Check the reference issue key.");
    }
    let team = field(i, "team").ok_or(UNAVAILABLE)?;
    let project = field(i, "project").ok_or("Choose an issue that belongs to a project.")?;
    let name = i["project"]
        .as_str()
        .or_else(|| i["project"]["name"].as_str())
        .unwrap_or(&source);
    Ok(Tracker {
        login,
        team: team.into(),
        project: project.into(),
        name: redact(name).into_owned(),
        source,
        after: 0,
        jobs: vec![],
        retry: None,
        error: None,
    })
}

#[tauri::command]
pub async fn linear_tracking(window: WebviewWindow, connect: bool) -> Result<bool, &'static str> {
    if !approvals::trusted_window(&window) || window.try_state::<Ready>().is_none() {
        return Err(OFFLINE);
    }
    if connect {
        authorize(true).await.map_err(|_| UNAVAILABLE)?;
    }
    Ok(tracking_login().is_some())
}

#[tauri::command]
pub async fn track_room(
    window: WebviewWindow,
    hub: State<'_, Hub>,
    id: String,
    source: String,
    confirm: Option<String>,
    skip_task: Option<u64>,
) -> Result<Value, &'static str> {
    if !approvals::trusted_window(&window) || window.try_state::<Ready>().is_none() {
        return Err(OFFLINE);
    }
    let mut new = if source.is_empty() {
        None
    } else {
        if !reference(&source) {
            return Err("Enter an issue key like ENG-123.");
        }
        let login = tracking_login().ok_or(UNAVAILABLE)?;
        let v = tracking_tool(&login, "get_issue", json!({"id":source}))
            .await
            .map_err(|_| UNAVAILABLE)?;
        let t = target(login, source, &v)?;
        let decision = fingerprint(&format!("{id}/{}/{}/{}", t.login, t.team, t.project));
        if confirm.as_deref() != Some(decision.as_str()) {
            return Ok(json!({"confirm":decision,"name":t.name}));
        }
        Some(t)
    };
    let mut rooms = hub.0.lock().map_err(|_| OFFLINE)?;
    let room = rooms
        .0
        .iter_mut()
        .find(|r| r.id == id && r.members.len() >= 2)
        .ok_or(OFFLINE)?;
    if new.is_some() && room.tracking.is_some() {
        return Err("Turn off existing tracking first.");
    }
    if let (Some(t), Some(task)) = (&mut new, skip_task) {
        if room.pipeline.as_ref().map(|p| p.task) != Some(task) {
            return Err("The crew task changed. Check the tracking options again.");
        }
        t.after = task;
    }
    room.tracking = new;
    rooms.save();
    if let Some(e) = rooms.storage_warning() {
        return Err(e);
    }
    Ok(Value::Null)
}

// Only select write tools advertised by this signed-in Linear session.
fn writer(tools: &Value, creating: bool) -> Option<&'static str> {
    let legacy = if creating {
        "create_issue"
    } else {
        "update_issue"
    };
    let current = if creating {
        "CreateIssue"
    } else {
        "UpdateIssue"
    };
    ["save_issue", legacy, current].into_iter().find(|name| {
        tools["tools"]
            .as_array()
            .is_some_and(|list| list.iter().any(|t| t["name"] == **name))
    })
}

fn matches_project(t: &Tracker, i: &Value) -> bool {
    field(i, "team") == Some(t.team.as_str()) && field(i, "project") == Some(t.project.as_str())
}

fn existing<'a>(t: &Tracker, job: &Job, v: &'a Value) -> Result<Option<&'a str>, &'static str> {
    let list = v["issues"]
        .as_array()
        .or_else(|| v.as_array())
        .ok_or(VERIFY)?;
    let mut matches = list
        .iter()
        .filter(|i| i["title"] == job.title && matches_project(t, i));
    let Some(i) = matches.next() else {
        if job.attempted || !list.is_empty() || v["hasNextPage"] == true {
            return Err(VERIFY);
        }
        return Ok(None);
    };
    if matches.next().is_some() {
        return Err(VERIFY);
    }
    Ok(Some(issue_handle(i).ok_or(VERIFY)?))
}

fn receipt(t: &Tracker, j: &Job, v: &Value) -> Result<Job, &'static str> {
    let i = issue(v);
    let id = issue_handle(i).ok_or(VERIFY)?;
    let key = issue_key(i).ok_or(VERIFY)?;
    if j.id
        .as_ref()
        .is_some_and(|known| known != id && known != key)
        || !matches_project(t, i)
        || i["title"] != j.title
    {
        return Err(CHANGED);
    }
    let mut done = j.clone();
    done.id = Some(id.into());
    done.pending = None;
    done.identifier = Some(key.into());
    done.sent = fingerprint(&j.body);
    Ok(done)
}

fn live<'a>(rooms: &'a mut Rooms, id: &str, t: &Tracker, job: &Job) -> Option<&'a mut Tracker> {
    let room = rooms.0.iter_mut().find(|r| r.id == id && !r.paused)?;
    room.tracking.as_mut().filter(|active| {
        active.login == t.login
            && active.project == t.project
            && active
                .jobs
                .iter()
                .any(|j| j.task == job.task && j.body == job.body)
    })
}

async fn sync<F: std::future::Future<Output = Result<Value, String>>>(
    hub: &Hub,
    id: &str,
    t: &Tracker,
    j: &Job,
    call: impl Fn(&'static str, Value) -> F,
) -> Result<Job, &'static str> {
    let current_id = if let Some(id) = &j.id {
        Some(id.clone())
    } else {
        let v = call(
            "list_issues",
            json!({"team":t.team,"project":t.project,"query":tag(id,j.task),"limit":5}),
        )
        .await
        .map_err(|_| UNAVAILABLE)?;
        existing(t, j, &v)?.map(String::from)
    };
    let mut sent = j.clone();
    let args = if let Some(ref uuid) = current_id {
        let v = call("get_issue", json!({"id":uuid}))
            .await
            .map_err(|_| UNAVAILABLE)?;
        sent.id = Some(uuid.clone());
        let done = receipt(t, &sent, &v)?;
        let body = fingerprint(issue(&v)["description"].as_str().ok_or(CHANGED)?);
        if body == done.sent {
            return Ok(done);
        }
        if body != j.sent && j.pending.as_ref() != Some(&body) {
            return Err(CHANGED);
        }
        json!({"id":done.id,"description":j.body})
    } else {
        json!({"team":t.team,"project":t.project,"title":j.title,"description":j.body})
    };
    let tools = call("tools/list", json!({}))
        .await
        .map_err(|_| UNAVAILABLE)?;
    let tool = writer(&tools, current_id.is_none())
        .ok_or("Allow Linear writes in Settings and reconnect this project.")?;
    // The current Linear MCP API accepts typed references. Legacy reads
    // may return a human-readable id and a separate uuid.
    let args = match tool {
        "CreateIssue" => json!({"team":{"id":t.team},"project":{"id":t.project},
            "title":j.title,"description":j.body}),
        "UpdateIssue" => {
            let id = args["id"].as_str().filter(|s| uuid(s)).ok_or(VERIFY)?;
            json!({"issue":{"id":id},"description":j.body})
        }
        _ => args,
    };
    {
        let mut rooms = hub.0.lock().map_err(|_| OFFLINE)?;
        let state = live(&mut rooms, id, t, j).ok_or(OFFLINE)?;
        let job = state
            .jobs
            .iter_mut()
            .find(|job| job.task == j.task)
            .ok_or(OFFLINE)?;
        if current_id.is_none() && job.attempted {
            return Err(VERIFY);
        }
        job.attempted = true;
        job.pending = Some(fingerprint(&j.body));
        rooms.save();
        if rooms.storage_warning().is_some() {
            return Err(OFFLINE);
        }
    }
    let response = call(tool, args).await.map_err(|_| VERIFY)?;
    // Some servers return only a key on save. Verify the stored issue.
    let response =
        if issue(&response)["description"].is_string() && matches_project(t, issue(&response)) {
            response
        } else {
            let key = issue_handle(issue(&response))
                .or(sent.id.as_deref())
                .ok_or(VERIFY)?;
            call("get_issue", json!({"id":key}))
                .await
                .map_err(|_| VERIFY)?
        };
    let done = receipt(t, &sent, &response)?;
    if fingerprint(issue(&response)["description"].as_str().ok_or(VERIFY)?) != done.sent {
        return Err(VERIFY);
    }
    Ok(done)
}

pub(super) fn start(hub: Hub) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(12));
        let work: Vec<_> = {
            let Ok(mut rooms) = hub.0.lock() else { return };
            if rooms.storage_warning().is_some() {
                continue;
            }
            rooms.expire();
            rooms
                .0
                .iter()
                .filter(|r| !r.paused)
                .filter_map(|r| {
                    let t = r.tracking.as_ref()?;
                    if t.retry.is_some_and(|when| when > std::time::Instant::now()) {
                        return None;
                    }
                    let job = t.jobs.iter().rev().find(|j| j.due())?;
                    Some((r.id.clone(), t.clone(), job.clone()))
                })
                .collect()
        };
        for (id, t, job) in work {
            let result = if tracking_login().as_ref() == Some(&t.login) {
                tauri::async_runtime::block_on(sync(&hub, &id, &t, &job, |name, args| {
                    tracking_tool(&t.login, name, args)
                }))
            } else {
                Err(UNAVAILABLE)
            };
            let Ok(mut rooms) = hub.0.lock() else { return };
            let Some(state) = live(&mut rooms, &id, &t, &job) else {
                continue;
            };
            state.retry = result
                .is_err()
                .then(|| std::time::Instant::now() + Duration::from_secs(180));
            state.error = result.as_ref().err().copied();
            if let Ok(done) = result {
                if let Some(entry) = state.jobs.iter_mut().find(|j| j.task == job.task) {
                    *entry = done;
                }
                rooms.save();
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::super::tests::paired;
    use super::*;
    use std::cell::RefCell;
    const TEAM: &str = "12345678-1234-1234-1234-123456789abc";
    const PROJECT: &str = "abcdef12-1234-1234-1234-123456789abc";
    const ISSUE: &str = "aaaaaaaa-1234-1234-1234-123456789abc";

    fn setup() -> (Hub, String, Tracker) {
        let (mut rooms, _, _) = paired();
        let r = &mut rooms.0[0];
        let t = target(
            "grant".into(),
            "ENG-1".into(),
            &json!({
                "identifier":"ENG-1","teamId":TEAM,"projectId":PROJECT,"project":"Product"
            }),
        )
        .unwrap();
        r.tracking = Some(t);
        r.add("you", "message", "PRIVATE", "codex", false);
        r.add("you", "work", "Layout #408", "both", false);
        let n = r.next_entry() - 1;
        r.track("codex", n);
        r.track("claude", n);
        r.members[0].progress = "SENSITIVE".into();
        r.members[0].files.push("local/repo".into());
        capture(r);
        let id = r.id.clone();
        let tracker = r.tracking.clone().unwrap();
        let hub = Hub::default();
        *hub.0.lock().unwrap() = rooms;
        (hub, id, tracker)
    }

    #[test]
    fn captures_work_stage_and_reviewer_without_messages_or_credentials() {
        let (hub, _, t) = setup();
        let mut rooms = hub.0.lock().unwrap();
        let r = &mut rooms.0[0];
        let mut step = |name: &str, stage: &str, rev: &str| {
            r.pipeline = r
                .progress(
                    name,
                    &Action {
                        step: Some(stage.into()),
                        text: "SENSITIVE report".into(),
                        status: Some("passed".into()),
                        version: Some(rev.into()),
                        ..Default::default()
                    },
                )
                .unwrap();
            capture(r);
            r.tracking.as_ref().unwrap().jobs[0].body.clone()
        };
        step("codex", "build", "1234567");
        let reviewed = step("claude", "review", "1234567");
        assert!(reviewed.contains("Claude Code (contributor) · Working · review passed"));
        let body = step("codex", "build", "1234568");
        assert!(body.contains("review stale") && body.contains("Codex (manager)"));
        assert!(body.contains("Build 1234568"));
        assert_eq!(r.tracking.as_ref().unwrap().jobs.len(), 1);
        for forbidden in [
            "#408",
            "PRIVATE",
            "SENSITIVE",
            "local/repo",
            "codex-session",
        ] {
            assert!(!body.contains(forbidden) && !t.jobs[0].title.contains(forbidden));
        }
        assert_eq!(title("token=secret"), "Crew task");
        assert_eq!(title("/Users/test/private"), "Crew task");
        assert_eq!(title("@name"), "Crew task");
        let before = r.tracking.as_ref().unwrap().jobs[0].body.clone();
        r.paused = true;
        r.pipeline.as_mut().unwrap().done("codex", "done");
        capture(r);
        assert_eq!(r.tracking.as_ref().unwrap().jobs[0].body, before);
        r.paused = false;
        capture(r);
        assert!(r.tracking.as_ref().unwrap().jobs[0]
            .body
            .contains("Reported done"));
        let restored = Room::restore(r.saved().unwrap()).unwrap();
        assert_eq!(view(&restored)["state"], "Paused");
        assert!(restored.tracking.is_some());
    }

    #[test]
    fn fake_linear_creates_once_changes_only_description_and_protects_manual_edits() {
        let (hub, id, t) = setup();
        let db = RefCell::new(Value::Null);
        let writes = RefCell::new(vec![]);
        let backend = |name: &'static str, args: Value| {
            let reply = match name {
                "list_issues" => json!({"issues":[]}),
                "get_issue" => {
                    assert_eq!(args["id"], ISSUE);
                    db.borrow().clone()
                }
                "tools/list" => json!({"tools":[{"name":"save_issue"}]}),
                "save_issue" => {
                    if db.borrow().is_null() {
                        assert_eq!(args["project"], PROJECT);
                        assert_eq!(args["team"], TEAM);
                        assert!(args["id"].is_null());
                        *db.borrow_mut() = json!({"id":ISSUE,"identifier":"ENG-2","title":args["title"],
                            "teamId":TEAM,"projectId":PROJECT});
                    } else {
                        assert_eq!(args["id"], ISSUE);
                        assert_eq!(args.as_object().unwrap().len(), 2);
                    }
                    db.borrow_mut()["description"] = args["description"].clone();
                    writes.borrow_mut().push(args);
                    db.borrow().clone()
                }
                _ => panic!("unexpected tool"),
            };
            std::future::ready(Ok(reply))
        };
        let run = |job: &Job| tauri::async_runtime::block_on(sync(&hub, &id, &t, job, &backend));
        let mut done = run(&t.jobs[0]).unwrap();
        assert!(!done.due());
        assert_eq!(done.identifier.as_deref(), Some("ENG-2"));
        assert!(!run(&done).unwrap().due());
        done.body.push_str("\n\nUpdated");
        hub.0.lock().unwrap().0[0].tracking.as_mut().unwrap().jobs[0] = done.clone();
        done = run(&done).unwrap();
        assert!(!done.due());
        db.borrow_mut()["description"] = json!("User notes");
        done.body.push_str(" again");
        assert_eq!(run(&done).err(), Some(CHANGED));
        assert_eq!(writes.borrow().len(), 2);
    }

    #[test]
    fn typed_writes_and_legacy_reads_use_one_verified_issue() {
        let (hub, id, t) = setup();
        let db = std::cell::RefCell::new(Value::Null);
        let backend = |name: &str, args: Value| {
            let reply = match name {
                "tools/list" => json!({"tools":[{"name":"CreateIssue"},{"name":"UpdateIssue"}]}),
                "list_issues" => json!({"issues":[]}),
                "get_issue" => {
                    assert_eq!(args["id"], ISSUE);
                    db.borrow().clone()
                }
                "CreateIssue" => {
                    assert!(db.borrow().is_null());
                    assert_eq!(args["team"], json!({"id":TEAM}));
                    assert_eq!(args["project"], json!({"id":PROJECT}));
                    *db.borrow_mut() = json!({"id":"ENG-2","uuid":ISSUE,"title":args["title"],
                        "teamId":TEAM,"projectId":PROJECT,"description":args["description"]});
                    json!({"issue":{"id":ISSUE,"identifier":"ENG-2"}})
                }
                "UpdateIssue" => {
                    assert_eq!(
                        args,
                        json!({"issue":{"id":ISSUE},"description":args["description"]})
                    );
                    db.borrow_mut()["description"] = args["description"].clone();
                    json!({"issue":{"id":ISSUE}})
                }
                _ => panic!("unexpected tool"),
            };
            std::future::ready(Ok(reply))
        };
        let run = |job: &Job| tauri::async_runtime::block_on(sync(&hub, &id, &t, job, &backend));
        let mut done = run(&t.jobs[0]).unwrap();
        assert_eq!(done.id.as_deref(), Some(ISSUE));
        assert_eq!(done.identifier.as_deref(), Some("ENG-2"));
        done.body.push_str(" Updated");
        hub.0.lock().unwrap().0[0].tracking.as_mut().unwrap().jobs[0] = done.clone();
        assert!(!run(&done).unwrap().due());
        assert_eq!(db.borrow()["description"], done.body);
    }

    #[test]
    fn short_issue_keys_nested_projects_and_linear_link_formatting() {
        let v = json!({"id":"ENG-42","team":{"id":TEAM},"project":{"id":PROJECT,"name":"Rooms"},"title":"Task"});
        let t = target("login".into(), "ENG-42".into(), &v).unwrap();
        assert_eq!(t.name, "Rooms");
        let j = Job {
            title: "Task".into(),
            ..Default::default()
        };
        let done = receipt(&t, &j, &v).unwrap();
        assert_eq!(done.id.as_deref(), Some("ENG-42"));
        assert_eq!(done.identifier.as_deref(), Some("ENG-42"));
        assert_eq!(existing(&t, &j, &json!({"issues":[v]})), Ok(Some("ENG-42")));
        let url = "https://github.com/team/project/pull/1";
        for form in [
            format!("<{url}>"),
            format!("[{url}]({url})"),
            format!("[{url}](<{url}>)"),
        ] {
            assert_eq!(
                fingerprint(&format!("Task\n\n{url}")),
                fingerprint(&format!("Task {form}"))
            );
        }
        assert_ne!(fingerprint(url), fingerprint(&format!("[{url}]({url}2)")));
    }

    #[test]
    fn skip_an_already_tracked_task_then_create_the_next_one() {
        let (hub, _, t) = setup();
        let mut rooms = hub.0.lock().unwrap();
        let r = &mut rooms.0[0];
        let tracker = r.tracking.as_mut().unwrap();
        tracker.jobs.clear();
        tracker.after = t.jobs[0].task;
        capture(r);
        assert!(r.tracking.as_ref().unwrap().jobs.is_empty());
        r.add("you", "work", "Release tests", "both", false);
        r.track("codex", r.next_entry() - 1);
        capture(r);
        assert_eq!(r.tracking.as_ref().unwrap().jobs.len(), 1);
        assert!(r.tracking.as_ref().unwrap().jobs[0]
            .title
            .starts_with("Release tests"));
    }

    #[test]
    fn unknown_create_is_never_retried_and_stale_targets_cannot_write() {
        let (hub, id, t) = setup();
        let mut j = t.jobs[0].clone();
        assert_eq!(existing(&t, &j, &json!({"issues":[]})), Ok(None));
        j.attempted = true;
        assert_eq!(existing(&t, &j, &json!({"issues":[]})), Err(VERIFY));
        let matched = json!({"id":ISSUE,"title":j.title,"projectId":PROJECT,"teamId":TEAM});
        let list = json!({"issues":[matched]});
        assert_eq!(existing(&t, &j, &list), Ok(Some(ISSUE)));
        assert_eq!(
            existing(&t, &j, &json!({"issues":[matched,matched]})),
            Err(VERIFY)
        );
        let mut rooms = hub.0.lock().unwrap();
        rooms.0[0].paused = true;
        assert!(live(&mut rooms, &id, &t, &j).is_none());
        rooms.0[0].paused = false;
        rooms.0[0].tracking.as_mut().unwrap().login = "other".into();
        assert!(live(&mut rooms, &id, &t, &j).is_none());
        rooms.0[0].tracking = None;
        assert!(live(&mut rooms, &id, &t, &j).is_none());
        assert!(writer(&json!({"tools":[{"name":"get_issue"}]}), true).is_none());
        assert_eq!(
            writer(&json!({"tools":[{"name":"update_issue"}]}), false),
            Some("update_issue")
        );
        assert!(!reference("https://example.org/ENG-1"));
        assert!(target(
            "grant".into(),
            "ENG-1".into(),
            &json!({"identifier":"ENG-2"})
        )
        .is_err());
    }
}
