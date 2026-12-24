use super::*;

fn chat(provider: &str) -> Chat {
    Chat {
        session: Session {
            provider: provider.into(),
            id: format!("{provider}-session"),
            cwd: "/tmp".into(),
        },
        pid: 77,
        helper: 78,
    }
}

fn action(kind: &str) -> Action {
    Action {
        action: kind.into(),
        text: "Check discounts".into(),
        ..Action::default()
    }
}

fn paired() -> (Rooms, Chat, Chat) {
    let (mut rooms, manager, worker) = (Rooms::default(), chat("codex"), chat("claude"));
    let invite = rooms
        .process(&manager, "i".into(), action("invite"))
        .unwrap()
        .0;
    let join = Action {
        code: invite["code"].as_str().unwrap().into(),
        ..action("join")
    };
    let (state, notices) = rooms.process(&worker, "j".into(), join).unwrap();
    assert_eq!(state["yourRole"], "worker");
    assert_eq!(notices[0].target, manager);
    assert!(!state.to_string().contains("codex-session"));
    (rooms, manager, worker)
}

fn use_code(kind: &str, code: &str) -> Action {
    Action {
        action: kind.into(),
        code: code.into(),
        ..Default::default()
    }
}

#[test]
fn app_rooms_accept_either_chat_first_and_only_show_codes_in_the_ui() {
    for (first, second) in [("codex", "claude"), ("claude", "codex")] {
        let folder = Folder::new();
        let mut rooms = Rooms::open(folder.file());
        let id = rooms.create("Plan release".into(), "codex".into()).unwrap();
        let empty = rooms.0[0].snapshot();
        assert_eq!(empty["members"], json!([]));
        assert_eq!(empty["id"], id);
        assert!(empty.get("invitation").is_none());
        let setup = &empty["setup"];
        let a = setup[first].as_str().unwrap();
        let b = setup[second].as_str().unwrap();
        assert_ne!(a, b);
        assert_eq!((a.len(), b.len()), (12, 12));
        assert!((1..=600).contains(&setup["expiresInSeconds"].as_u64().unwrap()));
        rooms.save();
        assert!(!folder.file().exists());
        let (one, two) = (chat(first), chat(second));
        assert!(rooms
            .process(&one, "bad".into(), use_code("join", b))
            .is_err());
        assert!(rooms
            .process(&two, "bad".into(), use_code("decline", a))
            .is_err());
        assert!(rooms
            .process(&one, "bad".into(), use_code("join", "  "))
            .is_err());
        assert!(rooms.human(&id, action("pause")).is_err());
        assert!(rooms.0[0].members.is_empty());

        let started = rooms.0[0].created;
        let (waiting, notices) = rooms
            .process(&one, "first".into(), use_code("join", &a.to_lowercase()))
            .unwrap();
        assert!(notices.is_empty());
        assert_eq!(waiting["room"], id);
        assert!(rooms
            .process(&one, "change".into(), action("invite"))
            .is_err());
        assert_eq!(rooms.0[0].created, started);
        let check = rooms
            .process(&one, "check".into(), action("check"))
            .unwrap()
            .0;
        let single = rooms.0[0].snapshot();
        assert!(single.get("setup").is_none());
        assert_eq!(single["invitation"]["code"], b);
        assert!(!single.to_string().contains(a));
        for seen in [waiting, check, json!(rooms.0)] {
            assert!(!seen.to_string().contains(a));
            assert!(!seen.to_string().contains(b));
        }
        rooms.save();
        assert!(!folder.file().exists());
        let mut wrong_folder = two.clone();
        wrong_folder.session.cwd = "/".into();
        assert!(rooms
            .process(&wrong_folder, "other".into(), use_code("join", b))
            .is_err());
        let mut duplicate = one.clone();
        duplicate.session.id.push_str("-other");
        for code in [a, b] {
            assert!(rooms
                .process(&duplicate, "dup".into(), use_code("join", code))
                .is_err());
        }
        let (joined, notices) = rooms
            .process(&two, "second".into(), use_code("join", b))
            .unwrap();
        assert_eq!(notices.len(), 1);
        assert_eq!(notices[0].target, one);
        assert_eq!(joined["room"], id);
        assert_eq!(joined["manager"], "codex");
        assert_eq!(rooms.0[0].members[0].chat.name(), "codex");
        assert_eq!(joined["managerCanAssign"], false);
        rooms.save();
        let saved = folder.text();
        assert!(saved.contains("Plan release"));
        for code in [a, b] {
            assert!(!joined.to_string().contains(code));
            assert!(!rooms.0[0].snapshot().to_string().contains(code));
            assert!(!saved.contains(code));
        }
    }
}

#[test]
fn app_invites_share_one_deadline_and_can_be_canceled_before_either_join() {
    for first_joined in [false, true] {
        for end in ["decline", "disconnect", "expire"] {
            let mut rooms = Rooms::default();
            let id = rooms.create("Build".into(), "claude".into()).unwrap();
            let snapshot = rooms.0[0].snapshot();
            let a = snapshot["setup"]["codex"].as_str().unwrap();
            let b = snapshot["setup"]["claude"].as_str().unwrap();
            rooms.0[0].created -= Duration::from_secs(590);
            if first_joined {
                rooms
                    .process(&chat("codex"), "1".into(), use_code("join", a))
                    .unwrap();
                assert!(
                    rooms.0[0].snapshot()["invitation"]["expiresInSeconds"]
                        .as_u64()
                        .unwrap()
                        <= 10
                );
            }
            match end {
                "disconnect" => {
                    rooms.human(&id, action("disconnect")).unwrap();
                }
                "decline" => {
                    rooms
                        .process(&chat("claude"), "d".into(), use_code("decline", b))
                        .unwrap();
                }
                _ => {
                    rooms.0[0].created -= Duration::from_secs(11);
                }
            }
            assert!(rooms
                .process(&chat("claude"), "2".into(), use_code("join", b))
                .is_err());
            assert!(rooms
                .process(&chat("codex"), "3".into(), use_code("join", a))
                .is_err());
            assert!(rooms.0.is_empty());
        }
    }
}

