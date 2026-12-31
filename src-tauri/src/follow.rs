//! Keeps the side panel attached to the Claude or Codex window in use.
//!
//! macOS lists the position and app name of open windows without a permission
//! prompt. Geometry uses neither titles nor contents. Optional conversation
//! matching is isolated in rooms/panel_chat.rs.

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl Rect {
    fn overlap(&self, o: &Rect) -> f64 {
        let w = (self.x + self.w).min(o.x + o.w) - self.x.max(o.x);
        let h = (self.y + self.h).min(o.y + o.h) - self.y.max(o.y);
        w.max(0.0) * h.max(0.0)
    }
}

/// Codex runs inside the ChatGPT app on newer versions.
const HOSTS: [&str; 3] = ["Claude", "ChatGPT", "Codex"];
pub(crate) const FOLDED: f64 = 56.0;
const NARROW: f64 = 160.0;
pub(crate) const OPEN: f64 = 246.0;
const WIDE: f64 = 388.0;
const MIN_HEIGHT: f64 = 320.0;
pub(crate) const TOP_OPEN: f64 = 112.0;
pub(crate) const TOP_FOLDED: f64 = 44.0;
pub(crate) const TOP_INSET: f64 = 560.0;
/// The page switches to its top layout above 400.
const TOP_MIN: f64 = 420.0;
const TITLE_BAR: f64 = 52.0;

#[derive(Clone, Debug)]
struct Window {
    pid: i32,
    id: i64,
    owner: String,
    own: bool,
    rect: Rect,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Front {
    Host(i64, Rect),
    /// One of our own windows is in front, so nothing should move.
    Own,
    Other,
}

/// Windows arrive front to back. A host still counts while it can be seen, so
/// working on a second display does not hide the panel.
fn front(windows: &[Window]) -> Front {
    for (i, w) in windows.iter().enumerate() {
        if w.own {
            continue;
        }
        let covered = |host: &Rect| {
            windows[..i].iter().any(|o| o.rect.overlap(host) > host.w * host.h / 2.0)
        };
        if HOSTS.contains(&w.owner.as_str()) && !covered(&w.rect) {
            return Front::Host(w.id, w.rect);
        }
    }
    // A dashboard on a different display cannot occlude the active host.
    if windows.first().is_some_and(|w| w.own) { Front::Own } else { Front::Other }
}

/// The side of the window the user picked.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) enum Edge {
    #[default]
    Right,
    Top,
}

impl Edge {
    pub(crate) fn parse(name: &str) -> Option<Self> {
        match name {
            "right" => Some(Self::Right),
            "top" => Some(Self::Top),
            _ => None,
        }
    }
}

/// The free strip on that side is too small for an open panel.
pub(crate) fn no_room(host: Rect, area: Rect, edge: Edge) -> bool {
    match edge {
        Edge::Right => area.x + area.w - (host.x + host.w).max(area.x) < NARROW,
        Edge::Top => host.y - area.y < TOP_OPEN,
    }
}

/// The user's fold choice wins. Without one, the panel folds when it is tight.
pub(crate) fn attach(host: Rect, area: Rect, edge: Edge, folded: Option<bool>) -> Rect {
    let folded = folded.unwrap_or(no_room(host, area, edge));
    match edge {
        Edge::Right => beside(host, area, folded),
        Edge::Top => above(host, area, folded),
    }
}

/// Flush against the window's right edge and as tall as it. The panel fills
/// the free strip up to the screen edge. Without one it sits just inside the
/// window's right edge.
fn beside(host: Rect, area: Rect, folded: bool) -> Rect {
    let edge = area.x + area.w;
    let right = (host.x + host.w).clamp(area.x, edge);
    let w = match folded {
        true => FOLDED,
        false if no_room(host, area, Edge::Right) => OPEN,
        false => (edge - right).min(WIDE),
    };
    let y = host.y.clamp(area.y, area.y + area.h);
    let bottom = (host.y + host.h).clamp(y, area.y + area.h);
    // A sliver of a window at the screen edge still gets a usable panel.
    let h = (bottom - y).max(MIN_HEIGHT.min(area.h));
    Rect {
        x: right.min(edge - w).max(area.x),
        y: y.min(area.y + area.h - h),
        w,
        h,
    }
}

