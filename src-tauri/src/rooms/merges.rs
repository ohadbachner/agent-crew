//! A chat can only propose a merge. The verified local window owns the
//! decision. No approval token, command, or durable permission goes to a chat.
use super::merge_github::{self as github, Details, Pull};
use super::state::{label, Room};
use super::*;
use std::time::Instant;

// Long enough to read the changes before deciding.
const TTL: Duration = Duration::from_secs(1800);
const STALE: &str = "That merge request is no longer available. Check the room.";

// Some clients cache the MCP action enum for the lifetime of the chat.
// Accept an explicit marker that cannot be a valid planned file, only after
// the original call was authenticated. All proposal checks still apply.
pub(super) fn compatible_request(mut action: Action, current: bool) -> Action {
    if !current && action.action == "update" && action.file.as_deref() == Some("merge://request") {
        action.file = None;
        action.action = "request_merge".into();
    }
    action
}

#[derive(Clone, PartialEq)]
enum Stage {
    Queued,
    Checking,
    Ready,
    Merging,
}

#[derive(Clone)]
pub(super) struct Proposal {
    id: String,
    by: String,
    chat: Chat,
    created: Instant,
    pull: Option<Pull>,
    details: Option<Details>,
    stage: Stage,
}

impl Proposal {
    fn subject(&self) -> String {
        match &self.pull {
            Some(p) => format!("{} #{}", p.repo, p.number),
            None => "merge approval test".into(),
        }
    }
    fn view(&self, window: bool) -> Value {
        let mut view = json!({"by":self.by,"test":self.pull.is_none(),"pull":self.pull,
            "status":match self.stage {Stage::Checking|Stage::Queued=>"checking", Stage::Ready=>"ready", Stage::Merging=>"merging"},
            "secondsLeft":TTL.saturating_sub(self.created.elapsed()).as_secs()});
        if window {
            view["id"] = json!(self.id);
            view["details"] = json!(self.details);
        }
        view
    }
}

impl Room {
    pub(super) fn merging(&self) -> bool {
        self.merges.iter().any(|m| m.stage == Stage::Merging)
    }

    fn merge_result(&mut self, p: &Proposal, text: &str) -> Vec<Notice> {
        let notify = !self.paused && self.members.iter().any(|m| m.connected && m.chat == p.chat);
        self.add("crew", "merge", text, &p.by, notify)
    }

