//! Only resume on a user click. Queue notices and messages over stdin, never through
//! shell interpolation, process arguments, diagnostics, or a local outbox.
use super::*;
use std::io::{BufRead, BufReader};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::thread;

const REFUSED: &str = "The provider declined this request. Open the original session to continue.";
const NOTICE: &str = "Session resumed. Check the original tool for the result.";
type Ack = mpsc::Sender<Result<&'static str>>;

// Marks our own notices in Codex's queue. Never touch any other item there,
// because it belongs to the user.
const OURS: &str = "agent-crew.";

pub(super) enum Task {
    /// The user's own words from the panel.
    Send(String),
    /// Codex keeps at most one waiting notice with the same mark.
    Notice { text: String, mark: String },
    /// Remove our waiting notices, except those with one of these marks.
    Clear { keep: Vec<String> },
}

fn mark(item: &Value) -> Option<&str> {
    let id = item["clientUserMessageId"].as_str()?.strip_prefix(OURS)?;
    id.rsplit_once('.').map(|(mark, _)| mark)
}

fn executable(home: &Path, provider: &str) -> Result<PathBuf> {
    let mut bins = vec![];
    if provider == "codex" {
        // Prefer the desktop version for compatibility with its queue database.
        bins.push(PathBuf::from("/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex"));
    } else {
        bins.push(home.join("Library/Application Support/Claude/claude-code-fixed/a/claude.app/Contents/MacOS/claude"));
    }
    for dir in [
        home.join(".local/bin"),
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
    ] {
        bins.push(dir.join(provider));
    }
    bins.into_iter().find(|p| p.is_file()).ok_or(NO_CLI)
}

fn trusted_claude_folder(home: &Path, cwd: &Path) -> bool {
    // Print mode has no interactive workspace trust prompt. Do not enter a
    // previously untrusted project just because a transcript mentioned it.
    let Ok(dir) = cwd.canonicalize() else {
        return false;
    };
    let config = home.join(".claude.json");
    if !owned(&config).is_ok_and(|m| m.is_file()) {
        return false;
    }
    let Ok(raw) = fs::read(config) else {
        return false;
    };
    let Ok(settings) = serde_json::from_slice::<Value>(&raw) else {
        return false;
    };
    dir.ancestors()
        .filter_map(|p| p.to_str())
        .find_map(|d| settings["projects"][d]["hasTrustDialogAccepted"].as_bool())
        .unwrap_or(false)
}

pub(super) fn submit(s: Session, home: PathBuf, route: Route, task: Task) -> Result<&'static str> {
    submit_room(s, home, route, task, None)
}

pub(super) fn submit_room(
    s: Session,
    home: PathBuf,
    route: Route,
    task: Task,
    project: Option<PathBuf>,
) -> Result<&'static str> {
    let claude = s.provider == "claude";
    if claude && !trusted_claude_folder(&home, Path::new(&s.cwd)) {
        return Err("Open and trust this folder in Claude Code before resuming it here.");
    }
    let mut cmd = Command::new(executable(&home, &s.provider)?);
    // Always use the same local profile as the scanner, including when the
    // app was launched from a shell configured for a different account.
    cmd.env_remove("CODEX_HOME").env_remove("CLAUDE_CONFIG_DIR");
    if claude {
        cmd.args([
            "-p",
            "--resume",
            &s.id,
            "--verbose",
            "--output-format",
            "stream-json",
            "--input-format",
            "stream-json",
        ]);
    } else {
        cmd.args(["app-server", "--stdio"]);
    }
    // Recheck after CLI discovery, before any text can leave the panel.
    if super::route(&s, &home)?.0 != route {
        return Err(STALE);
    }
    let mut child = cmd
        .current_dir(if route == Route::Queue {
            &home
        } else {
            Path::new(&s.cwd)
        })
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| NO_CLI)?;
    let input = child.stdin.take().ok_or(REFUSED)?;
    let output = child.stdout.take().ok_or(REFUSED)?;
    let (tx, rx) = mpsc::channel();
    let mut io = Provider {
        input: Some(input),
        output: BufReader::new(output),
        binding: project.map(|p| (home, p)),
    };
    thread::spawn(move || {
        let result = if claude {
            match &task {
                Task::Send(text) | Task::Notice { text, .. } => io.claude(&s, text, &tx),
                Task::Clear { .. } => Err(REFUSED),
            }
        } else {
            io.codex(&s, &task, route, &tx)
        };
        if let Err(e) = result {
            let _ = tx.send(Err(e));
        }
        drop(io);
    });
    let result = rx
        .recv_timeout(Duration::from_secs(30))
        .unwrap_or(Err(UNKNOWN));
    if result.is_err() {
        let _ = child.kill();
    }
    thread::spawn(move || {
        let _ = child.wait();
    });
    result
}

