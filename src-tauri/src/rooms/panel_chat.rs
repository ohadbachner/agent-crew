//! Opt-in panel routing. Only a matched, already joined room ID leaves Rust.
//! No window titles, message text, clipboard, screen captures or focus history.
use super::{Hub, Rooms};
use std::path::Path;
use tauri::{State, WebviewWindow};

const UNKNOWN: &str = "Cannot identify this chat";
const UNLINKED: &str = "No crew for this chat";

fn uuid(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_hexdigit(),
        })
}

fn route(provider: &str, url: &str) -> Option<String> {
    let prefixes: &[&str] = match provider {
        "claude" => &["https://claude.ai/epitaxy/local_"],
        "codex" => &[
            "app://-/local/",
            "app://-/threads/",
            "app://-/index.html#/local/",
            "codex://threads/",
        ],
        _ => return None,
    };
    let path = prefixes.iter().find_map(|s| url.strip_prefix(s))?;
    let id = path.split(['?', '#']).next()?.trim_end_matches('/');
    uuid(id).then(|| id.to_ascii_lowercase())
}

// Claude Desktop's local_ identifier is different from its Claude Code session.
// Read only the selected metadata record, never a transcript.
fn claude_session(root: &Path, local: &str) -> Option<String> {
    use std::os::unix::fs::MetadataExt;
    fn owned_dir(p: &Path) -> bool {
        p.symlink_metadata()
            .is_ok_and(|m| m.is_dir() && m.uid() == unsafe { libc::geteuid() })
    }
    if !uuid(local) || !owned_dir(root) {
        return None;
    }
    let name = format!("local_{local}");
    let mut found = None;
    for org in root.read_dir().ok()? {
        let org = org.ok()?.path();
        if !owned_dir(&org) {
            continue;
        }
        for account in org.read_dir().ok()? {
            let account = account.ok()?.path();
            if !owned_dir(&account) {
                continue;
            }
            let path = account.join(format!("{name}.json"));
            if !crate::session_files::owned_file(&path) {
                continue;
            }
            if found.is_some() || path.metadata().ok()?.len() > 4 * 1024 * 1024 {
                return None;
            }
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Mapping {
                session_id: String,
                cli_session_id: String,
            }
            let m: Mapping = serde_json::from_slice(&std::fs::read(&path).ok()?).ok()?;
            if m.session_id != name || !uuid(&m.cli_session_id) {
                return None;
            }
            found = Some(m.cli_session_id);
        }
    }
    found
}

fn matching_room<'a>(rooms: &'a Rooms, provider: &str, id: &str) -> Option<&'a str> {
    let mut hits = rooms.0.iter().filter(|room| {
        room.members
            .iter()
            .map(|m| &m.chat)
            .chain(room.architect.iter())
            .any(|chat| chat.session.provider == provider && chat.session.id == id)
    });
    let room = hits.next()?;
    hits.next().is_none().then_some(&room.id)
}

// Re-read the focused window inside the mutating command. A UI poll is
// advisory and cannot authorize sending an old draft into another crew.
pub(super) async fn verify(
    window: &WebviewWindow,
    hub: &State<'_, Hub>,
    expected: &str,
) -> Result<(), &'static str> {
    if panel_chat(window.clone(), hub.clone()).await? != expected {
        return Err("Chat changed. Check the crew and try again.");
    }
    Ok(())
}

#[tauri::command]
pub async fn panel_chat(
    window: WebviewWindow,
    hub: State<'_, Hub>,
) -> Result<String, &'static str> {
    if window.label() != "mini" || !crate::windows::panel_open() {
        return Err(UNKNOWN);
    }
    #[cfg(not(target_os = "macos"))]
    return Err(UNKNOWN);
    #[cfg(target_os = "macos")]
    {
        let (provider, id) = tauri::async_runtime::spawn_blocking(mac::selection)
            .await
            .map_err(|_| UNKNOWN)??;
        let rooms = hub.0.lock().map_err(|_| UNKNOWN)?;
        matching_room(&rooms, provider, &id)
            .map(str::to_owned)
            .ok_or(UNLINKED)
    }
}

