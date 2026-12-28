//! Notify a single Grok Bot routine after an owner start or an authorized mission review.
//! The webhook is a doorbell only. Authorization still happens in pickup_link_work.
use super::*;
use std::fs;

const PREFIX: &str = "https://api2.cursor.sh/automations/webhook/";
const STORAGE: &str = "Check the private Grok Bot connection on this Mac.";
const CHANGED: &str = "Grok Bot changed or is busy. Check the crew and try again.";

#[derive(Serialize, Deserialize)]
struct Hook {
    url: String,
    key: String,
}

impl Hook {
    fn parse(url: &str, key: &str) -> Result<Self, &'static str> {
        let url = url.trim();
        let key = key
            .trim()
            .strip_prefix("Authorization: ")
            .unwrap_or(key.trim());
        let key = key.strip_prefix("Bearer ").unwrap_or(key).trim();
        // Only the canonical endpoint shown by the desktop app. No arbitrary
        // destinations, credentials in URLs, extra path segments or redirects.
        if !url.strip_prefix(PREFIX).is_some_and(|id| {
            id.len() == 36
                && id.bytes().enumerate().all(|(i, b)| {
                    if matches!(i, 8 | 13 | 18 | 23) {
                        b == b'-'
                    } else {
                        b.is_ascii_hexdigit()
                    }
                })
        }) {
            return Err("Copy the Webhook URL from the Grok Bot routine.");
        }
        if !(16..=1024).contains(&key.len())
            || !key
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-._~+/=".contains(&b))
        {
            return Err("Copy the Webhook key from the Grok Bot routine.");
        }
        Ok(Self {
            url: url.into(),
            key: key.into(),
        })
    }

    fn load(hash: [u8; 32]) -> Option<Self> {
        let bytes = store::read_bytes(&path(hash).ok()?, 2048).ok()??;
        let h: Self = serde_json::from_slice(&bytes).ok()?;
        Self::parse(&h.url, &h.key).ok()
    }

    fn request(self, task: u64) -> Option<reqwest::RequestBuilder> {
        // Reuse a warm connection for corrections. Credentials stay per request.
        static CLIENT: std::sync::LazyLock<Option<reqwest::Client>> =
            std::sync::LazyLock::new(|| {
                reqwest::Client::builder()
                    .retry(reqwest::retry::never())
                    .pool_idle_timeout(Duration::from_secs(120))
                    .https_only(true)
                    .redirect(reqwest::redirect::Policy::none())
                    .timeout(Duration::from_secs(12))
                    .build()
                    .ok()
            });
        Some(
            CLIENT
                .as_ref()?
                .post(self.url)
                .bearer_auth(self.key)
                .json(&json!({"taskId":task})),
        )
    }
}

fn path(hash: [u8; 32]) -> Result<PathBuf, &'static str> {
    let dir = dirs::cache_dir()
        .ok_or(STORAGE)?
        .join("com.sizo.agentcrew.bot");
    if !dir
        .symlink_metadata()
        .is_ok_and(|m| m.is_dir() && store::is_private(&m))
    {
        return Err(STORAGE);
    }
    Ok(dir.join(format!("{}.hook", bot::handle(hash))))
}

pub(super) fn forget(link: &Link) {
    if link.seat.app == App::Grokbot {
        if let Some(file) = link.seat.digest.and_then(|h| path(h).ok()) {
            let _ = fs::remove_file(file);
        }
    }
}

pub(super) fn enabled(link: &Link) -> bool {
    link.seat.app == App::Grokbot && link.seat.digest.and_then(Hook::load).is_some()
}

pub(in crate::rooms) fn configure(
    rooms: &mut Rooms,
    id: &str,
    handle: &str,
    settings: Option<(String, String)>,
) -> Result<(), &'static str> {
    let room = rooms.0.iter_mut().find(|r| r.id == id).ok_or(CHANGED)?;
    let link = room
        .links
        .iter_mut()
        .find(|l| l.seat.app == App::Grokbot)
        .ok_or(CHANGED)?;
    let hash = link
        .seat
        .digest
        .filter(|h| bot::handle(*h) == handle)
        .ok_or(CHANGED)?;
    let file = path(hash)?;
    if let Some((url, key)) = settings {
        if room.paused
            || link.pending().is_some()
            || link.work.entry().is_some()
            || !bot::available(hash)
        {
            return Err(CHANGED);
        }
        let hook = Hook::parse(&url, &key)?;
        store::write(
            &file,
            &serde_json::to_vec(&hook).map_err(|_| STORAGE)?,
            false,
        )
        .map_err(|_| STORAGE)?;
    } else if let Err(e) = fs::remove_file(file) {
        if e.kind() != io::ErrorKind::NotFound {
            return Err(STORAGE);
        }
    }
    // Force stale task drafts to review a delivery mode change.
    link.work.revision = None;
    link.work.ready();
    Ok(())
}

