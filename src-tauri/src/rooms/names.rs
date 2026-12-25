//! Owner-selected labels are presentation only. The provider, seat and session
//! still determine routing, and permission decisions retain their task token.
use super::{
    links::App,
    state::{clean, label, Room},
};

impl Room {
    pub(super) fn agent_label(&self, id: &str) -> String {
        let base = App::parse(id).map_or_else(|_| label(id), |app| app.name().to_owned());
        self.aliases
            .get(id)
            .map_or_else(|| base.clone(), |name| format!("{name} · {base}"))
    }

    pub(super) fn set_alias(&mut self, id: &str, name: &str) {
        if name.is_empty() {
            self.aliases.remove(id);
        } else {
            self.aliases.insert(id.into(), name.into());
        }
    }

    pub(super) fn validate_alias(&self, id: &str, name: &str) -> Result<(), &'static str> {
        if name.is_empty() {
            return Ok(());
        }
        let key = name.to_lowercase();
        if !clean(name, 96)
            || name.chars().count() > 24
            || !name.starts_with(char::is_alphanumeric)
            || !name
                .chars()
                .all(|c| c.is_alphanumeric() || " -_".contains(c))
        {
            return Err("Use up to 24 letters, numbers, spaces, dashes or underscores. Start with a letter or number.");
        }
        let reserved = key.replace([' ', '_', '-'], "");
        if [
            "you",
            "everyone",
            "both",
            "all",
            "crew",
            "agentcrew",
            "architect",
            "manager",
            "worker",
            "chatgpt",
            "claude",
            "claudecode",
            "codex",
            "devin",
            "antigravity",
            "grokbot",
            "grok",
        ]
        .contains(&reserved.as_str())
            || ["claude", "codex", "devin"].iter().any(|provider| {
                reserved
                    .strip_prefix(provider)
                    .is_some_and(|n| n.chars().all(|c| c.is_ascii_digit()))
            })
            || App::SEATS.into_iter().any(|a| {
                a.name().to_lowercase().replace(' ', "") == reserved || serde_json::json!(a) == key
            })
            || self
                .aliases
                .iter()
                .any(|(k, other)| k != id && other.to_lowercase() == key)
            || self.reserved_alias(&key)
        {
            return Err("Choose a unique name that isn’t an app, role or another agent.");
        }
        Ok(())
    }
}

impl Room {
    // Older crews keep the original primary pairing. The owner can choose a
    // different coordinator without changing the provider or reconnect order.
    pub(super) fn coordinator(&self) -> Option<String> {
        let selected = self.lead.as_deref().unwrap_or(if self.chat_only {
            "none"
        } else {
            &self.manager
        });
        match selected {
            "none" => None,
            "auto" => {
                let chat = self.members.iter().find(|m| m.connected && !self.chat_only);
                let linked = self
                    .links
                    .iter()
                    .find(|l| l.automatic())
                    .or_else(|| self.links.iter().find(|l| l.active()));
                chat.map(|m| m.name.clone())
                    .or_else(|| {
                        linked.map(|l| serde_json::json!(l.seat.app).as_str().unwrap().to_owned())
                    })
                    .or_else(|| {
                        self.members
                            .iter()
                            .find(|m| m.connected)
                            .map(|m| m.name.clone())
                    })
            }
            key => self
                .members
                .iter()
                .any(|m| m.name == key)
                .then(|| key.into())
                .or_else(|| {
                    self.links
                        .iter()
                        .any(|l| l.is(key) && l.joined())
                        .then(|| key.into())
                }),
        }
    }

    pub(super) fn clear_lead(&mut self, name: &str) {
        if self.lead.as_deref() == Some(name) {
            self.lead = Some("none".into());
            self.delegate = false;
        }
    }
    pub(super) fn coordinates(&self, name: &str) -> bool {
        self.coordinator().as_deref() == Some(name)
    }
}