    pub(super) fn merge_views(&self, window: bool) -> Vec<Value> {
        self.merges.iter().map(|m| m.view(window)).collect()
    }
    fn record(&mut self, text: &str) {
        self.add("crew", "merge", text, "both", false);
    }
    pub(super) fn expire_merges(&mut self) {
        let mut messages = vec![];
        self.merges.retain(|m| {
            if m.stage == Stage::Merging || m.created.elapsed() < TTL {
                return true;
            }
            messages.push(format!(
                "{}’s request expired for {}. No merge was sent.",
                label(&m.by),
                m.subject()
            ));
            false
        });
        for msg in messages {
            self.record(&msg)
        }
    }
    pub(super) fn cancel_merges(&mut self) {
        let count = self.merges.len();
        self.merges.retain(|m| m.stage == Stage::Merging);
        if self.merges.len() != count {
            self.record("Pending merge requests cancelled. Ask again when ready.");
        }
    }
    pub(super) fn request_merge(&mut self, who: &str, a: &Action) -> Result<(), &'static str> {
        if self.paused
            || self.members.len() < 2
            || self.members.iter().any(|m| !m.connected)
            || self.team.as_ref().is_some_and(|t| t.stopped)
        {
            return Err("Reconnect and resume the room before requesting a merge.");
        }
        if a != &(Action {
            action: "request_merge".into(),
            text: a.text.clone(),
            ..Action::default()
        }) {
            return Err("Use only action request_merge and text.");
        }
        let chat = self
            .members
            .iter()
            .find(|m| m.name == who)
            .ok_or(STALE)?
            .chat
            .clone();
        let pull = if a.text == "test" {
            None
        } else {
            Some(Pull::parse(&a.text)?)
        };
        if self
            .merges
            .iter()
            .any(|m| m.by == who || (pull.is_some() && m.pull == pull))
        {
            return Err(
                "A merge request is already pending for this chat or pull request. Check the room.",
            );
        }
        let stage = if pull.is_some() {
            Stage::Queued
        } else {
            Stage::Ready
        };
        self.merges.push(Proposal {
            id: format!("{:032x}", rand::random::<u128>()),
            by: who.into(),
            chat,
            created: Instant::now(),
            pull,
            details: None,
            stage,
        });
        Ok(())
    }

    // Changes can only be read for the commit shown on a card that is ready,
    // while the chat that asked still holds its seat.
    pub(super) fn reviewable(&self, id: &str, sha: &str) -> Result<(Pull, Details), &'static str> {
        let item = self.merges.iter().find(|m| m.id == id).ok_or(STALE)?;
        let seated = |m: &state::Member| m.connected && m.name == item.by && m.chat == item.chat;
        if self.paused || item.stage != Stage::Ready || !self.members.iter().any(seated) {
            return Err(STALE);
        }
        match (&item.pull, &item.details) {
            (Some(pull), Some(d)) if d.sha == sha => Ok((pull.clone(), d.clone())),
            _ => Err(STALE),
        }
    }

    #[cfg(test)]
    pub(super) fn ready_card(&mut self, pull: Pull, details: Details) -> String {
        let member = &self.members[0];
        self.merges.push(Proposal {
            id: "card".into(),
            by: member.name.clone(),
            chat: member.chat.clone(),
            created: Instant::now(),
            pull: Some(pull),
            details: Some(details),
            stage: Stage::Ready,
        });
        "card".into()
    }

    // This method is called exclusively by the window command. Claim a ready
    // request under the room lock before any external call, even if the main
    // dashboard and panel submit simultaneously.
    pub(super) fn decide_merge(
        &mut self,
        id: &str,
        sha: &str,
        approve: bool,
    ) -> Result<(Option<Proposal>, Vec<Notice>), &'static str> {
        self.expire_merges();
        let i = self.merges.iter().position(|m| m.id == id).ok_or(STALE)?;
        let item = &self.merges[i];
        if self.paused
            || item.stage == Stage::Merging
            || !self
                .members
                .iter()
                .any(|m| m.connected && m.name == item.by && m.chat == item.chat)
        {
            return Err(STALE);
        }
        let who = label(&item.by);
        let subject = item.subject();
        if !approve {
            let request = self.merges.remove(i);
            let notices = self.merge_result(
                &request,
                &format!("You rejected {who}’s request for {subject}. No merge was sent."),
            );
            return Ok((None, notices));
        }
        if item.stage != Stage::Ready {
            return Err(STALE);
        }
        if item.pull.is_none() {
            if !sha.is_empty() {
                return Err(STALE);
            }
            let request = self.merges.remove(i);
            let notices = self.merge_result(
                &request,
                &format!("You approved {who}’s merge test. GitHub was not contacted."),
            );
            return Ok((None, notices));
        }
        let details = item
            .details
            .as_ref()
            .filter(|d| d.sha == sha && d.allowed())
            .ok_or(STALE)?;
        let scope = if details.user_exception.is_some() {
            " using the account’s branch exception"
        } else {
            ""
        };
        if sha.len() != 40 || !sha.is_ascii() {
            return Err(STALE);
        }
        self.merges[i].stage = Stage::Merging;
        let job = self.merges[i].clone();
        self.record(&format!(
            "You approved {who}’s request for {subject} at {}{scope}. Checking the pull request again.",
            &sha[..8]
        ));
        Ok((Some(job), vec![]))
    }

    pub(super) fn inspected(
        &mut self,
        id: &str,
        result: Result<Details, &'static str>,
    ) -> Vec<Notice> {
        let Some(i) = self
            .merges
            .iter()
            .position(|m| m.id == id && m.stage == Stage::Checking)
        else {
            return vec![];
        };
        match result {
            Ok(d) => {
                self.merges[i].details = Some(d);
                self.merges[i].stage = Stage::Ready;
                vec![]
            }
            Err(e) => {
                let m = self.merges.remove(i);
                self.merge_result(
                    &m,
                    &format!(
                        "{}’s merge request for {} could not open. {e}",
                        label(&m.by),
                        m.subject()
                    ),
                )
            }
        }
    }
    fn completed(&mut self, id: &str, result: Result<String, &'static str>) -> Vec<Notice> {
        let Some(i) = self
            .merges
            .iter()
            .position(|m| m.id == id && m.stage == Stage::Merging)
        else {
            return vec![];
        };
        let m = self.merges.remove(i);
        let subject = m.subject();
        match result {
            Ok(commit) => self.merge_result(
                &m,
                &format!(
                    "Merged {subject} into {} at {}.",
                    m.details.as_ref().unwrap().base,
                    &commit[..8]
                ),
            ),
            Err(e) => self.merge_result(&m, &format!("{subject} · {e}")),
        }
    }
}

