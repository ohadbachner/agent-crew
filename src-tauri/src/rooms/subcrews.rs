//! Owner-authored work plans inside a crew. A plan never issues a start,
//! posts a notification or changes the parent pipeline's permissions.
use super::{
    state::{clean, label, Room},
    *,
};

const MAX_GROUPS: usize = 8;
const STALE: &str = "This subcrew or its members changed. Reopen the plan to edit it.";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Part {
    name: String,
    since: u64,
    pub task: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Group {
    #[serde(default)]
    id: u64,
    #[serde(default)]
    revision: u64,
    pub name: String,
    pub goal: String,
    pub parts: Vec<Part>,
    pub done: bool,
}

impl Part {
    pub fn display(&self) -> String {
        super::links::App::ALL
            .into_iter()
            .find(|app| json!(app) == self.name)
            .map(|app| app.name().to_owned())
            .unwrap_or_else(|| label(&self.name))
    }
}

impl Group {
    fn valid(&self) -> bool {
        clean(&self.name, 64)
            && clean(&self.goal, 240)
            && self.parts.len() <= 12
            && self.parts.iter().enumerate().all(|(i, p)| {
                clean(&p.task, 240) && !self.parts[..i].iter().any(|v| v.name == p.name)
            })
    }
}

impl Room {
    // Validate against the seat the owner saw when editing. A new helper
    // cannot inherit a removed helper's responsibilities.
    fn has_part(&self, p: &Part) -> bool {
        self.members
            .iter()
            .any(|m| m.name == p.name && m.since == p.since)
            || self
                .links
                .iter()
                .any(|l| l.joined() && json!(l.seat.app) == p.name && l.seat.since_entry == p.since)
    }

    pub(super) fn restore_groups(&mut self, groups: Vec<Group>) {
        for mut g in groups.into_iter().take(MAX_GROUPS) {
            if g.id == 0
                || g.id > g.revision
                || g.revision >= self.next_entry()
                || !g.valid()
                || self
                    .subcrews
                    .iter()
                    .any(|old| old.id == g.id || old.name.eq_ignore_ascii_case(&g.name))
            {
                continue;
            }
            g.parts.retain(|p| self.has_part(p));
            self.subcrews.push(g);
        }
    }

    // Reconnect explicitly renews the same app's planned responsibilities.
    // Reports and access still belong to one specific connector.
    pub(super) fn reconnect_parts(&mut self, app: super::links::App, since: u64) {
        let key = json!(app);
        let revision = self.next_entry();
        let mut changed = false;
        for group in &mut self.subcrews {
            if let Some(part) = group.parts.iter_mut().find(|p| key == p.name) {
                part.since = since;
                group.revision = revision;
                changed = true;
            }
        }
        if changed {
            self.add(
                "crew",
                "subcrew",
                &format!(
                    "{} reconnected. Its subcrew plans are unchanged. No work started.",
                    app.name()
                ),
                "both",
                false,
            );
        }
    }

    pub(super) fn forget_part(&mut self, name: &str) {
        for group in &mut self.subcrews {
            group.parts.retain(|p| p.name != name);
        }
    }

    pub(super) fn edit_group(&mut self, a: Action) -> Result<(), &'static str> {
        if self.paused {
            return Err("Resume sharing to change subcrews.");
        }
        let mut g = a.subcrew.ok_or(STALE)?;
        let index = self
            .subcrews
            .iter()
            .position(|v| v.id == g.id && v.revision == g.revision);
        let next = self.next_entry();
        if a.action == "remove_subcrew" {
            let group = self.subcrews.remove(index.ok_or(STALE)?);
            self.add(
                "you",
                "subcrew",
                &format!("Removed subcrew {}.", group.name),
                "both",
                false,
            );
            return Ok(());
        }
        if g.id != 0 && index.is_none() {
            return Err(STALE);
        }
        if g.id == 0 && (self.subcrews.len() >= MAX_GROUPS || g.revision != 0) {
            return Err("A crew can have up to eight subcrews.");
        }
        g.name = g.name.trim().to_string();
        g.goal = g.goal.trim().to_string();
        if !g.valid() {
            return Err(
                "Use short, single-line names, goals and responsibilities without credentials.",
            );
        }
        if self
            .subcrews
            .iter()
            .any(|old| old.id != g.id && old.name.eq_ignore_ascii_case(&g.name))
        {
            return Err("Choose a different subcrew name.");
        }
        if !g.parts.iter().all(|p| self.has_part(p)) {
            return Err(STALE);
        }
        let verb = if index.is_none() {
            "Created"
        } else if g.done {
            "Completed"
        } else {
            "Updated"
        };
        let note = format!("{verb} subcrew {}.", g.name);
        g.revision = next;
        if let Some(i) = index {
            self.subcrews[i] = g;
        } else {
            g.id = next;
            self.subcrews.push(g);
        }
        self.add("you", "subcrew", &note, "both", false);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rooms::tests::paired;
    fn draft() -> Group {
        Group {
            id: 0,
            revision: 0,
            name: "Quality".into(),
            goal: "Check [preview]".into(),
            done: false,
            parts: vec![Part {
                name: "codex".into(),
                since: 0,
                task: "Test launch".into(),
            }],
        }
    }
    fn edit(g: Group) -> Action {
        Action {
            action: "save_subcrew".into(),
            subcrew: Some(g),
            ..Default::default()
        }
    }

    #[test]
    fn only_the_owner_can_plan_and_no_work_is_dispatched() {
        let (mut rooms, caller, _) = paired();
        let id = rooms.0[0].id.clone();
        assert!(rooms.process(&caller, "p".into(), edit(draft())).is_err());
        assert!(rooms.human(&id, edit(draft())).unwrap().1.is_empty());
        let r = &rooms.0[0];
        assert!(r.starts.is_empty() && r.pipeline.is_none() && r.members[0].task.is_empty());
        assert!(r.shared_markdown().contains(r"Check \[preview\]"));
        assert!(r.shared_markdown().contains("Test launch"));
        let g = r.subcrews[0].clone();
        let saved = r.saved().unwrap();
        let mut old = json!(saved);
        old.as_object_mut().unwrap().remove("subcrews");
        assert!(Room::restore(serde_json::from_value(old).unwrap())
            .unwrap()
            .subcrews
            .is_empty());
        let restored = Room::restore(saved).unwrap();
        assert!(restored.paused && restored.subcrews == [g.clone()]);
        let mut changed = g.clone();
        changed.done = true;
        rooms.human(&id, edit(changed)).unwrap();
        assert!(rooms.human(&id, edit(g)).is_err());
        let mut remove = edit(rooms.0[0].subcrews[0].clone());
        remove.action = "remove_subcrew".into();
        rooms.human(&id, remove).unwrap();
        assert!(rooms.0[0].subcrews.is_empty());
    }

    #[test]
    fn rejects_pending_stale_duplicate_or_invalid_seats_and_keeps_empty_groups() {
        let (mut rooms, _, _) = paired();
        let r = &mut rooms.0[0];
        r.edit_link("grok", true).unwrap();
        let mut g = draft();
        g.parts[0].name = "grok".into();
        assert!(r.edit_group(edit(g)).is_err());
        let mut g = draft();
        g.parts[0].since = 999;
        assert!(r.edit_group(edit(g)).is_err());
        let mut g = draft();
        g.parts.push(g.parts[0].clone());
        assert!(r.edit_group(edit(g)).is_err());
        let mut g = draft();
        g.goal = "x\ny".into();
        assert!(r.edit_group(edit(g)).is_err());
        r.edit_group(edit(draft())).unwrap();
        assert!(r.edit_group(edit(draft())).is_err());
        r.forget_part("codex");
        assert!(r.subcrews[0].parts.is_empty());
        r.paused = true;
        assert!(r.edit_group(edit(r.subcrews[0].clone())).is_err());
    }
}