#[test]
fn app_creation_validates_inputs_and_shares_the_room_limit_and_session_rules() {
    let (mut rooms, manager, worker) = paired();
    for (goal, lead) in [
        (" ", "codex"),
        ("a\nb", "claude"),
        ("Goal", ""),
        ("Goal", "other"),
    ] {
        assert!(rooms.create(goal.into(), lead.into()).is_err());
    }
    assert!(rooms
        .process(&chat("claude"), "c".into(), action("create"))
        .is_err());
    assert_eq!(rooms.0.len(), 1);
    for i in 1..16 {
        rooms.create(format!("Room {i}"), "claude".into()).unwrap();
    }
    assert!(rooms.create("Too many".into(), "codex".into()).is_err());
    let mut fresh = chat("codex");
    fresh.session.id.push_str("-new");
    assert!(rooms.process(&fresh, "i".into(), action("invite")).is_err());
    let snapshot = rooms.0[1].snapshot();
    for user in [&manager, &worker] {
        let code = snapshot["setup"][user.name()].as_str().unwrap();
        assert!(rooms
            .process(user, "x".into(), use_code("join", code))
            .is_err());
    }
    assert!(rooms.0[1].members.is_empty());
    rooms.0[1].created -= Duration::from_secs(601);
    rooms.create("New room".into(), "codex".into()).unwrap();
    assert_eq!(rooms.0.len(), 16);
}

#[test]
fn only_the_chosen_project_and_other_provider_can_use_a_code_once() {
    let (mut rooms, a, b) = (Rooms::default(), chat("claude"), chat("codex"));
    let invite = rooms
        .process(
            &a,
            "i".into(),
            Action {
                manager: "codex".into(),
                ..action("invite")
            },
        )
        .unwrap()
        .0;
    let code = invite["code"].as_str().unwrap();
    assert!(!serde_json::to_string(&rooms.0).unwrap().contains(code));
    let join = || Action {
        code: code.to_lowercase(),
        ..action("join")
    };
    let mut other = a.clone();
    other.session.id = "other".into();
    assert!(rooms.process(&other, "c".into(), join()).is_err());
    let mut wrong = b.clone();
    wrong.session.cwd = "/".into();
    assert!(rooms.process(&wrong, "d".into(), join()).is_err());
    assert_eq!(
        rooms.process(&b, "j".into(), join()).unwrap().0["yourRole"],
        "manager"
    );
    assert_eq!(rooms.0[0].members[0].chat, b);
    assert!(rooms.process(&other, "k".into(), join()).is_err());
    assert!(rooms.process(&a, "l".into(), action("invite")).is_err());
    let mut restarted = b.clone();
    restarted.pid += 1;
    assert_eq!(
        rooms
            .process(&restarted, "m".into(), action("check"))
            .unwrap()
            .0,
        json!({"paused":true})
    );
    rooms.process(&a, "n".into(), action("leave")).unwrap();
    assert!(rooms.process(&b, "o".into(), action("check")).is_err());
}

#[test]
fn expired_or_declined_invites_do_not_expose_a_room() {
    let (mut rooms, a, b) = (Rooms::default(), chat("claude"), chat("codex"));
    for expire in [true, false] {
        let invitation = rooms.process(&a, "i".into(), action("invite")).unwrap().0;
        let code = invitation["code"].as_str().unwrap();
        if expire {
            rooms.0[0].created -= Duration::from_secs(601);
        } else {
            rooms
                .process(
                    &b,
                    "d".into(),
                    Action {
                        code: code.into(),
                        ..action("decline")
                    },
                )
                .unwrap();
        }
        assert!(rooms
            .process(
                &b,
                "j".into(),
                Action {
                    code: code.into(),
                    ..action("join")
                }
            )
            .is_err());
        assert!(rooms.0.is_empty());
    }
}

#[test]
fn assignment_can_be_challenged_and_manager_can_respond_once() {
    let (mut rooms, m, w) = paired();
    assert!(rooms.process(&w, "a".into(), action("assign")).is_err());
    let id = rooms.0[0].id.clone();
    assert!(rooms.process(&m, "no".into(), action("assign")).is_err());
    rooms.human(&id, action("delegate")).unwrap();
    let (assigned, signals) = rooms.process(&m, "b".into(), action("assign")).unwrap();
    let assignment = assigned["waitingForReply"].as_u64();
    assert_eq!(signals[0].target, w);
    assert!(!signals[0].text.contains("discounts"));
    assert!(rooms.process(&w, "c".into(), action("ask")).is_err());
    let review = || Action {
        reply_to: assignment,
        ..action("review")
    };
    let state = rooms.process(&w, "d".into(), review()).unwrap().0;
    let reply = || Action {
        reply_to: state["waitingForReply"].as_u64(),
        ..action("reply")
    };
    assert!(rooms.process(&w, "e".into(), reply()).is_err());
    assert!(rooms
        .process(
            &m,
            "f".into(),
            Action {
                reply_to: assignment,
                ..action("reply")
            }
        )
        .is_err());
    assert_eq!(rooms.process(&m, "g".into(), reply()).unwrap().1.len(), 1);
    assert!(rooms.process(&m, "g".into(), reply()).unwrap().1.is_empty());
    assert!(rooms.process(&m, "h".into(), reply()).is_err());
    assert!(rooms.process(&w, "i".into(), review()).is_err());
}

