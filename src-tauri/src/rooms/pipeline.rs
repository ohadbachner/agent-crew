//! The work the chats are on now, from plan to install. The user starts it in
//! the app, or a chat names work the user gave it in its own client. Naming
//! never starts or approves anything. A result is a claim by one chat about one
//! version, except a merge this app made. A new version makes older ones stale.
use super::merge_github::Pull;
use super::merge_review::Check;
use super::state::{clean, Room};
use super::*;

pub(super) const STEPS: [&str; 7] = [
    "plan", "build", "test", "review", "preview", "merge", "install",
];
const NOT_TRACKED: &str = "The pipeline follows other work, or none. Join it with update and reply_to set to pipeline.task, or name the work the user gave you with title.";
const BUSY: &str = "The pipeline still follows other work. Join it with reply_to set to pipeline.task, use finish when your part is ready, or ask the user to close it.";
const ENDED: &str = "That work has ended. Name the new work with title.";
const NO_BUILD: &str = "Report the build with its version first.";

#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub(super) struct Evidence {
    step: String,
    status: String,
    // Empty once that chat was removed, so a new chat with the same name does
    // not take over its reports.
    by: String,
    version: Option<String>,
    // The built version when this was reported.
    of: Option<String>,
    note: String,
    at: i64,
    // Only the app's own receipt sets this. No chat can send it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    verified: bool,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
struct Person {
    name: String,
    done: bool,
    note: String,
    at: Option<i64>,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
struct End {
    at: Option<i64>,
    finished: bool,
}

/// What GitHub answered about one commit, kept apart from our own tests.
#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
struct Checks {
    sha: String,
    repo: String,
    number: u64,
    passed: usize,
    failed: usize,
    running: usize,
    skipped: usize,
    at: i64,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub(super) struct Pipeline {
    pub task: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    title: Option<String>,
    // The chat that named the work. Empty when the user started it in the app.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    by: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    named: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    started: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ended: Option<End>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    people: Vec<Person>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    checks: Option<Checks>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    previous: Option<Box<Pipeline>>,
    version: Option<String>,
    // Session of the first chat to report this version. Another must review it.
    builder: Option<String>,
    evidence: Vec<Evidence>,
}

// Chats may use a short or a full commit hash for the same version.
fn same(a: &str, b: &str) -> bool {
    let n = a.len().min(b.len());
    a.as_bytes()[..n].eq_ignore_ascii_case(&b.as_bytes()[..n])
}

fn valid_version(v: &str) -> bool {
    (7..=40).contains(&v.len()) && v.bytes().all(|b| b.is_ascii_hexdigit())
}

fn now() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

impl Pipeline {
    fn new(task: u64) -> Self {
        Self {
            task,
            title: None,
            by: None,
            named: false,
            started: None,
            ended: None,
            people: vec![],
            checks: None,
            previous: None,
            version: None,
            builder: None,
            evidence: vec![],
        }
    }

    /// Keep the last item. Work that was still open did not finish.
    fn after(mut self, last: Option<Self>) -> Self {
        self.previous = last.map(|mut last| {
            last.previous = None;
            last.end(false);
            Box::new(last)
        });
        self
    }

    fn active(&self) -> bool {
        self.ended.is_none()
    }

    fn end(&mut self, finished: bool) {
        self.ended.get_or_insert_with(|| End {
            at: Some(now()),
            finished,
        });
    }

    fn settle(&mut self) {
        if self.people.is_empty() {
            self.end(false);
        } else if self.people.iter().all(|p| p.done) {
            self.end(true);
        }
    }

    fn join(&mut self, who: &str) {
        if !self.people.iter().any(|p| p.name == who) {
            self.people.push(Person {
                name: who.into(),
                done: false,
                note: String::new(),
                at: Some(now()),
            });
        }
    }

    fn has(&self, who: &str) -> bool {
        self.people.iter().any(|p| p.name == who)
    }

    pub(super) fn on_it(&self, who: &str) -> bool {
        self.active() && self.people.iter().any(|p| p.name == who && !p.done)
    }

    /// Shows who is working and when. It never moves a step.
    pub(super) fn touch(&mut self, who: &str, note: &str) {
        if !self.on_it(who) {
            return;
        }
        if let Some(p) = self.people.iter_mut().find(|p| p.name == who) {
            p.note = note.into();
            p.at = Some(now());
        }
    }

    pub(super) fn done(&mut self, who: &str, note: &str) {
        self.touch(who, note);
        if let Some(p) = self.people.iter_mut().find(|p| p.name == who) {
            p.done = true;
        }
        self.settle();
    }

