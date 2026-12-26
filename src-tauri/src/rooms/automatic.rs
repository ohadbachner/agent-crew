//! Only a local Start action can dispatch an ACP turn. The link's MCP process
//! can still share chat, but never sees the turn's permission requests.
use super::{
    links::App,
    state::{clean, Room},
    *,
};
use std::{
    fs,
    os::unix::fs::{DirBuilderExt, MetadataExt},
    path::Path,
    time::Instant,
};
mod acp;

const STALE: &str = "This task or approval is no longer active.";
const FOLDER: &str =
    "Choose an existing, trusted project folder or leave it empty for a separate crew folder.";
const UNAVAILABLE: &str = "Check Linked apps in Settings. Install the local CLI and sign in once.";
type ResultOf<T> = Result<T, &'static str>;

fn binary(app: App) -> Option<PathBuf> {
    let home = dirs::home_dir()?;
    let paths = match app.provider() {
        App::Devin => vec![
          PathBuf::from("/Applications/Devin.app/Contents/Resources/app/extensions/windsurf/devin/bin/devin"),
          home.join(".local/bin/devin"),
          "/opt/homebrew/bin/devin".into(),
          "/usr/local/bin/devin".into(),
        ],
        App::Antigravity => vec![
           home.join(".local/bin/agy"),
          "/opt/homebrew/bin/agy".into(),
          "/usr/local/bin/agy".into(),
        ],
        _=>return None,
    };
    let uid = unsafe { libc::geteuid() };
    paths
        .into_iter()
        .filter_map(|p| p.canonicalize().ok())
        .find(|p| {
            p.is_file()
                && p.ancestors().all(|parent| {
                    parent.metadata().is_ok_and(|m| {
                        (m.uid() == 0 || m.uid() == uid)
                            && m.mode() & 0o002 == 0
                            && (!m.is_file() || m.mode() & 0o111 != 0)
                    })
                })
        })
}

pub(super) fn available() -> Vec<App> {
    [App::Devin, App::Antigravity]
        .into_iter()
        .filter(|a| binary(*a).is_some())
        .collect()
}

fn workspace(room: &str, requested: &str) -> ResultOf<PathBuf> {
    let path = if requested.is_empty() {
        if room.len() != 16 || !room.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(FOLDER);
        }
        let mut path = dirs::data_dir().ok_or(FOLDER)?.join("com.sizo.agentcrew");
        for part in ["Workspaces", room] {
            path.push(part);
            if !path.exists() {
                fs::DirBuilder::new()
                    .mode(0o700)
                    .create(&path)
                    .map_err(|_| FOLDER)?;
            }
            let m = path.symlink_metadata().map_err(|_| FOLDER)?;
            if !m.is_dir() || m.uid() != unsafe { libc::geteuid() } || m.mode() & 0o077 != 0 {
                return Err(FOLDER);
            }
        }
        path
    } else {
        if !clean(requested, 1024) || !Path::new(requested).is_absolute() {
            return Err(FOLDER);
        }
        PathBuf::from(requested)
    };
    let real = path.canonicalize().map_err(|_| FOLDER)?;
    if !real.is_dir()
        || real.parent().is_none()
        || Some(&real) == dirs::home_dir().as_ref()
        || !real.to_str().is_some_and(|s| clean(s, 1024))
    {
        return Err(FOLDER);
    }
    Ok(real)
}

// No choice, raw command or challenge enters the shared history or saved room.
#[derive(Clone)]
pub(super) struct Permission {
    token: String,
    detail: String,
    created: Instant,
    answer: Option<bool>,
}
impl Permission {
    fn new(detail: String) -> Self {
        Self {
            token: format!("{:032x}", rand::random::<u128>()),
            detail,
            created: Instant::now(),
            answer: None,
        }
    }
    fn expired(&self) -> bool {
        self.created.elapsed() >= Duration::from_secs(1800)
    }
    pub(super) fn visible(&self) -> Option<Value> {
        (self.answer.is_none() && !self.expired())
            .then(|| json!({"token":self.token,"detail":self.detail,"secondsLeft":Duration::from_secs(1800).saturating_sub(self.created.elapsed()).as_secs().max(1)}))
    }
}