#[test]
fn separate_human_controls_respect_pause_and_targeting() {
    let (mut rooms, m, w) = paired();
    let id = rooms.0[0].id.clone();
    let message = || Action {
        target: "claude".into(),
        text: "Specific feedback".into(),
        ..action("message")
    };
    assert!(rooms.process(&m, "m".into(), message()).is_err());
    assert_eq!(rooms.human(&id, message()).unwrap().1[0].target, w);
    for c in [&m, &w] {
        let state = rooms.process(c, "c".into(), action("check")).unwrap().0;
        assert_eq!(state.to_string().contains("Specific feedback"), c == &w);
    }
    rooms.human(&id, action("pause")).unwrap();
    assert_eq!(
        rooms.process(&m, "d".into(), action("check")).unwrap().0,
        json!({"paused":true})
    );
    assert!(rooms.process(&w, "e".into(), action("review")).is_err());
    assert!(rooms.human(&id, message()).is_err());
    assert!(rooms.process(&m, "f".into(), action("resume")).is_err());
    rooms.human(&id, action("resume")).unwrap();
    rooms.human(&id, action("disconnect")).unwrap();
    assert!(rooms.human(&id, message()).is_err());
}

#[test]
fn handoff_checks_the_current_conflict_and_never_sends_file_contents() {
    let (mut rooms, m, w) = paired();
    let id = rooms.0[0].id.clone();
    let update = |path: &str| Action {
        file: Some(path.into()),
        ..action("update")
    };
    for path in [
        "/etc/passwd",
        "foo/../secret",
        "./bar",
        "token=example-value",
        "a\nb",
    ] {
        assert!(rooms.process(&m, "a".into(), update(path)).is_err());
    }
    assert!(rooms
        .process(
            &w,
            "b".into(),
            Action {
                text: "password=example-value".into(),
                ..action("ask")
            }
        )
        .is_err());
    assert!(rooms
        .process(&m, "c".into(), update("src/Cart.ts"))
        .unwrap()
        .1
        .is_empty());
    assert_eq!(
        rooms
            .process(&w, "d".into(), update("src/cart.ts"))
            .unwrap()
            .0["conflict"],
        "src/cart.ts"
    );
    let handoff = |file: &str| Action {
        target: "claude".into(),
        file: Some(file.into()),
        ..action("handoff")
    };
    assert!(rooms.human(&id, handoff("other.ts")).is_err());
    let (state, signals) = rooms.human(&id, handoff("src/cart.ts")).unwrap();
    assert_eq!(signals.len(), 2);
    assert!(state["conflict"].is_null());
    assert!(state["members"][0]["file"].is_null());
    assert_eq!(state["members"][1]["file"], "src/cart.ts");
}

#[test]
fn pin_open_request_and_limit_automatic_turns_until_user_renews() {
    let (mut rooms, m, w) = paired();
    let id = rooms.0[0].id.clone();
    for i in 0..5 {
        let (state, signals) = rooms.process(&w, format!("ask{i}"), action("ask")).unwrap();
        assert_eq!(signals.len(), usize::from(i < 4));
        if i == 0 {
            for j in 0..84 {
                rooms
                    .process(&w, format!("update{j}"), action("update"))
                    .unwrap();
            }
            assert_eq!(rooms.0[0].entries.len(), 80);
        }
        let reply = Action {
            reply_to: state["waitingForReply"].as_u64(),
            ..action("reply")
        };
        assert_eq!(
            rooms
                .process(&m, format!("reply{i}"), reply)
                .unwrap()
                .1
                .len(),
            usize::from(i < 4)
        );
    }
    assert!(rooms.process(&m, "renew".into(), action("renew")).is_err());
    rooms.human(&id, action("renew")).unwrap();
    assert_eq!(
        rooms
            .process(&m, "new".into(), action("ask"))
            .unwrap()
            .1
            .len(),
        1
    );
}

#[test]
fn multiple_chats_in_the_same_folder_cannot_cross_read_or_cross_reply() {
    let (mut rooms, m, w) = paired();
    let mut second_manager = w.clone();
    let mut second_worker = m.clone();
    second_manager.session.id.push_str("-other");
    second_worker.session.id.push_str("-other");
    // In particular the same Codex PID can own multiple distinct chats.
    let invite = rooms
        .process(
            &second_manager,
            "1".into(),
            Action {
                text: "Other project task".into(),
                ..action("invite")
            },
        )
        .unwrap()
        .0;
    let join = Action {
        code: invite["code"].as_str().unwrap().into(),
        ..action("join")
    };
    assert!(rooms.process(&m, "2".into(), join).is_err());
    let join = Action {
        code: invite["code"].as_str().unwrap().into(),
        ..action("join")
    };
    rooms.process(&second_worker, "2".into(), join).unwrap();
    let (question, notices) = rooms.process(&w, "3".into(), action("ask")).unwrap();
    assert_eq!(notices[0].target, m);
    let other = rooms
        .process(&second_worker, "4".into(), action("check"))
        .unwrap()
        .0;
    assert_ne!(question["room"], other["room"]);
    assert!(!other.to_string().contains("discounts"));
    assert!(rooms
        .process(
            &second_worker,
            "5".into(),
            Action {
                reply_to: question["waitingForReply"].as_u64(),
                ..action("reply")
            }
        )
        .is_err());
    rooms.process(&m, "6".into(), action("leave")).unwrap();
    assert_eq!(rooms.0.len(), 1);
    assert!(rooms
        .process(&second_manager, "7".into(), action("check"))
        .is_ok());
}