    pub(super) fn valid(&self, next: u64, known: &dyn Fn(&str) -> bool) -> bool {
        self.task < next
            && self.title.as_deref().is_none_or(|t| clean(t, 200))
            && self.by.as_deref().is_none_or(known)
            && self.people.iter().enumerate().all(|(i, p)| {
                known(&p.name)
                    && !self.people[..i].iter().any(|other| other.name == p.name)
                    && (p.note.is_empty() || clean(&p.note, 1000))
            })
            && self
                .checks
                .as_ref()
                .is_none_or(|c| valid_version(&c.sha) && clean(&c.repo, 200))
            && self
                .previous
                .as_ref()
                .is_none_or(|p| p.previous.is_none() && !p.active() && p.valid(next, known))
            && self.version.as_deref().is_none_or(valid_version)
            && self.builder.as_deref().is_none_or(|s| clean(s, 200))
            && self.evidence.iter().enumerate().all(|(i, e)| {
                STEPS.contains(&e.step.as_str())
                    && !self.evidence[..i].iter().any(|other| other.step == e.step)
                    && matches!(e.status.as_str(), "active" | "passed" | "failed")
                    && (e.by.is_empty() || known(&e.by))
                    && e.version.as_deref().is_none_or(valid_version)
                    && e.of.as_deref().is_none_or(valid_version)
                    && (!e.verified || (e.step == "merge" && e.status == "passed"))
                    && clean(&e.note, 1000)
            })
    }

    fn stale(&self, e: &Evidence) -> bool {
        if matches!(e.step.as_str(), "plan" | "build") {
            return false;
        }
        match (&e.of, &self.version) {
            (Some(of), Some(now)) => !same(of, now),
            (of, now) => of.is_some() != now.is_some(),
        }
    }

    pub(super) fn view(&self) -> Value {
        let steps: Vec<_> = STEPS
            .iter()
            .map(|step| match self.evidence.iter().find(|e| e.step == *step) {
                None => json!({"step":step, "state":"waiting", "by":null, "version":null, "note":"", "at":null, "verified":false}),
                Some(e) => json!({
                    "step":step, "state":if self.stale(e) { "stale" } else { &e.status },
                    "by":(!e.by.is_empty()).then_some(&e.by), "version":e.version, "note":e.note, "at":e.at,
                    "verified":e.verified
                }),
            })
            .collect();
        let checks = self.checks.as_ref().map(|c| {
            let mut view = json!(c);
            view["stale"] = json!(self.version.as_ref().is_some_and(|v| !same(v, &c.sha)));
            view
        });
        json!({
            "task":self.task, "title":self.title, "source":if self.named { "named" } else { "started" },
            "by":self.by, "startedAt":self.started, "endedAt":self.ended.as_ref().and_then(|e| e.at),
            "state":match &self.ended { None => "active", Some(e) if e.finished => "finished", _ => "unfinished" },
            "version":self.version, "people":self.people, "steps":steps, "checks":checks,
            "previous":self.previous.as_ref().map(|p| p.view())
        })
    }

    fn report(&self, who: &str, session: &str, a: &Action) -> Result<Evidence, &'static str> {
        let step = a.step.as_deref().unwrap_or_default();
        if !STEPS.contains(&step) {
            return Err("Set step to plan, build, test, review, preview, merge or install.");
        }
        let status = match a.status.as_deref() {
            Some("started") => "active",
            Some("passed") => "passed",
            Some("failed") => "failed",
            _ => return Err("Set status to started, passed or failed."),
        };
        let version = a
            .version
            .as_deref()
            .map(str::trim)
            .filter(|v| !v.is_empty());
        if version.is_some_and(|v| !valid_version(v)) {
            return Err("Use the commit hash as version, 7 to 40 characters.");
        }
        match step {
            "build" if status == "passed" && version.is_none() => {
                return Err("Add the version you built.");
            }
            "test" | "review" | "preview" | "merge" | "install" => {
                let current = self.version.as_deref().ok_or(NO_BUILD)?;
                if !version.is_some_and(|v| same(v, current)) {
                    return Err("Name the current version. Use check to see it, because the build may have changed.");
                }
                if step == "review" && self.builder.as_deref() == Some(session) {
                    return Err("Another chat must review the version you built.");
                }
            }
            _ => {}
        }
        if step == "merge" && self.evidence.iter().any(|e| e.verified && !self.stale(e)) {
            return Err("Agent Crew already confirmed this merge.");
        }
        Ok(Evidence {
            step: step.into(),
            status: status.into(),
            by: who.into(),
            version: version.map(str::to_ascii_lowercase),
            of: self.version.clone(),
            note: a.text.trim().into(),
            at: now(),
            verified: false,
        })
    }

