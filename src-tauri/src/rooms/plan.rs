//! Only the local room window sets the plan. It is shared context, independent
//! from team permissions, actual reports and the decision to merge.
use super::pipeline::STEPS;
use super::state::{clean, Room};
use super::*;

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Stage {
    step: String,
    lead: String,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Plan {
    revision: u32,
    outcome: String,
    stages: Vec<Stage>,
}

impl Plan {
    pub(super) fn valid(&self) -> bool {
        if self.stages.is_empty()
            || self.stages.len() > STEPS.len()
            || (!self.outcome.is_empty() && !clean(&self.outcome, 240))
        {
            return false;
        }
        let mut available = STEPS.into_iter();
        let mut builder = None;
        for s in &self.stages {
            if !available.any(|step| step == s.step)
                || !matches!(s.lead.as_str(), "team" | "codex" | "claude")
            {
                return false;
            }
            match s.step.as_str() {
                "plan" => (),
                "build" => builder = Some(&s.lead),
                _ if builder.is_none() => return false,
                "review" if s.lead != "team" && builder == Some(&s.lead) => return false,
                _ => (),
            }
        }
        true
    }

    fn next(mut self, revision: u32) -> Result<Self, &'static str> {
        if self.revision != revision {
            return Err("The plan changed in another window. Reopen it to see the latest version.");
        }
        self.outcome = self.outcome.trim().to_owned();
        if !self.valid() {
            return Err("Check the outcome, stage order and review lead. A reviewer must be different from the builder.");
        }
        self.revision = revision.checked_add(1).ok_or("No more plan revisions.")?;
        Ok(self)
    }
}

impl Rooms {
    pub(super) fn create_with_plan(
        &mut self,
        goal: String,
        manager: String,
        plan: Option<Plan>,
    ) -> Result<String, &'static str> {
        let plan = plan.map(|p| p.next(0)).transpose()?;
        let id = self.create(goal, manager)?;
        self.0.last_mut().unwrap().plan = plan;
        Ok(id)
    }
}

impl Room {
    pub(super) fn change_plan(&mut self, a: Action) -> Result<(), &'static str> {
        if self.paused {
            return Err("Resume sharing before changing the crew plan.");
        }
        let plan = a
            .plan
            .ok_or("Choose the stages for this crew.")?
            .next(self.plan.as_ref().map_or(0, |p| p.revision))?;
        let route = plan
            .stages
            .iter()
            .map(|s| s.step.as_str())
            .collect::<Vec<_>>()
            .join(" → ");
        self.plan = Some(plan);
        self.add(
            "you",
            "plan",
            &format!("Updated the crew plan · {route}"),
            "both",
            false,
        );
        Ok(())
    }
}