#[test]
fn delayed_notice_for_a_closed_recipient_stays_in_the_room() {
    // The synthetic Codex session has no writer lock and cannot be resumed.
    let (mut rooms, _, worker) = paired();
    let (_, notices) = rooms.process(&worker, "q".into(), action("ask")).unwrap();
    let hub = Hub(Arc::new(Mutex::new(rooms)));
    hub.dispatch(notices);
    for _ in 0..100 {
        let delivery = hub.0.lock().unwrap().0[0]
            .entries
            .last()
            .unwrap()
            .delivery
            .clone();
        if delivery != "sending" {
            assert_eq!(delivery, "codex · room");
            return;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    panic!("delivery status stayed pending for an offline recipient");
}

#[test]
fn invitation_replacement_rotates_code_and_a_new_helper_pauses_but_cannot_switch_folder() {
    let (mut rooms, a, b) = (Rooms::default(), chat("codex"), chat("claude"));
    let first = rooms.process(&a, "1".into(), action("invite")).unwrap().0;
    let same = rooms.process(&a, "2".into(), action("invite")).unwrap().0;
    assert_eq!(first["code"], same["code"]);
    assert!(same["status"].as_str().unwrap().contains("Same"));
    let new = rooms
        .process(
            &a,
            "3".into(),
            Action {
                text: "Changed".into(),
                manager: "claude".into(),
                ..action("invite")
            },
        )
        .unwrap()
        .0;
    assert_ne!(first["code"], new["code"]);
    assert_eq!(new["goal"], "Changed");
    assert_eq!(new["manager"], "claude");
    let join = |v: &Value| Action {
        code: v["code"].as_str().unwrap().into(),
        ..action("join")
    };
    assert!(rooms.process(&b, "4".into(), join(&first)).is_err());
    rooms.process(&b, "5".into(), join(&new)).unwrap();
    let mut changed = a.clone();
    changed.helper += 1;
    assert_eq!(
        rooms
            .process(&changed, "6".into(), action("check"))
            .unwrap()
            .0,
        json!({"paused":true})
    );
    assert!(rooms.process(&changed, "6b".into(), action("ask")).is_err());
    changed = a.clone();
    changed.session.cwd = "/".into();
    assert!(rooms
        .process(&changed, "7".into(), action("invite"))
        .is_err());
    assert_eq!(rooms.0.len(), 1);
}

#[test]
fn cancel_requires_the_current_request_and_sender_manager_or_human() {
    let (mut r, m, w) = paired();
    let id = r.0[0].id.clone();
    let q = r.process(&m, "q".into(), action("ask")).unwrap().0;
    let cancel = || Action {
        reply_to: q["waitingForReply"].as_u64(),
        text: String::new(),
        action: "cancel".into(),
        ..Default::default()
    };
    assert!(r.process(&w, "x".into(), cancel()).is_err());
    r.human(&id, cancel()).unwrap();
    assert!(r
        .process(
            &w,
            "late".into(),
            Action {
                reply_to: cancel().reply_to,
                ..action("reply")
            }
        )
        .is_err());
    let q = r.process(&w, "new".into(), action("review")).unwrap().0;
    assert!(r.human(&id, cancel()).is_err());
    r.process(
        &w,
        "withdraw".into(),
        Action {
            reply_to: q["waitingForReply"].as_u64(),
            ..cancel()
        },
    )
    .unwrap();
    assert!(r.0[0].pending.is_none());
    let q = r.process(&w, "ask".into(), action("ask")).unwrap().0;
    r.process(
        &m,
        "close".into(),
        Action {
            reply_to: q["waitingForReply"].as_u64(),
            ..cancel()
        },
    )
    .unwrap();
    assert!(r.0[0].pending.is_none());
}

#[test]
fn path_plans_are_additive_with_boundary_aware_overlaps_and_once_only_alerts() {
    let (mut r, m, w) = paired();
    let id = r.0[0].id.clone();
    let update = |s: &str| Action {
        file: Some(s.into()),
        ..action("update")
    };
    r.process(&m, "a".into(), update("src/")).unwrap();
    r.process(&m, "b".into(), update("README.md")).unwrap();
    assert!(r
        .process(&w, "c".into(), update("src-v2/main"))
        .unwrap()
        .1
        .is_empty());
    let (state, notices) = r.process(&w, "d".into(), update("SRC/main.rs")).unwrap();
    assert_eq!(notices.len(), 1);
    assert_eq!(notices[0].target, m);
    assert!(!notices[0].text.contains("main.rs"));
    assert_eq!(state["conflicts"], json!(["SRC/main.rs"]));
    assert!(r
        .process(&w, "e".into(), update("src/main.rs"))
        .unwrap()
        .1
        .is_empty());
    r.process(&w, "f".into(), update("src/other.rs")).unwrap();
    let handoff = Action {
        target: "claude".into(),
        file: Some("SRC/main.rs".into()),
        ..action("handoff")
    };
    let (state, notices) = r.human(&id, handoff).unwrap();
    assert_eq!(notices.len(), 2);
    assert_eq!(state["members"][0]["excluded"], json!(["SRC/main.rs"]));
    assert_eq!(state["conflicts"], json!(["src/other.rs"]));
    assert_eq!(state["members"][0]["files"], json!(["src", "README.md"]));
    let files = |v: Vec<&str>| Action {
        files: Some(v.into_iter().map(String::from).collect()),
        ..action("update")
    };
    assert!(r
        .process(&w, "g".into(), files(vec!["ok", "../other"]))
        .is_err());
    assert!(r.process(&w, "h".into(), files(vec!["a"; 25])).is_err());
    assert_eq!(r.0[0].conflicts().len(), 1);
    let (_, alert) = r
        .process(&w, "i".into(), files(vec!["ReadMe.md", "src"]))
        .unwrap();
    assert_eq!(alert.len(), 1);
    assert_eq!(r.0[0].conflicts().len(), 2);
    r.process(&w, "clear".into(), files(vec![])).unwrap();
    assert!(r.0[0].conflicts().is_empty());
}

#[test]
fn user_controls_roles_and_tasks_including_revocation() {
    let (mut r, m, w) = paired();
    let id = r.0[0].id.clone();
    for c in [&m, &w] {
        for kind in [
            "delegate",
            "manager",
            "task",
            "invite_architect",
            "remove_architect",
        ] {
            assert!(r
                .process(
                    c,
                    kind.into(),
                    Action {
                        target: "claude".into(),
                        ..action(kind)
                    }
                )
                .is_err());
        }
    }
    let (.., notices) = r
        .human(
            &id,
            Action {
                target: "codex".into(),
                ..action("task")
            },
        )
        .unwrap();
    assert_eq!(notices[0].target, m);
    r.human(&id, action("delegate")).unwrap();
    r.human(
        &id,
        Action {
            target: "claude".into(),
            ..action("manager")
        },
    )
    .unwrap();
    assert_eq!(r.0[0].manager, "claude");
    assert_eq!(r.0[0].members[1].task, "Check discounts");
    assert!(!r.0[0].delegate);
    assert!(r.process(&w, "x".into(), action("assign")).is_err());
    r.human(&id, action("delegate")).unwrap();
    r.human(&id, action("revoke")).unwrap();
    assert!(r.process(&w, "y".into(), action("assign")).is_err());
}

#[test]
fn architect_is_a_separate_read_only_chat_without_private_messages() {
    let (mut r, m, w) = paired();
    let mut observer = m.clone();
    observer.session.id = "different".into();
    observer.helper += 1;
    let id = r.0[0].id.clone();
    r.human(&id, action("invite_architect")).unwrap();
    let code = r.0[0].architect_code.clone().unwrap();
    let join = || Action {
        code: code.clone(),
        ..action("join")
    };
    assert!(!r
        .process(&m, "c".into(), action("check"))
        .unwrap()
        .0
        .to_string()
        .contains(&code));
    assert!(r.process(&w, "j".into(), join()).is_err());
    let mut other = observer.clone();
    other.session.cwd = "/".into();
    assert!(r.process(&other, "j".into(), join()).is_err());
    r.human(
        &id,
        Action {
            target: "codex".into(),
            text: "Private".into(),
            ..action("message")
        },
    )
    .unwrap();
    r.process(&m, "q".into(), action("ask")).unwrap();
    let (view, notices) = r.process(&observer, "j".into(), join()).unwrap();
    assert_eq!(view["yourRole"], "architect");
    assert!(view.to_string().contains("Check discounts"));
    assert!(notices.is_empty());
    assert!(!view.to_string().contains("Private"));
    assert!(r.0[0].architect_code.is_none());
    for kind in [
        "ask",
        "assign",
        "reply",
        "update",
        "cancel",
        "message",
        "handoff",
        "pause",
        "disconnect",
        "invite",
    ] {
        assert!(r
            .process(
                &observer,
                kind.into(),
                Action {
                    reply_to: r.0[0].pending,
                    ..action(kind)
                }
            )
            .is_err());
    }
    r.human(&id, action("pause")).unwrap();
    assert_eq!(
        r.process(&observer, "p".into(), action("check")).unwrap().0,
        json!({"paused":true})
    );
    r.human(&id, action("remove_architect")).unwrap();
    assert!(r.process(&observer, "c".into(), action("check")).is_err());
    r.human(&id, action("resume")).unwrap();
    assert!(r.process(&observer, "j".into(), join()).is_err());
    r.human(&id, action("invite_architect")).unwrap();
    let next = r.0[0].architect_code.clone().unwrap();
    r.process(
        &observer,
        "k".into(),
        Action {
            code: next,
            ..join()
        },
    )
    .unwrap();
    r.process(&observer, "l".into(), action("leave")).unwrap();
    assert!(r.0[0].architect.is_none());
    assert!(r.process(&m, "z".into(), action("check")).is_ok());
}

#[test]
fn each_recipient_can_reply_to_a_user_while_a_peer_review_is_pending() {
    let (mut rooms, m, w) = paired();
    let id = rooms.0[0].id.clone();
    let request = rooms.process(&m, "a".into(), action("review")).unwrap().0;
    let open = request["waitingForReply"].as_u64();
    let (_, notices) = rooms
        .human(
            &id,
            Action {
                target: "both".into(),
                text: "Who can help?".into(),
                ..action("message")
            },
        )
        .unwrap();
    assert_eq!(notices.len(), 2);
    let number = notices[0].entry;
    for n in notices {
        assert!(n.text.contains(&format!("reply_to {number}")));
        assert!(!n.text.contains("Who can help?"));
    }
    for chat in [&m, &w] {
        let state = rooms
            .process(chat, "check".into(), action("check"))
            .unwrap()
            .0;
        assert_eq!(
            state["awaitingYourReply"],
            json!([{"id":number,"text":"Who can help?","private":false}])
        );
        let reply = || Action {
            reply_to: Some(number),
            text: format!("{} can help", chat.name()),
            ..action("reply")
        };
        let (result, alerts) = rooms
            .process(chat, format!("answer-{}", chat.name()), reply())
            .unwrap();
        assert!(alerts.is_empty());
        assert_eq!(open, result["waitingForReply"].as_u64());
        assert_eq!(result["awaitingYourReply"], json!([]));
        assert_eq!(result["recent"][0]["reply_to"], number);
        assert_eq!(result["recent"][0]["to"], "both");
        assert!(rooms.process(chat, "again".into(), reply()).is_err());
    }
    let message = rooms.0[0].entries.iter().find(|e| e.id == number).unwrap();
    assert_eq!(message.fetched_by, vec!["codex", "claude"]);
    assert!(rooms.0[0].members.iter().all(|m| m.task.is_empty()));
    let (state, notices) = rooms.process(&m, "say".into(), action("say")).unwrap();
    assert_eq!(notices.len(), 1);
    assert_eq!(notices[0].target, w);
    assert_eq!(open, state["waitingForReply"].as_u64());
}

#[test]
fn private_chat_answers_are_hidden_from_the_peer_and_architect() {
    let (mut rooms, m, w) = paired();
    let id = rooms.0[0].id.clone();
    rooms.human(&id, action("invite_architect")).unwrap();
    let mut observer = m.clone();
    observer.session.id = "watcher".into();
    let code = rooms.0[0].architect_code.clone().unwrap();
    rooms
        .process(
            &observer,
            "join".into(),
            Action {
                code,
                ..action("join")
            },
        )
        .unwrap();
    let (_, notices) = rooms
        .human(
            &id,
            Action {
                target: "claude".into(),
                text: "Only Claude can see this question".into(),
                ..action("message")
            },
        )
        .unwrap();
    let n = notices[0].entry;
    let answer = || Action {
        reply_to: Some(n),
        text: "Only the user may see my answer".into(),
        target: "both".into(),
        ..action("reply")
    };
    for c in [&m, &observer] {
        assert!(rooms.process(c, "no".into(), answer()).is_err());
    }
    rooms.human(&id, action("pause")).unwrap();
    assert!(rooms.process(&w, "paused".into(), answer()).is_err());
    rooms.human(&id, action("resume")).unwrap();
    let (view, alerts) = rooms.process(&w, "answer".into(), answer()).unwrap();
    assert!(alerts.is_empty());
    assert_eq!(view["recent"][0]["to"], "you");
    for c in [&m, &observer] {
        let view = rooms.process(c, "read".into(), action("check")).unwrap().0;
        assert!(!view
            .to_string()
            .contains("Only Claude can see this question"));
        assert!(!view.to_string().contains("Only the user may see my answer"));
        assert_eq!(view["awaitingYourReply"], json!([]));
    }
    assert!(rooms
        .process(&observer, "deny".into(), action("say"))
        .is_err());
}

#[test]
fn chat_is_independent_of_recent_activity_and_rejects_evicted_requests() {
    let (mut rooms, m, _) = paired();
    let id = rooms.0[0].id.clone();
    let n = rooms
        .human(
            &id,
            Action {
                target: "both".into(),
                ..action("message")
            },
        )
        .unwrap()
        .1[0]
        .entry;
    for i in 0..14 {
        rooms.process(&m, i.to_string(), action("update")).unwrap();
    }
    let view = rooms.process(&m, "read".into(), action("check")).unwrap().0;
    assert_eq!(view["awaitingYourReply"][0]["id"], n);
    for i in 14..95 {
        rooms.process(&m, i.to_string(), action("update")).unwrap();
    }
    assert!(rooms
        .process(
            &m,
            "late".into(),
            Action {
                reply_to: Some(n),
                ..action("reply")
            }
        )
        .is_err());
}

/// A private temporary folder that is removed even if the test fails.
struct Folder(PathBuf);
impl Folder {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("crew-rooms-{:016x}", rand::random::<u64>()));
        std::fs::create_dir(&dir).unwrap();
        Self(dir)
    }
    fn file(&self) -> PathBuf {
        self.0.join("rooms.json")
    }
    fn text(&self) -> String {
        std::fs::read_to_string(self.file()).unwrap()
    }
}
impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn pair_in(rooms: &mut Rooms, manager: &Chat, worker: &Chat, goal: &str) -> String {
    let invite = Action {
        text: goal.into(),
        ..action("invite")
    };
    let code = rooms.process(manager, "i".into(), invite).unwrap().0["code"]
        .as_str()
        .unwrap()
        .to_owned();
    let join = Action {
        code,
        ..action("join")
    };
    let state = rooms.process(worker, "j".into(), join).unwrap().0;
    state["room"].as_str().unwrap().into()
}