pub(in crate::rooms) struct Wake {
    room: String,
    hash: [u8; 32],
    task: u64,
    hook: Hook,
}

pub(in crate::rooms) fn pending(room: &Room) -> Option<&Link> {
    room.links.iter().find(|l| {
        !room.paused
            && l.seat.app == App::Grokbot
            && l.pending().is_none()
            && (l.work.by() == Some("you")
                || l.work
                    .by()
                    .zip(l.work.entry())
                    .is_some_and(|(by, id)| room.pending_review("grokbot", by, id)))
            && l.work.pending()
    })
}

pub(in crate::rooms) fn selected(
    rooms: &Rooms,
    id: &str,
    targets: &[(String, String)],
) -> Option<Wake> {
    if !targets.iter().any(|(app, _)| app == "grokbot") {
        return None;
    }
    let link = pending(rooms.0.iter().find(|r| r.id == id)?)?;
    if link.work.by() != Some("you") {
        return None;
    }
    build(id, link)
}

// Consume the same one-shot launch marker as a local provider job. A normal
// agent start, a check, or a restored task must never ring this webhook.
pub(in crate::rooms) fn take_review(rooms: &mut Rooms, chat: &Chat) -> Option<Wake> {
    let room = rooms
        .0
        .iter_mut()
        .find(|r| r.members.iter().any(|m| m.chat == *chat && m.connected))?;
    let link = pending(room)?;
    if link.work.by() == Some("you") {
        return None;
    }
    let link = room.links.iter_mut().find(|l| l.seat.app == App::Grokbot)?;
    if !link.work.take_launch() {
        return None;
    }
    build(&room.id, link)
}

fn build(id: &str, link: &Link) -> Option<Wake> {
    let hash = link.seat.digest?;
    Some(Wake {
        room: id.to_string(),
        hash,
        task: link.work.entry()?,
        hook: Hook::load(hash)?,
    })
}

impl Wake {
    pub(in crate::rooms) fn launch(self, hub: Hub) {
        tauri::async_runtime::spawn(async move {
            let Self {
                room,
                hash,
                task,
                hook,
            } = self;
            {
                let Ok(rooms) = hub.0.lock() else { return };
                let Some(link) = rooms.0.iter().find(|r| r.id == room).and_then(pending) else {
                    return;
                };
                if link.work.entry() != Some(task)
                    || link.seat.digest != Some(hash)
                    || !enabled(link)
                {
                    return;
                }
            }
            // No retries after an uncertain response. A 2xx acknowledges only
            // delivery. Only the paired connector can claim or finish a task.
            let response = match hook.request(task) {
                Some(req) => req.send().await.ok(),
                None => None,
            };
            let ok = response.as_ref().is_some_and(|r| r.status().is_success());
            {
                let Ok(mut rooms) = hub.0.lock() else { return };
                if let Some(link) = rooms.0.iter_mut().find(|r| r.id == room).and_then(|r| {
                    r.links.iter_mut().find(|l| {
                        l.seat.app == App::Grokbot
                            && l.seat.digest == Some(hash)
                            && l.work.entry() == Some(task)
                            && l.work.pending()
                    })
                }) {
                    link.work.wake = Some(ok);
                }
            }
            // Surface delivery as soon as headers arrive. Drain small acknowledgements
            // outside the rooms lock so HTTP/1 can return to the pool.
            if let Some(mut response) = response {
                let mut remaining = 8192;
                while let Ok(Some(chunk)) = response.chunk().await {
                    if chunk.len() >= remaining {
                        break;
                    }
                    remaining -= chunk.len();
                }
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_grok_desktop_webhook_with_safe_key() {
        let url = format!("{PREFIX}12345678-abcd-1234-abcd-123456789012");
        let key = "example-test-key-1234";
        for bad in [
            url.replace("https", "http"),
            url.replace(".sh/", ".sh.example/"),
            format!("{url}?secret"),
            format!("{url}/../"),
            format!("{PREFIX}other"),
        ] {
            assert!(Hook::parse(&bad, key).is_err());
        }
        for bad in ["", "short", "abcdefgh12345678\r\nX: x"] {
            assert!(Hook::parse(&url, bad).is_err());
        }
        let req = Hook::parse(&url, &format!("Authorization: Bearer {key}"))
            .unwrap()
            .request(77)
            .unwrap()
            .build()
            .unwrap();
        assert_eq!(req.url().as_str(), url);
        assert_eq!(req.headers()["authorization"], format!("Bearer {key}"));
        assert_eq!(req.body().unwrap().as_bytes().unwrap(), br#"{"taskId":77}"#);
    }
}
