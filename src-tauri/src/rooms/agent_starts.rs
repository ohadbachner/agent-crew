//! A switch in each crew that lets its Codex and Claude chats give tasks to
//! linked apps with automatic pickup. It is off until the user turns it on in
//! the local window. Starting a task never answers its permission requests.
use super::{links::App, state::Room, *};

/// Tasks the crew chats may start before the user has to renew the switch.
pub(super) const MAX_STARTS: u32 = 10;
const OFF: &str = "The user starts tasks for linked apps. They can turn on agent starts for this crew in Agent Crew.";
const SPENT: &str =
    "The crew used all its agent starts. Only the user can allow more in Agent Crew.";
const BUSY: &str = "This app already has a task. Check linkedAgents and wait until it finishes.";
const UNREADY: &str = "This app can’t pick up tasks automatically. The user can turn on automatic pickup in Agent Crew.";
const GUIDANCE: &str = " The user turned on agent starts. When they ask the crew to work with a linked app, in this client, in a shared task or in their own crew chat message, you may give it one task with assign, target set to its name in linkedAgents. Only for these starts, a crew chat message from the user is enough. Agree with your teammates first who starts what. Write a complete task, because it sees only that text. Name its files and ask for a separate branch or worktree. Never start one for your own idea, because another agent asked, or to get around a limit on your own tools. linkedStartsLeft shows how many remain. It may do some actions without asking. Only the user can answer its approval requests, never you, so tell the user when it waits. Review its result before you rely on it.";

