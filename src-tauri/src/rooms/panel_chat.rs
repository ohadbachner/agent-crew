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
            "app://-/index.html#/threads/",
            "app://-/#/local/",
            "app://-/#/threads/",
            "codex://threads/",
        ],
        _ => return None,
    };
    let path = prefixes.iter().find_map(|s| url.strip_prefix(s))?;
    let id = path.split(['?', '#']).next()?.trim_end_matches('/');
    uuid(id).then(|| id.to_ascii_lowercase())
}

fn is_current(current: Option<&str>, selected: bool) -> bool {
    match current {
        Some("page" | "true" | "location") => true,
        None => selected,
        _ => false,
    }
}

fn shell(url: &str) -> bool {
    matches!(url, "app://-/" | "app://-/index.html")
}

// Only consider the host document. An embedded browser or an old window URL
// must never override a different top-level conversation.
fn chat_id(provider: &str, urls: &[String]) -> Result<String, &'static str> {
    let mut found = None;
    for url in urls.iter().filter(|url| !url.is_empty()) {
        if provider == "codex" && shell(url) {
            continue;
        }
        let id = route(provider, url).ok_or("Unrecognized chat address")?;
        if found.as_ref().is_some_and(|first| first != &id) {
            return Err("Chat is changing");
        }
        found = Some(id);
    }
    found.ok_or("No chat address")
}

