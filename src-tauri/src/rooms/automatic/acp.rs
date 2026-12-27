//! One fresh ACP v1 stdio session per task. No terminal, file, or permission
//! capability is advertised on the client. Only the provider runs its tools.
use super::*;
use std::{
    os::unix::process::CommandExt,
    process::{Child, Command, Stdio},
    sync::mpsc::{sync_channel, Receiver, RecvTimeoutError},
    thread,
};
const CLOSED: &str = "Local session ended without a result. Check the CLI sign-in and try again.";
const INVALID: &str = "Unexpected response from the local agent. Task stopped.";
const UNSAFE: &str = "Couldn’t safely display a one-time request. No permission was granted.";
const TIMEOUT_MSG: &str = "Local session timed out. No pending action was approved.";
const LIMIT: u64 = 2 * 1024 * 1024;
const POLL: Duration = Duration::from_millis(100);

struct Process {
    child: Child,
    stream: Receiver<Value>,
}
impl Drop for Process {
    fn drop(&mut self) {
        // Only our own new process group. Never stop an existing desktop or daemon.
        unsafe {
            libc::kill(-(self.child.id() as i32), libc::SIGKILL);
        }
        let _ = self.child.wait();
    }
}
impl Process {
    fn launch(job: &Job) -> ResultOf<Self> {
        let path = binary(job.app).ok_or(UNAVAILABLE)?;
        if !job.folder.is_absolute()
            || job.folder.canonicalize().as_ref().ok() != Some(&job.folder)
            || !job.folder.is_dir()
        {
            return Err(FOLDER);
        }
        let mut command = Command::new(path);
        command.arg("acp");
        match job.app.provider() {
            App::Antigravity => {
                command.arg("--process-per-session");
            }
            App::Devin => {
                command.args(["--process-model", "in-process"]);
            }
            _ => return Err(UNAVAILABLE),
        }
        // Use local sign-ins. Do not pass host API keys, IDE settings or launch flags.
        command.env_clear();
        for name in [
            "HOME",
            "USER",
            "LOGNAME",
            "LANG",
            "LC_ALL",
            "TMPDIR",
            "SSH_AUTH_SOCK",
            "SHELL",
        ] {
            if let Some(value) = std::env::var_os(name) {
                command.env(name, value);
            }
        }
        command.env(
            "PATH",
            "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
        );
        let mut child = command
            .current_dir(&job.folder)
            .process_group(0)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| CLOSED)?;
        let stdout = child.stdout.take().unwrap();
        let (tx, stream) = sync_channel(16);
        let process = Self { child, stream };
        thread::Builder::new()
            .name("crew-acp-read".into())
            .spawn(move || {
                let mut reader = BufReader::new(stdout);
                loop {
                    let mut buf = Vec::new();
                    if (&mut reader)
                        .take(LIMIT)
                        .read_until(b'\n', &mut buf)
                        .is_err()
                        || buf.last() != Some(&b'\n')
                    {
                        break;
                    }
                    let Ok(v) = serde_json::from_slice::<Value>(&buf) else {
                        break;
                    };
                    if tx.send(v).is_err() {
                        break;
                    }
                }
            })
            .map_err(|_| CLOSED)?;
        Ok(process)
    }
    fn send(&mut self, mut data: Value) -> ResultOf<()> {
        data["jsonrpc"] = json!("2.0");
        let pipe = self.child.stdin.as_mut().ok_or(CLOSED)?;
        writeln!(pipe, "{data}")
            .and_then(|_| pipe.flush())
            .map_err(|_| CLOSED)
    }
}