impl Hub {
    pub(super) fn start_merge_lookup(&self, chat: &Chat) {
        let Ok(mut rooms) = self.0.lock() else { return };
        for room in &mut rooms.0 {
            if let Some(item) = room
                .merges
                .iter_mut()
                .find(|m| m.chat == *chat && m.stage == Stage::Queued)
            {
                item.stage = Stage::Checking;
                self.merge_job(room.id.clone(), item.clone());
                break;
            }
        }
    }

    // Neither the room mutex nor the socket serving MCP is held during I/O.
    fn merge_job(&self, room_id: String, item: Proposal) {
        let hub = self.clone();
        std::thread::spawn(move || {
            let Some(pull) = &item.pull else { return };
            let cwd = &item.chat.session.cwd;
            let update: Box<dyn FnOnce(&mut Room) -> Vec<Notice>> =
                if let (Stage::Merging, Some(details)) = (&item.stage, &item.details) {
                    let result = github::merge(cwd, pull, details);
                    Box::new(move |r| r.completed(&item.id, result))
                } else {
                    let result = github::inspect(cwd, pull);
                    Box::new(move |r| r.inspected(&item.id, result))
                };
            let notices = {
                let Ok(mut rooms) = hub.0.lock() else { return };
                rooms.expire();
                let Some(room) = rooms.0.iter_mut().find(|r| r.id == room_id) else {
                    return;
                };
                let notices = update(room);
                rooms.save();
                notices
            };
            hub.dispatch(notices);
        });
    }
}