fn say(rooms: &mut Rooms, id: &str, target: &str, text: &str) {
    let message = Action {
        target: target.into(),
        text: text.into(),
        ..action("message")
    };
    rooms.human(id, message).unwrap();
}

fn restarted(chat: &Chat) -> Chat {
    Chat {
        pid: chat.pid + 100,
        helper: chat.helper + 100,
        ..chat.clone()
    }
}

#[test]
fn two_rooms_in_one_folder_stay_separate_after_a_restart() {
    let folder = Folder::new();
    let (m1, w1) = (chat("codex"), chat("claude"));
    let (mut m2, mut w2) = (m1.clone(), w1.clone());
    m2.session.id.push_str("-other");
    w2.session.id.push_str("-other");
    let mut rooms = Rooms::open(folder.file());
    let first = pair_in(&mut rooms, &m1, &w1, "First goal");
    let second = pair_in(&mut rooms, &m2, &w2, "Second goal");
    say(&mut rooms, &first, "both", "Only for the first room");
    say(&mut rooms, &second, "both", "Only for the second room");
    rooms.save();
    drop(rooms);

    let mut rooms = Rooms::open(folder.file());
    assert_eq!(rooms.0.len(), 2);
    assert!(rooms.0.iter().all(|r| r.paused));
    assert!(rooms
        .0
        .iter()
        .all(|r| r.members.iter().all(|m| !m.connected)));
    // Another chat in the same folder gets nothing and changes nothing.
    let mut stranger = restarted(&m1);
    stranger.session.id = "stranger".into();
    for kind in ["check", "leave", "reply"] {
        assert!(rooms.process(&stranger, "s".into(), action(kind)).is_err());
    }
    // The same session in another folder is refused too.
    let mut moved = restarted(&m1);
    moved.session.cwd = "/".into();
    assert!(rooms.process(&moved, "f".into(), action("check")).is_err());
    assert!(rooms
        .0
        .iter()
        .all(|r| r.members.iter().all(|m| !m.connected)));

    for (id, manager, worker, own, other) in [
        (&first, &m1, &w1, "Only for the first", "second"),
        (&second, &m2, &w2, "Only for the second", "first"),
    ] {
        let (manager, worker) = (restarted(manager), restarted(worker));
        let paused = json!({"paused":true});
        let check =
            |rooms: &mut Rooms, c: &Chat| rooms.process(c, "c".into(), action("check")).unwrap().0;
        assert_eq!(check(&mut rooms, &manager), paused);
        // One verified chat is not enough to resume sharing.
        assert!(rooms.human(id, action("resume")).is_err());
        assert_eq!(check(&mut rooms, &worker), paused);
        rooms.human(id, action("resume")).unwrap();
        for c in [&manager, &worker] {
            let seen = check(&mut rooms, c).to_string();
            assert!(seen.contains(own));
            assert!(!seen.contains(other));
        }
    }
}

