//! Migration for live, pre-refresh connectors in local macOS builds.
//! Pins are baked into the recovery build. No runtime file, environment variable
//! or MCP argument can add a trusted process. Regular builds have no pins.
use super::{peer, Chat, Rooms};
use sha2::{Digest, Sha256};
use std::os::unix::net::UnixStream;

const PINS: Option<&str> = option_env!("AGENT_CREW_RECOVERY_PINS");

#[derive(Clone, Copy)]
pub(super) struct SavedSeat(&'static str);

impl SavedSeat {
    fn matches(&self, room: &str, chat: &Chat) -> bool {
        let s = &chat.session;
        let key = [room, &s.provider, &s.id, &s.cwd].join("\0");
        self.0 == format!("{:x}", Sha256::digest(key.as_bytes()))
    }

    // Check under the same lock as process(). A seat cannot follow its owner
    // into a different crew. After handoff, a newer connector wins.
    pub(super) fn allows(&self, rooms: &Rooms, chat: &Chat, action: &str) -> bool {
        if matches!(action, "invite" | "join" | "decline" | "leave") {
            return false;
        }
        rooms.0.iter().any(|room| {
            room.ready()
                && self.matches(&room.id, chat)
                && room.members.iter().any(|m| {
                    m.chat.session == chat.session
                        && if m.connected {
                            m.chat == *chat
                        } else {
                            room.paused && matches!(action, "check" | "test_connection")
                        }
                })
        })
    }
}

fn pin(pins: &'static str, identity: &str) -> Option<(&'static str, SavedSeat)> {
    pins.split(';').find_map(|entry| {
        let (key, values) = entry.split_once(':')?;
        let (hash, seat) = values.split_once(':')?;
        (identity == key
            && hash.len() == 40
            && seat.len() == 64
            && hash
                .bytes()
                .chain(seat.bytes())
                .all(|c| c.is_ascii_hexdigit()))
        .then_some((hash, SavedSeat(seat)))
    })
}

#[cfg(target_os = "macos")]
fn verified(pid: i32) -> Option<(i32, SavedSeat)> {
    let pins = PINS?;
    let info = peer::process_info(pid)?;
    let identity = format!(
        "{},{},{},{}",
        pid, info.pbi_ppid, info.pbi_start_tvsec, info.pbi_start_tvusec
    );
    let (hash, seat) = pin(pins, &identity)?;
    let requirement = format!(r#"identifier "com.sizo.agentcrew" and cdhash H"{hash}""#);
    if !peer::valid_code(pid, &requirement) {
        return None;
    }
    Some((info.pbi_ppid as i32, seat))
}

#[cfg(not(target_os = "macos"))]
fn verified(_: i32) -> Option<(i32, SavedSeat)> {
    None
}

pub(super) fn running(pid: i32) -> bool {
    peer::helper_running(pid) || verified(pid).is_some()
}

type Peer = (&'static str, i32, i32, Option<SavedSeat>);
pub(super) fn mission_peer(socket: &UnixStream) -> Option<Peer> {
    if let Some((provider, parent, pid)) = peer::provider_process(socket) {
        return Some((provider, parent, pid, None));
    }
    #[cfg(target_os = "macos")]
    if PINS.is_some() {
        let pid = peer::peer_pid(socket)?;
        let (parent, seat) = verified(pid)?;
        let provider = peer::signed_parent(parent)?;
        return Some((provider, parent, pid, Some(seat)));
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rooms::{state::Room, tests::paired, Action};

    #[test]
    fn recovery_requires_the_original_process_and_strict_code_hash() {
        let identity = "5,6,100,500";
        let hash = "1".repeat(40);
        let seat = "2".repeat(64);
        let pins = Box::leak(format!("{identity}:{hash}:{seat}").into_boxed_str());
        assert_eq!(pin(pins, identity).unwrap().0, hash);
        for other in [
            "1,6,100,500",
            "5,0,100,500",
            "5,6,101,500",
            "5,6,100,501",
            "",
        ] {
            assert!(pin(pins, other).is_none());
        }
        for bad in ["", "5,6,100,500:00:aa", "5,6,100,500:123:456"] {
            assert!(pin(bad, identity).is_none());
        }
        let invalid = Box::leak(format!("{identity}:{}:{seat}", "g".repeat(40)).into_boxed_str());
        assert!(pin(invalid, identity).is_none());
    }

    #[test]
    fn only_the_exact_restored_seat_can_reconnect_and_never_take_over_a_replacement() {
        let (mut rooms, c, w) = paired();
        rooms.0[0] = Room::restore(rooms.0[0].saved().unwrap()).unwrap();
        let key = [&rooms.0[0].id, "codex", "codex-session", "/tmp"].join("\0");
        let seat = SavedSeat(Box::leak(
            format!("{:x}", Sha256::digest(key.as_bytes())).into_boxed_str(),
        ));
        assert!(seat.allows(&rooms, &c, "check"));
        assert!(seat.allows(&rooms, &c, "test_connection"));
        assert!(!seat.allows(&rooms, &w, "check"));
        assert!(!seat.allows(&rooms, &c, "update"));
        let mut other = c.clone();
        other.session.cwd = "/different".into();
        assert!(!seat.allows(&rooms, &other, "check"));
        other = c.clone();
        other.session.id.push('2');
        assert!(!seat.allows(&rooms, &other, "check"));
        let _ = rooms.process(
            &c,
            "back".into(),
            Action {
                action: "check".into(),
                ..Default::default()
            },
        );
        assert!(rooms.0[0].paused);
        assert!(rooms.0[0]
            .members
            .iter()
            .any(|m| m.connected && m.chat == c));
        for action in ["invite", "join", "leave", "decline"] {
            assert!(!seat.allows(&rooms, &c, action));
        }
        rooms.0[0].members[0].chat.helper += 1;
        assert!(!seat.allows(&rooms, &c, "check"));
        rooms.0[0].members[0].chat.helper -= 1;
        rooms.0[0].id.push('0');
        assert!(!seat.allows(&rooms, &c, "check"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn local_recovery_pins_match_only_live_signed_clients() {
        assert!(verified(std::process::id() as i32).is_none());
        if let Some(pins) = PINS {
            for entry in pins.split(';') {
                let pid = entry.split(',').next().unwrap().parse().unwrap();
                let (parent, _) = verified(pid).expect("the selected client must still be running");
                assert!(peer::signed_parent(parent).is_some());
                assert!(!peer::helper_running(pid));
            }
        }
    }
}