impl Room {
    pub(super) fn automatic_mode(&mut self, a: &Action) -> ResultOf<()> {
        let app = App::parse(&a.target)?;
        let enable = a.action == "automatic_on";
        if self.paused || !matches!(app.provider(), App::Antigravity | App::Devin) {
            return Err(STALE);
        }
        if self
            .links
            .iter()
            .any(|l| l.seat.app == app && (l.work.entry().is_some() || l.automatic() == enable))
        {
            return Err("Finish or stop this app’s current task and check its pickup setting.");
        }
        let folder = if enable {
            binary(app).ok_or(UNAVAILABLE)?;
            Some(workspace(&self.id, a.file.as_deref().unwrap_or("").trim())?)
        } else {
            None
        };
        if enable && !self.links.iter().any(|l| l.seat.app == app) {
            self.edit_link(&a.target, true)?;
        }
        let link = self
            .links
            .iter_mut()
            .find(|l| l.seat.app == app)
            .ok_or(STALE)?;
        link.switch_runner(folder);
        Ok(())
    }
    pub(super) fn decide_automatic(&mut self, a: &Action) -> ResultOf<()> {
        if self.paused || a.reply_to.is_none() {
            return Err(STALE);
        }
        let p = self
            .links
            .iter_mut()
            .find(|l| l.is(&a.target) && l.automatic() && l.work.entry() == a.reply_to)
            .and_then(|l| l.work.permission.as_mut())
            .filter(|p| p.token == a.code && p.answer.is_none() && !p.expired())
            .ok_or(STALE)?;
        p.answer = Some(a.action == "allow_link_once");
        Ok(())
    }
}

#[derive(Clone)]
pub(super) struct Job {
    room: String,
    app: App,
    id: u64,
    folder: PathBuf,
    display: String,
    coordinator: bool,
}

// Collect only the selected tasks from this successful window action, while
// still holding the mutation lock. Loading a room never schedules anything.
pub(super) fn jobs(rooms: &Rooms, id: &str, targets: &[(String, String)]) -> Vec<Job> {
    let Some(room) = rooms.0.iter().find(|r| r.id == id && !r.paused) else {
        return vec![];
    };
    room.links
        .iter()
        .filter(|l| l.work.pending() && targets.iter().any(|(a, _)| l.is(a)))
        .filter_map(|l| {
            Some(Job {
                room: id.into(),
                app: l.seat.app,
                coordinator: room.coordinates(json!(l.seat.app).as_str().unwrap()),
                display: room.agent_label(json!(l.seat.app).as_str().unwrap()),
                id: l.work.entry()?,
                folder: l.seat.automatic.clone()?,
            })
        })
        .collect()
}

