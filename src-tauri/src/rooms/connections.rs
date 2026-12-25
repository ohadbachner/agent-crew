//! Settings diagnostics stay in memory and never go through room actions.
//! A challenge only proves a call reached this running copy of Agent Crew.
use super::*;
use std::time::Instant;

const WAIT: Duration = Duration::from_secs(300);
const RECENT: Duration = Duration::from_secs(90);
const INVALID: &str = "No matching connection test. Start a new test for this app in Linked apps.";

#[derive(Default)]
struct Connector {
    pending: Option<(String, Instant)>,
    passed: Option<Instant>,
    // Several open chats can share a provider. No session IDs or chat data.
    seen: HashMap<i32, Instant>,
}

#[derive(Default)]
pub(super) struct Monitor(HashMap<String, Connector>);

impl Monitor {
    pub(super) fn start(&mut self, target: &str) -> Result<(), &'static str> {
        if !matches!(target, "codex" | "claude") && links::setup_target(target)? != target {
            return Err(INVALID);
        }
        let item = self.0.entry(target.to_owned()).or_default();
        item.pending = Some((
            format!("TEST-{:016X}", rand::random::<u64>()),
            Instant::now(),
        ));
        item.passed = None;
        Ok(())
    }

    pub(super) fn observe(&mut self, target: &str, pid: i32) {
        let item = self.0.entry(target.to_owned()).or_default();
        item.seen.insert(pid, Instant::now());
        if item.seen.len() > 16 {
            if let Some(old) = item
                .seen
                .iter()
                .min_by_key(|(_, time)| **time)
                .map(|(id, _)| *id)
            {
                item.seen.remove(&old);
            }
        }
    }

    pub(super) fn answer(
        &mut self,
        target: &str,
        code: &str,
        pid: i32,
    ) -> Result<Value, &'static str> {
        let item = self.0.get_mut(target).ok_or(INVALID)?;
        if !matches!(&item.pending, Some((expected, since)) if code == expected && since.elapsed() < WAIT)
        {
            return Err(INVALID);
        }
        item.pending = None;
        item.passed = Some(Instant::now());
        self.observe(target, pid);
        Ok(json!({"connectionTest":"passed","connector":target}))
    }

    fn snapshot(&self, alive: impl Fn(i32) -> bool) -> Value {
        let mut rows = serde_json::Map::new();
        for (target, item) in &self.0 {
            let latest = item.seen.values().max();
            let running = item
                .seen
                .iter()
                .filter(|(pid, _)| alive(**pid))
                .map(|(_, t)| t)
                .max();
            let status = match (running, latest) {
                (Some(at), _) if at.elapsed() < RECENT => "active",
                (Some(_), _) => "idle",
                (None, Some(_)) => "offline",
                _ => "unknown",
            };
            let mut row = json!({
                "status":status,
                "age":running.or(latest).map(|t| t.elapsed().as_secs()),
                "passedAgo":item.passed.map(|t| t.elapsed().as_secs())
            });
            if let Some((code, since)) = &item.pending {
                let left = WAIT.saturating_sub(since.elapsed());
                row["expired"] = json!(left.is_zero());
                if !left.is_zero() {
                    row["code"] = json!(code);
                    row["secondsLeft"] = json!(left.as_secs().max(1));
                }
            }
            rows.insert(target.clone(), row);
        }
        Value::Object(rows)
    }

    pub(super) fn view(&self) -> Value {
        self.snapshot(peer::helper_running)
    }
}

#[tauri::command]
pub fn mission_connections(
    window: WebviewWindow,
    hub: State<'_, Hub>,
    target: Option<String>,
) -> Result<Value, &'static str> {
    if !approvals::trusted_window(&window) || window.try_state::<Ready>().is_none() {
        return Err(OFFLINE);
    }
    let mut monitor = hub.2.lock().map_err(|_| OFFLINE)?;
    if let Some(target) = target {
        if !matches!(target.as_str(), "codex" | "claude")
            && window.try_state::<LinkReady>().is_none()
        {
            return Err(OFFLINE);
        }
        monitor.start(&target)?;
    }
    Ok(json!({"connectors":monitor.view(),
        "grokBotInstalled":std::path::Path::new("/Applications/Grok Bot.app").is_dir(),
        "command":std::env::current_exe().map_err(|_| OFFLINE)?}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn challenges_are_single_use_timed_and_per_connector() {
        let mut m = Monitor::default();
        for bad in ["grokbot", "devin-2", "other"] {
            assert!(m.start(bad).is_err());
        }
        for name in [
            "codex",
            "claude",
            "antigravity",
            "devin",
            "copilot",
            "desktop",
            "cursor",
            "gemini",
            "grok",
        ] {
            m.start(name).unwrap();
            let code = m.snapshot(|_| true)[name]["code"]
                .as_str()
                .unwrap()
                .to_owned();
            m.start(name).unwrap();
            assert!(m.answer(name, &code, 1).is_err());
            let code = m.snapshot(|_| true)[name]["code"]
                .as_str()
                .unwrap()
                .to_owned();
            assert!(m
                .answer(if name == "codex" { "claude" } else { "codex" }, &code, 1)
                .is_err());
            assert_eq!(
                m.answer(name, &code, 2).unwrap(),
                json!({"connectionTest":"passed","connector":name})
            );
            assert!(m.answer(name, &code, 2).is_err());
            assert!(!m.view().to_string().contains(&code));
        }
        m.start("codex").unwrap();
        let (code, since) = m.0.get_mut("codex").unwrap().pending.as_mut().unwrap();
        *since -= WAIT;
        let code = code.clone();
        assert!(m.answer("codex", &code, 2).is_err());
        let expired = m.view();
        assert_eq!(expired["codex"]["expired"], true);
        assert!(expired["codex"]["code"].is_null());
    }

    #[test]
    fn presence_is_distinct_from_a_passed_test_and_accounts_for_multiple_helpers() {
        let mut m = Monitor::default();
        m.start("devin").unwrap();
        m.observe("devin", 3);
        m.observe("devin", 4);
        let v = m.snapshot(|pid| pid == 3);
        assert_eq!(v["devin"]["status"], "active");
        assert!(v["devin"]["passedAgo"].is_null());
        assert!(v["devin"]["code"].is_string());
        *m.0.get_mut("devin").unwrap().seen.get_mut(&3).unwrap() -= RECENT;
        assert_eq!(m.snapshot(|p| p == 3)["devin"]["status"], "idle");
        assert_eq!(m.snapshot(|_| false)["devin"]["status"], "offline");
    }
}