struct Choice {
    allow: String,
    deny: Option<String>,
    detail: String,
}
impl Choice {
    fn parse(params: &Value) -> ResultOf<Self> {
        let options = params["options"].as_array().ok_or(UNSAFE)?;
        let unique = |kind: &str| -> Option<String> {
            let mut iter = options.iter().filter(|o| o["kind"] == kind);
            let id = iter.next()?["optionId"].as_str()?;
            (iter.next().is_none()
                && clean(id, 128)
                && options.iter().filter(|o| o["optionId"] == id).count() == 1)
                .then(|| id.into())
        };
        let allow = unique("allow_once").ok_or(UNSAFE)?;
        let deny = unique("reject_once");
        let call = &params["toolCall"];
        let devin = call["_meta"]["cognition.ai/editableCommand"].as_str();
        let raw = &call["rawInput"];
        let simple_shell = call["name"] == "run_command"
            && raw == &call["args"]
            && raw.as_object().is_some_and(|fields| {
                fields.keys().all(|key| {
                    matches!(
                        key.as_str(),
                        "CommandLine" | "WaitMsBeforeAsync" | "toolSummary"
                    )
                })
            });
        let command = if simple_shell {
            raw["CommandLine"].as_str()
        } else {
            devin.filter(|_| raw.is_null() && call["args"].is_null() && call["content"].is_null())
        };
        let detail = if let Some(command) = command {
            // Preserve whitespace, including newlines. Do not substitute the agent's summary.
            if command.trim().is_empty() || command.chars().any(|c| c.is_control() && c != '\n') {
                return Err(UNSAFE);
            }
            command.to_owned()
        } else if raw.as_object().is_some_and(|m| !m.is_empty())
            || call["args"].as_object().is_some_and(|m| !m.is_empty())
            || call["content"].as_array().is_some_and(|a| !a.is_empty())
        {
            let mut display = call.clone();
            let obj = display.as_object_mut().ok_or(UNSAFE)?;
            if call["args"] == *raw {
                obj.remove("args");
            }
            for k in ["toolCallId", "sessionUpdate", "status"] {
                obj.remove(k);
            }
            serde_json::to_string_pretty(&display).map_err(|_| UNSAFE)?
        } else {
            return Err(UNSAFE);
        };
        let hidden = detail.chars().any(|c| {
            matches!(c,
            '\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'|'\u{200b}'..='\u{200f}'|'\u{feff}')
        });
        if detail.len() > 16384 || redact(&detail) != detail || hidden {
            return Err(UNSAFE);
        }
        Ok(Self {
            allow,
            deny,
            detail,
        })
    }
    fn outcome(&self, approved: bool) -> Value {
        let option = if approved {
            Some(&self.allow)
        } else {
            self.deny.as_ref()
        };
        match option {
            Some(id) => json!({"outcome":{"outcome":"selected","optionId":id}}),
            None => json!({"outcome":{"outcome":"cancelled"}}),
        }
    }
}

