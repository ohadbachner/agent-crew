//! Owner-authored work plans inside a crew. A plan never issues a start,
//! posts a notification or changes the parent pipeline's permissions.
use super::{
    state::{clean, Room},
    *,
};

const MAX_GROUPS: usize = 8;
const STALE: &str = "This subcrew or its members changed. Reopen the plan to edit it.";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Part {
    pub(super) name: String,
    since: u64,
    pub task: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Group {
    #[serde(default)]
    pub(super) id: u64,
    #[serde(default)]
    revision: u64,
    pub name: String,
    pub goal: String,
    pub parts: Vec<Part>,
    pub done: bool,
}

impl Group {
    fn valid(&self) -> bool {
        clean(&self.name, 64)
            && clean(&self.goal, 240)
            && self.parts.len() <= 8 + super::links::App::SEATS.len()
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

    // A Canvas move in another window invalidates an open subcrew picker.
    pub(super) fn verify_start_group(&self, a: &Action) -> Result<(), &'static str> {
        let Some(group) = &a.subcrew else { return Ok(()) };
        let allowed = |name: &str| group.parts.iter().any(|p| p.name == name && self.has_part(p));
        if group.done
            || !self.subcrews.contains(group)
            || (a.target == "both" && self.members.iter().any(|m| !allowed(&m.name)))
            || (!a.target.is_empty() && a.target != "both" && !allowed(&a.target))
            || a.chat_targets.iter().any(|name| !allowed(name))
            || a.linked_targets.iter().any(|(name, _)| !allowed(name))
        {
            return Err(STALE);
        }
        Ok(())
    }

    // This is a separate owner action. Saving a subcrew never dispatches work.
    // Stage requests on a copy under the room lock. A stale last recipient
    // must not leave pending starts or notifications for earlier recipients.
    pub(super) fn start_panel_mission(&mut self, action: Action) -> state::Outcome {
        let draft = action.subcrew.ok_or(STALE)?;
        if self.paused || draft.done || !draft.valid() || draft.parts.is_empty() {
            return Err("Resume sharing and check the mission and its agents.");
        }
        let prefix = if draft.id == 0 && draft.revision == 0 {
            String::new()
        } else {
            let group = self
                .subcrews
                .iter()
                .find(|g| g.id == draft.id && g.revision == draft.revision && !g.done)
                .ok_or(STALE)?;
            if !draft.parts.iter().all(|p| {
                group
                    .parts
                    .iter()
                    .any(|m| m.name == p.name && m.since == p.since)
            }) {
                return Err(STALE);
            }
            format!("[{}] ", group.name)
        };
        let mut staged = self.clone();
        let mut notices = vec![];
        let mut links = action.linked_targets;
        for part in draft.parts {
            if !self.has_part(&part) {
                return Err(STALE);
            }
            let text = format!("{}{} · {} · {}", prefix, draft.name, draft.goal, part.task);
            let result = if self.members.iter().any(|m| m.name == part.name) {
                if self.chat_only {
                    return Err(STALE);
                }
                staged.start_work(&Action {
                    target: part.name,
                    text,
                    ..Default::default()
                })?
            } else {
                let index = links
                    .iter()
                    .position(|(name, _)| *name == part.name)
                    .ok_or(STALE)?;
                staged.start_link_work(&Action {
                    linked_targets: vec![links.remove(index)],
                    text,
                    ..Default::default()
                })?
            };
            notices.extend(result.1);
        }
        if !links.is_empty() {
            return Err(STALE);
        }
        *self = staged;
        Ok((Value::Null, notices))
    }

    pub(super) fn edit_group(&mut self, a: Action) -> Result<(), &'static str> {
        if self.paused {
            return Err("Resume sharing to change subcrews.");
        }
        if a.move_from.is_some() && a.action != "save_subcrew" {
            return Err(STALE);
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
        // Both plans change under the same room lock. Validate the exact
        // destination and seat before removing anything from the source.
        let note = if let Some((id, revision)) = a.move_from {
            let old = &self.subcrews[index.ok_or(STALE)?];
            let (added, unchanged) = g.parts.split_last().ok_or(STALE)?;
            if old.done || g.done || old.name != g.name || old.goal != g.goal
                || unchanged != old.parts || id == g.id
            {
                return Err(STALE);
            }
            let source = self.subcrews.iter_mut()
                .find(|v| v.id == id && v.revision == revision && !v.done)
                .ok_or(STALE)?;
            let pos = source.parts.iter()
                .position(|p| p.name == added.name && p.since == added.since)
                .ok_or(STALE)?;
            source.parts.remove(pos);
            source.revision = next;
            format!("Moved {} from {} to {}.", added.name, source.name, g.name)
        } else {
            format!("{verb} subcrew {}.", g.name)
        };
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
    fn canvas_moves_one_responsibility_atomically_without_starting_work() {
        let (mut rooms, caller, _) = paired();
        let id = rooms.0[0].id.clone();
        rooms.human(&id, edit(draft())).unwrap();
        let mut other = draft();
        other.name = "Build".into();
        other.parts.clear();
        rooms.human(&id, edit(other)).unwrap();
        let saved = rooms.0[0].subcrews.clone();
        let mut to = saved[1].clone();
        to.parts = saved[0].parts.clone();
        to.parts[0].task = "Build preview".into();
        let source = &saved[0];
        let transfer = Action {
            move_from: Some((source.id, source.revision)),
            ..edit(to.clone())
        };
        assert!(rooms.process(&caller, "move".into(), transfer.clone()).is_err());
        let stale = Action { move_from: Some((source.id, 0)), ..transfer.clone() };
        assert!(rooms.human(&id, stale).is_err());
        let mut changed = transfer.clone();
        changed.subcrew.as_mut().unwrap().goal = "Different goal".into();
        assert!(rooms.human(&id, changed).is_err());
        assert_eq!(rooms.0[0].subcrews, saved);
        assert!(rooms.human(&id, transfer.clone()).unwrap().1.is_empty());
        assert!(rooms.human(&id, transfer).is_err());
        let r = &rooms.0[0];
        assert!(r.subcrews[0].parts.is_empty());
        assert_eq!(r.subcrews[1].parts, to.parts);
        assert_eq!(r.subcrews[0].revision, r.subcrews[1].revision);
        assert!(r.starts.is_empty());
    }

    fn start(g: Group) -> Action {
        Action {
            action: "start_panel_mission".into(),
            subcrew: Some(g),
            ..Default::default()
        }
    }

    #[test]
    fn quick_start_rechecks_group_scope_and_revision() {
        let (mut rooms, _, _) = paired();
        let id = rooms.0[0].id.clone();
        rooms.human(&id, edit(draft())).unwrap();
        let mut group = rooms.0[0].subcrews[0].clone();
        let mut a = Action {
            action: "start_work".into(),
            target: "both".into(),
            text: "Review".into(),
            subcrew: Some(group.clone()),
            ..Default::default()
        };
        assert!(rooms.human(&id, a.clone()).is_err());
        a.target.clear();
        a.chat_targets = vec!["codex".into(), "claude".into()];
        assert!(rooms.human(&id, a.clone()).is_err());
        a.chat_targets.clear();
        a.target = "codex".into();
        group.goal = "Changed".into();
        rooms.human(&id, edit(group)).unwrap();
        assert!(rooms.human(&id, a.clone()).is_err());
        assert!(rooms.0[0].starts.is_empty());
        a.subcrew = Some(rooms.0[0].subcrews[0].clone());
        assert_eq!(rooms.human(&id, a).unwrap().1.len(), 1);
    }

    #[test]
    fn panel_starts_each_selected_chat_with_only_its_own_part() {
        let (mut rooms, caller, _) = paired();
        let id = rooms.0[0].id.clone();
        let mut g = draft();
        g.parts.push(Part {
            name: "claude".into(),
            since: 0,
            task: "Review patch".into(),
        });
        assert!(rooms
            .process(&caller, "p".into(), start(g.clone()))
            .is_err());
        assert_eq!(rooms.human(&id, start(g.clone())).unwrap().1.len(), 2);
        let room = &rooms.0[0];
        assert_eq!(room.starts.len(), 2);
        let latest = room.entries.iter().rev().take(2).collect::<Vec<_>>();
        assert_eq!(latest[0].to, "claude");
        assert!(latest[0].text.ends_with("Review patch"));
        assert_eq!(latest[1].to, "codex");
        assert!(latest[1].text.ends_with("Test launch"));
        assert!(rooms.human(&id, start(g)).is_err());
        assert_eq!(rooms.0[0].starts.len(), 2);
    }

    #[test]
    fn stale_or_out_of_scope_missions_issue_no_partial_starts() {
        let (mut rooms, _, _) = paired();
        let id = rooms.0[0].id.clone();
        rooms.human(&id, edit(draft())).unwrap();
        let g = rooms.0[0].subcrews[0].clone();
        let before = rooms.0[0].next_entry();
        let mut outside = g.clone();
        outside.parts.push(Part {
            name: "claude".into(),
            since: 0,
            task: "Other".into(),
        });
        assert!(rooms.human(&id, start(outside)).is_err());
        let mut stale = g.clone();
        stale.revision += 1;
        assert!(rooms.human(&id, start(stale)).is_err());
        let mut changed = draft();
        changed.parts.push(Part {
            name: "claude".into(),
            since: 55,
            task: "Old seat".into(),
        });
        assert!(rooms.human(&id, start(changed)).is_err());
        let mut extra = start(g.clone());
        extra.linked_targets.push(("devin".into(), "old".into()));
        assert!(rooms.human(&id, extra).is_err());
        assert!(rooms.0[0].starts.is_empty());
        assert_eq!(rooms.0[0].next_entry(), before);
        assert_eq!(rooms.human(&id, start(g)).unwrap().1.len(), 1);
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