/// Flush on top of the window and as wide as it. Most windows start right under
/// the menu bar. There it is a short centred bar inside the window, below the
/// title bar, so the window buttons stay free.
fn above(host: Rect, area: Rect, folded: bool) -> Rect {
    let h = if folded { TOP_FOLDED } else { TOP_OPEN };
    let left = host.x.clamp(area.x, area.x + area.w);
    let right = (host.x + host.w).clamp(left, area.x + area.w);
    let fits = host.y - area.y >= h;
    let w = if fits { right - left } else { (right - left).min(TOP_INSET) };
    let w = w.max(TOP_MIN).min(area.w);
    let y = if fits { host.y - h } else { host.y.max(area.y) + TITLE_BAR };
    Rect {
        x: (left + (right - left - w) / 2.0).clamp(area.x, area.x + area.w - w),
        y: y.min(area.y + area.h - h),
        w,
        h,
    }
}

#[derive(Debug, PartialEq)]
enum Step {
    Stay,
    Show(Rect),
    Hide,
}

/// A resized window counts once it holds still.
const SETTLE: u64 = 150;
/// Another app has to stay in front this long before the panel leaves or hides,
/// so agents that bring their windows forward do not throw it around.
const SWITCH: u64 = 1000;
const HIDE: u64 = 500;
/// After this long, windows that look shrunk really are that size.
const OVERVIEW: u64 = 10_000;

/// What the panel last did. It only ever moves when the window it follows does,
/// so the user can still drag it away.
#[derive(Default)]
struct Follow {
    at: Option<(i64, Rect)>,
    hidden: bool,
    next: Option<(Front, u64)>,
}

impl Follow {
    fn step(&mut self, front: Front, now: u64) -> Step {
        let delay = match (front, self.at) {
            (Front::Host(id, rect), Some(at)) if at == (id, rect) && !self.hidden => None,
            // Moving without a new size is a drag, which the panel follows live.
            (Front::Host(id, rect), Some((was, old))) if id == was => {
                Some(if (rect.w, rect.h) == (old.w, old.h) { 0 } else { SETTLE })
            }
            (Front::Host(..), Some(_)) => Some(if self.hidden { SETTLE } else { SWITCH }),
            (Front::Host(..), None) => Some(0),
            // Opened over another app, it stays until it has found a window.
            (Front::Other, Some(_)) if !self.hidden => Some(HIDE),
            _ => None,
        };
        let Some(delay) = delay else {
            self.next = None;
            return Step::Stay;
        };
        let since = match self.next {
            Some((next, since)) if next == front => since,
            _ => now,
        };
        self.next = Some((front, since));
        if now.saturating_sub(since) < delay {
            return Step::Stay;
        }
        self.next = None;
        match front {
            Front::Host(id, rect) => {
                (self.at, self.hidden) = (Some((id, rect)), false);
                Step::Show(rect)
            }
            _ => {
                self.hidden = true;
                Step::Hide
            }
        }
    }
}

/// Mission Control shrinks every window and reports the small sizes. The panel
/// must not chase them.
#[derive(Default)]
struct Overview {
    sizes: std::collections::HashMap<i64, (f64, f64)>,
    since: Option<u64>,
}

impl Overview {
    fn active(&mut self, windows: &[Window], gone: bool, now: u64) -> bool {
        // One window can be resized in proportion by hand. Two at once cannot.
        let shrunk = windows.iter().filter(|w| {
            self.sizes.get(&w.id).is_some_and(|&(width, height)| {
                let (x, y) = (w.rect.w / width, w.rect.h / height);
                x < 0.998 && y < 0.998 && (x - y).abs() < 0.01
            })
        });
        if gone || shrunk.count() >= 2 {
            let since = *self.since.get_or_insert(now);
            if now.saturating_sub(since) < OVERVIEW {
                return true;
            }
        }
        self.since = None;
        self.sizes = windows.iter().map(|w| (w.id, (w.rect.w, w.rect.h))).collect();
        false
    }
}

