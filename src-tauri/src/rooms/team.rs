//! A task the user starts lets the chats that picked it up work together
//! without asking the user before each exchange. It never grants a tool or
//! command permission. A message limit and the user's Stop end it.
use super::state::{Outcome, Room};
use super::*;

pub(super) const MAX_EXCHANGES: u32 = 60;
pub(super) const WORK_TOGETHER: &str = " The user started the task in your team part. While team.state is active and your part is not done, work with your teammates without waiting for the user. Split the work, then use say, ask, review and reply about that task. The manager may assign parts of it. List planned files with update before editing and leave files a teammate has listed. Between steps use check, so you answer the user and teammates promptly. Report progress, tests and next with update. Record each pipeline step you did yourself with update, step, status and version, and never report a step you did not check. A new version needs new tests and a review by another chat. Merge and install only when the user asks. Skip thanks and acknowledgements. When your part is ready, use finish with a short result. This never grants tool or command permissions, and approvals still belong to the user.";
pub(super) const WAIT_FOR_USER: &str = " Use say for a new shared chat message when explicitly requested. Never start a new exchange just because a notice arrived. Wait for the user to assign work unless managerCanAssign is enabled. When the user gives you work in this client, name it once with update and title so the crew can follow it. If pipeline.state is active for the same work, join with update and reply_to set to pipeline.task instead. Then report each step you did yourself with step, status and version, and use finish when your part is ready. Naming work never starts or approves it.";
const STOPPED: &str = "The user stopped this task. Wait for them to continue it in Agent Crew.";
const LIMIT: &str = "This task reached its message limit. Post your progress with update. The user can continue it in Agent Crew.";
const NOTHING: &str = "There is no stopped or limited task to continue. Start new work instead.";

#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub(super) struct Part {
    pub name: String,
    pub entry: u64,
    pub done: bool,
}

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(deny_unknown_fields)]
pub(super) struct Team {
    pub parts: Vec<Part>,
    pub used: u32,
    pub stopped: bool,
}

impl Team {
    pub(super) fn state(&self) -> &'static str {
        if self.parts.iter().all(|p| p.done) {
            "finished"
        } else if self.stopped {
            "stopped"
        } else if self.used >= MAX_EXCHANGES {
            "limit"
        } else {
            "active"
        }
    }

    pub(super) fn view(&self) -> Value {
        json!({"state":self.state(), "messagesLeft":MAX_EXCHANGES.saturating_sub(self.used), "parts":self.parts})
    }
}

impl Room {
    pub(super) fn part(&self, who: &str) -> Option<&Part> {
        self.team.as_ref()?.parts.iter().find(|p| p.name == who)
    }

    /// True while this chat still works on a task the user started.
    pub(super) fn working(&self, who: &str) -> bool {
        self.team.as_ref().is_some_and(|t| t.state() == "active")
            && self.part(who).is_some_and(|p| !p.done)
    }

    /// The manager can only split a task that both chats collected.
    pub(super) fn same_task(&self, who: &str, other: &str) -> bool {
        self.working(who) && self.part(who).map(|p| p.entry) == self.part(other).map(|p| p.entry)
    }

    // Only a collected Start work request can reach this.
    pub(super) fn join_team(&mut self, who: &str, entry: u64, reset_budget: bool) {
        let team = self.team.get_or_insert_default();
        if matches!(team.state(), "finished" | "stopped") {
            *team = Team::default();
        }
        if reset_budget && team.parts.iter().all(|p| p.entry < entry) {
            team.used = 0;
        }
        team.parts.retain(|p| p.name != who);
        team.parts.push(Part {
            name: who.into(),
            entry,
            done: false,
        });
        self.track(who, entry);
    }

    pub(super) fn leave_team(&mut self, who: &str) {
        if let Some(team) = &mut self.team {
            team.parts.retain(|p| p.name != who);
            if team.parts.is_empty() {
                self.team = None;
            }
        }
    }

    pub(super) fn can_exchange(&self) -> Result<(), &'static str> {
        match self.team.as_ref().map(Team::state) {
            Some("stopped") => Err(STOPPED),
            Some("limit") => Err(LIMIT),
            _ => Ok(()),
        }
    }

    pub(super) fn count_exchange(&mut self) {
        if let Some(team) = &mut self.team {
            team.used += 1;
        }
    }

    pub(super) fn finish(&mut self, who: &str, text: &str) -> Result<(), &'static str> {
        let named = !self.working(who);
        // Stopped work stays stopped until the user continues it.
        let stopped = self.part(who).is_some_and(|p| !p.done);
        if named && (stopped || !self.pipeline.as_ref().is_some_and(|p| p.on_it(who))) {
            return Err("You have no open part in this crew's work. Use update.");
        }
        if self.open_requests().any(|e| e.to == who || e.from == who) {
            return Err("Answer or close your open requests before you finish.");
        }
        let part = self
            .team
            .as_mut()
            .filter(|_| !named)
            .and_then(|t| t.parts.iter_mut().find(|p| p.name == who));
        let task = match (part, &self.pipeline) {
            (Some(part), _) => {
                part.done = true;
                part.entry
            }
            (None, Some(pipeline)) => pipeline.task,
            _ => return Err(NOTHING),
        };
        if let Some(pipeline) = self.pipeline.as_mut().filter(|p| p.task == task) {
            pipeline.done(who, text);
        }
        if let Some(member) = self.members.iter_mut().find(|m| m.name == who) {
            member.progress = text.into();
            member.next.clear();
            member.files.clear();
            member.excluded.clear();
        }
        self.add(who, "update", text, "both", false);
        self.entries.last_mut().unwrap().reply_to = Some(task);
        Ok(())
    }

    /// Window only. Both leave any turn that is already running to its client.
    pub(super) fn stop_work(&mut self) -> Outcome {
        let team = self
            .team
            .as_mut()
            .filter(|t| matches!(t.state(), "active" | "limit"))
            .ok_or("No task is running.")?;
        team.stopped = true;
        self.starts.clear();
        self.cancel_merges();
        Ok((
            Value::Null,
            self.tell_team("stop", "Stop working on this task."),
        ))
    }

    pub(super) fn continue_work(&mut self) -> Outcome {
        let team = self
            .team
            .as_mut()
            .filter(|t| matches!(t.state(), "stopped" | "limit"))
            .ok_or(NOTHING)?;
        team.stopped = false;
        team.used = 0;
        Ok((
            Value::Null,
            self.tell_team("continue", "Continue the task you picked up."),
        ))
    }

    fn tell_team(&mut self, kind: &str, text: &str) -> Vec<Notice> {
        let open: Vec<_> = self
            .team
            .iter()
            .flat_map(|t| &t.parts)
            .filter(|p| !p.done)
            .map(|p| p.name.clone())
            .collect();
        let mut notices = self.add("you", kind, text, "both", true);
        notices.retain(|n| open.contains(&n.name));
        notices
    }
}