struct Provider<R, W> {
    input: Option<W>,
    output: R,
    binding: Option<(PathBuf, PathBuf)>,
}
impl<R: BufRead, W: Write> Provider<R, W> {
    fn write(&mut self, v: Value) -> Result<()> {
        writeln!(self.input.as_mut().ok_or(UNKNOWN)?, "{v}").map_err(|_| UNKNOWN)
    }

    fn read(&mut self) -> Result<Value> {
        let mut line = String::new();
        self.output.read_line(&mut line).map_err(|_| UNKNOWN)?;
        serde_json::from_str(&line).map_err(|_| UNKNOWN)
    }

    fn claude(&mut self, s: &Session, text: &str, tx: &Ack) -> Result<()> {
        self.write(frame(&s.id, text))?;
        self.input.take();
        loop {
            let m = self.read()?;
            if m["session_id"].as_str().is_some_and(|id| id != s.id) {
                return Err(STALE);
            }
            if m["type"] == "system" && m["subtype"] == "init" && m["session_id"] == s.id {
                let _ = tx.send(Ok(NOTICE));
            }
            if m["type"] == "result" {
                return if m["is_error"] == false && m["session_id"] == s.id {
                    let _ = tx.send(Ok(NOTICE));
                    Ok(())
                } else {
                    Err(REFUSED)
                };
            }
        }
    }

    fn event(&mut self) -> Result<Value> {
        let m = self.read()?;
        if m.get("method").is_some() && m.get("id").is_some() {
            // Never grant permissions or answer a question via the text channel.
            self.write(
                json!({"id":m["id"],"error":{"code":-32601,"message":"Use the original app"}}),
            )?;
        }
        Ok(m)
    }

    fn request(&mut self, id: u32, method: &str, params: Value) -> Result<Value> {
        self.write(json!({"id":id,"method":method,"params":params}))?;
        loop {
            let mut m = self.event()?;
            if m["id"] == id && m.get("method").is_none() {
                return if m.get("error").is_some() {
                    Err(REFUSED)
                } else {
                    Ok(m["result"].take())
                };
            }
        }
    }

    /// Everything still waiting in this thread, before Codex picks it up.
    fn waiting(&mut self, s: &Session, id: &mut u32) -> Result<Vec<Value>> {
        let mut items = vec![];
        let mut cursor = Value::Null;
        // The bound only protects against a cursor that never ends.
        for _ in 0..20 {
            *id += 1;
            let mut page = self.request(
                *id,
                "thread/queue/list",
                json!({"threadId":s.id,"limit":100,"cursor":cursor}),
            )?;
            let Value::Array(data) = page["data"].take() else {
                return Err(UNKNOWN);
            };
            items.extend(data);
            cursor = page["nextCursor"].take();
            if cursor.is_null() {
                return Ok(items);
            }
        }
        Err(UNKNOWN)
    }

    fn clear(&mut self, s: &Session, id: &mut u32, keep: &[String]) -> Result<()> {
        for item in self.waiting(s, id)? {
            if mark(&item).is_some_and(|m| !keep.iter().any(|k| k == m)) {
                *id += 1;
                // Codex may have picked it up in the meantime. That is fine.
                self.request(
                    *id,
                    "thread/queue/delete",
                    json!({"threadId":s.id,"queuedSubmissionId":item["id"]}),
                )?;
            }
        }
        Ok(())
    }

