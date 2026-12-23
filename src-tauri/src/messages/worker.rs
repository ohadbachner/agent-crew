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

pub(super) fn submit(
    s: Session,
    home: PathBuf,
    route: Route,
    text: String,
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
    };
    thread::spawn(move || {
        let result = if claude {
            io.claude(&s, &text, &tx)
        } else {
            io.codex(&s, &text, route, &tx)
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

    fn codex(&mut self, s: &Session, text: &str, route: Route, tx: &Ack) -> Result<()> {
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
        if info["thread"]["id"] != s.id || info["thread"]["cwd"] != s.cwd {
            return Err(STALE);
        }
        let input = json!([{"type":"text","text":text}]);
        if route == Route::Queue {
            let nonce = format!("{:032x}", rand::random::<u128>());
            let queued = self.request(
                3,
                "thread/queue/add",
                json!({"threadId":s.id,"input":input,"clientUserMessageId":nonce}),
            )?;
            let item = &queued["queuedSubmission"];
            if item["clientUserMessageId"] != nonce
                || item["input"][0]["text"] != text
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
                io.codex(&session(), "draft", Route::Resume, &tx),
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
            io.codex(&session(), "draft", Route::Queue, &tx),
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
        assert!(io.codex(&session(), "draft", Route::Resume, &tx).is_ok());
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
}