#[test]
fn saved_rooms_leave_out_private_messages_codes_requests_and_permissions() {
    use std::os::unix::fs::PermissionsExt;
    let folder = Folder::new();
    let (manager, worker) = (chat("codex"), chat("claude"));
    let mut rooms = Rooms::open(folder.file());
    let invite = rooms
        .process(&manager, "i".into(), action("invite"))
        .unwrap()
        .0;
    rooms.save();
    assert!(!folder.file().exists(), "an open invitation is not saved");
    let code = invite["code"].as_str().unwrap().to_owned();
    let join = Action {
        code: code.clone(),
        ..action("join")
    };
    rooms.process(&worker, "j".into(), join).unwrap();
    let id = rooms.0[0].id.clone();
    rooms.human(&id, action("delegate")).unwrap();
    rooms.human(&id, action("invite_architect")).unwrap();
    let architect_code = rooms.0[0].architect_code.clone().unwrap();
    say(&mut rooms, &id, "both", "Shared words");
    let ask = Action {
        text: "Open question".into(),
        ..action("ask")
    };
    rooms.process(&worker, "q".into(), ask).unwrap();
    say(&mut rooms, &id, "claude", "Secret question");
    let secret = rooms.0[0].entries.last().unwrap().id;
    let answer = Action {
        reply_to: Some(secret),
        text: "Secret answer".into(),
        ..action("reply")
    };
    rooms.process(&worker, "r".into(), answer).unwrap();
    let last = rooms.0[0].entries.last().unwrap().id;
    rooms.save();

    let text = folder.text();
    assert!(text.contains("Shared words"));
    for hidden in [
        code.as_str(),
        architect_code.as_str(),
        "Secret question",
        "Secret answer",
        "Open question",
    ] {
        assert!(!text.contains(hidden), "{hidden} was saved");
    }
    let mode = std::fs::metadata(folder.file())
        .unwrap()
        .permissions()
        .mode();
    assert_eq!(mode & 0o777, 0o600);

    let mut rooms = Rooms::open(folder.file());
    let room = &rooms.0[0];
    assert!(!room.delegate && room.architect.is_none() && room.architect_code.is_none());
    assert_eq!(room.pending, None);
    // Private message numbers are not handed out again.
    let back = restarted(&worker);
    rooms.process(&back, "b".into(), action("check")).unwrap();
    assert_eq!(rooms.0[0].entries.last().unwrap().id, last + 1);
}

