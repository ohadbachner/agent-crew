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
        "echo\rnext",
        "echo\u{200b}next",
        "echo\u{2028}next",
        "echo\u{a0}next",
        "abc\u{202e}cd",
        &"x".repeat(16 * 1024 + 1),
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
fn legacy_stop_hooks_do_not_hold_turns_or_grant_permission() {
    let v =
        json!({"hook_event_name":"Stop","session_id":"id","cwd":"/tmp","stop_hook_active":false});
    assert!(Request::parse("codex", &v).is_none());
    assert!(Request::parse("claude", &v).is_none());
    assert!(serde_json::from_str::<Decision>(r#""reply""#).is_err());
    assert!(response(Decision::Allow, "other").is_none());
    assert!(response(Decision::Deny, "token=secret").is_none());
    assert_eq!(response(Decision::Original, ""), Some(json!({})));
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

#[test]
fn old_stop_hooks_cannot_hold_a_turn_open() {
    let hook = json!({"hook_event_name":"Stop","session_id":"example","cwd":"/tmp","stop_hook_active":false});
    for provider in ["codex", "claude"] {
        assert!(Request::parse(provider, &hook).is_none());
    }
}

#[test]
fn multiline_commands_and_timeouts_preserve_every_line_and_option() {
    let mut e = event();
    let cmd = format!("printf 'Café'\n\t# {}\nnpm test", "done ".repeat(250));
    e["tool_input"] = json!({"command":cmd,"timeout":120000,"description":"Test"});
    e["permission_mode"] = json!("acceptEdits");
    let req = Request::parse("claude", &e).unwrap();
    assert_eq!(req.command, cmd);
    assert_eq!(req.timeout_ms, Some(120000));
    assert_eq!(req.kind, "shell");
    e["permission_mode"] = json!("default");
    assert!(Request::parse("codex", &e).is_none());
    for timeout in [json!(0), json!(600001), json!("30"), json!(-1), json!(null)] {
        e["tool_input"]["timeout"] = timeout;
        assert!(Request::parse("claude", &e).is_none());
    }
    e["tool_input"] = json!({"command":cmd});
    assert_eq!(Request::parse("codex", &e).unwrap().command, cmd);
    for key in [
        "run_in_background",
        "dangerouslyDisableSandbox",
        "unexpected",
    ] {
        let mut risky = e.clone();
        risky["tool_input"][key] = json!(true);
        assert!(Request::parse("claude", &risky).is_none());
    }
    e["tool_input"]["command"] = json!("npm test\nPASSWORD=secret");
    assert!(Request::parse("claude", &e).is_none());
}

#[test]
fn review_exact_file_actions_and_leave_unknown_permissions_with_the_tool() {
    let mut e = event();
    let dir = std::env::temp_dir().canonicalize().unwrap();
    e["cwd"] = json!(dir);
    let notes = dir.join("agent-crew-files-sample.md");
    e["tool_name"] = json!("Edit");
    e["tool_input"] =
        json!({"file_path":notes,"old_string":"café","new_string":"","replace_all":true});
    let edit = Request::parse("claude", &e).unwrap();
    assert_eq!(edit.original.as_deref(), Some("café"));
    assert!(edit.replace_all && edit.command.is_empty());
    assert!(Request::parse("codex", &e).is_none());
    e["tool_input"]["old_string"] = json!("token=secret");
    assert!(Request::parse("claude", &e).is_none());
    e["tool_name"] = json!("Write");
    e["tool_input"] = json!({"file_path":notes,"content":"changes"});
    assert_eq!(Request::parse("claude", &e).unwrap().kind, "write");
    e["tool_input"]["file_path"] = json!("other");
    assert!(Request::parse("claude", &e).is_none());
    e["tool_name"] = json!("apply_patch");
    e["tool_input"] = json!({"command":"*** Begin Patch\n*** Delete File: a\n*** End Patch"});
    assert_eq!(Request::parse("codex", &e).unwrap().kind, "patch");
    assert!(Request::parse("claude", &e).is_none());
    e["additional_permissions"] = json!({"extra":true});
    assert!(Request::parse("codex", &e).is_none());
}

#[test]
fn privileged_hidden_and_out_of_project_edits_fall_back_to_client() {
    use std::os::unix::fs::symlink;
    let dir = std::env::temp_dir()
        .canonicalize()
        .unwrap()
        .join(format!("crew-scope-{:032x}", rand::random::<u128>()));
    std::fs::create_dir(&dir).unwrap();
    symlink("/tmp", dir.join("link")).unwrap();
    let mut e = event();
    e["cwd"] = json!(dir);
    for path in [
        ".claude/settings.json",
        ".codex/config.toml",
        ".git/hooks/pre-commit",
        "sub/.git/config",
        "../out",
        "config.toml",
        "AGENTS.md",
        "link/location",
        "/etc/passwd",
    ] {
        let absolute = dir.join(path);
        e["tool_name"] = json!("Write");
        e["tool_input"] = json!({"file_path":absolute,"content":"example"});
        assert!(Request::parse("claude", &e).is_none(), "{path}");
        e["tool_name"] = json!("apply_patch");
        e["tool_input"] = json!({"command":format!("*** Begin Patch\n*** Update File: src/foo.rs\n*** Move to: {path}\n*** End Patch")});
        assert!(Request::parse("codex", &e).is_none(), "{path}");
    }
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn requests_explain_themselves_without_replacing_the_exact_action() {
    let mut e = event();
    let mut shell = |cmd: &str| {
        e["tool_input"] = json!({"command":cmd,"description":"Check the totals"});
        let r = Request::parse("claude", &e).unwrap();
        assert_eq!(
            (r.summary.as_str(), r.command.as_str()),
            ("Run a command", cmd)
        );
        assert_eq!(r.reason.as_deref(), Some("Check the totals"));
        assert!(r.files.is_empty() && r.file_count == 0);
        r.flags
    };
    for cmd in ["npm test", "cat farm.txt", "git status", "echo supper"] {
        assert!(shell(cmd).is_empty(), "{cmd}");
    }
    assert_eq!(shell("cd x && /bin/rm -rf dist"), ["deletes"]);
    assert_eq!(shell("git -C app reset \\\n --hard"), ["deletes"]);
    assert_eq!(shell("find . -name x -delete"), ["deletes"]);
    assert_eq!(shell("bash -c 'curl example.com'"), ["network"]);
    assert_eq!(shell("git push origin main"), ["network", "publishes"]);
    assert_eq!(shell("sudo ls"), ["admin"]);

    // Never show an altered, hidden or multi-line reason.
    for reason in [
        json!("token=secret"),
        json!("one\ntwo"),
        json!("a\u{202e}b"),
        json!("x".repeat(300)),
        json!(" "),
        json!(null),
    ] {
        e["tool_input"] = json!({"command":"npm test","description":reason});
        assert_eq!(Request::parse("claude", &e).unwrap().reason, None);
    }
}

#[test]
fn file_requests_list_the_files_they_change() {
    let dir = std::env::temp_dir()
        .canonicalize()
        .unwrap()
        .join(format!("crew-files-{:032x}", rand::random::<u128>()));
    std::fs::create_dir(&dir).unwrap();
    std::fs::write(dir.join("old.md"), "x").unwrap();
    let mut e = event();
    e["cwd"] = json!(dir);
    e["tool_name"] = json!("Write");
    for (file, summary) in [("old.md", "Replace a file"), ("new.md", "Create a file")] {
        e["tool_input"] = json!({"file_path":dir.join(file),"content":"x"});
        let r = Request::parse("claude", &e).unwrap();
        assert_eq!(
            (r.summary.as_str(), r.files, r.file_count),
            (summary, vec![file.to_string()], 1)
        );
    }
    e["tool_name"] = json!("apply_patch");
    let mut patch = |body: &str| {
        e["tool_input"] = json!({"command":format!("*** Begin Patch\n{body}\n*** End Patch")});
        let r = Request::parse("codex", &e).unwrap();
        (r.summary, r.files.len(), r.file_count, r.flags)
    };
    assert_eq!(
        patch("*** Update File: old.md"),
        ("Edit 1 file".into(), 1, 1, vec![])
    );
    assert_eq!(
        patch("*** Update File: old.md\n*** Move to: b.md"),
        ("Move a file".into(), 2, 2, vec![])
    );
    assert_eq!(
        patch("*** Add File: a.md\n*** Delete File: old.md"),
        ("Change 2 files".into(), 2, 2, vec!["deletes"])
    );
    let many: Vec<_> = (0..30).map(|i| format!("*** Add File: {i}.md")).collect();
    assert_eq!(
        patch(&many.join("\n")),
        ("Change 30 files".into(), 24, 30, vec![])
    );
    std::fs::remove_dir_all(&dir).unwrap();
}
