use super::*;

#[test]
fn existing_chat_picker_is_shared_but_conversations_stay_in_the_mini_panel() {
    assert!(window_access("main", true, Access::Picker).is_ok());
    assert!(window_access("main", true, Access::Conversation).is_err());
    for access in [Access::Picker, Access::Conversation] {
        assert!(window_access("mini", true, access).is_ok());
        assert!(window_access("edge", true, access).is_err());
        for label in ["main", "mini", "edge"] {
            assert!(window_access(label, false, access).is_err());
        }
    }
}

const ID: &str = "11223344-1111-4444-abcd-112233445566";

pub(super) struct Fixture(PathBuf);
impl Fixture {
    pub(super) fn new() -> Self {
        let dir =
            std::env::temp_dir().join(format!("crew-message-{:032x}", rand::random::<u128>()));
        fs::create_dir(&dir).unwrap();
        Self(dir)
    }

    pub(super) fn session(&self, provider: &str) -> Session {
        Session {
            provider: provider.into(),
            id: ID.into(),
            cwd: self.0.to_str().unwrap().into(),
        }
    }

    pub(super) fn log(&self, provider: &str, project: &str) -> PathBuf {
        let path = if provider == "codex" {
            self.0.join(format!(
                ".codex/sessions/2020/01/01/rollout-test-{ID}.jsonl"
            ))
        } else {
            self.0
                .join(format!(".claude/projects/{project}/{ID}.jsonl"))
        };
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        path
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn history_verifies_identity_again_and_rejects_duplicates_and_links() {
    let f = Fixture::new();
    let s = f.session("claude");
    let log = f.log("claude", "one");
    let record = json!({"type":"user","sessionId":ID,"cwd":s.cwd,"message":{"content":"API_KEY=example-value"}}).to_string();
    fs::write(&log, &record).unwrap();
    assert!(history::verify(&f.0, &s).is_ok());
    let rows = serde_json::to_string(&history::scan(&f.0, None)).unwrap();
    assert!(rows.contains("••••") && !rows.contains("example-value"));
    for changed in [
        Session {
            cwd: "/".into(),
            ..s.clone()
        },
        f.session("codex"),
        Session {
            id: "../other".into(),
            ..s.clone()
        },
    ] {
        assert_eq!(history::verify(&f.0, &changed), Err(STALE));
    }
    let other = f.log("claude", "two");
    fs::write(&other, &record).unwrap();
    assert!(history::scan(&f.0, None).is_empty());
    fs::remove_file(&log).unwrap();
    fs::rename(&other, &log).unwrap();
    std::os::unix::fs::symlink(&log, &other).unwrap();
    fs::rename(&log, log.with_extension("removed")).unwrap();
    assert_eq!(history::verify(&f.0, &s), Err(STALE));
}

#[test]
fn saved_codex_sessions_need_the_matching_root_header() {
    let f = Fixture::new();
    let s = f.session("codex");
    let log = f.log("codex", "");
    let mut header = json!({"type":"session_meta","payload":{"id":ID,"cwd":s.cwd,"source":"cli"}});
    let message = json!({"type":"event_msg","payload":{"type":"item_completed","item":{"type":"UserMessage","content":[{"text":"Codex test mission"}]}}});
    fs::write(&log, format!("{header}\n{message}\n")).unwrap();
    assert_eq!(history::verify(&f.0, &s), Ok(()));
    let rows = serde_json::to_value(history::scan(&f.0, None)).unwrap();
    assert_eq!(rows[0]["title"], "Codex test mission");
    header["payload"]["source"] = json!({"subagent":{"thread_spawn":{}}});
    fs::write(&log, header.to_string()).unwrap();
    assert_eq!(history::verify(&f.0, &s), Err(STALE));
    header["payload"]["source"] = json!("cli");
    header["payload"]["id"] = json!("another");
    fs::write(&log, header.to_string()).unwrap();
    assert_eq!(history::verify(&f.0, &s), Err(STALE));
}

#[test]
fn an_open_thread_queues_and_a_closed_thread_needs_explicit_resume() {
    let f = Fixture::new();
    let s = f.session("codex");
    let lock =
        f.0.join(".codex/thread-writer-locks")
            .join(format!("{ID}.lock"));
    fs::create_dir_all(lock.parent().unwrap()).unwrap();
    fs::write(&lock, "").unwrap();
    assert_eq!(route(&s, &f.0).unwrap().0, Route::Queue);
    fs::remove_file(lock).unwrap();
    assert_eq!(route(&s, &f.0).unwrap().0, Route::Resume);
    assert!(route(
        &Session {
            cwd: f.0.join("missing").to_string_lossy().into(),
            ..s
        },
        &f.0
    )
    .is_err());
}

#[test]
fn posting_is_exclusive_per_provider_and_thread() {
    let f = Fixture::new();
    let target = f.session("claude");
    let guard = Sending::claim(&target).unwrap();
    assert!(Sending::claim(&target).is_err());
    assert!(Sending::claim(&f.session("codex")).is_ok());
    drop(guard);
    assert!(Sending::claim(&target).is_ok());
}

#[test]
fn text_is_plain_data_and_cannot_be_a_permission_response() {
    for bad in ["  ", "test\0", "API_KEY=synthetic", &"é".repeat(8001)] {
        assert!(validate(bad).is_err());
    }
    let text = "--resume other\n{\"decision\":\"allow\"}\nשלום";
    validate(text).unwrap();
    let message = frame(ID, text);
    assert_eq!(message["session_id"], ID);
    assert_eq!(message["message"]["content"], text);
    assert!(message.get("decision").is_none());
    assert_eq!(message.to_string().lines().count(), 1);
}

#[test]
fn desktop_root_transcript_uses_latest_independent_folder_and_rejects_duplicates() {
    let f = Fixture::new();
    let s = f.session("claude");
    let path = f.log("claude", "");
    let previous =
        json!({"sessionId":ID,"type":"user","cwd":"/old","message":{"content":"Original task"}});
    let current = json!({"sessionId":ID,"type":"assistant","cwd":s.cwd});
    let other = json!({"sessionId":"other","cwd":"/other"});
    let child = json!({"sessionId":ID,"isSidechain":true,"cwd":"/child"});
    fs::write(
        &path,
        format!(
            "{previous}\n{}\n{current}\n{other}\n{child}\n",
            "x".repeat(300_000)
        ),
    )
    .unwrap();
    history::verify(&f.0, &s).unwrap();
    assert!(history::verify(
        &f.0,
        &Session {
            cwd: "/old".into(),
            ..s.clone()
        }
    )
    .is_err());
    let extra = f.log("claude", "other");
    fs::copy(&path, &extra).unwrap();
    assert_eq!(history::verify(&f.0, &s), Err(STALE));
    fs::remove_file(extra).unwrap();
    fs::write(
        &path,
        format!(
            "{previous}\n{}\n",
            json!({"sessionId":ID,"cwd":"../unsafe"})
        ),
    )
    .unwrap();
    assert_eq!(history::verify(&f.0, &s), Err(STALE));
}

#[test]
fn desktop_inbox_allows_explicitly_empty_folder_only_with_matching_identity() {
    let f = Fixture::new();
    let s = f.session("claude");
    let record = json!({"sessionId":ID,"pid":5,"peerProtocol":1,"cwd":""});
    assert!(matches_inbox(&record, &s, 5));
    for (key, value) in [
        ("cwd", json!("/wrong")),
        ("cwd", Value::Null),
        ("pid", json!(6)),
        ("sessionId", json!("different")),
        ("peerProtocol", json!(0)),
    ] {
        let mut invalid = record.clone();
        invalid[key] = value;
        assert!(!matches_inbox(&invalid, &s, 5));
    }
}

#[test]
fn moved_thread_requires_original_header_unique_log_latest_turn_and_crew_project() {
    let f = Fixture::new();
    let home = f.0.canonicalize().unwrap();
    let project = home.join("shared");
    fs::create_dir(&project).unwrap();
    let s = f.session("codex");
    let path = f.log("codex", "");
    let file = path
        .parent()
        .unwrap()
        .canonicalize()
        .unwrap()
        .join(path.file_name().unwrap());
    let header = json!({"type":"session_meta","payload":{"id":ID,"cwd":s.cwd,"source":"cli"}});
    let turn = json!({"type":"turn_context","payload":{"cwd":project}});
    let info = json!({"id":ID,"path":file,"cwd":project});
    let check = |t: &Value| history::verified_move(&home, &s, &project, t);
    fs::write(&path, format!("{header}\n")).unwrap();
    assert!(!check(&info));
    fs::write(&path, format!("{header}\n{turn}\n")).unwrap();
    assert!(check(&info));
    for k in ["id", "cwd", "path"] {
        let mut wrong = info.clone();
        wrong[k] = json!("different");
        assert!(!check(&wrong));
    }
    assert!(!history::verified_move(&home, &s, &home, &info));
    let other = json!({"type":"turn_context","payload":{"cwd":home}});
    fs::write(&path, format!("{header}\n{turn}\n{other}\n")).unwrap();
    assert!(!check(&info));
    fs::write(&path, format!("{header}\n{turn}\n")).unwrap();
    fs::copy(
        &path,
        path.with_file_name(format!("rollout-copy-{ID}.jsonl")),
    )
    .unwrap();
    assert!(!check(&info));
}