#[tauri::command]
pub fn mission_decide_merge(
    window: WebviewWindow,
    hub: State<'_, Hub>,
    id: String,
    audience: Vec<(String, String)>,
    request: String,
    sha: String,
    approve: bool,
) -> Result<(), &'static str> {
    if !approvals::trusted_window(&window) || window.try_state::<Ready>().is_none() {
        return Err(OFFLINE);
    }
    let (job, notices) = {
        let mut rooms = hub.0.lock().map_err(|_| OFFLINE)?;
        rooms.expire();
        verify_audience(&rooms, &id, &audience)?;
        let room = rooms.0.iter_mut().find(|r| r.id == id).ok_or(STALE)?;
        let result = room.decide_merge(&request, &sha, approve);
        rooms.save();
        result?
    };
    hub.dispatch(notices);
    if let Some(job) = job {
        hub.merge_job(id, job);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::tests::paired;
    use super::*;

    #[test]
    fn older_chats_can_explicitly_request_but_never_decide() {
        let (mut rooms, _, claude) = paired();
        let mut legacy = Action {
            action: "update".into(),
            text: "test".into(),
            ..Default::default()
        };
        assert_eq!(compatible_request(legacy.clone(), false), legacy);
        legacy.file = Some("merge://request".into());
        assert_eq!(compatible_request(legacy.clone(), true), legacy);
        let mut invalid = legacy.clone();
        invalid.text = "approved".into();
        assert!(rooms
            .process(&claude, "bad".into(), compatible_request(invalid, false))
            .is_err());
        let (view, _) = rooms
            .process(&claude, "ask".into(), compatible_request(legacy, false))
            .unwrap();
        assert_eq!(view["mergeRequests"][0]["by"], "claude");
        assert!(view["mergeRequests"][0].get("id").is_none());
    }

    fn checking() -> (Room, String, Details) {
        let (mut rooms, _, _) = paired();
        let mut room = rooms.0.remove(0);
        room.request_merge(
            "codex",
            &Action {
                action: "request_merge".into(),
                text: "https://github.com/team/project/pull/8".into(),
                ..Default::default()
            },
        )
        .unwrap();
        let id = room.merges[0].id.clone();
        room.merges[0].stage = Stage::Checking;
        let details = Details {
            github_state: "clean".into(),
            user_exception: None,
            title: "Fix checkout".into(),
            branch: "team:fix".into(),
            base: "main".into(),
            sha: "a".repeat(40),
            account: "developer".into(),
            repo_id: 123,
            pr_id: 456,
        };
        (room, id, details)
    }

    #[test]
    fn only_one_window_can_authorize_the_displayed_commit() {
        let (mut room, id, details) = checking();
        let sha = details.sha.clone();
        assert!(room.decide_merge(&id, &sha, true).is_err());
        room.inspected(&id, Ok(details));
        assert!(room.decide_merge(&id, &"b".repeat(40), true).is_err());
        assert!(room.decide_merge(&id, &sha, true).unwrap().0.is_some());
        assert!(room.decide_merge(&id, &sha, true).is_err());
        assert!(room.decide_merge(&id, "", false).is_err());
        room.merges[0].created = Instant::now() - TTL;
        room.expire_merges();
        let notices = room.completed(&id, Ok("c".repeat(40)));
        assert_eq!(notices.len(), 1);
        assert_eq!(notices[0].name, "codex");
        assert!(!notices[0].text.contains("cccccccc"));
        assert!(room.merges.is_empty());
        assert!(room
            .entries
            .last()
            .unwrap()
            .text
            .contains("into main at cccccccc"));
    }

    #[test]
    fn changes_open_only_for_the_displayed_commit() {
        let (mut room, id, mut details) = checking();
        let sha = details.sha.clone();
        assert!(room.reviewable(&id, &sha).is_err());
        // A blocked request can still be read, just not merged.
        details.github_state = "blocked".into();
        room.inspected(&id, Ok(details));
        assert_eq!(room.reviewable(&id, &sha).unwrap().0.number, 8);
        assert!(room.reviewable(&id, &"b".repeat(40)).is_err());
        assert!(room.reviewable("other", &sha).is_err());
        room.paused = true;
        assert!(room.reviewable(&id, &sha).is_err());
    }

    #[test]
    fn restart_waits_for_the_github_response_and_blocked_cards_cannot_submit() {
        let (mut room, id, mut d) = checking();
        let sha = d.sha.clone();
        d.github_state = "blocked".into();
        room.inspected(&id, Ok(d));
        assert!(room.decide_merge(&id, &sha, true).is_err());
        room.merges[0].details.as_mut().unwrap().user_exception = Some(14);
        room.decide_merge(&id, &sha, true).unwrap();
        let mut rooms = Rooms::default();
        rooms.0.push(room);
        assert!(rooms.restart_block().unwrap().contains("merge result"));
        rooms.0[0].completed(&id, Err(github::CHANGED));
        assert_eq!(rooms.restart_block(), None);
    }

    #[test]
    fn expired_or_rejected_requests_cannot_return_after_lookup() {
        for expired in [true, false] {
            let (mut room, id, details) = checking();
            if expired {
                room.merges[0].created = Instant::now() - TTL;
                assert!(room.decide_merge(&id, &details.sha, true).is_err());
                assert!(room.entries.last().unwrap().text.contains("expired"));
            } else {
                assert!(room.decide_merge(&id, "", false).unwrap().0.is_none());
            }
            room.inspected(&id, Ok(details));
            assert!(room.merges.is_empty());
        }
    }
}
