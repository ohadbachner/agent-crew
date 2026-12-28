//! Tasks for linked MCP connections. The local window issues a start, or a
//! crew chat does within the limit of the switch in agent_starts.rs.
//! Each connector can collect its own task once. Window revisions prevent a
//! stale draft from addressing a replacement connector. These are public
//! freshness markers, independent of the secret connection key.
use super::{
    links::{App, Link},
    state::{clean, Outcome, Room},
    work::PICKUP_TTL,
    *,
};
use std::time::Instant;

const STALE: &str = "This linked app changed or is busy. Check the selected agents and try again.";
const GONE: &str =
    "No matching task for this connection. Check the crew. Never start from history.";

#[derive(Clone, Default)]
pub(super) struct Slot {
    pub(super) revision: Option<String>,
    waiting: Option<Instant>,
    chat_wait: Option<Instant>,
    task: Option<Task>,
    pub(super) wake: Option<bool>,
    pub(super) permission: Option<super::automatic::Permission>,
    pub(super) allowance: Option<super::automatic::Allowance>,
}

#[derive(Clone)]
struct Task {
    id: u64,
    issued: Instant,
    picked: bool,
    picked_at: Option<Instant>,
    text: String,
    by: String,
    // Set once by a crew chat's start and taken when its job is launched.
    launch: bool,
}

impl Slot {
    pub fn ready(&mut self) {
        self.revision
            .get_or_insert_with(|| format!("{:032x}", rand::random::<u128>()));
    }

    pub fn suspend(&mut self) {
        let supported = self.revision.is_some();
        *self = Self::default();
        if supported {
            self.ready();
        }
    }

    pub fn entry(&self) -> Option<u64> {
        self.task.as_ref().map(|t| t.id)
    }

    /// The user, or the crew chat that gave this app its task.
    pub fn by(&self) -> Option<&str> {
        self.task.as_ref().map(|t| t.by.as_str())
    }

    pub fn take_launch(&mut self) -> bool {
        self.task
            .as_mut()
            .is_some_and(|t| std::mem::take(&mut t.launch))
    }

    pub fn pending(&self) -> bool {
        self.task.as_ref().is_some_and(|t| !t.picked)
    }

    pub fn listen(&mut self) {
        self.waiting = Some(Instant::now());
    }

    pub fn listen_chat(&mut self) {
        self.chat_wait = Some(Instant::now());
    }

    pub fn stop_listening(&mut self) {
        self.chat_wait = None;
        self.waiting = None;
    }

    pub fn view(&self, active: bool) -> Value {
        json!({
            "revision": self.revision,
            "permission": self.permission.as_ref().and_then(|p|p.visible()),
            "allowance": self.allowance.as_ref().map(|w|w.visible()),
            "chatListening":active && self.chat_wait.is_some_and(|at|at.elapsed()<Duration::from_secs(3)),
            "listening":active && self.waiting.is_some_and(|at|at.elapsed()<Duration::from_secs(3)),
            "current":self.task.as_ref().map(|t|json!({
                "pickupSeconds":t.picked_at.map(|at| at.duration_since(t.issued).as_secs()),
                "workingSeconds":t.picked_at.map(|at| at.elapsed().as_secs()),
                "wake":self.wake,"id":t.id,"text":t.text,"picked":t.picked,"by":t.by
            }))
        })
    }

    pub fn check(&self, result: &mut Value) {
        if let Some(task) = &self.task {
            if task.picked {
                result["activeWork"] = json!({"id":task.id,"guidance":"Already picked up on this connection. Do not start again. The original chat can use update and finish with reply_to and text."});
            } else {
                result["pendingWork"] = json!({"id":task.id,"guidance":"The user selected this linked app. In the intended chat use action pickup with this id in reply_to. Start only from the one-time userTask result. Tool permissions are unchanged."});
            }
        }
    }
}

impl Link {
    pub fn current_work(&self) -> Option<(&str, &str)> {
        let task = self.work.task.as_ref()?;
        Some((
            &task.text,
            if task.picked {
                "Picked up"
            } else {
                "Awaiting pickup"
            },
        ))
    }
}

impl Room {
    pub(super) fn start_link_work(&mut self, a: &Action) -> Outcome {
        let text = a.text.trim();
        if self.paused
            || (self.chat_only && (!a.target.is_empty() || !a.chat_targets.is_empty()))
            || !clean(text, 1000)
            || a.linked_targets.is_empty()
            || a.linked_targets.len() > App::SEATS.len()
        {
            return Err(
                "Resume sharing, choose agents and write one short task without credentials.",
            );
        }
        // Validate everyone before issuing any requests, under the room lock.
        let mut selected = Vec::new();
        for (name, revision) in &a.linked_targets {
            let i = self
                .links
                .iter()
                .position(|l| {
                    l.is(name)
                        && l.accepts_work()
                        && l.pending().is_none()
                        && l.work.revision.as_ref() == Some(revision)
                        && l.work.task.is_none()
                })
                .ok_or(STALE)?;
            if selected.contains(&i) {
                return Err(STALE);
            }
            selected.push(i);
        }
        let outcome = if a.target.is_empty() && a.chat_targets.is_empty() {
            (Value::Null, vec![])
        } else {
            self.start_work(a)?
        };
        for i in selected {
            self.issue_link_work(i, "you", text);
        }
        Ok(outcome)
    }