/// Open windows, and whether our own panel is among them.
#[cfg(target_os = "macos")]
fn windows() -> (Vec<Window>, bool) {
    use core_foundation::base::{CFType, TCFType};
    use core_foundation::dictionary::{CFDictionary, CFDictionaryRef};
    use core_foundation::number::CFNumber;
    use core_foundation::string::CFString;
    use core_graphics::geometry::CGRect;
    use core_graphics::window::{
        copy_window_info, kCGNullWindowID, kCGWindowListExcludeDesktopElements,
        kCGWindowListOptionOnScreenOnly,
    };
    let options = kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements;
    let Some(list) = copy_window_info(options, kCGNullWindowID) else {
        return (vec![], false);
    };
    let own = std::process::id() as i64;
    let mut panel = false;
    let windows = list
        .iter()
        .filter_map(|item| {
            // SAFETY: the window list holds dictionaries with string keys.
            let info: CFDictionary<CFString, CFType> =
                unsafe { TCFType::wrap_under_get_rule(*item as CFDictionaryRef) };
            let get = |key: &str| info.find(CFString::new(key));
            let number = |key: &str| get(key)?.downcast::<CFNumber>()?.to_i64();
            // Normal windows only. Panels, menus and the Dock use other layers.
            let layer = number("kCGWindowLayer")?;
            if layer != 0 {
                // Our menu bar icon sits on layer 25.
                panel |= (1..25).contains(&layer) && number("kCGWindowOwnerPID")? == own;
                return None;
            }
            let bounds = get("kCGWindowBounds")?.downcast::<CFDictionary>()?;
            let r = CGRect::from_dict_representation(&bounds)?;
            let rect = Rect { x: r.origin.x, y: r.origin.y, w: r.size.width, h: r.size.height };
            if rect.w < 300.0 || rect.h < 300.0 {
                return None;
            }
            Some(Window {
                pid: number("kCGWindowOwnerPID")?.try_into().ok()?,
                id: number("kCGWindowNumber")?,
                owner: get("kCGWindowOwnerName")?.downcast::<CFString>()?.to_string(),
                own: number("kCGWindowOwnerPID")? == own,
                rect,
            })
        })
        .collect();
    (windows, panel)
}

// Accessibility can report fractional points while WindowServer rounds to
// the display grid. Use the same process and a stable window number as well.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct ChatHost {
    pub pid: i32,
    pub(crate) id: i64,
    rect: Rect,
}

impl ChatHost {
    pub(crate) fn matches(self, other: Rect) -> bool {
        let r = self.rect;
        [(r.x, other.x), (r.y, other.y), (r.w, other.w), (r.h, other.h)]
            .iter().all(|(a, b)| (a - b).abs() <= 0.5)
    }
}

fn unique_chat_host(list: &[Window]) -> Option<ChatHost> {
    let Front::Host(id, rect) = front(list) else { return None };
    let host = list.iter().find(|w| w.id == id && w.rect == rect && HOSTS.contains(&w.owner.as_str()))?;
    let candidate = ChatHost { pid: host.pid, id, rect };
    if list.iter().any(|w| w.pid == host.pid && w.id != id && candidate.matches(w.rect)) {
        return None;
    }
    Some(candidate)
}

#[cfg(target_os = "macos")]
pub(crate) fn chat_host() -> Option<ChatHost> {
    unique_chat_host(&windows().0)
}

/// The agent window to attach to right now, for a panel that is just opening.
pub(crate) fn host() -> Option<Rect> {
    #[cfg(target_os = "macos")]
    if let Front::Host(_, rect) = front(&windows().0) {
        return Some(rect);
    }
    None
}

