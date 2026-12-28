use super::*;

fn begin() -> Action {
    Action {
        action: "begin_mission".into(),
        allow_writes: true,
        target: "claude".into(),
        chat_targets: vec!["claude".into(), "codex".into()],
        text: "Validate payment".into(),
        tests: Some("Correct total".into()),
        next: Some("No deployment".into()),
        ..Default::default()
    }
}
fn record(rooms: &Rooms) -> Value {
    rooms.0[0].snapshot()["mission"].clone()
}
fn send(rooms: &mut Rooms, caller: &Chat, body: Value) -> state::Outcome {
    let mut cmd = body;
    let m = record(rooms);
    if cmd.get("revision").is_none() {
        cmd["revision"] = m["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["id"] == cmd["task"])
            .unwrap_or(&m)["revision"]
            .clone();
    }
    let a = Action {
        action: "coordinate".into(),
        text: cmd.to_string(),
        reply_to: m["id"].as_u64(),
        ..Default::default()
    };
    rooms.process(caller, format!("req-{}", rand::random::<u64>()), a)
}
fn kickoff(rooms: &mut Rooms, a: Action) -> Vec<Notice> {
    rooms.0[0].lead = Some("claude".into());
    let id = rooms.0[0].id.clone();
    let notices = rooms.human(&id, a).unwrap().1;
    for n in &notices {
        rooms
            .process(&n.target, format!("pick-{}", n.entry), pickup(n))
            .unwrap();
        assert!(rooms.process(&n.target, "again".into(), pickup(n)).is_err());
        send(rooms,&n.target,json!({"op":"checkpoint","summary":"Ready","dirty":false,"repo":"project","branch":"main","base":"1234"})).unwrap();
    }
    notices
}
fn assign() -> Value {
    json!({"op":"assign","owner":"codex","goal":"Calculate total","acceptance":"42","write":true})
}
fn op(kind: &str, id: u64) -> Value {
    json!({"op":kind,"task":id,"summary":"OK"})
}

#[test]
fn durable_review_requires_current_evidence_and_scope() {
    let dir = Folder::new();
    let (mut rooms, codex, claude) = paired();
    let (observer, _) = helper(&mut rooms, "other");
    kickoff(&mut rooms, begin());
    assert!(rooms
        .process(&observer, "check".into(), action("check"))
        .unwrap()
        .0["mission"]
        .is_null());
    assert!(send(&mut rooms, &observer, assign()).is_err());
    assert!(send(&mut rooms, &codex, assign()).is_err());
    assert!(rooms
        .process(&claude, "finish".into(), action("finish"))
        .is_err());
    let mut own = assign();
    own["owner"] = json!("claude");
    assert!(send(&mut rooms, &claude, own).is_err());
    send(&mut rooms, &claude, assign()).unwrap();
    let t = record(&rooms)["tasks"][0].clone();
    let id = t["id"].as_u64().unwrap();
    let old = json!({"op":"retry","task":id,"revision":t["revision"]});
    send(&mut rooms, &claude, old.clone()).unwrap();
    assert!(send(&mut rooms, &claude, old).is_err());
    send(&mut rooms, &claude, op("retry", id)).unwrap();
    assert!(send(&mut rooms, &claude, op("retry", id)).is_err());
    assert!(send(&mut rooms, &claude, op("ack", id)).is_err());
    send(&mut rooms, &codex, op("ack", id)).unwrap();
    assert!(send(&mut rooms, &claude, op("accept", id)).is_err());
    send(
        &mut rooms,
        &codex,
        json!({"op":"ask","task":id,"summary":"Include tax?","next":"Clarify"}),
    )
    .unwrap();
    send(&mut rooms, &claude, op("answer", id)).unwrap();
    let mut store = Rooms::open(dir.file());
    store.0 = rooms.0;
    store.save();
    let mut rooms = Rooms::open(dir.file());
    assert!(rooms.storage_warning().is_none());
    let (codex, claude) = (restarted(&codex), restarted(&claude));
    for c in [&codex, &claude, &restarted(&observer)] {
        rooms.process(c, "check".into(), action("check")).unwrap();
        if c == &codex {
            assert!(send(&mut rooms, c, op("ack", id)).is_err());
        }
    }
    let late = json!({"op":"ack","task":id,"revision":t["revision"]});
    assert!(send(&mut rooms, &codex, late).is_err());
    send(&mut rooms, &codex, op("ack", id)).unwrap();
    assert_eq!(record(&rooms)["tasks"][0]["state"], "received");
    assert!(send(&mut rooms, &codex, op("ack", id)).is_err());
    let mut report = json!({"op":"report","task":id,"summary":"42","next":"Review","evidence":"3 tests passed","artifact":"../out","version":"rev1"});
    assert!(send(&mut rooms, &codex, report.clone()).is_err());
    report["artifact"] = json!("reports/total");
    send(&mut rooms, &codex, report.clone()).unwrap();
    let completion = json!({"op":"complete","summary":"Total verified","evidence":"3 tests"});
    assert!(send(&mut rooms, &claude, completion.clone()).is_err());
    send(&mut rooms, &claude, op("accept", id)).unwrap();
    send(&mut rooms, &claude, completion).unwrap();
    assert_eq!(record(&rooms)["state"], "done");
    assert!(send(&mut rooms, &codex, report).is_err());
    rooms.save();
    assert_eq!(record(&Rooms::open(dir.file())), record(&rooms));
}

#[test]
fn owner_can_reissue_only_unclaimed_starts_after_restart() {
    let dir = Folder::new();
    let (mut rooms, codex, claude) = paired();
    rooms.0[0].lead = Some("claude".into());
    let id = rooms.0[0].id.clone();
    let notices = rooms.human(&id, begin()).unwrap().1;
    rooms
        .process(&claude, "one".into(), pickup(&notices[0]))
        .unwrap();
    let mut store = Rooms::open(dir.file());
    store.0 = rooms.0;
    store.save();
    let mut rooms = Rooms::open(dir.file());
    let (codex, claude) = (restarted(&codex), restarted(&claude));
    for c in [&codex, &claude] {
        rooms.process(c, "c".into(), action("check")).unwrap();
    }
    let mut retry = Action {
        target: "claude".into(),
        reply_to: record(&rooms)["id"].as_u64(),
        ..window("retry_mission")
    };
    assert!(rooms.human(&id, retry.clone()).is_err());
    retry.target = "codex".into();
    assert!(rooms
        .process(&claude, "spoof".into(), retry.clone())
        .is_err());
    let new = rooms.human(&id, retry.clone()).unwrap().1;
    assert!(rooms.human(&id, retry).is_err());
    assert_ne!(new[0].entry, notices[1].entry);
    assert!(rooms
        .process(&codex, "old".into(), pickup(&notices[1]))
        .is_err());
    rooms
        .process(&codex, "new".into(), pickup(&new[0]))
        .unwrap();
    assert_eq!(record(&rooms)["people"]["codex"]["received"], true);
}

#[test]
fn parallel_write_requires_isolation_or_dependency() {
    let (mut rooms, worker, manager) = paired();
    let (other, name) = helper(&mut rooms, "writer");
    let mut start = begin();
    start.chat_targets.push(name.clone());
    kickoff(&mut rooms, start);
    send(&mut rooms, &manager, assign()).unwrap();
    let mut second = assign();
    second["owner"] = json!(name);
    assert!(send(&mut rooms, &manager, second.clone()).is_err());
    let id = record(&rooms)["tasks"][0]["id"].as_u64().unwrap();
    second["dependencies"] = json!([id]);
    send(&mut rooms, &manager, second).unwrap();
    let next = record(&rooms)["tasks"][1]["id"].as_u64().unwrap();
    assert!(send(&mut rooms, &other, op("ack", next)).is_err());
    send(&mut rooms, &worker, op("ack", id)).unwrap();
    send(&mut rooms,&worker,json!({"op":"report","task":id,"summary":"42","next":"review","evidence":"tests","artifact":"out","version":"v1"})).unwrap();
    let batch = send(&mut rooms, &manager, op("accept", id)).unwrap().1;
    assert!(batch.iter().any(|n| n.target == other));
    send(&mut rooms, &other, op("ack", next)).unwrap();
}

#[test]
fn linked_review_is_single_use_and_interruption_never_relaunches() {
    for finish in [false, true] {
        let (mut rooms, _, manager) = paired();
        rooms.0[0].edit_link("devin", true).unwrap();
        let link = &mut rooms.0[0].links[0];
        link.switch_runner(Some("/tmp".into()));
        let mut start = begin();
        start
            .linked_targets
            .push(("devin".into(), link.work.revision.clone().unwrap()));
        kickoff(&mut rooms, start);
        let review = json!({"op":"assist","owner":"devin","goal":"Check total","acceptance":"42"});
        send(&mut rooms, &manager, review.clone()).unwrap();
        assert!(send(&mut rooms, &manager, review.clone()).is_err());
        let id = record(&rooms)["tasks"][0]["id"].as_u64().unwrap();
        rooms.0[0].pickup_link_work(0, id).unwrap();
        assert_eq!(record(&rooms)["tasks"][0]["state"], "received");
        if finish {
            rooms.0[0].finish_link_work(0, id, "42 observed").unwrap();
            assert_eq!(record(&rooms)["tasks"][0]["state"], "review");
            send(&mut rooms, &manager, op("accept", id)).unwrap();
            assert!(send(&mut rooms, &manager, review).is_err());
        } else {
            let dir = Folder::new();
            let mut store = Rooms::open(dir.file());
            store.0 = rooms.0;
            store.save();
            let rooms = Rooms::open(dir.file());
            assert_eq!(record(&rooms)["tasks"][0]["state"], "blocked");
            assert!(rooms.0[0].links[0].work.entry().is_none());
        }
    }
}

#[test]
fn owner_authority_stays_separate_from_clarifications_and_chat() {
    let (mut rooms, worker, manager) = paired();
    let id = rooms.0[0].id.clone();
    let mut a = begin();
    a.allow_writes = false;
    kickoff(&mut rooms, a);
    assert!(send(&mut rooms, &manager, assign()).is_err());
    let mut read = assign();
    read["write"] = json!(false);
    send(&mut rooms, &manager, read).unwrap();
    let tid = record(&rooms)["tasks"][0]["id"].as_u64().unwrap();
    send(
        &mut rooms,
        &worker,
        json!({"op":"block","task":tid,"summary":"Tax?","next":"Clarify"}),
    )
    .unwrap();
    send(&mut rooms, &manager, op("escalate", tid)).unwrap();
    assert!(send(&mut rooms, &manager, op("answer", tid)).is_err());
    let note = Action {
        reply_to: record(&rooms)["tasks"][0]["revision"].as_u64(),
        text: "Gross".into(),
        ..window("mission_note")
    };
    assert!(rooms
        .process(&manager, "note".into(), note.clone())
        .is_err());
    let notice = rooms.human(&id, note.clone()).unwrap().1;
    assert_eq!(notice[0].target, manager);
    assert!(rooms.human(&id, note).is_err());
    assert_eq!(record(&rooms)["tasks"][0]["state"], "blocked");
    assert!(send(&mut rooms, &worker, op("ack", tid)).is_err());
    send(&mut rooms, &manager, op("answer", tid)).unwrap();
    let mission = record(&rooms)["id"].as_u64();
    rooms
        .human(
            &id,
            Action {
                reply_to: mission,
                ..window("end_mission")
            },
        )
        .unwrap();
    assert!(send(&mut rooms, &worker, op("ack", tid)).is_err());
    assert_eq!(record(&rooms)["state"], "cancelled");
    assert!(rooms.0[0].starts.is_empty());
}

#[test]
fn adding_a_named_chat_does_not_start_it_and_dirty_work_is_protected() {
    let (mut rooms, _, manager) = paired();
    kickoff(&mut rooms, begin());
    let (other, name) = helper(&mut rooms, "second");
    let id = rooms.0[0].id.clone();
    let more = Action {
        target: name.clone(),
        reply_to: record(&rooms)["id"].as_u64(),
        ..window("extend_mission")
    };
    assert!(rooms
        .process(&manager, "self-authorize".into(), more.clone())
        .is_err());
    let mut job = assign();
    job["owner"] = json!(name);
    assert!(send(&mut rooms, &manager, job.clone()).is_err());
    let notices = rooms.human(&id, more.clone()).unwrap().1;
    assert_eq!(notices.len(), 1);
    assert!(rooms.human(&id, more).is_err());
    rooms
        .process(&other, "claim".into(), pickup(&notices[0]))
        .unwrap();
    assert!(send(&mut rooms, &manager, job.clone()).is_err());
    send(
        &mut rooms,
        &other,
        json!({"op":"checkpoint","dirty":true,"summary":"Ongoing edits"}),
    )
    .unwrap();
    assert!(send(&mut rooms, &manager, job.clone()).is_err());
    job["write"] = json!(false);
    send(&mut rooms, &manager, job).unwrap();
}

#[test]
fn cross_repository_work_requires_a_contract_and_joint_test_result() {
    let (mut rooms, worker, manager) = paired();
    let (other, name) = helper(&mut rooms, "api");
    let id = rooms.0[0].id.clone();
    let mut a = begin();
    a.chat_targets.push(name.clone());
    rooms.0[0].lead = Some("claude".into());
    for n in rooms.human(&id, a).unwrap().1 {
        rooms
            .process(&n.target, format!("pick-{}", n.entry), pickup(&n))
            .unwrap();
        let repo = if n.target == other { "api" } else { "ui" };
        send(&mut rooms,&n.target,json!({"op":"checkpoint","summary":"Ready","dirty":false,"repo":repo,"branch":"main","base":"123"})).unwrap();
    }
    for (owner, c) in [("codex", &worker), (name.as_str(), &other)] {
        let mut a = assign();
        a["owner"] = json!(owner);
        a["write"] = json!(false);
        if c == &other {
            assert!(send(&mut rooms, &manager, a.clone()).is_err());
            a["interface"] = json!("total in cents");
        }
        send(&mut rooms, &manager, a).unwrap();
        let id = record(&rooms)["tasks"].as_array().unwrap().last().unwrap()["id"]
            .as_u64()
            .unwrap();
        send(&mut rooms, c, op("ack", id)).unwrap();
        send(
            &mut rooms,
            c,
            json!({"op":"report","task":id,"summary":"OK","evidence":"42 cents","next":"Review"}),
        )
        .unwrap();
        send(&mut rooms, &manager, op("accept", id)).unwrap();
    }
    let mut done = json!({"op":"complete","summary":"checked","evidence":"matches"});
    assert!(send(&mut rooms, &manager, done.clone()).is_err());
    done["integration"] = json!("UI and API returned 42 cents in the combined test");
    send(&mut rooms, &manager, done).unwrap();
}

#[test]
fn save_failure_rolls_back_start_and_keeps_previous_file() {
    let dir = Folder::new();
    let mut rooms = Rooms::open(dir.file());
    let id = pair_in(&mut rooms, &chat("claude"), &chat("codex"), "stable");
    rooms.0[0].lead = Some("claude".into());
    rooms.save();
    let original = dir.text();
    std::fs::write(dir.file(), format!("{} ", original)).unwrap();
    let before = rooms.guard_mission(&begin());
    let staged = rooms.human(&id, begin()).unwrap();
    assert_eq!(staged.1.len(), 2);
    assert!(rooms.commit_mission(before).is_err());
    assert!(rooms.0[0].mission.is_none());
    assert!(rooms.0[0].starts.is_empty());
    assert_eq!(dir.text(), format!("{} ", original));
}

#[test]
fn only_the_bound_chat_can_cross_folders_and_neither_session_moves() {
    let dir = Folder::new();
    let mut rooms = Rooms::open(dir.file());
    let (one, mut two) = (chat("claude"), chat("codex"));
    two.session.cwd = dir.0.to_string_lossy().into_owned();
    let invite = rooms.process(&one, "i".into(), action("invite")).unwrap().0;
    let code = invite["code"].as_str().unwrap();
    let id = rooms.0[0].id.clone();
    let bind = Action {
        target: "codex".into(),
        file: Some(two.session.id.clone()),
        text: two.session.cwd.clone(),
        ..use_code("bind_session", code)
    };
    assert!(rooms.process(&one, "map".into(), bind.clone()).is_err());
    rooms.human(&id, bind).unwrap();
    let mut wrong = two.clone();
    wrong.session.id.push_str("-wrong");
    assert!(rooms
        .process(&wrong, "bad".into(), use_code("join", code))
        .is_err());
    assert!(rooms
        .process(&chat("codex"), "move".into(), use_code("join", code))
        .is_err());
    rooms
        .process(&two, "good".into(), use_code("join", code))
        .unwrap();
    kickoff(&mut rooms, begin());
    rooms.save();
    assert!(!dir.text().contains(code));
    let restored = Rooms::open(dir.file());
    for c in [one, two] {
        assert!(restored.0[0]
            .members
            .iter()
            .any(|m| m.chat.session == c.session));
    }
}

#[test]
fn group_scope_uses_the_original_roster_and_reports_to_the_parent() {
    let (mut rooms, worker, lead) = paired();
    let (other, name) = helper(&mut rooms, "other");
    let id = rooms.0[0].id.clone();
    let group: subcrews::Group =
        serde_json::from_value(json!({"name":"Quality","goal":"Test totals","done":false,
        "parts":[{"name":"codex","since":0,"task":"Test totals"}]}))
        .unwrap();
    rooms
        .human(
            &id,
            Action {
                subcrew: Some(group),
                ..window("save_subcrew")
            },
        )
        .unwrap();
    let group = rooms.0[0].subcrews[0].id;
    let mut a = begin();
    a.chat_targets.push(name.clone());
    kickoff(&mut rooms, a);
    let mut task = assign();
    task["group"] = json!(group);
    task["owner"] = json!(name);
    assert!(send(&mut rooms, &lead, task.clone()).is_err());
    task["owner"] = json!("codex");
    send(&mut rooms, &lead, task).unwrap();
    let entry = record(&rooms)["tasks"][0].clone();
    let task = entry["id"].as_u64().unwrap();
    assert_eq!(entry["parent"], record(&rooms)["id"]);
    assert_eq!(entry["group"], group);
    assert!(send(&mut rooms, &other, op("ack", task)).is_err());
    rooms.human(&id, window("stop_work")).unwrap();
    assert!(send(&mut rooms, &worker, op("ack", task)).is_err());
    assert_eq!(rooms.0[0].mission_view("codex")["nextActions"], json!([]));
    rooms.human(&id, window("continue_work")).unwrap();
    assert_eq!(
        rooms.0[0].mission_view("codex")["nextActions"][0]["op"],
        "ack"
    );
    send(&mut rooms, &worker, op("ack", task)).unwrap();
    let report = json!({"op":"report","task":task,"summary":"OK","evidence":"42","next":"Review","artifact":"test.txt","version":"r2"});
    let batch = send(&mut rooms, &worker, report).unwrap().1;
    assert_eq!(batch.len(), 1);
    assert_eq!(batch[0].target, lead);
    assert_eq!(
        rooms.0[0].mission_view("claude")["nextActions"][0]["op"],
        "review evidence"
    );
}

#[test]
fn malformed_or_unknown_mission_version_prevents_overwrite() {
    let dir = Folder::new();
    let (mut rooms, _, _) = paired();
    kickoff(&mut rooms, begin());
    let mut store = Rooms::open(dir.file());
    store.0 = rooms.0;
    store.save();
    let mut data: Value = serde_json::from_str(&dir.text()).unwrap();
    data["rooms"][0]["mission"]["schema"] = json!(2);
    let bad = data.to_string();
    std::fs::write(dir.file(), &bad).unwrap();
    let mut loaded = Rooms::open(dir.file());
    assert!(loaded.storage_warning().is_some());
    loaded.save();
    assert_eq!(dir.text(), bad);
}

#[test]
fn cached_transport_only_for_owner_started_read_only_tasks() {
    let (mut rooms, worker, manager) = paired();
    rooms.0[0].lead = Some("claude".into());
    rooms.mark_tool(&worker, false);
    rooms.mark_tool(&manager, false);
    let room = rooms.0[0].id.clone();
    assert!(rooms.human(&room, begin()).is_err());
    let mut a = begin();
    a.allow_writes = false;
    let notices = rooms.human(&room, a).unwrap().1;
    let update = Action {
        action: "update".into(),
        file: Some("mission://coordinate".into()),
        text: json!({"op":"checkpoint","summary":"Ready","dirty":true}).to_string(),
        reply_to: record(&rooms)["id"].as_u64(),
        ..Default::default()
    };
    assert!(rooms
        .compatible_mission(&worker, update.clone(), true)
        .is_err());
    for bad in [
        Action {
            files: Some(vec!["a".into()]),
            ..update.clone()
        },
        Action {
            reply_to: None,
            ..update.clone()
        },
    ] {
        assert!(rooms.compatible_mission(&worker, bad, false).is_err());
    }
    let cmd = rooms
        .compatible_mission(&worker, update.clone(), false)
        .unwrap();
    assert!(rooms.guard_mission(&cmd).is_some());
    assert!(rooms.process(&worker, "unclaimed".into(), cmd).is_err());
    for n in notices {
        rooms
            .process(&n.target, format!("claim-{}", n.entry), pickup(&n))
            .unwrap();
        let cmd = rooms
            .compatible_mission(&n.target, update.clone(), false)
            .unwrap();
        let mut result = rooms
            .process(&n.target, format!("checkpoint-{}", n.entry), cmd)
            .unwrap()
            .0;
        assert!(coordination::describe_compatibility(
            result.as_object_mut().unwrap()
        ));
        assert!(result["mission"]["protocol"]
            .as_str()
            .unwrap()
            .contains("mission://coordinate"));
    }
    assert!(send(&mut rooms, &manager, assign()).is_err());
    let mut job = assign();
    job["write"] = json!(false);
    assert!(send(&mut rooms, &worker, job.clone()).is_err());
    send(&mut rooms, &manager, job).unwrap();
}

fn linked_return_fixture(enabled: bool, app: &str) -> (Rooms, Chat, Chat, u64) {
    return_fixture(enabled, false, app)
}

fn return_fixture(enabled: bool, repeat: bool, app: &str) -> (Rooms, Chat, Chat, u64) {
    let (mut rooms, worker, manager) = paired();
    rooms.0[0].edit_link(app, true).unwrap();
    let link = &mut rooms.0[0].links[0];
    // Simulate availability without a provider, secret or webhook.
    link.switch_runner(Some("/tmp".into()));
    let mut start = begin();
    start.allow_corrections = enabled;
    start.repeat_corrections = repeat;
    start
        .linked_targets
        .push((app.into(), link.work.revision.clone().unwrap()));
    kickoff(&mut rooms, start);
    send(
        &mut rooms,
        &manager,
        json!({"op":"assist","owner":app,"goal":"Calculate","acceptance":"42"}),
    )
    .unwrap();
    let id = record(&rooms)["tasks"][0]["id"].as_u64().unwrap();
    (rooms, worker, manager, id)
}

#[test]
fn one_return_keeps_logical_task_and_new_delivery_separate() {
    let (mut rooms, worker, manager, id) = linked_return_fixture(true, "devin");
    assert_eq!(automatic::agent_jobs(&mut rooms, &manager).len(), 1);
    rooms.0[0].pickup_link_work(0, id).unwrap();
    rooms.0[0].finish_link_work(0, id, "bad sum").unwrap();
    // The returned task need not be the most recently assigned one.
    send(&mut rooms, &manager, assign()).unwrap();
    let fix = json!({"op":"revise","task":id,"revision":id,"summary":"Show six sevens"});
    assert!(send(&mut rooms, &worker, fix.clone()).is_err());
    assert_eq!(
        rooms.0[0].mission_view("claude")["correctableTasks"],
        json!([id])
    );
    send(&mut rooms, &manager, fix.clone()).unwrap();
    assert!(send(&mut rooms, &manager, fix).is_err());
    assert_eq!(automatic::agent_jobs(&mut rooms, &manager).len(), 1);
    assert!(automatic::agent_jobs(&mut rooms, &manager).is_empty());
    let t = record(&rooms)["tasks"][0].clone();
    let fresh = t["correction"]["delivery"].as_u64().unwrap();
    assert!(fresh > id);
    assert_eq!(t["correction"]["previous"], "Devin · bad sum");
    assert_eq!(t["evidence"], "");
    assert!(rooms.0[0].pickup_link_work(0, id).is_err());
    assert!(send(&mut rooms, &manager, op("accept", id)).is_err());
    let pickup = rooms.0[0].pickup_link_work(0, fresh).unwrap();
    let text = pickup["userTask"]["text"].as_str().unwrap();
    for required in ["Show six sevens", "Calculate", "42", "No deployment"] {
        assert!(text.contains(required));
    }
    assert!(rooms.0[0].finish_link_work(0, id, "late").is_err());
    rooms.0[0]
        .finish_link_work(0, fresh, "7+7+7+7+7+7=42")
        .unwrap();
    assert!(send(&mut rooms, &manager, op("revise", id)).is_err());
    send(&mut rooms, &manager, op("accept", id)).unwrap();
    assert_eq!(record(&rooms)["tasks"][0]["state"], "accepted");
    assert!(record(&rooms)["tasks"][0]["evidence"]
        .as_str()
        .unwrap()
        .contains("=42"));
    let dir = Folder::new();
    let mut store = Rooms::open(dir.file());
    store.0 = rooms.0;
    store.save();
    let restored = Rooms::open(dir.file());
    assert_eq!(record(&restored)["tasks"][0]["correction"], t["correction"]);
}

#[test]
fn no_return_without_grant_or_after_connection_change() {
    for enabled in [true, false] {
        let (mut rooms, _, manager, id) = linked_return_fixture(enabled, "devin");
        rooms.0[0].pickup_link_work(0, id).unwrap();
        rooms.0[0].finish_link_work(0, id, "incomplete").unwrap();
        if enabled {
            rooms.0[0].links[0].switch_runner(Some("/tmp".into()));
        }
        assert!(send(&mut rooms, &manager, op("revise", id)).is_err());
        assert!(rooms.0[0].links[0].work.entry().is_none());
        send(&mut rooms, &manager, op("escalate", id)).unwrap();
        assert_eq!(record(&rooms)["tasks"][0]["state"], "owner");
    }
}

#[test]
fn grok_receipts_survive_completion_and_do_not_leak_into_corrections() {
    let (mut rooms, _, manager, id) = linked_return_fixture(true, "grokbot");
    let receipt = |rooms: &Rooms, n| {
        let entry = rooms.0[0].entries.iter().find(|e| e.id == n).unwrap();
        serde_json::to_value(entry).unwrap()
    };
    let original = receipt(&rooms, id);
    assert!(original.get("pickup_ms").is_none());
    assert!(serde_json::from_value::<state::Entry>(original).is_ok());
    assert!(rooms.0[0].pickup_link_work(0, id + 1).is_err());
    rooms.0[0].pickup_link_work(0, id).unwrap();
    assert!(rooms.0[0].pickup_link_work(0, id).is_err());
    let picked = receipt(&rooms, id);
    assert!(picked["pickup_ms"].is_u64() && picked.get("work_ms").is_none());
    rooms.0[0].finish_link_work(0, id, "first").unwrap();
    let done = receipt(&rooms, id);
    assert_eq!(done["pickup_ms"], picked["pickup_ms"]);
    assert!(done["work_ms"].is_u64());
    send(&mut rooms, &manager, op("revise", id)).unwrap();
    let next = rooms.0[0].links[0].work.entry().unwrap();
    assert_ne!(next, id);
    assert!(receipt(&rooms, next).get("pickup_ms").is_none());
    assert_eq!(receipt(&rooms, id), done);
}

#[test]
fn bot_review_wake_only_for_unclaimed_manager_delivery() {
    let (mut rooms, _, manager, id) = linked_return_fixture(true, "grokbot");
    for delivery in 0..2 {
        let slot = links::wake::pending(&rooms.0[0])
            .unwrap()
            .work
            .entry()
            .unwrap();
        rooms.0[0].paused = true;
        assert!(links::wake::pending(&rooms.0[0]).is_none());
        rooms.0[0].paused = false;
        // No hook in this fixture. Consume the launch once and leave manual pickup available.
        assert!(links::wake::take_review(&mut rooms, &manager).is_none());
        assert!(!rooms.0[0].links[0].work.take_launch());
        if delivery == 1 {
            assert!(slot > id);
            rooms.0[0].cancel_support();
            break;
        }
        rooms.0[0].pickup_link_work(0, slot).unwrap();
        assert!(links::wake::pending(&rooms.0[0]).is_none());
        rooms.0[0].finish_link_work(0, slot, "first pass").unwrap();
        send(&mut rooms, &manager, op("revise", id)).unwrap();
    }
    assert!(rooms.0[0].links[0].work.entry().is_none());
    assert!(links::wake::pending(&rooms.0[0]).is_none());
}

#[test]
fn repeat_requires_new_evidence_each_time_and_preserves_all_rounds() {
    let (mut rooms, worker, manager, id) = return_fixture(true, true, "devin");
    let mut delivery = id;
    for n in 1..=5 {
        assert_eq!(automatic::agent_jobs(&mut rooms, &manager).len(), 1);
        assert!(automatic::agent_jobs(&mut rooms, &manager).is_empty());
        rooms.0[0].pickup_link_work(0, delivery).unwrap();
        assert!(send(&mut rooms, &manager, op("revise", id)).is_err());
        rooms.0[0]
            .finish_link_work(0, delivery, &format!("draft {n}"))
            .unwrap();
        assert_eq!(
            rooms.0[0].mission_view("claude")["correctableTasks"],
            json!([id])
        );
        let fix = json!({"op":"revise","task":id,"revision":delivery,"summary":format!("Fix {n}")});
        assert!(send(&mut rooms, &worker, fix.clone()).is_err());
        send(&mut rooms, &manager, fix.clone()).unwrap();
        assert!(send(&mut rooms, &manager, fix).is_err());
        assert!(send(&mut rooms, &manager, op("accept", id)).is_err());
        assert!(rooms.0[0].finish_link_work(0, delivery, "late").is_err());
        let row = record(&rooms)["tasks"][0].clone();
        assert_eq!(row["id"], id);
        assert_eq!(row["evidence"], "");
        let newer = row["correction"]["delivery"].as_u64().unwrap();
        assert!(newer > delivery);
        delivery = newer;
    }
    rooms.0[0].pickup_link_work(0, delivery).unwrap();
    rooms.0[0]
        .finish_link_work(0, delivery, "verified final")
        .unwrap();
    send(&mut rooms, &manager, op("accept", id)).unwrap();
    assert!(send(&mut rooms, &manager, op("revise", id)).is_err());
    let dir = Folder::new();
    let mut store = Rooms::open(dir.file());
    store.0 = rooms.0;
    store.save();
    let restored = Rooms::open(dir.file());
    let row = record(&restored)["tasks"][0].clone();
    assert_eq!(row["earlier_corrections"].as_array().unwrap().len(), 4);
    assert_eq!(row["earlier_corrections"][0]["previous"], "Devin · draft 1");
    assert_eq!(row["correction"]["feedback"], "Fix 5");
    assert_eq!(row["evidence"], "Devin · verified final");
    assert_eq!(row["state"], "accepted");
}

#[test]
fn repeated_return_never_crosses_a_pause_or_replacement() {
    for mode in ["stop", "replace", "restart", "limit"] {
        let (mut rooms, _, manager, id) = return_fixture(true, true, "grokbot");
        rooms.0[0].pickup_link_work(0, id).unwrap();
        rooms.0[0].finish_link_work(0, id, "draft").unwrap();
        send(&mut rooms, &manager, op("revise", id)).unwrap();
        let next = rooms.0[0].links[0].work.entry().unwrap();
        rooms.0[0].pickup_link_work(0, next).unwrap();
        rooms.0[0].finish_link_work(0, next, "second").unwrap();
        assert_eq!(
            rooms.0[0].mission_view("claude")["correctableTasks"],
            json!([id])
        );
        let dir = Folder::new();
        match mode {
            "stop" => {
                rooms.0[0].stop_work().unwrap();
            }
            "limit" => rooms.0[0].team.as_mut().unwrap().used = team::MAX_EXCHANGES,
            "replace" => rooms.0[0].links[0].switch_runner(Some("/tmp".into())),
            _ => {
                let mut store = Rooms::open(dir.file());
                store.0 = rooms.0;
                store.save();
                rooms = Rooms::open(dir.file());
            }
        }
        assert!(send(&mut rooms, &manager, op("revise", id)).is_err());
        assert!(links::wake::pending(&rooms.0[0]).is_none());
    }
}

#[test]
fn native_worker_can_correct_twice_without_losing_prior_evidence() {
    let (mut rooms, worker, manager) = paired();
    kickoff(&mut rooms, begin());
    let mut task = assign();
    task["write"] = json!(false);
    send(&mut rooms, &manager, task).unwrap();
    let id = record(&rooms)["tasks"][0]["id"].as_u64().unwrap();
    for n in 1..=3 {
        send(&mut rooms, &worker, op("ack", id)).unwrap();
        send(&mut rooms,&worker,json!({"op":"report","task":id,"summary":"result","evidence":format!("v{n}"),"next":"review"})).unwrap();
        send(
            &mut rooms,
            &manager,
            op(if n == 3 { "accept" } else { "revise" }, id),
        )
        .unwrap();
    }
    let row = record(&rooms)["tasks"][0].clone();
    assert_eq!(row["earlier_corrections"][0]["previous"], "v1");
    assert_eq!(row["correction"]["previous"], "v2");
    assert_eq!(row["evidence"], "v3");
}

#[test]
fn owner_scoped_manager_checks_require_file_revision_and_test_evidence() {
    let (mut rooms, worker, manager) = paired();
    let mut start = begin();
    start.allow_writes = false;
    start.manager_checks = "Inspect src/status.ts and run the label test".into();
    kickoff(&mut rooms, start.clone());
    assert_eq!(record(&rooms)["manager_checks"], start.manager_checks);
    assert!(send(&mut rooms, &manager, assign()).is_err());
    let mut job = assign();
    job["write"] = json!(false);
    send(&mut rooms, &manager, job).unwrap();
    let id = record(&rooms)["tasks"][0]["id"].as_u64().unwrap();
    send(&mut rooms, &worker, op("ack", id)).unwrap();
    send(
        &mut rooms,
        &worker,
        json!({"op":"report","task":id,"summary":"Ready","next":"Review","evidence":"Draft"}),
    )
    .unwrap();
    send(&mut rooms, &manager, op("accept", id)).unwrap();
    let complete = json!({"op":"complete","summary":"Ready","evidence":"Inspected status labels","artifact":"src/status.ts","version":"a1b2c3d","integration":"24 cases passed"});
    assert!(send(&mut rooms, &worker, complete.clone()).is_err());
    for key in ["artifact", "version", "integration"] {
        let mut missing = complete.clone();
        missing.as_object_mut().unwrap().remove(key);
        assert!(send(&mut rooms, &manager, missing).is_err());
        assert_eq!(record(&rooms)["state"], "active");
    }
    send(&mut rooms, &manager, complete).unwrap();
    let m = record(&rooms);
    assert!(m["result"]
        .as_str()
        .unwrap()
        .contains("src/status.ts at a1b2c3d · 24 cases passed"));
}

#[test]
fn invalid_owner_checks_do_not_dispatch() {
    let (mut rooms, _, _) = paired();
    rooms.0[0].lead = Some("claude".into());
    let id = rooms.0[0].id.clone();
    for scope in ["x".repeat(221), "test\nother".into()] {
        let mut start = begin();
        start.manager_checks = scope;
        assert!(rooms.human(&id, start).is_err());
        assert!(record(&rooms).is_null());
    }
}

#[test]
fn grok_review_requests_direct_finish_and_one_pickup() {
    let (mut rooms, _, _, id) = linked_return_fixture(true, "grokbot");
    let result = rooms.0[0].pickup_link_work(0, id).unwrap();
    assert!(result["guidance"]
        .as_str()
        .unwrap()
        .contains(&format!("finish {id} ")));
    assert!(result["userTask"]["text"]
        .as_str()
        .unwrap()
        .contains("one brief line"));
    assert!(rooms.0[0].pickup_link_work(0, id).is_err());
    let current = rooms.0[0].links[0].work.view(true);
    assert!(current["current"]["pickupSeconds"].is_number());
    assert!(current["current"]["workingSeconds"].is_number());
    rooms.0[0].finish_link_work(0, id, "Direct reply").unwrap();
    assert_eq!(record(&rooms)["tasks"][0]["state"], "review");
}

#[test]
fn manager_recruits_only_the_selected_chat_then_assigns_after_checkpoint() {
    let (mut rooms, worker, manager) = paired();
    let (extra, name) = helper(&mut rooms, "second");
    let since = rooms.0[0]
        .members
        .iter()
        .find(|m| m.name == name)
        .unwrap()
        .since;
    let mut start = begin();
    start.standby.push((name.clone(), since));
    assert_eq!(kickoff(&mut rooms, start).len(), 2);
    assert!(!rooms.0[0].working(&name));
    assert_eq!(
        rooms.0[0].mission_view("claude")["availableChats"],
        json!([name])
    );
    assert_eq!(
        rooms.0[0].mission_view("codex")["availableChats"],
        json!([])
    );
    let request = json!({"op":"recruit","owner":name});
    for bad in [
        json!({"op":"recruit","owner":"codex"}),
        json!({"op":"recruit","owner":"claude-3"}),
        json!({"op":"recruit","owner":name,"revision":1}),
        json!({"op":"recruit","owner":name,"goal":"new instructions"}),
        json!({"op":"recruit","owner":name,"write":true}),
    ] {
        assert!(send(&mut rooms, &manager, bad).is_err());
    }
    assert!(send(&mut rooms, &worker, request.clone()).is_err());
    let notices = send(&mut rooms, &manager, request.clone()).unwrap().1;
    assert_eq!(notices.len(), 1);
    assert!(notices[0].target == extra);
    assert_eq!(
        rooms.0[0].mission_view("claude")["availableChats"],
        json!([])
    );
    assert!(send(&mut rooms, &manager, request).is_err());
    let mut task = assign();
    task["owner"] = json!(name);
    assert!(send(&mut rooms, &manager, task.clone()).is_err());
    assert!(rooms
        .process(&worker, "wrong".into(), pickup(&notices[0]))
        .is_err());
    let used = rooms.0[0].team.as_ref().unwrap().used;
    assert!(used > 0);
    rooms.0[0].team.as_mut().unwrap().used = team::MAX_EXCHANGES;
    assert!(rooms
        .process(&extra, "blocked-at-limit".into(), pickup(&notices[0]))
        .is_err());
    rooms.0[0].team.as_mut().unwrap().used = used;
    let receipt = rooms
        .process(&extra, "take".into(), pickup(&notices[0]))
        .unwrap()
        .0;
    assert_eq!(rooms.0[0].team.as_ref().unwrap().used, used);
    assert!(receipt["userTask"]["source"]
        .as_str()
        .unwrap()
        .contains("standby"));
    assert!(receipt["userTask"]["text"]
        .as_str()
        .unwrap()
        .contains("Validate payment"));
    assert!(rooms
        .process(&extra, "replay".into(), pickup(&notices[0]))
        .is_err());
    assert!(send(&mut rooms, &manager, task.clone()).is_err());
    send(&mut rooms,&extra,json!({"op":"checkpoint","summary":"Ready","dirty":false,"repo":"project","base":"1234","branch":"extra"})).unwrap();
    let notices = send(&mut rooms, &manager, task).unwrap().1;
    assert!(notices.len() == 1 && notices[0].target == extra);
    let id = record(&rooms)["tasks"][0]["id"].as_u64().unwrap();
    send(&mut rooms, &extra, op("ack", id)).unwrap();
    assert_eq!(record(&rooms)["tasks"][0]["state"], "received");
    assert!(!rooms.0[0].delegate && rooms.0[0].agent_starts.is_none());
}

#[test]
fn standby_is_bound_to_this_chat_and_uninterrupted_mission() {
    for mode in ["pause", "replace", "stop", "restart", "limit"] {
        let (mut rooms, _, manager) = paired();
        let (_, name) = helper(&mut rooms, "second");
        let since = rooms.0[0]
            .members
            .iter()
            .find(|m| m.name == name)
            .unwrap()
            .since;
        let id = rooms.0[0].id.clone();
        rooms.0[0].lead = Some("claude".into());
        for bad in [
            vec![(name.clone(), since + 1)],
            vec![(name.clone(), since); 2],
            vec![("codex".into(), 0)],
        ] {
            assert!(rooms
                .human(
                    &id,
                    Action {
                        standby: bad,
                        ..begin()
                    }
                )
                .is_err());
        }
        kickoff(
            &mut rooms,
            Action {
                standby: vec![(name.clone(), since)],
                ..begin()
            },
        );
        let dir = Folder::new();
        match mode {
            "pause" => {
                rooms.human(&id, window("pause")).unwrap();
                assert_eq!(record(&rooms)["onDemand"]["chats"], json!([]));
            }
            "stop" => {
                rooms.human(&id, window("stop_work")).unwrap();
                assert_eq!(record(&rooms)["onDemand"]["chats"], json!([]));
            }
            "replace" => {
                rooms.0[0]
                    .members
                    .iter_mut()
                    .find(|m| m.name == name)
                    .unwrap()
                    .since += 1
            }
            "limit" => rooms.0[0].team.as_mut().unwrap().used = team::MAX_EXCHANGES,
            _ => {
                let mut store = Rooms::open(dir.file());
                store.0 = rooms.0;
                store.save();
                rooms = Rooms::open(dir.file());
                assert_eq!(record(&rooms)["onDemand"]["chats"], json!([]));
            }
        }
        assert!(send(&mut rooms, &manager, json!({"op":"recruit","owner":name})).is_err());
        assert!(record(&rooms)["people"].get(&name).is_none());
    }
}

fn reviews(app: &str, repeat: bool, corrections: bool) -> (Rooms, Chat, Chat) {
    let (mut rooms, worker, manager) = paired();
    rooms.0[0].edit_link(app, true).unwrap();
    let link = &mut rooms.0[0].links[0];
    link.switch_runner(Some("/tmp".into()));
    let mut start = begin();
    start.allow_corrections = corrections;
    start
        .linked_targets
        .push((app.into(), link.work.revision.clone().unwrap()));
    if repeat {
        start.repeat_reviews.push(app.into());
    }
    kickoff(&mut rooms, start);
    (rooms, worker, manager)
}
fn review(app: &str, n: usize) -> Value {
    json!({"op":"assist","owner":app,"goal":format!("Review item {n}"),"acceptance":"42"})
}

#[test]
fn distinct_reviews_launch_once_each_only_after_acceptance() {
    for app in ["devin", "antigravity"] {
        let (mut rooms, worker, manager) = reviews(app, true, false);
        for n in 0..3 {
            let rev = record(&rooms)["revision"].clone();
            assert!(send(&mut rooms, &worker, review(app, n)).is_err());
            let mut forged = review(app, n);
            forged["write"] = json!(true);
            assert!(send(&mut rooms, &manager, forged).is_err());
            send(&mut rooms, &manager, review(app, n)).unwrap();
            let id = record(&rooms)["tasks"][n]["id"].as_u64().unwrap();
            assert_eq!(automatic::agent_jobs(&mut rooms, &manager).len(), 1);
            assert!(automatic::agent_jobs(&mut rooms, &manager).is_empty());
            assert!(send(&mut rooms, &manager, review(app, n + 1)).is_err());
            let task = rooms.0[0].pickup_link_work(0, id).unwrap();
            assert!(task["userTask"]["text"]
                .as_str()
                .unwrap()
                .contains("Read-only review"));
            rooms.0[0].finish_link_work(0, id, "proof").unwrap();
            assert!(send(&mut rooms, &manager, review(app, n + 1)).is_err());
            assert!(send(&mut rooms, &manager, op("revise", id)).is_err());
            send(&mut rooms, &manager, op("accept", id)).unwrap();
            assert_eq!(
                rooms.0[0].mission_view("claude")["availableHelpers"],
                json!([app])
            );
            assert!(send(&mut rooms, &manager, review(app, n)).is_err());
            let mut stale = review(app, n + 1);
            stale["revision"] = rev;
            assert!(send(&mut rooms, &manager, stale).is_err());
        }
        assert_eq!(record(&rooms)["tasks"].as_array().unwrap().len(), 3);
        assert!(rooms.0[0].agent_starts.is_none() && !rooms.0[0].delegate);
    }
}

#[test]
fn no_new_review_without_continuous_authority() {
    for mode in [
        "default",
        "replace",
        "stop",
        "restart",
        "failure",
        "interrupted",
    ] {
        let (mut rooms, _, manager) = reviews("devin", mode != "default", false);
        send(&mut rooms, &manager, review("devin", 0)).unwrap();
        let id = rooms.0[0].links[0].work.entry().unwrap();
        rooms.0[0].pickup_link_work(0, id).unwrap();
        if mode == "failure" {
            rooms.0[0].end_link_work(0, "interrupted");
            send(
                &mut rooms,
                &manager,
                json!({"op":"resolve","task":id,"summary":"Alternate","evidence":"42"}),
            )
            .unwrap();
        } else {
            rooms.0[0].finish_link_work(0, id, "42").unwrap();
            if mode == "replace" {
                rooms.0[0].links[0].switch_runner(Some("/tmp".into()));
            }
            if mode == "interrupted" {
                rooms.0[0].cancel_support();
            }
            send(&mut rooms, &manager, op("accept", id)).unwrap();
        }
        let dir = Folder::new();
        if mode == "restart" {
            let mut store = Rooms::open(dir.file());
            store.0 = rooms.0;
            store.save();
            rooms = Rooms::open(dir.file());
            assert_eq!(record(&rooms)["onDemand"]["reviews"], json!([]));
        }
        if mode == "stop" {
            let key = rooms.0[0].id.clone();
            rooms.human(&key, window("stop_work")).unwrap();
        }
        assert!(
            send(&mut rooms, &manager, review("devin", 1)).is_err(),
            "{mode}"
        );
        assert!(rooms.0[0].links[0].work.entry().is_none());
    }
}

#[test]
fn fresh_review_never_inherits_a_task_approval_or_a_correction() {
    let (mut rooms, _, manager) = reviews("devin", true, true);
    send(&mut rooms, &manager, review("devin", 0)).unwrap();
    let r = &mut rooms.0[0];
    let id = r.links[0].work.entry().unwrap();
    r.pickup_link_work(0, id).unwrap();
    let prompt = automatic::Permission::new("Fixture request".into());
    let decision = Action {
        action: "allow_link_task".into(),
        target: "devin".into(),
        reply_to: Some(id),
        code: prompt.visible().unwrap()["token"].as_str().unwrap().into(),
        ..Default::default()
    };
    r.links[0].work.permission = Some(prompt);
    r.decide_automatic(&decision).unwrap();
    assert!(r.links[0].work.allowance.is_some());
    r.finish_link_work(0, id, "41").unwrap();
    send(&mut rooms, &manager, op("revise", id)).unwrap();
    let r = &mut rooms.0[0];
    assert!(r.links[0].work.allowance.is_none());
    let correction = r.links[0].work.entry().unwrap();
    r.pickup_link_work(0, correction).unwrap();
    r.finish_link_work(0, correction, "42").unwrap();
    assert!(send(&mut rooms, &manager, op("revise", id)).is_err());
    send(&mut rooms, &manager, op("accept", id)).unwrap();
    send(&mut rooms, &manager, review("devin", 1)).unwrap();
    let r = &mut rooms.0[0];
    let next = r.links[0].work.entry().unwrap();
    assert!(next > correction);
    r.pickup_link_work(0, next).unwrap();
    assert!(r.links[0].work.allowance.is_none());
    assert!(r.links[0].work.permission.is_none());
    r.links[0].work.permission = Some(automatic::Permission::new("New request".into()));
    assert!(r.decide_automatic(&decision).is_err());
    assert!(r
        .decide_automatic(&Action {
            reply_to: Some(next),
            ..decision
        })
        .is_err());
    assert!(r.links[0].work.allowance.is_none());
    let m = record(&rooms);
    assert!(m["tasks"][0]["correction"].is_object());
    assert!(m["tasks"][1]["correction"].is_null());
}

#[test]
fn fresh_reviews_reject_unselected_manual_and_bot_seats() {
    for app in ["devin", "grokbot", "cursor"] {
        let (mut rooms, _, _) = paired();
        let room = &mut rooms.0[0];
        room.lead = Some("claude".into());
        room.edit_link(app, true).unwrap();
        let link = &mut room.links[0];
        link.switch_runner(Some("/tmp".into()));
        let mut start = begin();
        start.repeat_reviews = vec![app.into()];
        let revision = link.work.revision.clone().unwrap();
        assert!(room.begin_mission(&start).is_err());
        start.linked_targets.push((app.into(), revision));
        if app == "devin" {
            start.repeat_reviews.push(app.into());
            assert!(room.begin_mission(&start).is_err());
            start.repeat_reviews.pop();
            room.links[0].switch_runner(None);
        }
        assert!(room.begin_mission(&start).is_err());
        assert!(room.mission.is_none() && room.starts.is_empty());
    }
}