struct Client<'a> {
    process: Process,
    job: &'a Job,
    hub: &'a Hub,
    session: String,
    output: String,
}
impl Client<'_> {
    fn call(&mut self, id: u64, method: &str, params: Value) -> ResultOf<Value> {
        self.job.live(self.hub)?;
        self.process
            .send(json!({"id":id,"method":method,"params":params}))?;
        let turn = method == "session/prompt";
        let start = Instant::now();
        let mut pending: Option<(Value, Choice)> = None;
        loop {
            if start.elapsed() > Duration::from_secs(if turn { 7200 } else { 90 }) {
                return Err(TIMEOUT_MSG);
            }
            if let Some((request, choice)) = &pending {
                if let Some(answer) = self.job.decision(self.hub)? {
                    self.process
                        .send(json!({"id":request,"result":choice.outcome(answer)}))?;
                    pending = None;
                }
            } else {
                self.job.live(self.hub)?;
            }
            let msg = match self.process.stream.recv_timeout(POLL) {
                Ok(msg) => msg,
                Err(RecvTimeoutError::Timeout) => continue,
                Err(_) => return Err(CLOSED),
            };
            if msg["jsonrpc"] != "2.0" {
                return Err(INVALID);
            }
            if let Some(incoming) = msg["method"].as_str() {
                let p = &msg["params"];
                let ours = turn && p["sessionId"] == self.session;
                if !msg["id"].is_null() {
                    if incoming == "session/request_permission" && ours && pending.is_none() {
                        let choice = Choice::parse(p)?;
                        if self.job.ask(self.hub, choice.detail.clone())? {
                            self.process
                                .send(json!({"id":msg["id"],"result":choice.outcome(true)}))?;
                        } else {
                            pending = Some((msg["id"].clone(), choice));
                        }
                    } else if incoming == "session/request_permission" {
                        // Never let another session or concurrent prompt reuse an answer.
                        self.process.send(
                            json!({"id":msg["id"],"result":{"outcome":{"outcome":"cancelled"}}}),
                        )?;
                    } else {
                        self.process.send(json!({"id":msg["id"],"error":{"code":-32601,"message":"Unsupported client request"}}))?;
                    }
                } else if ours && incoming == "session/update" {
                    let update = &p["update"];
                    match update["sessionUpdate"].as_str() {
                        Some("agent_message_chunk") if update["content"]["type"] == "text" => {
                            if self.output.len() < 32768 {
                                if let Some(s) = update["content"]["text"].as_str() {
                                    self.output.push_str(s);
                                }
                            }
                        }
                        // Keep the response after tool use, never tool output or internal thoughts.
                        Some("tool_call") => self.output.clear(),
                        _ => {}
                    }
                }
                continue;
            }
            if msg["id"] != id || pending.is_some() {
                return Err(INVALID);
            }
            if let Some(err) = msg.get("error") {
                let message = err["message"].as_str().unwrap_or("").to_lowercase();
                return Err(
                    if err["code"] == 429
                        || [
                            "capacity",
                            "quota",
                            "rate limit",
                            "too many requests",
                            "overloaded",
                        ]
                        .iter()
                        .any(|s| message.contains(s))
                    {
                        "Provider capacity or quota reached. No automatic retry. Check the task before starting again."
                    } else if err["code"] == -32000
                        || message.contains("log in")
                        || message.contains("authentication")
                    {
                        "Sign in to the local CLI once, then start a new task."
                    } else {
                        "The local agent returned an error. Check the CLI and your account."
                    },
                );
            }
            return msg.get("result").cloned().ok_or(INVALID);
        }
    }
}

fn summary(text: &str) -> ResultOf<String> {
    let single = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut public = redact(&single).into_owned();
    if public.is_empty() {
        return Err(
            "The agent ended its turn without a public answer. Check the task before retrying.",
        );
    }
    if public.len() > 1000 {
        let mut i = 997;
        while !public.is_char_boundary(i) {
            i -= 1;
        }
        public.truncate(i);
        public.push('…');
    }
    if !clean(&public, 1000) {
        return Err("The response couldn’t be shared safely.");
    }
    Ok(public)
}