/// Checks a few times a second while the panel is open, and faster while the
/// window is being moved.
#[cfg(target_os = "macos")]
pub(crate) fn start<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    use std::time::Duration;
    let app = app.clone();
    std::thread::spawn(move || {
        let start = std::time::Instant::now();
        let mut follow = Follow::default();
        let mut overview = Overview::default();
        loop {
            let mut wait = 250;
            if crate::windows::panel_open() {
                let now = start.elapsed().as_millis() as u64;
                let (windows, panel) = windows();
                // Mission Control also takes the panel itself off the screen.
                let gone = follow.at.is_some() && !follow.hidden && !panel;
                let step = if overview.active(&windows, gone, now) {
                    follow.next = None;
                    Step::Stay
                } else {
                    follow.step(front(&windows), now)
                };
                match step {
                    Step::Show(host) => {
                        crate::windows::attach_panel(&app, host);
                        wait = 16;
                    }
                    Step::Hide => crate::windows::detach_panel(&app),
                    Step::Stay => {}
                }
                if follow.next.is_some() {
                    wait = 50;
                }
            } else {
                follow = Follow::default();
            }
            std::thread::sleep(Duration::from_millis(wait));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    const AREA: Rect = Rect { x: 0.0, y: 30.0, w: 1920.0, h: 1050.0 };
    fn rect(x: f64, y: f64, w: f64, h: f64) -> Rect {
        Rect { x, y, w, h }
    }
    fn window(owner: &str, rect: Rect) -> Window {
        Window { pid: 1, id: owner.len() as i64, owner: owner.into(), own: owner == "Agent Crew", rect }
    }

    #[test]
    fn chat_window_allows_rounding_but_rejects_ambiguous_or_replaced_windows() {
        let a = window("Claude", AREA);
        let host = unique_chat_host(&[a.clone()]).unwrap();
        assert!(host.matches(Rect { x: 0.5, h: 1049.5, ..AREA }));
        assert!(!host.matches(Rect { x: 4., ..AREA }));
        let other = Window { id: 42, ..a.clone() };
        assert_ne!(Some(host), unique_chat_host(&[other.clone()]));
        assert!(unique_chat_host(&[a, other]).is_none());
    }

    #[test]
    fn fills_the_strip_beside_the_window_or_folds_inside_it() {
        let strip = |w: f64, folded| attach(rect(0., 30., w, 992.), AREA, Edge::Right, folded);
        assert_eq!(strip(1532., None), rect(1532., 30., 388., 992.));
        assert_eq!(strip(1674., None), rect(1674., 30., 246., 992.));
        assert_eq!(strip(1760., None), rect(1760., 30., 160., 992.));
        // A wide strip leaves the rest of the screen alone.
        assert_eq!(strip(1000., None), rect(1000., 30., 388., 992.));
        // Too little room, or none.
        assert_eq!(strip(1800., None), rect(1800., 30., 56., 992.));
        assert_eq!(strip(1920., None), rect(1864., 30., 56., 992.));
        // The fold button wins in both cases.
        assert_eq!(strip(1920., Some(false)), rect(1674., 30., 246., 992.));
        assert_eq!(strip(1532., Some(true)), rect(1532., 30., 56., 992.));
    }

    #[test]
    fn stays_on_the_screen_of_the_window_it_follows() {
        let left = rect(-1920., 30., 1920., 1050.);
        assert_eq!(attach(rect(-1920., 30., 1674., 1050.), left, Edge::Right, None), rect(-246., 30., 246., 1050.));
        assert_eq!(attach(rect(900., 900., 1200., 900.), AREA, Edge::Right, None), rect(1864., 760., 56., 320.));
        assert_eq!(attach(rect(100., -50., 1400., 700.), AREA, Edge::Right, None), rect(1500., 30., 388., 620.));
    }

    #[test]
    fn sits_on_top_of_the_window_or_inside_it_under_the_menu_bar() {
        let top = |r, folded| attach(r, AREA, Edge::Top, folded);
        let low = rect(100., 200., 1400., 800.);
        assert_eq!(top(low, None), rect(100., 88., 1400., 112.));
        assert_eq!(top(low, Some(true)), rect(100., 156., 1400., 44.));
        // Room for the folded bar only.
        let near = rect(100., 90., 1400., 800.);
        assert_eq!(top(near, None), rect(100., 46., 1400., 44.));
        assert_eq!(top(near, Some(false)), rect(520., 142., 560., 112.));
        // Right under the menu bar, the title bar stays free.
        let full = rect(0., 30., 1920., 1050.);
        assert_eq!(top(full, None), rect(680., 82., 560., 44.));
        assert_eq!(top(full, Some(false)), rect(680., 82., 560., 112.));
    }

    #[test]
    fn the_top_bar_never_leaves_the_screen() {
        for x in [-700., 0., 900., 1700.] {
            for y in [-50., 30., 75., 200., 1060.] {
                for w in [300., 900., 2400.] {
                    for folded in [None, Some(true), Some(false)] {
                        let r = attach(rect(x, y, w, 700.), AREA, Edge::Top, folded);
                        assert!(r.x >= AREA.x && r.x + r.w <= AREA.x + AREA.w, "{r:?}");
                        assert!(r.y >= AREA.y && r.y + r.h <= AREA.y + AREA.h, "{r:?}");
                        assert!(r.w > 400. && r.h <= 160., "{r:?}");
                    }
                }
            }
        }
        assert_eq!(Edge::parse("top"), Some(Edge::Top));
        assert_eq!(Edge::parse("right"), Some(Edge::Right));
        assert_eq!(Edge::parse("left"), None);
    }

    #[test]
    #[cfg(target_os = "macos")]
    #[ignore = "reads the windows open on this Mac"]
    fn finds_open_agent_windows() {
        let open = windows().0;
        let hosts = open.iter().filter(|w| HOSTS.contains(&w.owner.as_str())).count();
        println!("{hosts} agent windows, front {:?}", front(&open));
        assert!(hosts > 0);
    }

    #[test]
    fn follows_the_agent_window_in_use_and_nothing_else() {
        let (claude, codex) = (rect(-1920., 30., 1674., 1050.), rect(0., 30., 1920., 992.));
        let list = [window("ChatGPT", codex), window("Claude", claude)];
        assert_eq!(front(&list), Front::Host(7, codex));
        let list = [window("Claude", claude), window("ChatGPT", codex)];
        assert_eq!(front(&list), Front::Host(6, claude));
        // Safari covers Codex, while Claude is still visible beside it.
        let list = [window("Safari", codex), window("ChatGPT", codex), window("Claude", claude)];
        assert_eq!(front(&list), Front::Host(6, claude));
        assert_eq!(front(&list[..2]), Front::Other);
        assert_eq!(front(&[window("Agent Crew", codex), window("Claude", claude)]), Front::Host(6, claude));
        assert_eq!(front(&[window("Agent Crew", codex), window("ChatGPT", codex)]), Front::Own);
        assert_eq!(front(&[window("Claude Duet", claude)]), Front::Other);
        assert_eq!(front(&[]), Front::Other);
    }

    #[test]
    fn moves_only_with_the_window_and_returns_after_another_app() {
        let (a, b) = (rect(0., 30., 1500., 900.), rect(50., 30., 1500., 900.));
        let mut f = Follow::default();
        assert_eq!(f.step(Front::Other, 0), Step::Stay);
        assert_eq!(f.step(Front::Host(1, a), 0), Step::Show(a));
        assert_eq!(f.step(Front::Host(1, a), 10), Step::Stay);
        assert_eq!(f.step(Front::Own, 20), Step::Stay);
        // A drag is followed at once.
        assert_eq!(f.step(Front::Host(1, b), 30), Step::Show(b));
        assert_eq!(f.step(Front::Other, 100), Step::Stay);
        assert_eq!(f.step(Front::Other, 600), Step::Hide);
        assert_eq!(f.step(Front::Other, 2000), Step::Stay);
        assert_eq!(f.step(Front::Host(1, b), 2100), Step::Show(b));
    }

    #[test]
    fn a_resized_window_counts_once_it_holds_still() {
        let size = |w| Front::Host(1, rect(0., 30., w, 900.));
        let mut f = Follow::default();
        f.step(size(1500.), 0);
        for (i, w) in [1400., 1300., 1200.].into_iter().enumerate() {
            assert_eq!(f.step(size(w), 100 * (i as u64 + 1)), Step::Stay);
        }
        assert_eq!(f.step(size(1200.), 450), Step::Show(rect(0., 30., 1200., 900.)));
    }

    #[test]
    fn a_window_that_only_flashes_forward_does_not_move_the_panel() {
        let (a, b) = (rect(-1876., 30., 1674., 992.), rect(0., 30., 1532., 992.));
        let mut f = Follow::default();
        f.step(Front::Host(1, a), 0);
        for t in 1..20 {
            let front = if t % 2 == 0 { Front::Host(1, a) } else { Front::Host(2, b) };
            assert_eq!(f.step(front, t * 500), Step::Stay);
        }
        assert_eq!(f.step(Front::Other, 10_000), Step::Stay);
        assert_eq!(f.step(Front::Host(2, b), 10_100), Step::Stay);
        assert_eq!(f.step(Front::Host(2, b), 11_100), Step::Show(b));
    }

    /// Sizes recorded while Mission Control opened and closed on two displays.
    #[test]
    fn mission_control_is_not_a_resize() {
        let list = |claude, codex, other| {
            vec![window("Claude", claude), window("ChatGPT", codex), window("Safari App", other)]
        };
        let real = list(rect(-1876., 30., 1674., 992.), rect(0., 30., 1532., 992.), rect(0., 30., 1920., 989.));
        let mut o = Overview::default();
        assert!(!o.active(&real, false, 0));
        for (i, frame) in [
            list(rect(-1877., 42., 1654., 980.), rect(10., 53., 1499., 971.), rect(41., 52., 1879., 968.)),
            list(rect(-1900., 376., 1070., 635.), rect(302., 696., 560., 363.), rect(1201., 683., 702., 362.)),
            list(rect(-1902., 406., 1018., 603.), rect(328., 753., 477., 309.), rect(1303., 739., 598., 308.)),
            list(rect(-1879., 70., 1604., 951.), rect(35., 107., 1419., 920.), rect(140., 106., 1778., 917.)),
        ].into_iter().enumerate() {
            assert!(o.active(&frame, false, 100 * (i as u64 + 1)), "{i}");
        }
        assert!(!o.active(&real, false, 9000));
        // One window resized in proportion is the user's own work.
        let mut one = real.clone();
        one[0].rect = rect(-1876., 30., 837., 496.);
        assert!(!o.active(&one, false, 9100));
        assert!(o.active(&one, true, 9150));
        assert!(!o.active(&one, false, 9160));
        // Never stuck, whatever changed the sizes.
        let small = list(rect(0., 30., 400., 237.), rect(0., 30., 766., 496.), rect(0., 30., 960., 494.));
        assert!(o.active(&small, false, 9200));
        assert!(!o.active(&small, false, 19_200));
    }
}