    pub(super) fn record(&mut self, session: &str, e: Evidence) {
        if let Some(v) = e
            .version
            .as_ref()
            .filter(|_| e.step == "build" && e.status == "passed")
        {
            match &mut self.version {
                // The same commit, possibly with a more exact hash.
                Some(now) if same(now, v) => {
                    if v.len() > now.len() {
                        // Keep earlier results tied to this exact commit.
                        for old in &mut self.evidence {
                            if old.of.as_ref() == Some(now) {
                                old.of = Some(v.clone());
                            }
                        }
                        *now = v.clone();
                    }
                }
                _ => {
                    self.version = Some(v.clone());
                    self.builder = Some(session.into());
                }
            }
        }
        self.evidence.retain(|old| old.step != e.step);
        self.evidence.push(e);
    }
}

impl Pipeline {
    pub(super) fn forget(&mut self, who: &str) {
        for e in self.evidence.iter_mut().filter(|e| e.by == who) {
            e.by.clear();
        }
        if self.by.as_deref() == Some(who) {
            self.by = None;
        }
        if self.has(who) {
            self.people.retain(|p| p.name != who);
            self.settle();
        }
        if let Some(previous) = &mut self.previous {
            previous.forget(who);
        }
    }

    /// Rooms saved by an older version know the task, but not who is on it.
    pub(super) fn resume(
        saved: Option<Self>,
        team: Option<&super::team::Team>,
        entries: &[state::Entry],
    ) -> Option<Self> {
        let parts = team.map(|t| t.parts.as_slice()).unwrap_or_default();
        let mut item = saved.or_else(|| Some(Self::new(parts.iter().map(|p| p.entry).max()?)))?;
        if item.people.is_empty() && item.active() {
            item.people = parts
                .iter()
                .filter(|p| p.entry == item.task)
                .map(|p| Person {
                    name: p.name.clone(),
                    done: p.done,
                    note: String::new(),
                    at: None,
                })
                .collect();
            item.title = title_of(entries, item.task);
            item.settle();
            // Nobody recorded when that was.
            if let Some(end) = &mut item.ended {
                end.at = None;
            }
        }
        Some(item)
    }
}

fn title_of(entries: &[state::Entry], task: u64) -> Option<String> {
    let e = entries.iter().find(|e| e.id == task && e.kind == "work")?;
    let mut title: String = e.text.chars().take(48).collect();
    if title.len() < e.text.len() {
        title = title.trim_end().to_owned() + "…";
    }
    // A saved room with an invalid title would not load.
    clean(&title, 200).then_some(title)
}

impl Room {
    /// Follow the newest task. A separate task for one chat does not replace
    /// work that other chats are still on.
    pub(super) fn track(&mut self, who: &str, entry: u64) {
        let shared = self.entries.iter().any(|e| e.id == entry && e.to == "both");
        if let Some(current) = &mut self.pipeline {
            if entry == current.task {
                // Another chat may have finished before this one picked it up.
                current.ended = None;
                current.join(who);
                return;
            }
            let busy = current.active() && current.people.iter().any(|p| p.name != who && !p.done);
            if entry < current.task || (busy && !shared) {
                current.people.retain(|p| p.name != who);
                current.settle();
                return;
            }
        }
        let mut item = Pipeline::new(entry);
        item.title = title_of(&self.entries, entry);
        item.started = Some(now());
        item.join(who);
        self.pipeline = Some(item.after(self.pipeline.take()));
    }

    pub(super) fn session_of(&self, who: &str) -> Option<&str> {
        let member = self.members.iter().find(|m| m.name == who)?;
        Some(&member.chat.session.id)
    }