impl Job {
    fn find<'r>(&self, rooms: &'r mut Rooms) -> ResultOf<(&'r mut Room, usize)> {
        let r = rooms
            .0
            .iter_mut()
            .find(|r| r.id == self.room && !r.paused)
            .ok_or(STALE)?;
        let i = r
            .links
            .iter()
            .position(|l| {
                l.seat.app == self.app
                    && l.work.entry() == Some(self.id)
                    && l.seat.automatic.as_ref() == Some(&self.folder)
            })
            .ok_or(STALE)?;
        Ok((r, i))
    }
    fn live(&self, hub: &Hub) -> ResultOf<()> {
        let mut rooms = hub.0.lock().map_err(|_| STALE)?;
        self.find(&mut rooms).map(|_| ())
    }
    fn report(&self, r: &mut Room, text: &str) {
        r.add(
            "crew",
            "linked_update",
            &format!("{} · {}", self.app.name(), text),
            "both",
            false,
        );
        let e = r.entries.last_mut().unwrap();
        e.app = Some(self.app);
        e.reply_to = Some(self.id);
        r.touched = state::hour();
    }
    fn claim(&self, hub: &Hub) -> ResultOf<String> {
        let mut rooms = hub.0.lock().map_err(|_| STALE)?;
        let (r, i) = self.find(&mut rooms)?;
        let claim = r.pickup_link_work(i, self.id)?;
        r.links[i].mark_seen();
        self.report(r, "Picked up automatically. Starting a local session.");
        rooms.save();
        Ok(claim["userTask"]["text"].as_str().ok_or(STALE)?.to_owned())
    }
    fn ask(&self, hub: &Hub, detail: String) -> ResultOf<()> {
        let mut rooms = hub.0.lock().map_err(|_| STALE)?;
        let (r, i) = self.find(&mut rooms)?;
        let slot = &mut r.links[i].work;
        if slot.pending() || slot.permission.is_some() {
            return Err(STALE);
        }
        slot.permission = Some(Permission::new(detail));
        self.report(r, "Waiting for your approval in the crew.");
        rooms.save();
        Ok(())
    }
    fn decision(&self, hub: &Hub) -> ResultOf<Option<bool>> {
        let mut rooms = hub.0.lock().map_err(|_| STALE)?;
        let (r, i) = self.find(&mut rooms)?;
        let slot = &mut r.links[i].work;
        let p = slot.permission.as_ref().ok_or(STALE)?;
        if p.expired() {
            return Err("The approval expired. No permission was granted.");
        }
        let result = p.answer;
        if let Some(allowed) = result {
            slot.permission = None;
            self.report(
                r,
                if allowed {
                    "You allowed this action once."
                } else {
                    "You denied this action."
                },
            );
            rooms.save();
        }
        Ok(result)
    }
    fn settle(&self, hub: &Hub, outcome: ResultOf<String>) {
        let Ok(mut rooms) = hub.0.lock() else { return };
        let Ok((r, i)) = self.find(&mut rooms) else {
            return;
        };
        r.links[i].mark_seen();
        let (status, text) = match outcome {
            Ok(text) => ("finished", text),
            Err(msg) => ("failed", msg.to_string()),
        };
        self.report(r, &text);
        r.end_link_work(i, status);
        rooms.save();
    }
    pub(super) fn launch(self, hub: Hub) {
        let task = self.clone();
        let owner = hub.clone();
        if std::thread::Builder::new()
            .name("crew-acp".into())
            .spawn(move || {
                let result = task
                    .claim(&owner)
                    .and_then(|text| acp::run(&task, &owner, &text));
                task.settle(&owner, result);
            })
            .is_err()
        {
            self.settle(&hub, Err("Couldn’t launch a task. Try again."));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    pub(super) fn running_jobs(folder: PathBuf) -> (Hub, Vec<Job>) {
        let hub = Hub::default();
        let mut rooms = hub.0.lock().unwrap();
        let id = rooms
            .create_roster(
                "Test automatic pickup".into(),
                "you".into(),
                None,
                &[],
                vec!["devin".into(), "antigravity".into()],
            )
            .unwrap();
        for link in &mut rooms.0[0].links {
            link.switch_runner(Some(folder.clone()));
        }
        let targets: Vec<_> = rooms.0[0]
            .link_view()
            .as_array()
            .unwrap()
            .iter()
            .map(|l| {
                (
                    l["app"].as_str().unwrap().to_owned(),
                    l["work"]["revision"].as_str().unwrap().to_owned(),
                )
            })
            .collect();
        let start=Action{action:"start_link_work".into(),text:"No tools, files or commands. Devin answer only the number for 45 + 28. Antigravity answer only the number for 9 x 7.".into(),linked_targets:targets.clone(),..Default::default()};
        rooms.human(&id, start).unwrap();
        let selected = jobs(&rooms, &id, &targets);
        assert_eq!(selected.len(), 2);
        drop(rooms);
        (hub, selected)
    }

    #[test]
    fn choices_are_bound_to_one_task_and_one_request_and_never_persist() {
        let (hub, queue) = running_jobs("/tmp".into());
        let j = &queue[0];
        j.claim(&hub).unwrap();
        assert!(j.claim(&hub).is_err());
        j.ask(&hub, "PRIVATE DETAIL".into()).unwrap();
        assert!(j.ask(&hub, "another".into()).is_err());
        assert_eq!(j.decision(&hub).unwrap(), None);
        let mut action = Action {
            action: "allow_link_once".into(),
            target: "devin".into(),
            reply_to: Some(j.id),
            ..Default::default()
        };
        {
            let mut s = hub.0.lock().unwrap();
            let view = s.0[0].link_view();
            action.code = view[0]["work"]["permission"]["token"]
                .as_str()
                .unwrap()
                .to_string();
            let saved = s.0[0].saved().unwrap();
            for data in [
                serde_json::to_string(&saved).unwrap(),
                s.0[0].shared_markdown(),
            ] {
                assert!(!data.contains(&action.code) && !data.contains("PRIVATE DETAIL"));
            }
            let restored = Room::restore(saved).unwrap();
            assert!(restored.paused && restored.links[0].automatic());
            assert!(
                restored.links[0].work.permission.is_none()
                    && restored.links[0].work.entry().is_none()
            );
            assert_eq!(restored.entries[0].delivery, "interrupted");
            for stale in [
                Action {
                    code: "fake".into(),
                    ..action.clone()
                },
                Action {
                    target: "antigravity".into(),
                    ..action.clone()
                },
                Action {
                    reply_to: Some(queue[1].id),
                    ..action.clone()
                },
            ] {
                assert!(s.human(&j.room, stale).is_err());
            }
            s.human(&j.room, action.clone()).unwrap();
            assert!(s.human(&j.room, action.clone()).is_err());
        }
        assert_eq!(j.decision(&hub).unwrap(), Some(true));
        j.ask(&hub, "next request".into()).unwrap();
        let mut s = hub.0.lock().unwrap();
        assert!(s.human(&j.room, action.clone()).is_err());
        action.code = s.0[0].link_view()[0]["work"]["permission"]["token"]
            .as_str()
            .unwrap()
            .into();
        action.action = "deny_link_once".into();
        s.human(&j.room, action).unwrap();
        drop(s);
        assert_eq!(j.decision(&hub).unwrap(), Some(false));
        j.settle(&hub, Ok("Denied".into()));
        assert!(j.live(&hub).is_err());
        assert!(queue[1].live(&hub).is_ok());
    }

    #[test]
    fn pause_removal_cancel_or_expiry_invalidates_permission_and_late_reports() {
        for action in [
            "pause",
            "close_link_work",
            "unlink_app",
            "disconnect",
            "expiry",
        ] {
            let (hub, jobs) = running_jobs("/tmp".into());
            let j = &jobs[0];
            j.claim(&hub).unwrap();
            j.ask(&hub, "test".into()).unwrap();
            let mut s = hub.0.lock().unwrap();
            let request = s.0[0].link_view()[0]["work"]["permission"]["token"]
                .as_str()
                .unwrap()
                .to_owned();
            if action == "expiry" {
                s.0[0].links[0].work.permission.as_mut().unwrap().created -=
                    Duration::from_secs(1810);
            } else {
                s.human(
                    &j.room,
                    Action {
                        action: action.into(),
                        target: "devin".into(),
                        reply_to: Some(j.id),
                        ..Default::default()
                    },
                )
                .unwrap();
            }
            assert!(s
                .human(
                    &j.room,
                    Action {
                        action: "allow_link_once".into(),
                        target: "devin".into(),
                        reply_to: Some(j.id),
                        code: request,
                        ..Default::default()
                    }
                )
                .is_err());
            drop(s);
            assert!(j.decision(&hub).is_err());
            if action != "expiry" {
                j.settle(&hub, Ok("late reply".into()));
                assert!(hub
                    .0
                    .lock()
                    .unwrap()
                    .0
                    .iter()
                    .all(|r| r.entries.iter().all(|e| !e.text.contains("late reply"))));
            }
        }
    }

    #[test]
    #[ignore = "Starts two real local sessions using existing sign-ins. Run explicitly only."]
    fn live_local_arithmetic() {
        assert_eq!(available().len(), 2);
        let dir = std::env::temp_dir().join(format!("crew-live-{:x}", rand::random::<u128>()));
        fs::DirBuilder::new().mode(0o700).create(&dir).unwrap();
        let (hub, jobs) = running_jobs(dir.canonicalize().unwrap());
        for job in &jobs {
            job.clone().launch(hub.clone());
        }
        let start = Instant::now();
        loop {
            let mut s = hub.0.lock().unwrap();
            let room = &mut s.0[0];
            if room.links.iter().all(|l| l.work.entry().is_none()) {
                for job in &jobs {
                    let e = room
                        .entries
                        .iter()
                        .rev()
                        .find(|e| e.reply_to == Some(job.id))
                        .unwrap();
                    let expected = if job.app == App::Devin { "73" } else { "63" };
                    let delivery = &room
                        .entries
                        .iter()
                        .find(|e| e.id == job.id)
                        .unwrap()
                        .delivery;
                    assert_eq!(delivery, "finished", "{:?} {}", job.app, e.text);
                    assert!(e.text.contains(expected), "{:?} wrong answer", job.app);
                    assert!(room.shared_markdown().contains(expected));
                    println!("{:?} returned {}", job.app, expected);
                }
                break;
            }
            assert!(
                room.links.iter().all(|l| l.work.permission.is_none()),
                "Unexpected permission"
            );
            assert!(start.elapsed() < Duration::from_secs(150));
            drop(s);
            std::thread::sleep(Duration::from_millis(250));
        }
        let _ = fs::remove_dir(dir);
    }
}