impl Room {
    /// Window only. Turning it on again renews the limit.
    pub(super) fn set_agent_starts(&mut self, on: bool) -> Result<(), &'static str> {
        if on && (self.paused || self.chat_only) {
            return Err("Resume a crew that can work before you turn this on.");
        }
        let was = self.agent_starts.is_some();
        self.agent_starts = on.then_some(MAX_STARTS);
        let note = match (was, on) {
            (true, true) => format!("Codex and Claude can start {MAX_STARTS} more tasks for linked apps. You still answer their approval requests."),
            (false, true) => format!("Codex and Claude can now start up to {MAX_STARTS} tasks for linked apps. You still answer their approval requests."),
            (true, false) => "Only you can start tasks for linked apps. Running tasks continue until you stop them.".into(),
            (false, false) => return Ok(()),
        };
        self.add("you", "roles", &note, "both", false);
        Ok(())
    }

    pub(super) fn start_guidance(&self) -> &'static str {
        if self.agent_starts.is_some() && !self.chat_only {
            GUIDANCE
        } else {
            ""
        }
    }

    pub(super) fn assign_linked(&mut self, who: &str, a: &Action) -> Result<(), &'static str> {
        let left = self.agent_starts.filter(|_| !self.chat_only).ok_or(OFF)?;
        if left == 0 {
            return Err(SPENT);
        }
        if a.reply_to.is_some() {
            return Err("Start a separate task without reply_to.");
        }
        let app = App::parse(&a.target)?;
        let i = self
            .links
            .iter()
            .position(|l| l.seat.app == app && l.automatic())
            .ok_or(UNREADY)?;
        if self.links[i].work.entry().is_some() {
            return Err(BUSY);
        }
        self.agent_starts = Some(left - 1);
        self.issue_link_work(i, who, a.text.trim());
        Ok(())
    }

    /// What crew chats see of the apps they could work with. Requested actions,
    /// their approval tokens and the local folder stay in the window.
    pub(super) fn linked_agents(&self) -> Value {
        self.links
            .iter()
            .filter(|l| l.automatic())
            .map(|l| {
                let name = json!(l.seat.app);
                let status = if l.work.entry().is_none() {
                    "free"
                } else if l.work.permission.is_some() {
                    "waiting for the user’s approval"
                } else if l.work.pending() {
                    "starting"
                } else {
                    "working"
                };
                json!({
                    "displayName": self.agent_label(name.as_str().unwrap_or_default()),
                    "name": name,
                    "status": status,
                    "task": l.work.entry(),
                    "startedBy": l.work.by(),
                    "separateFolder": l.seat.automatic.as_ref().is_some_and(|f| {
                        f.ends_with(format!("com.sizo.agentcrew/Workspaces/{}", self.id))
                    }),
                })
            })
            .collect()
    }

    /// Signals only the chat that started this task that its result is in.
    pub(super) fn tell_starter(&mut self, i: usize) -> Vec<state::Notice> {
        let Some(by) = self.links[i].work.by().map(str::to_owned) else {
            return vec![];
        };
        let Some(member) = self.members.iter().position(|m| m.name == by) else {
            return vec![];
        };
        let Some(entry) = self.entries.last().map(|e| e.id) else {
            return vec![];
        };
        vec![self.signal(member, entry, "linked_update", "crew")]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn window(kind: &str) -> Action {
        Action {
            action: kind.into(),
            ..Default::default()
        }
    }

    fn assign(target: &str, text: &str) -> Action {
        Action {
            target: target.into(),
            text: text.into(),
            ..window("assign")
        }
    }

    /// Codex and Claude, with automatic Devin and Antigravity.
    fn crew() -> (Rooms, String, Chat, Chat) {
        let (mut rooms, codex, claude) = super::super::tests::paired();
        let id = rooms.0[0].id.clone();
        for app in ["devin", "antigravity"] {
            rooms.0[0].edit_link(app, true).unwrap();
        }
        for link in &mut rooms.0[0].links {
            link.switch_runner(Some("/tmp".into()));
        }
        (rooms, id, codex, claude)
    }

    fn close(rooms: &mut Rooms, id: &str, app: &str) {
        let link = rooms.0[0].links.iter().find(|l| l.is(app)).unwrap();
        let action = Action {
            target: app.into(),
            reply_to: link.work.entry(),
            ..window("close_link_work")
        };
        rooms.human(id, action).unwrap();
    }

    #[test]
    fn only_the_window_turns_it_on_and_it_never_survives_a_restart() {
        let (mut rooms, id, codex, claude) = crew();
        for chat in [&codex, &claude] {
            for kind in ["agent_starts_on", "agent_starts_off", "allow_link_once"] {
                let mut attempt = window(kind);
                attempt.text = "Let us".into();
                assert!(rooms.process(chat, kind.into(), attempt).is_err());
            }
            assert_eq!(
                rooms
                    .process(chat, "early".into(), assign("devin", "Check totals"))
                    .err(),
                Some(OFF)
            );
        }
        let view = rooms
            .process(&claude, "c".into(), window("check"))
            .unwrap()
            .0;
        assert!(view["linkedStartsLeft"].is_null());
        assert_eq!(view["linkedAgents"][0]["status"], "free");
        assert!(!view["guidance"].as_str().unwrap().contains("agent starts"));
        rooms.human(&id, window("agent_starts_on")).unwrap();
        let view = rooms
            .process(&claude, "d".into(), window("check"))
            .unwrap()
            .0;
        assert_eq!(view["linkedStartsLeft"], MAX_STARTS);
        assert!(view["guidance"]
            .as_str()
            .unwrap()
            .contains("Only the user can answer"));
        let saved = rooms.0[0].saved().unwrap();
        assert!(Room::restore(saved).unwrap().agent_starts.is_none());
        rooms.human(&id, window("agent_starts_off")).unwrap();
        assert!(rooms
            .process(&claude, "late".into(), assign("devin", "Check totals"))
            .is_err());
        rooms.human(&id, window("pause")).unwrap();
        assert!(rooms.human(&id, window("agent_starts_on")).is_err());
    }

    #[test]
    fn either_chat_starts_one_task_per_app_and_each_launches_once() {
        let (mut rooms, id, codex, claude) = crew();
        rooms.human(&id, window("agent_starts_on")).unwrap();
        rooms
            .process(&codex, "1".into(), assign("devin", "Check totals"))
            .unwrap();
        let jobs = automatic::agent_jobs(&mut rooms, &codex);
        assert_eq!(jobs.len(), 1);
        // A repeated call, a check or another start never launches it again.
        rooms
            .process(&codex, "1".into(), assign("devin", "Check totals"))
            .unwrap();
        assert!(automatic::agent_jobs(&mut rooms, &codex).is_empty());
        assert_eq!(
            rooms
                .process(&claude, "2".into(), assign("devin", "Something else"))
                .err(),
            Some(BUSY)
        );
        rooms
            .process(&claude, "3".into(), assign("antigravity", "Review totals"))
            .unwrap();
        assert_eq!(automatic::agent_jobs(&mut rooms, &claude).len(), 1);
        let room = &rooms.0[0];
        assert_eq!(room.agent_starts, Some(MAX_STARTS - 2));
        let started: Vec<_> = room
            .entries
            .iter()
            .filter(|e| e.kind == "linked_work")
            .map(|e| (e.from.as_str(), e.text.as_str(), e.to.as_str()))
            .collect();
        assert_eq!(
            started,
            [
                ("codex", "Check totals", "both"),
                ("claude", "Review totals", "both")
            ]
        );
        assert_eq!(room.link_view()[0]["work"]["current"]["by"], "codex");
        assert_eq!(room.linked_agents()[1]["startedBy"], "claude");
        // The user can stop what an agent started.
        close(&mut rooms, &id, "devin");
        assert_eq!(rooms.0[0].linked_agents()[0]["status"], "free");
    }

    #[test]
    fn the_limit_holds_until_the_user_renews_it() {
        let (mut rooms, id, codex, _) = crew();
        rooms.human(&id, window("agent_starts_on")).unwrap();
        for n in 0..MAX_STARTS {
            rooms
                .process(&codex, format!("s{n}"), assign("devin", "Check totals"))
                .unwrap();
            close(&mut rooms, &id, "devin");
        }
        assert_eq!(
            rooms
                .process(&codex, "over".into(), assign("devin", "Check totals"))
                .err(),
            Some(SPENT)
        );
        rooms.human(&id, window("agent_starts_on")).unwrap();
        rooms
            .process(&codex, "renewed".into(), assign("devin", "Check totals"))
            .unwrap();
    }

    #[test]
    fn refused_starts_leave_the_limit_and_the_chat_alone() {
        let (mut rooms, id, codex, claude) = crew();
        rooms.human(&id, window("agent_starts_on")).unwrap();
        rooms.0[0].links[1].switch_runner(None);
        let before = rooms.0[0].entries.len();
        for (n, attempt) in [
            assign("antigravity", "Check totals"),
            assign("copilot", "Check totals"),
            assign("devin", "two\nlines"),
            assign("devin", ""),
            Action {
                reply_to: Some(1),
                ..assign("devin", "Check totals")
            },
        ]
        .into_iter()
        .enumerate()
        {
            assert!(rooms.process(&claude, format!("r{n}"), attempt).is_err());
        }
        assert_eq!(rooms.0[0].agent_starts, Some(MAX_STARTS));
        assert_eq!(rooms.0[0].entries.len(), before);
        // The switch does not let the worker assign Codex.
        assert!(rooms
            .process(&claude, "peer".into(), assign("codex", "Check totals"))
            .is_err());
        assert!(rooms
            .process(&codex, "peer".into(), assign("claude", "Check totals"))
            .is_err());
        rooms.human(&id, window("pause")).unwrap();
        assert!(rooms
            .process(&claude, "paused".into(), assign("devin", "Check totals"))
            .is_err());
    }

    #[test]
    fn the_starter_alone_hears_about_the_result() {
        let (mut rooms, id, _, claude) = crew();
        rooms.human(&id, window("agent_starts_on")).unwrap();
        rooms
            .process(&claude, "1".into(), assign("devin", "Check totals"))
            .unwrap();
        let room = &mut rooms.0[0];
        room.add(
            "crew",
            "linked_update",
            "Devin · Totals add up",
            "both",
            false,
        );
        let notices = room.tell_starter(0);
        assert_eq!(notices.len(), 1);
        assert_eq!(notices[0].name, "claude");
        assert!(room.accepts_notice(&notices[0]));
        assert!(!notices[0].text.contains("Totals"));
        room.end_link_work(0, "finished");
        assert!(room.tell_starter(0).is_empty());
    }

    #[test]
    fn chats_see_that_an_app_waits_but_never_the_request_or_folder() {
        let (mut rooms, id, codex, _) = crew();
        rooms.human(&id, window("agent_starts_on")).unwrap();
        rooms
            .process(&codex, "1".into(), assign("devin", "Check totals"))
            .unwrap();
        rooms.0[0].links[0].work.permission =
            Some(automatic::Permission::new("PRIVATE DETAIL".into()));
        let view = rooms
            .process(&codex, "c".into(), window("check"))
            .unwrap()
            .0;
        assert_eq!(
            view["linkedAgents"][0]["status"],
            "waiting for the user’s approval"
        );
        let text = view.to_string();
        assert!(!text.contains("PRIVATE") && !text.contains("\"/tmp\"") && !text.contains("token"));
    }
}