#[test]
fn updater_allows_saved_pairs_but_protects_invitations_and_open_requests() {
    let folder = Folder::new();
    let (manager, worker) = (chat("codex"), chat("claude"));
    let mut rooms = Rooms::open(folder.file());
    assert_eq!(rooms.restart_block(), None);
    let invite = rooms.create("Example".into(), "codex".into()).unwrap();
    assert!(rooms.restart_block().is_some());
    rooms.human(&invite, action("disconnect")).unwrap();
    let id = pair_in(&mut rooms, &manager, &worker, "Project");
    assert_eq!(rooms.restart_block(), None);
    assert!(folder.text().contains("Project"));
    rooms.human(&id, action("invite_architect")).unwrap();
    assert!(rooms.restart_block().is_some());
    rooms.human(&id, action("remove_architect")).unwrap();
    rooms
        .process(&manager, "ask".into(), action("ask"))
        .unwrap();
    assert!(rooms.restart_block().is_some());
    let answer = Action {
        reply_to: rooms.0[0].pending,
        ..action("reply")
    };
    rooms.process(&worker, "answer".into(), answer).unwrap();
    assert_eq!(rooms.restart_block(), None);
    std::fs::write(folder.file(), "changed by another process").unwrap();
    say(&mut rooms, &id, "both", "A new message");
    assert!(rooms.restart_block().is_some());
    assert_eq!(folder.text(), "changed by another process");
}

#[test]
fn pending_delegated_work_is_not_restored_as_a_task() {
    let folder = Folder::new();
    let (manager, worker) = (chat("codex"), chat("claude"));
    let mut rooms = Rooms::open(folder.file());
    let id = pair_in(&mut rooms, &manager, &worker, "Project");
    rooms.human(&id, action("delegate")).unwrap();
    rooms
        .process(&manager, "assign".into(), action("assign"))
        .unwrap();
    rooms.save();
    assert!(!folder.text().contains("Check discounts"));
    assert!(Rooms::open(folder.file()).0[0].members[1].task.is_empty());
    rooms
        .human(
            &id,
            Action {
                target: "claude".into(),
                ..action("task")
            },
        )
        .unwrap();
    rooms.save();
    assert_eq!(
        Rooms::open(folder.file()).0[0].members[1].task,
        "Check discounts"
    );
    // The user chose the same words. That decision must outlive its entry.
    for _ in 0..81 {
        say(&mut rooms, &id, "both", "More discussion");
    }
    assert!(!rooms.0[0].entries.iter().any(|e| e.kind == "task"));
    rooms.save();
    assert_eq!(
        Rooms::open(folder.file()).0[0].members[1].task,
        "Check discounts"
    );
}

#[test]
fn pending_delegation_preserves_the_prior_user_task_after_history_rolls_off() {
    let folder = Folder::new();
    let (manager, worker) = (chat("codex"), chat("claude"));
    let mut rooms = Rooms::open(folder.file());
    let id = pair_in(&mut rooms, &manager, &worker, "Project");
    rooms.human(&id, action("delegate")).unwrap();
    rooms
        .human(
            &id,
            Action {
                target: "claude".into(),
                text: "Review the checkout".into(),
                ..action("task")
            },
        )
        .unwrap();
    for _ in 0..81 {
        say(&mut rooms, &id, "both", "More discussion");
    }
    assert!(!rooms.0[0].entries.iter().any(|e| e.kind == "task"));
    let live = rooms
        .process(&manager, "assign".into(), action("assign"))
        .unwrap()
        .0;
    assert_eq!(live["members"][1]["task"], "Check discounts");
    assert!(!live.to_string().contains("Review the checkout"));
    assert!(!rooms.0[0]
        .snapshot()
        .to_string()
        .contains("Review the checkout"));
    // Replying to a separate user message must not settle the assignment.
    say(&mut rooms, &id, "claude", "Are you available?");
    let question = rooms.0[0].entries.last().unwrap().id;
    rooms
        .process(
            &worker,
            "user-reply".into(),
            Action {
                reply_to: Some(question),
                text: "Yes".into(),
                ..action("reply")
            },
        )
        .unwrap();
    rooms.save();
    assert!(!folder.text().contains("Check discounts"));
    let restored = Rooms::open(folder.file());
    assert_eq!(restored.0[0].members[1].task, "Review the checkout");
    assert!(restored.0[0].pending.is_none());
    assert_eq!(rooms.0[0].members[1].task, "Check discounts");
}

