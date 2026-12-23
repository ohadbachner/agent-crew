use super::*;

fn chat(provider: &str) -> Chat {
    Chat {
        session: Session {
            provider: provider.into(),
            id: format!("{provider}-session"),
            cwd: "/tmp".into(),
        },
        pid: 77,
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
    assert!(rooms
        .process(&restarted, "m".into(), action("check"))
        .is_err());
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
