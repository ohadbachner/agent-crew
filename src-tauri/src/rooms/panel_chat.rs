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

fn is_current(current: Option<&str>) -> bool {
    matches!(current, Some("page" | "true" | "location"))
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

const LINK: &str = "Link this Codex chat";
const CHANGED: &str = "Chat is changing";

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
struct Row {
    pid: i32,
    window: i64,
    navigation: i64,
    button: i64,
}

// A local display preference only. No re-pairing, persistence or new authority.
// Scope it to the lifetime of this app, host window and native sidebar tree.
#[derive(Default)]
struct Links {
    pending: Option<(Row, String)>,
    saved: Vec<(Row, String, String)>,
}

impl Links {
    fn begin(&mut self, row: Row) -> String {
        if let Some((last, token)) = &self.pending {
            if *last == row {
                return token.clone();
            }
        }
        let token = format!("{:032x}", rand::random::<u128>());
        self.pending = Some((row, token.clone()));
        token
    }

    fn remember(
        &mut self,
        row: Row,
        token: &str,
        room: String,
        id: String,
    ) -> Result<(), &'static str> {
        if !self
            .pending
            .as_ref()
            .is_some_and(|(r, t)| *r == row && t == token)
        {
            return Err(CHANGED);
        }
        self.pending = None;
        self.saved.retain(|(r, _, s)| *r != row && s != &id);
        if self.saved.len() >= 128 {
            self.saved.remove(0);
        }
        self.saved.push((row, room, id));
        Ok(())
    }

    fn resolve(&self, row: Row, rooms: &Rooms) -> Result<String, &'static str> {
        let (_, room, id) = self.saved.iter().find(|(r, _, _)| *r == row).ok_or(LINK)?;
        if matching_room(rooms, "codex", id) != Some(room.as_str()) {
            return Err(LINK);
        }
        Ok(id.clone())
    }
}

enum Source {
    Direct(&'static str, String),
    Button(Row),
}

static LINKS: std::sync::LazyLock<std::sync::Mutex<Links>> =
    std::sync::LazyLock::new(Default::default);

impl Source {
    fn resolve(self, rooms: &Rooms) -> Result<(&'static str, String), &'static str> {
        match self {
            Self::Direct(provider, id) => Ok((provider, id)),
            Self::Button(row) => Ok((
                "codex",
                LINKS.lock().map_err(|_| UNKNOWN)?.resolve(row, rooms)?,
            )),
        }
    }
}

#[tauri::command]
pub async fn panel_codex_link(
    window: WebviewWindow,
    hub: State<'_, Hub>,
    token: Option<String>,
    room: Option<String>,
    seat: Option<String>,
    clear: Option<bool>,
) -> Result<String, &'static str> {
    if window.label() != "mini" || !crate::windows::panel_open() {
        return Err(UNKNOWN);
    }
    if clear == Some(true) {
        *LINKS.lock().map_err(|_| UNKNOWN)? = Links::default();
        return Ok(String::new());
    }
    #[cfg(not(target_os = "macos"))]
    return Err(UNKNOWN);
    #[cfg(target_os = "macos")]
    {
        let Source::Button(row) = tauri::async_runtime::spawn_blocking(mac::selection)
            .await
            .map_err(|_| UNKNOWN)??
        else {
            return Err(CHANGED);
        };
        let rooms = hub.0.lock().map_err(|_| UNKNOWN)?;
        let mut links = LINKS.lock().map_err(|_| UNKNOWN)?;
        if links.resolve(row, &rooms).is_ok() {
            return Err(CHANGED);
        }
        let Some(token) = token else {
            return Ok(links.begin(row));
        };
        let room = room.ok_or(UNKNOWN)?;
        let seat = seat.ok_or(UNKNOWN)?;
        let id = &rooms
            .0
            .iter()
            .find(|r| r.id == room)
            .and_then(|r| {
                r.members
                    .iter()
                    .find(|m| m.name == seat && m.chat.session.provider == "codex")
            })
            .ok_or(UNKNOWN)?
            .chat
            .session
            .id;
        if matching_room(&rooms, "codex", id) != Some(room.as_str()) {
            return Err(UNKNOWN);
        }
        links.remember(row, &token, room, id.clone())?;
        Ok(String::new())
    }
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
        let source = tauri::async_runtime::spawn_blocking(mac::selection)
            .await
            .map_err(|_| UNKNOWN)??;
        let rooms = hub.0.lock().map_err(|_| UNKNOWN)?;
        let (provider, id) = source.resolve(&rooms)?;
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
        fn AXUIElementCopyParameterizedAttributeValue(
            el: CFTypeRef,
            name: CFStringRef,
            params: CFTypeRef,
            out: *mut CFTypeRef,
        ) -> i32;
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