#[test]
fn cancelling_a_delegation_restores_the_previous_task_unless_the_user_changed_it() {
    for changed in [true, false] {
        let (mut rooms, manager, _) = paired();
        let id = rooms.0[0].id.clone();
        let task = |name: &str| Action {
            text: name.into(),
            target: "claude".into(),
            ..action("task")
        };
        rooms.human(&id, task("Original task")).unwrap();
        rooms.human(&id, action("delegate")).unwrap();
        rooms
            .process(&manager, "new".into(), action("assign"))
            .unwrap();
        if changed {
            rooms.human(&id, task("New user task")).unwrap();
        }
        let reply_to = rooms.0[0].pending;
        rooms
            .human(
                &id,
                Action {
                    reply_to,
                    ..action("cancel")
                },
            )
            .unwrap();
        let expected = if changed {
            "New user task"
        } else {
            "Original task"
        };
        assert_eq!(rooms.0[0].members[1].task, expected);
        assert_eq!(rooms.0[0].saved().unwrap().members[1].task, expected);
    }
}

#[test]
fn replying_or_requesting_a_review_settles_the_previous_delegation() {
    for response in ["reply", "review"] {
        let (mut rooms, manager, worker) = paired();
        let id = rooms.0[0].id.clone();
        rooms.human(&id, action("delegate")).unwrap();
        rooms
            .process(&manager, "first".into(), action("assign"))
            .unwrap();
        let reply_to = rooms.0[0].pending;
        rooms
            .process(
                &worker,
                "answer".into(),
                Action {
                    reply_to,
                    text: "Checked".into(),
                    ..action(response)
                },
            )
            .unwrap();
        assert_eq!(
            rooms.0[0].saved().unwrap().members[1].task,
            "Check discounts"
        );
        if response == "review" {
            let reply_to = rooms.0[0].pending;
            rooms
                .process(
                    &manager,
                    "reviewed".into(),
                    Action {
                        reply_to,
                        ..action("reply")
                    },
                )
                .unwrap();
        }
        rooms
            .process(
                &manager,
                "second".into(),
                Action {
                    text: "New assignment".into(),
                    ..action("assign")
                },
            )
            .unwrap();
        let saved = rooms.0[0].saved().unwrap();
        assert_eq!(saved.members[1].task, "Check discounts");
        assert!(!json!(saved).to_string().contains("New assignment"));
    }
}

#[test]
fn restarting_only_a_connector_pauses_until_the_user_resumes() {
    let (mut rooms, manager, worker) = paired();
    let id = rooms.0[0].id.clone();
    let helper = Chat {
        helper: worker.helper + 1,
        ..worker.clone()
    };
    assert!(rooms.process(&helper, "a".into(), action("ask")).is_err());
    assert!(rooms.0[0].paused);
    assert!(rooms.process(&manager, "b".into(), action("ask")).is_err());
    rooms.human(&id, action("resume")).unwrap();
    let (_, notices) = rooms.process(&manager, "c".into(), action("ask")).unwrap();
    assert_eq!(notices[0].target, helper);
}

#[test]
fn disconnected_and_unused_rooms_are_deleted_from_disk() {
    let folder = Folder::new();
    let (manager, worker) = (chat("codex"), chat("claude"));
    let mut rooms = Rooms::open(folder.file());
    let id = pair_in(&mut rooms, &manager, &worker, "Goal");
    rooms.save();
    assert!(folder.file().exists());
    rooms.human(&id, action("disconnect")).unwrap();
    rooms.save();
    assert!(!folder.file().exists());

    pair_in(&mut rooms, &manager, &worker, "Goal");
    rooms.0[0].touched -= 7 * 24 - 1;
    rooms.save();
    assert_eq!(Rooms::open(folder.file()).0.len(), 1);
    rooms.0[0].touched -= 1;
    rooms.save();
    assert!(folder.file().exists());
    assert!(Rooms::open(folder.file()).0.is_empty());
    assert!(!folder.file().exists());
}

#[test]
fn damaged_unsafe_or_edited_files_never_open_a_room() {
    use std::os::unix::fs::PermissionsExt;
    let folder = Folder::new();
    let mut rooms = Rooms::open(folder.file());
    pair_in(&mut rooms, &chat("codex"), &chat("claude"), "Goal");
    rooms.save();
    let good = folder.text();
    let mode = |m| std::fs::set_permissions(folder.file(), PermissionsExt::from_mode(m)).unwrap();
    let put = |text: &str| {
        let _ = std::fs::remove_file(folder.file());
        std::fs::write(folder.file(), text).unwrap();
        mode(0o600);
    };
    for bad in [
        String::new(),
        good[..good.len() / 2].to_owned(),
        good.replace("\"version\":1", "\"version\":2"),
        good.replace("\"provider\":\"claude\"", "\"provider\":\"codex\""),
        good.replace("\"files\":[]", "\"files\":[\"../outside\"]"),
    ] {
        assert_ne!(bad, good);
        put(&bad);
        assert!(Rooms::open(folder.file()).0.is_empty(), "{bad}");
    }
    // Others could have changed a file with open permissions.
    put(&good);
    mode(0o666);
    assert!(Rooms::open(folder.file()).0.is_empty());
    // A link is never followed.
    let _ = std::fs::remove_file(folder.file());
    let target = folder.0.join("target");
    std::fs::write(&target, &good).unwrap();
    std::fs::set_permissions(&target, PermissionsExt::from_mode(0o600)).unwrap();
    std::os::unix::fs::symlink(&target, folder.file()).unwrap();
    assert!(Rooms::open(folder.file()).0.is_empty());
    put(&good);
    assert_eq!(Rooms::open(folder.file()).0.len(), 1);
}