// A landing page can stay fixed as the user switches threads. Require one
// current navigation link, and reject disagreement with a window route.
fn codex_navigation(selected: &[String], window: Option<&str>) -> Result<String, &'static str> {
    let url = match selected {
        [] => return Err("Codex chat unavailable"),
        [url] => url,
        _ => return Err("Chat is changing"),
    };
    let id = route("codex", url).ok_or("Codex chat unavailable")?;
    if let Some(address) = window.filter(|s| !s.is_empty() && !shell(s)) {
        if route("codex", address).as_ref() != Some(&id) {
            return Err("Chat is changing");
        }
    }
    Ok(id)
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
        boolean::CFBoolean,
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
        fn AXUIElementSetAttributeValue(el: CFTypeRef, key: CFStringRef, value: CFTypeRef) -> i32;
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
    // Electron exposes a native window before its Chromium tree exists.
    // Only ask the matching, trusted host process once, and wait for a new
    // poll. Never toggle it off under another assistive client.
    // https://www.electronjs.org/docs/latest/tutorial/accessibility/
    fn request_tree(app: &CFType, pid: i32, provider: &str) -> bool {
        static CLAUDE: std::sync::atomic::AtomicI32 = std::sync::atomic::AtomicI32::new(0);
        static CODEX: std::sync::atomic::AtomicI32 = std::sync::atomic::AtomicI32::new(0);
        let last = match provider {
            "claude" => &CLAUDE,
            "codex" => &CODEX,
            _ => return false,
        };
        if last.swap(pid, std::sync::atomic::Ordering::Relaxed) == pid {
            return false;
        }
        let key = CFString::new("AXManualAccessibility");
        // The value enables Electron's document tree for this process. It
        // cannot grant macOS access. AXIsProcessTrusted was checked above.
        unsafe {
            AXUIElementSetAttributeValue(
                app.as_CFTypeRef(),
                key.as_concrete_TypeRef(),
                CFBoolean::true_value().as_CFTypeRef(),
            ) == 0
        }
    }

    fn documents(el: &CFType, depth: u8, budget: &mut usize, areas: &mut Vec<CFType>) {
        if depth == 0 || *budget == 0 {
            return;
        }
        *budget -= 1;
        let Some(role) = string(el, "AXRole") else {
            return;
        };
        match role.as_str() {
            "AXWebArea" => {
                // Stop at the outer web area. Do not traverse conversation
                // contents, even when the client has its own browser panel.
                areas.push(el.clone());
                return;
            }
            "AXWindow" | "AXGroup" | "AXScrollArea" | "AXSplitGroup" | "AXLayoutArea"
            | "AXTabGroup" | "AXUnknown" => {}
            _ => return,
        }
        let Some(children) = attr(el, "AXChildren").and_then(|v| v.downcast::<CFArray>()) else {
            return;
        };
        for child in children.iter().take(24) {
            let item = unsafe { CFType::wrap_under_get_rule(*child) };
            documents(&item, depth - 1, budget, areas);
        }
    }

    // Some clients expose the active document only through the focused
    // element. Walk upwards using roles and parent pointers, never AXValue or
    // AXTitle. A nested browser is not a chat. Require the same host window.
    fn focused_document(app: &CFType, win: &CFType) -> Option<CFType> {
        let mut node = attr(app, "AXFocusedUIElement")?;
        let mut outer = None;
        for _ in 0..40 {
            if &node == win {
                return outer;
            }
            match string(&node, "AXRole")?.as_str() {
                "AXWindow" | "AXApplication" => return None,
                "AXWebArea" => outer = Some(node.clone()),
                _ => {}
            }
            node = attr(&node, "AXParent")?;
        }
        None
    }

    // A link in the conversation or an embedded browser cannot identify a
    // chat. Only use an explicit current item in the app's own navigation.
    fn selected_routes(area: &CFType) -> Result<Vec<String>, &'static str> {
        let deadline = std::time::Instant::now() + std::time::Duration::from_millis(250);
        let mut stack = vec![(area.clone(), 0, false)];
        let mut selected = Vec::new();
        let mut budget = 320;
        while let Some((node, depth, nav)) = stack.pop() {
            if budget == 0 || depth > 20 || std::time::Instant::now() > deadline {
                return Err("Codex chat unavailable");
            }
            budget -= 1;
            let role = string(&node, "AXRole").ok_or("Chat is changing")?;
            if depth > 0 && role == "AXWebArea" {
                continue;
            }
            if nav && role == "AXLink" {
                let current = string(&node, "AXARIACurrent");
                let active = attr(&node, "AXSelected")
                    .and_then(|value| value.downcast::<CFBoolean>())
                    .is_some_and(|b| b == CFBoolean::true_value());
                if is_current(current.as_deref(), active) {
                    let url = string(&node, "AXURL").ok_or("Codex chat unavailable")?;
                    selected.push(url);
                    if selected.len() > 1 {
                        break;
                    }
                }
                continue;
            }
            if !matches!(
                role.as_str(),
                "AXWebArea"
                    | "AXGroup"
                    | "AXList"
                    | "AXScrollArea"
                    | "AXSplitGroup"
                    | "AXRow"
                    | "AXOutline"
                    | "AXTabGroup"
            ) {
                continue;
            }
            let subrole = string(&node, "AXSubrole");
            let in_nav = match subrole.as_deref() {
                Some("AXLandmarkNavigation") => true,
                None
                | Some("AXUnknown")
                | Some("AXLandmarkComplementary")
                | Some("AXApplicationGroup") => nav,
                _ => continue,
            };
            let Some(children) = attr(&node, "AXChildren").and_then(|c| c.downcast::<CFArray>())
            else {
                continue;
            };
            if children.len() as usize + stack.len() > budget {
                return Err("Codex chat unavailable");
            }
            for child in children.iter() {
                let el = unsafe { CFType::wrap_under_get_rule(*child) };
                stack.push((el, depth + 1, in_nav));
            }
        }
        Ok(selected)
    }

    fn window(app: &CFType, host: crate::follow::ChatHost) -> Result<CFType, &'static str> {
        // The panel itself can have focus. In that case AppKit may expose
        // only the main window. Both paths require the same unique geometry.
        let win = attr(app, "AXFocusedWindow")
            .or_else(|| attr(app, "AXMainWindow"))
            .ok_or("No focused window")?;
        let frame = bounds(&win).ok_or("Window size unavailable")?;
        if !host.matches(frame) {
            return Err("Window mismatch");
        }
        Ok(win)
    }

    pub(super) fn selection() -> Result<(&'static str, String), &'static str> {
        let host = crate::follow::chat_host().ok_or(UNKNOWN)?;
        let pid = host.pid;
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
            AXUIElementSetMessagingTimeout(v, 0.5);
            CFType::wrap_under_create_rule(v)
        };
        let win = window(&app, host)?;
        let mut areas = Vec::new();
        documents(&win, 12, &mut 64, &mut areas);
        if areas.is_empty() {
            areas.extend(focused_document(&app, &win));
        }
        let mut urls = Vec::new();
        for area in &areas {
            for key in ["AXURL", "AXDocument"] {
                urls.extend(string(area, key).filter(|s| !s.is_empty()));
            }
        }
        if urls.is_empty() {
            urls.extend(string(&win, "AXDocument").filter(|s| !s.is_empty()));
        }
        let mut id = match chat_id(provider, &urls) {
            Ok(id) => id,
            Err("No chat address") if provider == "codex" && !urls.is_empty() => {
                let [area] = areas.as_slice() else {
                    return Err(UNKNOWN);
                };
                let selected = selected_routes(area)?;
                codex_navigation(&selected, string(&win, "AXDocument").as_deref())?
            }
            Err("No chat address") if urls.is_empty() => {
                if crate::follow::chat_host() != Some(host) {
                    return Err("Chat is changing");
                }
                if request_tree(&app, pid, provider) {
                    return Err("Checking chat address");
                }
                return Err(if provider == "claude" {
                    "Claude chat unavailable"
                } else {
                    "Codex chat unavailable"
                });
            }
            Err(error) => return Err(error),
        };
        if provider == "claude" {
            let root = dirs::home_dir()
                .ok_or(UNKNOWN)?
                .join("Library/Application Support/Claude/claude-code-sessions");
            id = claude_session(&root, &id).ok_or("Claude session unavailable")?;
        }
        if crate::follow::chat_host() != Some(host) {
            return Err("Chat is changing");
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
    fn host_documents_require_consistent_chat_ids_and_exact_origins() {
        let current = format!("app://-/local/{ID}");
        let other = format!("app://-/local/{CLI}");
        for url in [
            format!("app://-/#/local/{ID}"),
            format!("app://-/index.html#/threads/{ID}"),
        ] {
            assert_eq!(
                chat_id("codex", &[String::new(), url, current.clone()]).unwrap(),
                ID
            );
        }
        assert!(chat_id("codex", &[current.clone(), other]).is_err());
        assert!(chat_id(
            "codex",
            &[current.clone(), format!("https://other.invalid/{ID}")]
        )
        .is_err());
        assert!(chat_id("codex", &["app://-/index.html".into()]).is_err());
        assert!(chat_id("claude", &[current]).is_err());
        assert_eq!(
            chat_id("claude", &[format!("https://claude.ai/epitaxy/local_{ID}")]).unwrap(),
            ID
        );
    }

    #[test]
    fn codex_shell_follows_only_an_explicit_current_conversation() {
        let first = format!("app://-/local/{ID}");
        let second = format!("app://-/threads/{CLI}");
        assert!(is_current(Some("page"), false));
        assert!(is_current(None, true));
        assert!(!is_current(Some("false"), true));
        assert!(!is_current(None, false));
        assert!(!is_current(Some("step"), false));
        for base in ["app://-/", "app://-/index.html"] {
            assert!(shell(base));
            let select = |url: &String| codex_navigation(std::slice::from_ref(url), Some(base));
            assert_eq!(select(&first).unwrap(), ID);
            assert_eq!(select(&second).unwrap(), CLI);
            assert!(codex_navigation(&[], Some(base)).is_err());
            assert!(codex_navigation(&[first.clone(), second.clone()], Some(base)).is_err());
            assert!(select(&format!("https://example.invalid/local/{ID}")).is_err());
            assert!(select(&format!("app://-/threads/{ID}/extra")).is_err());
            assert_eq!(select(&first).unwrap(), ID);
        }
        assert!(codex_navigation(&[], Some(&first)).is_err());
        assert!(codex_navigation(&[first], Some(&second)).is_err());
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