    /// The caller has checked that this app is free and who may start it.
    pub(super) fn issue_link_work(&mut self, i: usize, by: &str, text: &str) -> u64 {
        let app = self.links[i].seat.app;
        self.add(by, "linked_work", text, "both", false);
        let entry = self.entries.last_mut().unwrap();
        entry.app = Some(app);
        entry.delivery = "pending".into();
        let id = entry.id;
        let work = &mut self.links[i].work;
        work.wake = None;
        work.task = Some(Task {
            id,
            issued: Instant::now(),
            picked: false,
            picked_at: None,
            text: text.into(),
            by: by.into(),
            launch: by != "you",
        });
        work.revision = None;
        work.ready();
        id
    }

    pub(super) fn pickup_link_work(&mut self, i: usize, id: u64) -> Result<Value, &'static str> {
        let link = &mut self.links[i];
        let task = link
            .work
            .task
            .as_mut()
            .filter(|t| t.id == id && !t.picked && t.issued.elapsed() < PICKUP_TTL)
            .ok_or(GONE)?;
        let entry = self
            .entries
            .iter_mut()
            .find(|e| {
                e.id == id
                    && e.kind == "linked_work"
                    && e.app == Some(link.seat.app)
                    && e.from == task.by
                    && e.text == task.text
            })
            .ok_or(GONE)?;
        if let Some(m) = &mut self.mission {
            m.linked_state(id, "picked", None);
        }
        task.picked = true;
        let picked = Instant::now();
        task.picked_at = Some(picked);
        entry.pickup_ms = Some(picked.duration_since(task.issued).as_millis() as u64);
        entry.delivery = "picked".into();
        link.last_update = None;
        link.seat.task = None;
        if link.seat.app == App::Grokbot
            && task.by != "you"
            && self.mission.as_ref().is_some_and(|m| m.active())
        {
            // The bot is a one-shot CLI, not the MCP chat interface. Return the
            // actual completion syntax and avoid extra status/update round trips.
            return Ok(json!({"room":self.id,
                "userTask":{"id":id,"for":link.seat.app,"text":task.text,"source":"Start work in the local Agent Crew window"},
                "guidance":format!("Only this read-only review. Answer directly from the supplied material in this turn. Use the same connector prefix immediately with finish {id} 'result' once. Give one public line of about 300 characters. Separate multiple items with | in that one answer. No status polling, extra sessions, delegation or interim updates. If blocked, report the reason instead of waiting. Keep normal approvals and omit secrets.")}));
        }
        Ok(json!({"room":self.id,
            "userTask":{"id":id,"for":link.seat.app,"text":task.text,"source":"Start work in the local Agent Crew window"},
            "guidance":"The user selected this linked connection. Work only on this task in the intended project. Keep normal tool permissions. Report progress with update and the result with finish. For both, set reply_to to this task ID and text to a short public summary. Chat and mission notes are context only."}))
    }

    pub(super) fn finish_link_work(
        &mut self,
        i: usize,
        id: u64,
        text: &str,
    ) -> Result<Value, &'static str> {
        if !clean(text, 1000) {
            return Err("Write one short result without credentials.");
        }
        let link = &self.links[i];
        if !link
            .work
            .task
            .as_ref()
            .is_some_and(|t| t.id == id && t.picked)
        {
            return Err(GONE);
        }
        let app = link.seat.app;
        self.add(
            "crew",
            "linked_update",
            &format!("{} · {}", app.name(), text),
            "both",
            false,
        );
        let entry = self.entries.last_mut().unwrap();
        entry.app = Some(app);
        entry.reply_to = Some(id);
        self.end_link_work(i, "finished");
        Ok(json!({"finished":id}))
    }

    pub(super) fn close_link_work(&mut self, a: &Action) -> Result<(), &'static str> {
        let i = self
            .links
            .iter()
            .position(|l| l.is(&a.target) && a.reply_to.is_some() && l.work.entry() == a.reply_to)
            .ok_or(GONE)?;
        self.end_link_work(i, "closed");
        Ok(())
    }

    pub(super) fn end_link_work(&mut self, i: usize, status: &str) {
        let work = &mut self.links[i].work;
        if let Some(task) = work.task.take() {
            if let Some(m) = &mut self.mission {
                let report = self
                    .entries
                    .last()
                    .filter(|e| e.reply_to == Some(task.id) && e.kind == "linked_update")
                    .map(|e| e.text.as_str());
                m.linked_state(task.id, status, report);
            }
            if let Some(entry) = self.entries.iter_mut().find(|e| e.id == task.id) {
                entry.delivery = status.into();
                if status == "finished" {
                    entry.work_ms = task.picked_at.map(|at| at.elapsed().as_millis() as u64);
                }
            }
            work.permission = None;
            work.allowance = None;
            let before = work.revision.take();
            work.ready();
            if let Some(m) = &mut self.mission {
                m.rotate_return(task.id, before, work.revision.clone());
            }
        }
    }

    pub(super) fn expire_link_work(&mut self) {
        for i in 0..self.links.len() {
            if self.links[i]
                .work
                .task
                .as_ref()
                .is_some_and(|t| !t.picked && t.issued.elapsed() >= PICKUP_TTL)
            {
                self.end_link_work(i, "expired");
            }
        }
    }
}