#[cfg(target_os = "macos")]
mod mac {
    use super::*;
    use core_foundation::{
        array::CFArray,
        base::{CFType, CFTypeRef, TCFType},
        string::{CFString, CFStringRef},
        url::CFURL,
    };
    use core_graphics::geometry::{CGPoint, CGSize};
    use std::ffi::c_void;

    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        fn AXIsProcessTrusted() -> bool;
        fn AXUIElementCreateApplication(pid: i32) -> CFTypeRef;
        fn AXUIElementCopyAttributeValue(
            el: CFTypeRef,
            key: CFStringRef,
            out: *mut CFTypeRef,
        ) -> i32;
        fn AXUIElementSetMessagingTimeout(el: CFTypeRef, seconds: f32) -> i32;
        fn AXValueGetTypeID() -> usize;
        fn AXValueGetValue(el: CFTypeRef, kind: u32, value: *mut c_void) -> bool;
    }

    fn attr(el: &CFType, key: &str) -> Option<CFType> {
        let mut out = std::ptr::null();
        // Copy returns a retained CF object only on success.
        unsafe {
            if AXUIElementCopyAttributeValue(
                el.as_CFTypeRef(),
                CFString::new(key).as_concrete_TypeRef(),
                &mut out,
            ) != 0
                || out.is_null()
            {
                return None;
            }
            Some(CFType::wrap_under_create_rule(out))
        }
    }
    fn string(el: &CFType, key: &str) -> Option<String> {
        let v = attr(el, key)?;
        if let Some(url) = v.downcast::<CFURL>() {
            return Some(url.get_string().to_string());
        }
        Some(v.downcast::<CFString>()?.to_string())
    }
    fn bounds(el: &CFType) -> Option<crate::follow::Rect> {
        let p = attr(el, "AXPosition")?;
        let s = attr(el, "AXSize")?;
        let mut point = CGPoint::new(0., 0.);
        let mut size = CGSize::new(0., 0.);
        // AXValue types 1 and 2 are CGPoint and CGSize respectively.
        unsafe {
            if p.type_of() != AXValueGetTypeID()
                || s.type_of() != AXValueGetTypeID()
                || !AXValueGetValue(p.as_CFTypeRef(), 1, (&mut point as *mut CGPoint).cast())
                || !AXValueGetValue(s.as_CFTypeRef(), 2, (&mut size as *mut CGSize).cast())
            {
                return None;
            }
        }
        Some(crate::follow::Rect {
            x: point.x,
            y: point.y,
            w: size.width,
            h: size.height,
        })
    }
    fn document(el: &CFType, depth: u8, budget: &mut usize) -> Option<String> {
        if depth == 0 || *budget == 0 {
            return None;
        }
        *budget -= 1;
        match string(el, "AXRole")?.as_str() {
            "AXWebArea" => return string(el, "AXURL").or_else(|| string(el, "AXDocument")),
            "AXWindow" | "AXGroup" | "AXScrollArea" | "AXSplitGroup" => {}
            _ => return None,
        }
        let children = attr(el, "AXChildren")?.downcast::<CFArray>()?;
        for child in children.iter().take(16) {
            // AXChildren contains AXUIElements retained by the array.
            let item = unsafe { CFType::wrap_under_get_rule(*child) };
            if let Some(url) = document(&item, depth - 1, budget) {
                return Some(url);
            }
        }
        None
    }
    pub(super) fn selection() -> Result<(&'static str, String), &'static str> {
        let (pid, rect) = crate::follow::chat_host().ok_or(UNKNOWN)?;
        let exe = crate::approvals::peer::executable(pid).ok_or(UNKNOWN)?;
        let provider = if exe.ends_with("Claude.app/Contents/MacOS/Claude") {
            "claude"
        } else if exe.ends_with("ChatGPT.app/Contents/MacOS/ChatGPT")
            || exe.ends_with("Codex.app/Contents/MacOS/Codex")
        {
            "codex"
        } else {
            return Err(UNKNOWN);
        };
        // Never prompt or change a macOS permission from the polling loop.
        if !unsafe { AXIsProcessTrusted() } {
            return Err(
                "Allow Agent Crew in macOS Privacy & Security → Accessibility to follow chats",
            );
        }
        let app = unsafe {
            let v = AXUIElementCreateApplication(pid);
            if v.is_null() {
                return Err(UNKNOWN);
            }
            AXUIElementSetMessagingTimeout(v, 0.12);
            CFType::wrap_under_create_rule(v)
        };
        let win = attr(&app, "AXFocusedWindow").ok_or(UNKNOWN)?;
        if bounds(&win) != Some(rect) {
            return Err(UNKNOWN);
        }
        let url = document(&win, 8, &mut 32)
            .or_else(|| string(&win, "AXDocument"))
            .ok_or(UNKNOWN)?;
        let mut id = route(provider, &url).ok_or(UNKNOWN)?;
        if provider == "claude" {
            let root = dirs::home_dir()
                .ok_or(UNKNOWN)?
                .join("Library/Application Support/Claude/claude-code-sessions");
            id = claude_session(&root, &id).ok_or(UNKNOWN)?;
        }
        if crate::follow::chat_host() != Some((pid, rect)) {
            return Err(UNKNOWN);
        }
        Ok((provider, id))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const ID: &str = "01234567-abcd-4567-8901-abcdefabcdef";
    const CLI: &str = "11111111-abcd-4567-8901-abcdefabcdef";

    #[test]
    fn only_exact_host_routes_are_accepted() {
        let claude = format!("https://claude.ai/epitaxy/local_{ID}");
        assert_eq!(route("claude", &claude).as_deref(), Some(ID));
        assert_eq!(route("codex", &claude), None);
        assert_eq!(
            route("codex", &format!("app://-/local/{ID}?tab=code")).as_deref(),
            Some(ID)
        );
        for other in [
            "app://-/local/../../etc",
            "app://-/local/new",
            "https://other.invalid/",
        ] {
            assert!(route("codex", other).is_none());
        }
        assert!(route("codex", &format!("app://-/local/{ID}/other")).is_none());
        assert!(route("claude", &format!("https://example.com/?{claude}")).is_none());
    }

    #[test]
    fn local_claude_routes_require_unique_matching_metadata() {
        use std::fs;
        let root = std::env::temp_dir().join(format!("panel-chats-{:016x}", rand::random::<u64>()));
        let first = root.join("team/account");
        let other = root.join("team/other");
        fs::create_dir_all(&first).unwrap();
        fs::create_dir_all(&other).unwrap();
        let name = format!("local_{ID}.json");
        let file = first.join(&name);
        let record = serde_json::json!({"sessionId":format!("local_{ID}"),"cliSessionId":CLI});
        fs::write(&file, record.to_string()).unwrap();
        assert_eq!(claude_session(&root, ID).as_deref(), Some(CLI));
        assert_eq!(claude_session(&root, CLI), None);
        fs::copy(&file, other.join(&name)).unwrap();
        assert_eq!(claude_session(&root, ID), None);
        fs::remove_file(&file).unwrap();
        std::os::unix::fs::symlink(other.join(&name), &file).unwrap();
        fs::write(other.join(&name), record.to_string().replace(ID, CLI)).unwrap();
        assert_eq!(claude_session(&root, ID), None);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn same_project_and_goal_follow_the_exact_chat_without_repairing() {
        let (mut rooms, codex, claude) = super::super::tests::paired();
        let (mut second, _, _) = super::super::tests::paired();
        let mut other = second.0.pop().unwrap();
        for member in &mut other.members {
            member.chat.session.id.push_str("-other");
        }
        let first_id = rooms.0[0].id.clone();
        let second_id = other.id.clone();
        assert_ne!(first_id, second_id);
        rooms.0.push(other);
        for chat in [&codex, &claude] {
            let p = &chat.session.provider;
            let id = &chat.session.id;
            assert_eq!(matching_room(&rooms, p, id), Some(first_id.as_str()));
            assert_eq!(
                matching_room(&rooms, p, &format!("{id}-other")),
                Some(second_id.as_str())
            );
            assert_eq!(matching_room(&rooms, p, "unlinked"), None);
            assert_eq!(matching_room(&rooms, p, id), Some(first_id.as_str()));
        }
        assert_eq!(matching_room(&rooms, "claude", &codex.session.id), None);
        rooms.0[1].members[0].chat = codex.clone();
        assert_eq!(matching_room(&rooms, "codex", &codex.session.id), None);
    }
}
