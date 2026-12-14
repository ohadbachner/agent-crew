//! Finds live Claude Code processes and the session ids they are serving.

use regex::Regex;
use std::collections::HashSet;
use std::process::Command;

pub fn running_claude_sessions() -> HashSet<String> {
    let mut out = HashSet::new();
    let Ok(o) = Command::new("ps").args(["-axww", "-o", "command="]).output() else { return out };
    let text = String::from_utf8_lossy(&o.stdout);
    let re = Regex::new(r"--(?:resume|session-id)[= ]([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})").unwrap();
    for line in text.lines() {
        if !line.contains("claude") || line.contains("disclaimer") {
            continue;
        }
        for c in re.captures_iter(line) {
            out.insert(c[1].to_string());
        }
    }
    out
}