    /// What the pipeline becomes after this update, without changing the room.
    pub(super) fn progress(&self, who: &str, a: &Action) -> Result<Option<Pipeline>, &'static str> {
        let mut item = self.pipeline.clone();
        if let Some(title) = a.title.as_deref().map(str::trim) {
            if a.reply_to.is_some() {
                return Err("Use title for new work or reply_to to join, not both.");
            }
            if !clean(title, 120) {
                return Err("Give the work a short, single-line title without credentials.");
            }
            if item.as_ref().is_some_and(Pipeline::active) {
                return Err(BUSY);
            }
            // The update that names the work gives it its number.
            let mut named = Pipeline::new(self.next_entry());
            named.title = Some(title.into());
            named.by = Some(who.into());
            named.named = true;
            named.started = Some(now());
            named.join(who);
            item = Some(named.after(item));
        } else if let Some(item) = item
            .as_mut()
            .filter(|p| a.reply_to == Some(p.task) && !p.has(who))
        {
            if !item.active() {
                return Err(ENDED);
            }
            // Only the user's own request gives a chat a part in started work.
            if !item.named {
                return Err("Only chats that picked up this Start work request can join it.");
            }
            item.join(who);
        }
        let reports = a.step.is_some() || a.status.is_some() || a.version.is_some();
        if reports
            && a.reply_to
                .is_some_and(|id| item.as_ref().map(|p| p.task) != Some(id))
        {
            return Err(NOT_TRACKED);
        }
        // A reviewer may still be working after a builder finishes. Let an
        // existing participant explicitly report a revision on the same item.
        // This updates tracking only. It never reactivates team permissions.
        if let Some(p) = item
            .as_mut()
            .filter(|p| (reports || a.reply_to == Some(p.task)) && p.has(who) && !p.on_it(who))
        {
            if !p.active() {
                return Err(ENDED);
            }
            if !p.named && self.team.as_ref().is_some_and(|t| t.stopped) {
                return Err("The user stopped this task. Wait for them to continue it.");
            }
            if let Some(person) = p.people.iter_mut().find(|person| person.name == who) {
                person.done = false;
            }
        }
        match item.as_mut().filter(|p| p.on_it(who)) {
            None if reports => return Err(NOT_TRACKED),
            None => {}
            Some(item) => {
                if reports {
                    let session = self.session_of(who).ok_or(NOT_TRACKED)?;
                    let e = item.report(who, session, a)?;
                    item.record(session, e);
                }
                item.touch(who, a.text.trim());
            }
        }
        Ok(item)
    }

    /// Window only. Ends work that no chat will finish.
    pub(super) fn close_work(&mut self, task: Option<u64>) -> Result<(), &'static str> {
        let running = self.team.as_ref().is_some_and(|t| {
            t.state() == "active" && t.parts.iter().any(|p| Some(p.entry) == task && !p.done)
        });
        if running {
            return Err("Stop the running task first.");
        }
        self.pipeline
            .as_mut()
            .filter(|p| Some(p.task) == task && p.active())
            .ok_or("That work has already ended.")?
            .end(false);
        Ok(())
    }

    /// The work a merge request belongs to, fixed when the chat asks.
    pub(super) fn work_of(&self, who: &str) -> Option<u64> {
        self.pipeline
            .as_ref()
            .filter(|p| p.has(who))
            .map(|p| p.task)
    }

    fn work(&mut self, task: Option<u64>) -> Option<&mut Pipeline> {
        self.pipeline.as_mut().filter(|p| Some(p.task) == task)
    }

    /// Only for the answer GitHub gave to a merge this app sent.
    pub(super) fn merged(&mut self, task: Option<u64>, sha: &str, note: &str) {
        let Some(item) = self.work(task) else { return };
        item.version.get_or_insert_with(|| sha.into());
        item.evidence.retain(|e| e.step != "merge");
        item.evidence.push(Evidence {
            step: "merge".into(),
            status: "passed".into(),
            by: String::new(),
            version: Some(sha.into()),
            of: Some(sha.into()),
            note: if clean(note, 1000) { note } else { "Merged." }.into(),
            at: now(),
            verified: true,
        });
    }

    pub(super) fn checked(&mut self, task: Option<u64>, pull: &Pull, sha: &str, list: &[Check]) {
        let Some(item) = self.work(task) else { return };
        let count = |state| list.iter().filter(|c| c.state == state).count();
        item.checks = Some(Checks {
            sha: sha.into(),
            repo: pull.repo.clone(),
            number: pull.number,
            passed: count("passed"),
            failed: count("failed"),
            running: count("running"),
            skipped: count("skipped"),
            at: now(),
        });
    }
}

// Older open chats cache their tool schema. Translate only authenticated
// progress calls, never assignments, approvals, or starts. These markers
// cannot be valid project-relative paths.
pub(super) fn compatible_update(mut a: Action, current: bool) -> Result<Action, &'static str> {
    let Some(marker) = a
        .file
        .as_deref()
        .and_then(|s| s.strip_prefix("pipeline://"))
    else {
        return Ok(a);
    };
    if current
        || a.action != "update"
        || a.files.is_some()
        || a.title.is_some()
        || a.step.is_some()
        || a.status.is_some()
        || a.version.is_some()
    {
        return Err("Use the pipeline fields on update.");
    }
    match marker.split('/').collect::<Vec<_>>().as_slice() {
        ["name"] if a.reply_to.is_none() => a.title = Some(a.text.clone()),
        ["finish"] if a.reply_to.is_some() => a.action = "finish".into(),
        [step, status, rest @ ..]
            if STEPS.contains(step) && rest.len() <= 1 && a.reply_to.is_some() =>
        {
            a.step = Some((*step).into());
            a.status = Some((*status).into());
            a.version = rest.first().map(|v| (*v).to_owned());
        }
        _ => return Err("Check the pipeline marker and task number."),
    }
    a.file = None;
    Ok(a)
}