pub(super) fn run(job: &Job, hub: &Hub, task: &str) -> ResultOf<String> {
    job.live(hub)?;
    let mut client = Client {
        process: Process::launch(job)?,
        job,
        hub,
        session: String::new(),
        output: String::new(),
    };
    let init=client.call(1,"initialize",json!({"protocolVersion":1,"clientCapabilities":{},"clientInfo":{"name":"agent-crew","version":env!("CARGO_PKG_VERSION")}}))?;
    if init["protocolVersion"] != 1 {
        return Err(INVALID);
    }
    let session = client.call(2, "session/new", json!({"cwd":job.folder,"mcpServers":[]}))?;
    client.session = session["sessionId"]
        .as_str()
        .filter(|s| clean(s, 512))
        .ok_or(INVALID)?
        .to_owned();
    let mode = session["modes"]["currentModeId"].as_str().ok_or(INVALID)?;
    match job.app.provider() {
        App::Antigravity if mode != "default" => {
            client.call(
                3,
                "session/set_mode",
                json!({"sessionId":client.session,"modeId":"default"}),
            )?;
        }
        App::Devin if !matches!(mode, "accept-edits" | "default" | "ask" | "plan") => {
            return Err("Choose Code or Ask mode in Devin before starting work.")
        }
        _ => {}
    }
    let role = if job.coordinator {
        " You coordinate this crew. Include any next steps and suggested owners in your report. Never issue assignments or approvals."
    } else {
        ""
    };
    let (source, heading) = match &job.from {
        Some(from) => (
            format!("one task from Agent Crew. {from}, another agent in this crew, wrote it. The user allowed crew agents to give you tasks. That never approves an action, so ask for every permission as usual."),
            format!("Task from {from}"),
        ),
        None => ("one user task from Agent Crew.".into(), "User task".into()),
    };
    let prompt=format!("You are {} working on {source}{role} Follow normal tool permissions. Agent Crew handles progress, approvals and delivery. Do not call mission_link or contact other agents. Only your final answer is shared with the whole crew. Keep it concise, under 900 bytes, without credentials, raw tool output or private information. Do not retry a denied action.\n\n{heading}:\n{}",job.display,task);
    let reply = client.call(
        4,
        "session/prompt",
        json!({"sessionId":client.session,"prompt":[{"type":"text","text":prompt}]}),
    )?;
    if reply["stopReason"] != "end_turn" {
        return Err("The agent stopped before completing its turn.");
    }
    summary(&client.output)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn request() -> Value {
        json!({"options":[
            {"kind":"allow_always","optionId":"global"},
            {"kind":"allow_once","optionId":"this-time"},
            {"kind":"reject_once","optionId":"no"}],
            "toolCall":{"_meta":{"cognition.ai/editableCommand":"printf hello"}}})
    }
    #[test]
    fn both_cli_formats_report_the_exact_action_and_only_one_time_answers() {
        let mut req = request();
        let choice = Choice::parse(&req).unwrap();
        assert_eq!(choice.detail, "printf hello");
        assert_eq!(choice.outcome(true)["outcome"]["optionId"], "this-time");
        assert_eq!(choice.outcome(false)["outcome"]["optionId"], "no");
        let args = json!({"CommandLine":"printf test","toolSummary":"Something else"});
        req["toolCall"] = json!({"name":"run_command","args":args,"rawInput":args});
        assert_eq!(Choice::parse(&req).unwrap().detail, "printf test");
        req["toolCall"]["rawInput"]["Cwd"] = json!("/other");
        assert!(Choice::parse(&req).unwrap().detail.contains("/other"));
        req["options"].as_array_mut().unwrap().pop();
        assert_eq!(
            Choice::parse(&req).unwrap().outcome(false)["outcome"]["outcome"],
            "cancelled"
        );
    }
    #[test]
    fn incomplete_ambiguous_permanent_or_sensitive_approvals_fail_closed() {
        for input in [
            "",
            "token=synthesis-only",
            "do\u{202e}this",
            &"a".repeat(16385),
        ] {
            let mut r = request();
            r["toolCall"]["_meta"]["cognition.ai/editableCommand"] = json!(input);
            assert!(Choice::parse(&r).is_err());
        }
        let mut r = request();
        r["options"][1]["optionId"] = json!("global");
        assert!(Choice::parse(&r).is_err());
        r["options"][1]["kind"] = json!("allow_always");
        assert!(Choice::parse(&r).is_err());
        let mut r = request();
        r["toolCall"] = json!({"title":"trust me"});
        assert!(Choice::parse(&r).is_err());
    }
    #[test]
    fn public_results_are_one_line_bounded_and_masked() {
        let message = summary(&format!("secret=sensitive-value\n{}", "界".repeat(1024))).unwrap();
        assert!(
            !message.contains("sensitive-value")
                && !message.contains('\n')
                && message.len() <= 1000
        );
        assert!(summary("  ").is_err());
    }
    #[test]
    fn real_stdio_replies_match_only_the_approved_request() {
        for (index, target) in ["devin", "antigravity"].into_iter().enumerate() {
            simulate_approval(index, target);
        }
    }
    fn simulate_approval(index: usize, target: &str) {
        use std::fs;
        use std::os::unix::fs::DirBuilderExt;
        let dir = std::env::temp_dir().join(format!("crew-approval-{:x}", rand::random::<u128>()));
        fs::DirBuilder::new().mode(0o700).create(&dir).unwrap();
        let (hub, queue) = super::super::tests::running_jobs(dir.clone());
        let job = queue[index].clone();
        job.claim(&hub).unwrap();
        let mut child = Command::new("/bin/cat")
            .process_group(0)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let stdout = child.stdout.take().unwrap();
        let (send, stream) = sync_channel(8);
        let process = Process { child, stream };
        let owner = hub.clone();
        let runner = job.clone();
        let call = thread::spawn(move || {
            let mut client = Client {
                process,
                job: &runner,
                hub: &owner,
                session: "correct".into(),
                output: String::new(),
            };
            client.call(4, "session/prompt", json!({})).unwrap();
            client.output
        });
        let (write, lines) = sync_channel(8);
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                write
                    .send(serde_json::from_str::<Value>(&line).unwrap())
                    .unwrap();
            }
        });
        let read = || lines.recv_timeout(Duration::from_secs(3)).unwrap();
        assert_eq!(read()["method"], "session/prompt");
        let ask = |id, session: &str| {
            let mut params = request();
            params["sessionId"] = json!(session);
            let cmd = format!("printf hello > {id}.txt");
            params["toolCall"] = if index == 0 {
                json!({"_meta":{"cognition.ai/editableCommand":cmd}})
            } else {
                json!({"name":"run_command","args":{"CommandLine":cmd},"rawInput":{"CommandLine":cmd}})
            };
            send.send(json!({"jsonrpc":"2.0","id":id,"method":"session/request_permission","params":params})).unwrap();
        };
        ask(40, "wrong");
        assert_eq!(read()["result"]["outcome"]["outcome"], "cancelled");
        for (id, decision, option) in [
            (41, "allow_link_once", "this-time"),
            (42, "deny_link_once", "no"),
            (43, "allow_link_task", "this-time"),
        ] {
            ask(id, "correct");
            let start = Instant::now();
            let token = loop {
                let s = hub.0.lock().unwrap();
                if let Some(value) =
                    s.0[0].link_view()[index]["work"]["permission"]["token"].as_str()
                {
                    break value.to_owned();
                }
                assert!(start.elapsed() < Duration::from_secs(3));
                drop(s);
                thread::sleep(Duration::from_millis(10));
            };
            assert!(lines.try_recv().is_err());
            hub.0
                .lock()
                .unwrap()
                .human(
                    &job.room,
                    Action {
                        action: decision.into(),
                        target: target.into(),
                        reply_to: Some(job.id),
                        code: token.clone(),
                        ..Default::default()
                    },
                )
                .unwrap();
            let reply = read();
            assert_eq!(reply["id"], id);
            // Simulate a provider consuming the actual stdio decision. No shell
            // interpolation or execution of model-provided text.
            if reply["result"]["outcome"]["optionId"] == "this-time" {
                fs::write(dir.join(format!("{id}.txt")), b"hello").unwrap();
            }
            assert_eq!(reply["result"]["outcome"]["optionId"], option);
            assert!(hub
                .0
                .lock()
                .unwrap()
                .human(
                    &job.room,
                    Action {
                        action: "allow_link_once".into(),
                        target: target.into(),
                        reply_to: Some(job.id),
                        code: token,
                        ..Default::default()
                    }
                )
                .is_err());
        }
        // Allowed for the task: answered at once, still with a one-time choice,
        // and never for another session.
        ask(44, "correct");
        let reply = read();
        assert_eq!(reply["id"], 44);
        assert_eq!(reply["result"]["outcome"]["optionId"], "this-time");
        ask(45, "wrong");
        assert_eq!(read()["result"]["outcome"]["outcome"], "cancelled");
        for (kind, session, text) in [
            ("agent_thought_chunk", "correct", "private"),
            ("agent_message_chunk", "wrong", "other"),
            ("agent_message_chunk", "correct", "done"),
        ] {
            send.send(json!({"jsonrpc":"2.0","method":"session/update","params":{"sessionId":session,"update":{"sessionUpdate":kind,"content":{"type":"text","text":text}}}})).unwrap();
        }
        send.send(json!({"jsonrpc":"2.0","id":4,"result":{"stopReason":"end_turn"}}))
            .unwrap();
        assert_eq!(call.join().unwrap(), "done");
        assert_eq!(fs::read(dir.join("41.txt")).unwrap(), b"hello");
        assert!(!dir.join("42.txt").exists());
        fs::remove_dir_all(dir).unwrap();
    }
}