    fn codex(&mut self, s: &Session, task: &Task, route: Route, tx: &Ack) -> Result<()> {
        self.request(1, "initialize", json!({
            "clientInfo": {"name": "agent_crew", "title": "Agent Crew", "version": env!("CARGO_PKG_VERSION")},
            "capabilities": {"experimentalApi": true}
        }))?;
        self.write(json!({"method":"initialized","params":{}}))?;
        let info = self.request(
            2,
            "thread/read",
            json!({"threadId":s.id,"includeTurns":false}),
        )?;
        if info["thread"]["id"] != s.id {
            return Err(STALE);
        }
        if info["thread"]["cwd"] != s.cwd {
            let allowed = match task {
                Task::Notice { mark, .. } => mark == "reconnect" || mark.starts_with("check."),
                Task::Clear { .. } => true,
                Task::Send(_) => false,
            };
            if route != Route::Queue
                || !allowed
                || !self.binding.as_ref().is_some_and(|(home, project)| {
                    history::verified_move(home, s, project, &info["thread"])
                })
            {
                return Err(STALE);
            }
        }
        let mut id = 2;
        let text = match task {
            Task::Clear { keep } => {
                if route != Route::Queue {
                    return Err(STALE);
                }
                self.clear(s, &mut id, keep)?;
                let _ = tx.send(Ok("Cleared."));
                return Ok(());
            }
            Task::Send(text) | Task::Notice { text, .. } => text,
        };
        let input = json!([{"type":"text","text":text}]);
        if route == Route::Queue {
            let mut nonce = format!("{:032x}", rand::random::<u128>());
            if let Task::Notice { mark: ours, .. } = task {
                // One waiting notice is enough. Codex reads the whole room
                // when it gets there, including anything that came later. A
                // Codex version that can't list its queue still gets this one.
                let waiting = match self.waiting(s, &mut id) {
                    Err(REFUSED) => vec![],
                    other => other?,
                };
                if waiting.iter().any(|i| mark(i) == Some(ours)) {
                    let _ = tx.send(Ok("Already waiting in Codex."));
                    return Ok(());
                }
                nonce = format!("{OURS}{ours}.{nonce}");
            }
            let queued = self.request(
                id + 1,
                "thread/queue/add",
                json!({"threadId":s.id,"input":input,"clientUserMessageId":nonce}),
            )?;
            let item = &queued["queuedSubmission"];
            if item["clientUserMessageId"] != nonce
                || item["input"][0]["text"] != *text
                || !item["id"].is_string()
            {
                return Err(UNKNOWN);
            }
            let _ = tx.send(Ok(
                "Queued in Codex. It may wait until the thread is active again.",
            ));
            return Ok(());
        }
        // Codex enforces single-writer ownership when a thread is resumed.
        let result = self.request(
            3,
            "thread/resume",
            json!({"threadId":s.id,"excludeTurns":true}),
        )?;
        if result["thread"]["id"] != s.id || result["thread"]["cwd"] != s.cwd {
            return Err(STALE);
        }
        let started = self.request(4, "turn/start", json!({"threadId":s.id,"input":input}))?;
        let turn = started["turn"]["id"].as_str().ok_or(UNKNOWN)?;
        let _ = tx.send(Ok(NOTICE));
        loop {
            let m = self.event()?;
            if m["method"] == "turn/completed"
                && m["params"]["threadId"] == s.id
                && m["params"]["turn"]["id"] == turn
            {
                return Ok(());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session() -> Session {
        Session {
            provider: "codex".into(),
            id: "test-thread".into(),
            cwd: "/trial".into(),
        }
    }

    fn fixture(records: Vec<Value>) -> Provider<std::io::Cursor<Vec<u8>>, Vec<u8>> {
        let mut bytes = vec![];
        for record in records {
            writeln!(bytes, "{record}").unwrap();
        }
        Provider {
            input: Some(vec![]),
            binding: None,
            output: std::io::Cursor::new(bytes),
        }
    }

    #[test]
    fn wrong_thread_or_workspace_never_receives_text() {
        let (tx, rx) = mpsc::channel();
        for (id, cwd) in [("wrong", "/trial"), ("test-thread", "/wrong")] {
            let mut io = fixture(vec![
                json!({"id":1,"result":{}}),
                json!({"id":2,"result":{"thread":{"id":id,"cwd":cwd}}}),
            ]);
            assert_eq!(
                io.codex(&session(), &Task::Send("draft".into()), Route::Resume, &tx),
                Err(STALE)
            );
            let writes = String::from_utf8(io.input.unwrap()).unwrap();
            assert!(!writes.contains("draft") && !writes.contains("thread/resume"));
            assert!(rx.try_recv().is_err());
        }
    }

    #[test]
    fn queue_requires_a_matching_receipt_and_never_resumes() {
        let (tx, rx) = mpsc::channel();
        let mut io = fixture(vec![
            json!({"id":1,"result":{}}),
            json!({"id":2,"result":{"thread":{"id":"test-thread","cwd":"/trial"}}}),
            json!({"id":3,"result":{"queuedSubmission":{"id":"q","clientUserMessageId":"wrong","input":[{"text":"draft"}]}}}),
        ]);
        assert_eq!(
            io.codex(&session(), &Task::Send("draft".into()), Route::Queue, &tx),
            Err(UNKNOWN)
        );
        let writes = String::from_utf8(io.input.unwrap()).unwrap();
        assert!(writes.contains("thread/queue/add") && !writes.contains("thread/resume"));
        assert!(rx.try_recv().is_err());
    }

    #[test]
    fn explicit_resume_starts_one_turn_and_never_grants_an_approval() {
        let (tx, rx) = mpsc::channel();
        let thread = json!({"id":"test-thread","cwd":"/trial"});
        let mut io = fixture(vec![
            json!({"id":1,"result":{}}),
            json!({"id":2,"result":{"thread":thread}}),
            json!({"id":3,"result":{"thread":thread}}),
            json!({"id":4,"result":{"turn":{"id":"turn-a"}}}),
            json!({"id":9,"method":"item/commandExecution/requestApproval"}),
            json!({"method":"turn/completed","params":{"threadId":"test-thread","turn":{"id":"turn-a"}}}),
        ]);
        assert!(io
            .codex(&session(), &Task::Send("draft".into()), Route::Resume, &tx)
            .is_ok());
        let writes = String::from_utf8(io.input.unwrap()).unwrap();
        assert_eq!(writes.matches("draft").count(), 1);
        assert!(writes.contains("thread/resume"));
        assert!(writes.contains("-32601") && !writes.contains("allow"));
        assert_eq!(rx.try_recv().unwrap(), Ok(NOTICE));
    }

    #[test]
    fn claude_resume_checks_the_session_id_before_acknowledging() {
        let (tx, rx) = mpsc::channel();
        let mut io = fixture(vec![
            json!({"type":"system","subtype":"init","session_id":"other"}),
        ]);
        assert_eq!(io.claude(&session(), "draft", &tx), Err(STALE));
        assert!(rx.try_recv().is_err());
    }

    fn opened(rest: Vec<Value>) -> Provider<std::io::Cursor<Vec<u8>>, Vec<u8>> {
        let mut records = vec![
            json!({"id":1,"result":{}}),
            json!({"id":2,"result":{"thread":{"id":"test-thread","cwd":"/trial"}}}),
        ];
        records.extend(rest);
        fixture(records)
    }

    fn sent(io: Provider<std::io::Cursor<Vec<u8>>, Vec<u8>>, method: &str) -> Vec<Value> {
        String::from_utf8(io.input.unwrap())
            .unwrap()
            .lines()
            .map(|l| serde_json::from_str::<Value>(l).unwrap())
            .filter(|m| m["method"] == method)
            .collect()
    }

    fn notice(mark: &str) -> Task {
        Task::Notice {
            text: "Check the room".into(),
            mark: mark.into(),
        }
    }

    #[test]
    fn a_verified_folder_move_only_follows_queued_room_checks() {
        use crate::messages::tests::Fixture;
        let f = Fixture::new();
        let s = f.session("codex");
        let file = f.log("codex", "");
        let home = std::path::Path::new(&s.cwd).canonicalize().unwrap();
        let project = home.join("shared");
        std::fs::create_dir(&project).unwrap();
        let header =
            json!({"type":"session_meta","payload":{"id":s.id,"cwd":s.cwd,"source":"cli"}});
        let turn = json!({"type":"turn_context","payload":{"cwd":project}});
        std::fs::write(&file, format!("{header}\n{turn}\n")).unwrap();
        let thread = json!({"id":s.id,"cwd":project,"path":file.canonicalize().unwrap()});
        for (task, route, permitted) in [
            (notice("check.room"), Route::Queue, true),
            (notice("reconnect"), Route::Queue, true),
            (notice("work.room.1"), Route::Queue, false),
            (Task::Send("draft".into()), Route::Queue, false),
            (notice("check.room"), Route::Resume, false),
        ] {
            let (tx, rx) = mpsc::channel();
            let mut io = fixture(vec![
                json!({"id":1,"result":{}}),
                json!({"id":2,"result":{"thread":thread}}),
                json!({"id":3,"result":{"data":[
                    {"id":"a","clientUserMessageId":"agent-crew.check.room.0f"},
                    {"id":"b","clientUserMessageId":"agent-crew.reconnect.0f"}
                ]}}),
            ]);
            io.binding = Some((home.clone(), project.clone()));
            let result = io.codex(&s, &task, route, &tx);
            if permitted {
                assert_eq!(result, Ok(()));
                assert_eq!(rx.try_recv().unwrap(), Ok("Already waiting in Codex."));
            } else {
                assert_eq!(result, Err(STALE));
                assert!(rx.try_recv().is_err());
            }
            let writes = String::from_utf8(io.input.unwrap()).unwrap();
            assert!(!writes.contains("thread/resume") && !writes.contains("thread/queue/add"));
        }
    }

    #[test]
    fn a_waiting_notice_is_never_added_twice() {
        let (tx, rx) = mpsc::channel();
        // The second page proves that a long queue is read to its end.
        let pages = || {
            vec![
                json!({"id":3,"result":{"data":[{"id":"a","clientUserMessageId":"user"}],"nextCursor":"n"}}),
                json!({"id":4,"result":{"data":[{"id":"b","clientUserMessageId":"agent-crew.check.r1.0f"}]}}),
            ]
        };
        let mut io = opened(pages());
        assert!(io
            .codex(&session(), &notice("check.r1"), Route::Queue, &tx)
            .is_ok());
        assert!(sent(io, "thread/queue/add").is_empty());
        assert!(rx.try_recv().unwrap().is_ok());

        // Another room or a start request still gets its own notice. The fake
        // receipt has another nonce, so the client must not accept it.
        for mark in ["check.r2", "work.r1.7"] {
            let mut records = pages();
            records.push(json!({"id":5,"result":{"queuedSubmission":{"id":"q","clientUserMessageId":"wrong","input":[{"text":"Check the room"}]}}}));
            let mut io = opened(records);
            assert_eq!(
                io.codex(&session(), &notice(mark), Route::Queue, &tx),
                Err(UNKNOWN)
            );
            let added = sent(io, "thread/queue/add");
            assert_eq!(added.len(), 1);
            let id = added[0]["params"]["clientUserMessageId"].as_str().unwrap();
            assert!(id.starts_with(&format!("agent-crew.{mark}.")));
        }
    }

    #[test]
    fn a_codex_without_a_readable_queue_still_receives_the_notice() {
        let (tx, _rx) = mpsc::channel();
        let mut io = opened(vec![json!({"id":3,"error":{"code":-32601}})]);
        let _ = io.codex(&session(), &notice("check.r1"), Route::Queue, &tx);
        assert_eq!(sent(io, "thread/queue/add").len(), 1);
    }

    #[test]
    fn clearing_removes_only_our_finished_notices() {
        let (tx, rx) = mpsc::channel();
        let item = |id: &str, client: &str| json!({"id":id,"clientUserMessageId":client,"input":[{"text":"[Agent Crew · r1 · #4] looks like ours"}]});
        let mut io = opened(vec![
            json!({"id":3,"result":{"data":[
                item("users", "0123456789abcdef"),
                item("old-room", "agent-crew.check.r0.aa"),
                item("done", "agent-crew.check.r1.bb"),
                item("start", "agent-crew.work.r1.7.cc"),
            ]}}),
            json!({"id":4,"result":{"deleted":true}}),
            // Codex already picked this one up.
            json!({"id":5,"result":{"deleted":false}}),
        ]);
        let task = Task::Clear {
            keep: vec!["work.r1.7".into()],
        };
        assert!(io.codex(&session(), &task, Route::Queue, &tx).is_ok());
        let deleted: Vec<_> = sent(io, "thread/queue/delete")
            .iter()
            .map(|m| m["params"]["queuedSubmissionId"].clone())
            .collect();
        assert_eq!(deleted, ["old-room", "done"]);
        assert!(rx.try_recv().unwrap().is_ok());

        let mut io = opened(vec![]);
        assert_eq!(io.codex(&session(), &task, Route::Resume, &tx), Err(STALE));
        assert!(sent(io, "thread/resume").is_empty());
    }
}
