//! Open a known Mac app from an explicit window click. No shell, arbitrary
//! paths, automatic sending, invites, history or generated chat text.
use super::*;
use std::process::Command;

fn launch_args(target: &str, draft: &str) -> Result<(&'static str, Option<String>), &'static str> {
    let app = match target {
        "codex" => "/Applications/ChatGPT.app",
        "claude" => "/Applications/Claude.app",
        "antigravity" => "/Applications/Antigravity.app",
        "devin" => "/Applications/Devin.app",
        "grokbot" => "/Applications/Grok Bot.app",
        _ => return Err("Choose an installed app."),
    };
    if draft.is_empty() {
        return Ok((app, None));
    }
    if target != "grokbot" || !state::clean(draft, 1000) {
        return Err("Use one short line without credentials.");
    }
    let mut url = tauri::Url::parse("grokbot://app/v1/prompt").unwrap();
    url.query_pairs_mut().append_pair("text", draft);
    Ok((app, Some(url.to_string().replace('+', "%20"))))
}

#[tauri::command]
pub fn mission_open_agent(
    window: WebviewWindow,
    target: String,
    draft: String,
) -> Result<(), &'static str> {
    if !approvals::trusted_window(&window) {
        return Err(OFFLINE);
    }
    let (app, url) = launch_args(&target, draft.trim())?;
    if !std::path::Path::new(app).is_dir() {
        return Err("Install the app in Applications to open it here.");
    }
    let mut cmd = Command::new("/usr/bin/open");
    cmd.args(["-a", app]);
    if let Some(url) = url {
        cmd.arg(url);
    }
    if cmd.status().is_ok_and(|s| s.success()) {
        Ok(())
    } else {
        Err("Couldn’t open the app. Check that it’s installed on this Mac.")
    }
}

#[test]
fn only_known_apps_can_open_and_grok_drafts_are_one_encoded_parameter() {
    assert!(launch_args("../../foo", "").is_err());
    assert!(launch_args("devin", "text").is_err());
    assert!(launch_args("grokbot", "two\nlines").is_err());
    let (app, url) = launch_args("grokbot", "A + B &id=7 ?").unwrap();
    assert_eq!(app, "/Applications/Grok Bot.app");
    assert_eq!(
        url.unwrap(),
        "grokbot://app/v1/prompt?text=A%20%2B%20B%20%26id%3D7%20%3F"
    );
    assert!(launch_args("antigravity", "").unwrap().1.is_none());
}
