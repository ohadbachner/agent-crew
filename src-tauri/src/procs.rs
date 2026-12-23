//! Match Claude's per-process session registry to live Claude Code processes.
use once_cell::sync::Lazy;
use regex::Regex;
use serde::Deserialize;
use std::collections::HashMap;
use std::process::Command;

#[derive(Clone, Copy, Debug, Default)]
pub struct LiveSession {
    pub pid: Option<u32>,
    pub working_since: Option<i64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    pid: u32,
    session_id: String,
    proc_start: String,
    status: Option<String>,
    status_updated_at: Option<i64>,
}

pub fn running_claude_sessions() -> HashMap<String, LiveSession> {
    // Claude stores procStart in UTC. Compare it too, since macOS reuses PIDs.
    let Ok(o) = Command::new("ps")
        .env("TZ", "UTC")
        .env("LC_ALL", "C")
        .args(["-axww", "-o", "pid=,ucomm=,lstart=,command="])
        .output()
    else {
        return HashMap::new();
    };
    let registry = dirs::home_dir().map(|h| h.join(".claude/sessions"));
    sessions(&String::from_utf8_lossy(&o.stdout), |pid| {
        let file = registry.as_ref()?.join(format!("{pid}.json"));
        let meta = file.symlink_metadata().ok()?;
        if !meta.is_file() || meta.len() > 64 * 1024 {
            return None;
        }
        serde_json::from_slice(&std::fs::read(file).ok()?).ok()
    })
}

fn sessions(ps: &str, read: impl Fn(u32) -> Option<Record>) -> HashMap<String, LiveSession> {
    static ID: Lazy<Regex> =
        Lazy::new(|| Regex::new(r"^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$").unwrap());
    let mut out = HashMap::new();
    for line in ps.lines() {
        let mut cols = line.split_whitespace();
        let Some(pid) = cols.next().and_then(|p| p.parse::<u32>().ok()) else {
            continue;
        };
        // The standalone installer names the executable after its version.
        // Only accept those names alongside a matching live registry record.
        let name = cols.next().unwrap_or("");
        static VERSION: Lazy<Regex> = Lazy::new(|| Regex::new(r"^\d+\.\d+\.\d+$").unwrap());
        if name != "claude" && !VERSION.is_match(name) {
            continue;
        }
        let start = cols.by_ref().take(5).collect::<Vec<_>>();
        if let Some(r) = read(pid).filter(|r| {
            r.pid == pid
                && ID.is_match(&r.session_id)
                && start.len() == 5
                && r.proc_start.split_whitespace().eq(start)
        }) {
            let working_since = match r.status.as_deref() {
                Some("busy" | "working" | "running" | "active") => r.status_updated_at,
                _ => None,
            };
            // Duplicate owners are observable, but not valid routing targets.
            let live = out.entry(r.session_id).and_modify(|live: &mut LiveSession| live.pid = None)
                .or_insert(LiveSession { pid: Some(pid), working_since: None });
            live.working_since = live.working_since.max(working_since);
            continue;
        }

        if name != "claude" {
            continue;
        }
        // Older versions may expose only a session flag. Process presence is
        // evidence of an open session, never of an active turn.
        while let Some(arg) = cols.next() {
            let (flag, value) = arg.split_once('=').unwrap_or((arg, ""));
            if matches!(flag, "--resume" | "--session-id") {
                let id = if value.is_empty() {
                    cols.next().unwrap_or("")
                } else {
                    value
                };
                if ID.is_match(id) {
                    out.entry(id.to_string()).or_default();
                    break;
                }
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "11223344-1111-4444-abcd-112233445566";
    const PS: &str = "42 claude Mon Dec  7 10:00:00 2026 /path with spaces/claude";

    fn record() -> Record {
        serde_json::from_value(serde_json::json!({
            "sessionId": ID, "pid": 42, "procStart": "Mon Dec 7 10:00:00 2026",
            "status": "busy", "statusUpdatedAt": 120
        }))
        .unwrap()
    }

    #[test]
    fn tracks_live_sessions_without_resume_flags_and_ignores_reused_pids() {
        assert_eq!(
            sessions(PS, |_| Some(record()))[ID].working_since,
            Some(120)
        );
        let idle = sessions(PS, |_| {
            Some(Record {
                status: Some("idle".into()),
                ..record()
            })
        });
        assert_eq!(idle[ID].working_since, None);
        for wrong in [
            PS.replace("42", "43"),
            PS.replace("10:00", "10:01"),
            PS.replace("claude", "sh"),
        ] {
            assert!(sessions(&wrong, |_| Some(record())).is_empty());
        }
    }

    #[test]
    fn versioned_native_cli_requires_a_matching_record() {
        let ps = PS.replace("42 claude ", "42 2.1.354 ");
        assert_eq!(sessions(&ps, |_| Some(record()))[ID].pid, Some(42));
        assert!(sessions(&format!("{ps} --resume {ID}"), |_| None).is_empty());
    }

    #[test]
    fn two_processes_with_the_same_session_are_not_a_message_target() {
        let ps = format!("{PS}\n{}", PS.replacen("42", "43", 1));
        let live = sessions(&ps, |pid| Some(Record { pid, ..record() }));
        assert_eq!(live[ID].pid, None);
        assert_eq!(live[ID].working_since, Some(120));
    }

    #[test]
    fn legacy_session_flags_show_presence_only() {
        for flag in ["--resume ", "--session-id="] {
            assert_eq!(
                sessions(&format!("{PS} {flag}{ID}"), |_| None)[ID].working_since,
                None
            );
        }
        assert!(sessions(
            &format!("9 sh Mon Dec 7 10:00:00 2026 echo claude --resume {ID}"),
            |_| None
        )
        .is_empty());
    }
}