    // Ask Chromium for structural navigation controls. Never read an AXTitle,
    // AXValue, message, input or arbitrary link from the conversation.
    fn search(node: &CFType, key: &str) -> Result<Vec<CFType>, &'static str> {
        use core_foundation::{dictionary::CFDictionary, number::CFNumber};
        let params = CFDictionary::from_CFType_pairs(&[
            (CFString::new("AXSearchKey"), CFString::new(key).as_CFType()),
            (
                CFString::new("AXDirection"),
                CFString::new("AXDirectionNext").as_CFType(),
            ),
            (
                CFString::new("AXResultsLimit"),
                CFNumber::from(2048i32).as_CFType(),
            ),
        ]);
        let mut out = std::ptr::null();
        let name = CFString::new("AXUIElementsForSearchPredicate");
        unsafe {
            if AXUIElementCopyParameterizedAttributeValue(
                node.as_CFTypeRef(),
                name.as_concrete_TypeRef(),
                params.as_CFTypeRef(),
                &mut out,
            ) != 0
                || out.is_null()
            {
                return Err("Codex chat unavailable");
            }
            let children = CFType::wrap_under_create_rule(out)
                .downcast::<CFArray>()
                .ok_or(UNKNOWN)?;
            if children.len() >= 2048 {
                return Err("Codex chat unavailable");
            }
            Ok(children
                .iter()
                .map(|child| CFType::wrap_under_get_rule(*child))
                .collect())
        }
    }
    fn belongs(node: &CFType, parent: &CFType) -> bool {
        let mut current = node.clone();
        for _ in 0..32 {
            let Some(next) = attr(&current, "AXParent") else {
                return false;
            };
            if &next == parent {
                return true;
            }
            if !matches!(
                string(&next, "AXRole").as_deref(),
                Some(
                    "AXGroup"
                        | "AXList"
                        | "AXScrollArea"
                        | "AXSplitGroup"
                        | "AXRow"
                        | "AXOutline"
                        | "AXTabGroup"
                )
            ) || matches!(
                string(&next, "AXSubrole").as_deref(),
                Some(
                    "AXLandmarkMain"
                        | "AXDocumentArticle"
                        | "AXApplicationLog"
                        | "AXLandmarkNavigation"
                )
            ) {
                return false;
            }
            current = next;
        }
        false
    }
    fn node_id(node: &CFType) -> Result<i64, &'static str> {
        string(node, "ChromeAXNodeId")
            .and_then(|n| n.parse::<i64>().ok())
            .filter(|n| *n > 0)
            .ok_or("Codex chat unavailable")
    }
    fn selected(
        area: &CFType,
        host: crate::follow::ChatHost,
        window: Option<&str>,
    ) -> Result<Source, &'static str> {
        let mut hit = None;
        for nav in search(area, "AXLandmarkSearchKey")? {
            if string(&nav, "AXSubrole").as_deref() != Some("AXLandmarkNavigation")
                || !belongs(&nav, area)
            {
                continue;
            }
            for key in ["AXButtonSearchKey", "AXLinkSearchKey"] {
                for node in search(&nav, key)? {
                    let current = string(&node, "AXARIACurrent");
                    if !is_current(current.as_deref()) {
                        continue;
                    }
                    if !belongs(&node, &nav) || hit.is_some() {
                        return Err(CHANGED);
                    }
                    let src = match string(&node, "AXRole").as_deref() {
                        Some("AXLink") => {
                            let url = string(&node, "AXURL").ok_or(UNKNOWN)?;
                            Source::Direct("codex", codex_navigation(&[url], window)?)
                        }
                        Some("AXButton")
                            if current.as_deref() == Some("page")
                                && window.is_none_or(|v| v.is_empty() || shell(v)) =>
                        {
                            let classes = attr(&node, "AXDOMClassList")
                                .and_then(|x| x.downcast::<CFArray>())
                                .ok_or(UNKNOWN)?;
                            if !classes.iter().any(|v| {
                                unsafe { CFType::wrap_under_get_rule(*v) }
                                    .downcast::<CFString>()
                                    .is_some_and(|s| s.to_string() == "sidebar-item")
                            }) {
                                return Err(UNKNOWN);
                            }
                            Source::Button(Row {
                                pid: host.pid,
                                window: host.id,
                                navigation: node_id(&nav)?,
                                button: node_id(&node)?,
                            })
                        }
                        _ => return Err("Codex chat unavailable"),
                    };
                    hit = Some((node, src));
                }
            }
        }
        let (node, src) = hit.ok_or("Codex chat unavailable")?;
        if !is_current(string(&node, "AXARIACurrent").as_deref())
            || crate::follow::chat_host() != Some(host)
        {
            return Err(CHANGED);
        }
        Ok(src)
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

    pub(super) fn selection() -> Result<Source, &'static str> {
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
                return selected(area, host, string(&win, "AXDocument").as_deref());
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
        Ok(Source::Direct(provider, id))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const ID: &str = "01234567-abcd-4567-8901-abcdefabcdef";
    const CLI: &str = "11111111-abcd-4567-8901-abcdefabcdef";

    #[test]
    fn display_links_expire_on_changed_selection_window_or_crew() {
        let (mut rooms, codex, _) = super::super::tests::paired();
        let mut links = Links::default();
        let row = Row {
            pid: 10,
            window: 20,
            navigation: 30,
            button: 40,
        };
        let other = Row { button: 50, ..row };
        let id = codex.session.id;
        let room = rooms.0[0].id.clone();
        let token = links.begin(row);
        assert!(links
            .remember(other, &token, room.clone(), id.clone())
            .is_err());
        links
            .remember(row, &token, room.clone(), id.clone())
            .unwrap();
        assert!(links
            .remember(row, &token, room.clone(), id.clone())
            .is_err());
        assert_eq!(links.resolve(row, &rooms), Ok(id.clone()));
        for changed in [
            other,
            Row { pid: 12, ..row },
            Row { window: 22, ..row },
            Row {
                navigation: 32,
                ..row
            },
        ] {
            assert_eq!(links.resolve(changed, &rooms), Err(LINK));
        }
        let token = links.begin(other);
        links.remember(other, &token, room, id.clone()).unwrap();
        assert_eq!(links.resolve(row, &rooms), Err(LINK));
        assert_eq!(links.resolve(other, &rooms), Ok(id));
        rooms.0[0].id.push('1');
        assert_eq!(links.resolve(other, &rooms), Err(LINK));
    }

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
        assert!(is_current(Some("page")));

        assert!(!is_current(Some("false")));
        assert!(!is_current(None));
        assert!(!is_current(Some("step")));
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

#[cfg(all(test,target_os="macos"))]
#[test]
#[ignore="Requires a visible desktop chat and existing macOS Accessibility permission"]
fn live_navigation_metadata() {
    let now=std::time::Instant::now();
    match mac::selection().expect("Open a conversation first") {
        Source::Direct(provider,_)=>println!("Direct {provider}"),
        Source::Button(_)=>println!("Codex sidebar selection"),
    }
    println!("Navigation took {:?}",now.elapsed());
}
