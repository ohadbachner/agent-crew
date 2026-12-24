//! What the chats report about a task the user started, from plan to install.
//! Every result is a claim by one chat about one version. It never merges,
//! installs or approves anything. A new version makes older results stale.
use super::state::{clean, Room};
use super::*;

const STEPS: [&str; 7] = [
    "plan", "build", "test", "review", "preview", "merge", "install",
];
const NOT_TRACKED: &str =
    "The pipeline follows another task. Only chats that picked up that task can report a step.";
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
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub(super) struct Pipeline {
    pub task: u64,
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

impl Pipeline {
    fn new(task: u64) -> Self {
        Self {
            task,
            version: None,
            builder: None,
            evidence: vec![],
        }
    }

    pub(super) fn valid(&self, next: u64, known: impl Fn(&str) -> bool) -> bool {
        self.task < next
            && self.version.as_deref().is_none_or(valid_version)
            && self.builder.as_deref().is_none_or(|s| clean(s, 200))
            && self.evidence.iter().enumerate().all(|(i, e)| {
                STEPS.contains(&e.step.as_str())
                    && !self.evidence[..i].iter().any(|other| other.step == e.step)
                    && matches!(e.status.as_str(), "active" | "passed" | "failed")
                    && (e.by.is_empty() || known(&e.by))
                    && e.version.as_deref().is_none_or(valid_version)
                    && e.of.as_deref().is_none_or(valid_version)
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
                None => json!({"step":step, "state":"waiting", "by":null, "version":null, "note":"", "at":null}),
                Some(e) => json!({
                    "step":step, "state":if self.stale(e) { "stale" } else { &e.status },
                    "by":(!e.by.is_empty()).then_some(&e.by), "version":e.version, "note":e.note, "at":e.at
                }),
            })
            .collect();
        json!({"task":self.task, "version":self.version, "steps":steps})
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
        Ok(Evidence {
            step: step.into(),
            status: status.into(),
            by: who.into(),
            version: version.map(str::to_ascii_lowercase),
            of: self.version.clone(),
            note: a.text.trim().into(),
            at: chrono::Utc::now().timestamp_millis(),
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
    }

    /// Work started before the app kept a pipeline can still report its steps.
    pub(super) fn resume(team: Option<&super::team::Team>) -> Option<Self> {
        let task = team?.parts.iter().map(|p| p.entry).max()?;
        Some(Self::new(task))
    }
}

impl Room {
    /// Follow the newest task. A separate task for one chat does not replace
    /// a pipeline that other chats are still working through.
    pub(super) fn track(&mut self, who: &str, entry: u64) {
        if let Some(current) = &self.pipeline {
            let shared = self.entries.iter().any(|e| e.id == entry && e.to == "both");
            let busy = self
                .team
                .iter()
                .flat_map(|t| &t.parts)
                .any(|p| p.name != who && p.entry == current.task && !p.done);
            if entry <= current.task || (busy && !shared) {
                return;
            }
        }
        self.pipeline = Some(Pipeline::new(entry));
    }

    pub(super) fn session_of(&self, who: &str) -> Option<&str> {
        let member = self.members.iter().find(|m| m.name == who)?;
        Some(&member.chat.session.id)
    }

    /// Checks a reported step without changing the room.
    pub(super) fn evidence(&self, who: &str, a: &Action) -> Result<Option<Evidence>, &'static str> {
        if a.step.is_none() && a.status.is_none() && a.version.is_none() {
            return Ok(None);
        }
        let pipeline = self
            .pipeline
            .as_ref()
            .filter(|p| self.part(who).is_some_and(|part| part.entry == p.task))
            .ok_or(NOT_TRACKED)?;
        let session = self.session_of(who).ok_or(NOT_TRACKED)?;
        pipeline.report(who, session, a).map(Some)
    }
}
