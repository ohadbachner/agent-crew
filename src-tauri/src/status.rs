//! Status comes from turn events. File writes and elapsed time cannot create a request.
use crate::model::Agent;
use std::collections::BTreeMap;

const ACTIVE_MS: i64 = 90_000;

#[derive(Clone, Copy, Debug)]
pub enum Request {
    Input,
    Permission,
}

#[derive(Clone, Debug, Default)]
enum Phase {
    #[default]
    Unknown,
    Working,
    Completed,
    Cancelled,
    Failed(String),
}

/// Lives in the incremental parser cache. A turn may have several parallel calls.
#[derive(Clone, Debug, Default)]
pub struct Activity {
    phase: Phase,
    at: i64,
    turn: Option<String>,
    pending: BTreeMap<String, (i64, Request)>,
}

impl Activity {
    // Use append order for events with equal or absent timestamps.
    fn accept(&mut self, ts: i64) -> bool {
        if ts != 0 && ts < self.at {
            return false;
        }
        self.at = self.at.max(ts);
        true
    }

    pub fn matches_turn(&self, turn: Option<&str>) -> bool {
        self.turn.as_deref().zip(turn).is_none_or(|(a, b)| a == b)
    }

    pub fn start(&mut self, ts: i64, turn: Option<&str>) {
        if self.accept(ts) {
            self.turn = turn.map(String::from);
            self.pending.clear();
            self.phase = Phase::Working;
        }
    }

    // A user message inside a turn often omits the ID from the start event.
    pub fn user_message(&mut self, ts: i64) {
        if self.accept(ts) {
            self.pending.clear();
            self.phase = Phase::Working;
        }
    }

    pub fn progress(&mut self, ts: i64) {
        if self.accept(ts) {
            self.phase = Phase::Working;
        }
    }

    pub fn request(&mut self, ts: i64, id: &str, kind: Request) {
        if self.accept(ts) {
            self.pending.insert(id.to_owned(), (ts, kind));
            self.phase = Phase::Working;
        }
    }

    pub fn resolve(&mut self, ts: i64, id: &str) {
        // Delayed tool results must not reopen a completed turn or clear a failure.
        if matches!(self.phase, Phase::Unknown | Phase::Working) {
            // Another call may have progressed after this answer was recorded.
            // Compare to the specific request before advancing the activity clock.
            if self
                .pending
                .get(id)
                .is_some_and(|(start, _)| ts == 0 || ts >= *start)
            {
                self.pending.remove(id);
            }
            self.progress(ts);
        }
    }

    fn end(&mut self, ts: i64, phase: Phase) {
        if self.accept(ts) {
            self.pending.clear();
            self.phase = phase;
        }
    }

    pub fn complete(&mut self, ts: i64) {
        self.end(ts, Phase::Completed);
    }

    pub fn turn_duration(&mut self, ts: i64) {
        // Claude also records duration after failed and interrupted turns.
        if matches!(self.phase, Phase::Unknown | Phase::Working) {
            self.complete(ts);
        }
    }

    pub fn cancel(&mut self, ts: i64) {
        self.end(ts, Phase::Cancelled);
    }

    pub fn fail(&mut self, ts: i64, error: String) {
        self.end(ts, Phase::Failed(error));
    }

    pub fn report(&self, agent: &mut Agent, now: i64, mtime: i64, finished: bool) {
        let last = if self.at == 0 { mtime } else { self.at };
        agent.error = None;
        let (status, reason) = match &self.phase {
            Phase::Failed(error) => {
                agent.error = Some(error.clone());
                ("failed", "Agent reported an error")
            }
            Phase::Cancelled => ("done", "Turn cancelled"),
            _ if finished => ("done", "Subagent finished"),
            Phase::Completed => ("done", "Turn completed"),
            Phase::Unknown => ("idle", "No activity reported"),
            Phase::Working => match self.pending.values().next().map(|(_, kind)| kind) {
                Some(Request::Input) => ("waiting", "Waiting for your answer"),
                Some(Request::Permission) => ("waiting", "Waiting for permission"),
                None if now - last < ACTIVE_MS => ("active", "Recent activity"),
                None => ("idle", "No recent activity"),
            },
        };
        agent.status = status.into();
        agent.status_reason = reason;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn status(activity: &Activity, now: i64) -> String {
        let mut agent = Agent::default();
        activity.report(&mut agent, now, now, false);
        agent.status
    }

    #[test]
    fn age_only_changes_recent_work_and_never_invents_or_expires_input() {
        let mut activity = Activity::default();
        assert_eq!(status(&activity, 100), "idle");
        activity.start(100, None);
        assert_eq!(status(&activity, 100 + ACTIVE_MS - 1), "active");
        assert_eq!(status(&activity, 100 + ACTIVE_MS), "idle");
        activity.request(200, "q", Request::Input);
        assert_eq!(status(&activity, 86_400_000), "waiting");
        activity.resolve(300, "q");
        assert_eq!(status(&activity, 300), "active");
    }

    #[test]
    fn a_late_answer_only_resolves_its_own_request() {
        let mut activity = Activity::default();
        activity.request(10, "first", Request::Input);
        activity.request(30, "second", Request::Permission);
        activity.resolve(20, "first");
        activity.resolve(25, "second");
        assert_eq!(status(&activity, 40), "waiting");
        activity.resolve(40, "second");
        assert_eq!(status(&activity, 40), "active");
    }

    #[test]
    fn stale_and_late_events_cannot_reopen_a_finished_turn() {
        let mut activity = Activity::default();
        activity.start(30, Some("new"));
        activity.fail(20, "old error".into());
        assert_eq!(status(&activity, 40), "active");
        activity.complete(50);
        activity.request(40, "q", Request::Input);
        activity.resolve(60, "q");
        assert_eq!(status(&activity, 60), "done");
    }
}
