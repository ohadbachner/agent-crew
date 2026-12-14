use super::*;

fn event() -> Value {
    json!({"hook_event_name":"PermissionRequest","session_id":"session-1","cwd":"/sample",
        "permission_mode":"default","tool_name":"Bash","tool_input":{"command":"npm test"}})
}

fn insert(inbox: &Inbox) -> (Request, UnixStream) {
    let (server, client) = UnixStream::pair().unwrap();
    let req = Request::parse("claude", &event()).unwrap();
    inbox.insert(server, req.clone());
    (req, client)
}

#[test]
fn unsupported_or_masked_operations_stay_in_the_provider() {
    for cmd in [
        "",
        "curl sk-synthetic-only",
        "echo\nnext",
        "abc\u{202e}cd",
        &"x".repeat(1025),
    ] {
        let mut e = event();
        e["tool_input"]["command"] = json!(cmd);
        assert!(Request::parse("claude", &e).is_none());
    }
    for (key, value) in [
        ("tool_name", "Write"),
        ("hook_event_name", "PreToolUse"),
        ("agent_id", "child"),
        ("network_approval_context", "host"),
        ("permission_mode", "plan"),
        ("session_id", ""),
    ] {
        let mut e = event();
        e[key] = json!(value);
        assert!(Request::parse("codex", &e).is_none());
    }
    let mut e = event();
    e["tool_input"]["dangerouslyDisableSandbox"] = json!(true);
    assert!(Request::parse("claude", &e).is_none());
}

#[test]
fn claude_auto_mode_only_surfaces_explicit_requests() {
    let mut e = event();
    e["permission_mode"] = json!("auto");
    assert!(Request::parse("claude", &e).is_some());
    assert!(Request::parse("codex", &e).is_none());
    e["hook_event_name"] = json!("PreToolUse");
    assert!(Request::parse("claude", &e).is_none());
    for mode in ["plan", "bypassPermissions", "dontAsk", "unknown"] {
        e["permission_mode"] = json!(mode);
        e["hook_event_name"] = json!("PermissionRequest");
        assert!(Request::parse("claude", &e).is_none());
    }
}

#[test]
fn competing_windows_cannot_replay_or_cross_sessions() {
    let inbox = Inbox::default();
    let (r, mut first) = insert(&inbox);
    let (_other, _second) = insert(&inbox);
    assert_eq!(inbox.list().len(), 2);
    assert!(inbox
        .take(&r.id, "other", "claude", Decision::Allow, "")
        .is_err());
    assert!(inbox
        .take(&r.id, &r.session, "codex", Decision::Allow, "")
        .is_err());
    assert!(inbox
        .take(&r.id, &r.session, "claude", Decision::Reply, "hi")
        .is_err());
    let (item, value) = inbox
        .take(&r.id, &r.session, "claude", Decision::Allow, "")
        .unwrap();
    assert!(inbox
        .take(&r.id, &r.session, "claude", Decision::Deny, "")
        .is_err());
    let ack = std::thread::spawn(move || {
        let msg: Value = serde_json::from_slice(&read_line(&first, 4096).unwrap()).unwrap();
        assert_eq!(
            msg["hookSpecificOutput"]["decision"],
            json!({"behavior":"allow"})
        );
        first.write_all(&[1]).unwrap();
    });
    item.deliver(value).unwrap();
    ack.join().unwrap();
    assert_eq!(inbox.list().len(), 1);
}

#[test]
fn expiry_disconnect_and_restart_invalidate_all_decisions() {
    let inbox = Inbox::default();
    let (r, _client) = insert(&inbox);
    inbox.0.lock().unwrap()[0].since -= TTL;
    assert!(inbox
        .take(&r.id, &r.session, "claude", Decision::Allow, "")
        .is_err());
    let (r, client) = insert(&inbox);
    drop(client);
    assert!(inbox.list().is_empty());
    assert!(Inbox::default()
        .take(&r.id, &r.session, "claude", Decision::Allow, "")
        .is_err());
    let (r, client) = insert(&inbox);
    let (item, value) = inbox
        .take(&r.id, &r.session, "claude", Decision::Deny, "")
        .unwrap();
    drop(client);
    assert!(item.deliver(value).is_err());
}

#[test]
fn a_reply_cannot_grant_permission_or_loop() {
    let mut v = json!({"hook_event_name":"Stop","session_id":"id","cwd":"/tmp",
        "stop_hook_active":false,"last_assistant_message":"API_KEY=synthetic-only"});
    let reply = Request::parse("codex", &v).unwrap();
    assert!(reply.command.is_none());
    assert!(!reply.preview.unwrap().contains("synthetic"));
    v["stop_hook_active"] = json!(true);
    assert!(Request::parse("codex", &v).is_none());
    assert_eq!(
        response(false, Decision::Reply, "Please add tests"),
        Some(json!({"decision":"block","reason":"Please add tests"}))
    );
    assert!(response(false, Decision::Allow, "").is_none());
    assert!(response(false, Decision::Reply, "  ").is_none());
    assert!(response(true, Decision::Allow, "do something else").is_none());
    assert!(response(false, Decision::Reply, "token=secret").is_none());
    assert_eq!(
        response(true, Decision::Deny, "try again").unwrap()["hookSpecificOutput"]["decision"],
        json!({"behavior":"deny","message":"try again"})
    );
    assert_eq!(response(true, Decision::Original, ""), Some(json!({})));
}

#[test]
fn no_second_listener_can_claim_a_live_socket() {
    let root = std::env::temp_dir().join(format!("ac-{:x}", rand::random::<u32>()));
    let path = root.join("s");
    let (server, guard) = peer::bind(&path).unwrap();
    assert!(peer::bind(&path).is_err());
    let client = UnixStream::connect(&path).unwrap();
    let (peer, _) = server.accept().unwrap();
    #[cfg(target_os = "macos")]
    assert!(peer::same_app(&client) && peer::same_app(&peer));
    assert_eq!(peer::provider(&peer), None);
    drop((server, guard, client, peer));
    assert!(peer::bind(&path).is_ok());
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn fallback_and_feedback_are_bound_to_one_waiting_hook() {
    for (action, message, expected) in [
        (Decision::Original, "", json!({})),
        (
            Decision::Deny,
            "try tests",
            json!({"hookSpecificOutput":{
                "hookEventName":"PermissionRequest","decision":{"behavior":"deny","message":"try tests"}
            }}),
        ),
    ] {
        let inbox = Inbox::default();
        let (r, mut client) = insert(&inbox);
        let (item, value) = inbox
            .take(&r.id, &r.session, &r.provider, action, message)
            .unwrap();
        let read = std::thread::spawn(move || {
            assert!(peer::answer_ready(&client).unwrap());
            let received: Value =
                serde_json::from_slice(&read_line(&client, MAX_INPUT).unwrap()).unwrap();
            assert_eq!(received, expected);
            client.write_all(&[1]).unwrap();
        });
        item.deliver(value).unwrap();
        read.join().unwrap();
        assert!(inbox.list().is_empty());
    }
}

#[test]
fn missing_ack_cannot_be_mistaken_for_delivery_or_retried() {
    let inbox = Inbox::default();
    let (r, client) = insert(&inbox);
    let (item, value) = inbox
        .take(&r.id, &r.session, &r.provider, Decision::Allow, "")
        .unwrap();
    let read = std::thread::spawn(move || read_line(&client, MAX_INPUT).unwrap());
    assert_eq!(item.deliver(value), Err(UNKNOWN));
    read.join().unwrap();
    assert!(inbox
        .take(&r.id, &r.session, &r.provider, Decision::Allow, "")
        .is_err());
}
