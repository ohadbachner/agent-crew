//! Grok Bot executes one command at a time on the owner's Mac. Never open a
//! network listener or give the cloud a persistent bearer key. A separate
//! private local credential per invitation lets the Bot check in again.
//! Removing or re-pairing the seat invalidates the previous credential.
use super::*;
use std::{fs, os::unix::fs::DirBuilderExt};

const USAGE:&str="Use join with an invite, or your handle followed by check, listen, wait, pickup ID, reply ID TEXT, update ID TEXT or finish ID TEXT.";
const NO_KEY: &str = "No local Grok Bot connection. Invite it again from Start work.";

pub(super) fn handle(hash: [u8; 32]) -> String {
    hash[..12].iter().map(|v| format!("{v:02x}")).collect()
}

fn credential_matches(dir: &std::path::Path, hash: [u8; 32]) -> bool {
    if !dir
        .symlink_metadata()
        .is_ok_and(|m| m.is_dir() && store::is_private(&m))
    {
        return false;
    }
    store::read_bytes(&dir.join(handle(hash)), 32)
        .ok()
        .flatten()
        .and_then(|data| String::from_utf8(data).ok())
        .is_some_and(|key| key.len() == 32 && digest(&key) == hash)
}

pub(super) fn available(hash: [u8; 32]) -> bool {
    dirs::cache_dir()
        .is_some_and(|dir| credential_matches(&dir.join("com.sizo.agentcrew.bot"), hash))
}

#[test]
fn manual_pairing_requires_the_same_private_credential() {
    let dir = std::env::temp_dir().join(format!("agent-crew-bot-{:032x}", rand::random::<u128>()));
    fs::DirBuilder::new().mode(0o700).create(&dir).unwrap();
    let key = "f".repeat(32);
    let hash = digest(&key);
    assert!(!credential_matches(&dir, hash));
    let file = dir.join(handle(hash));
    store::write(&file, key.as_bytes(), false).unwrap();
    assert!(credential_matches(&dir, hash));
    store::write(&file, "c".repeat(32).as_bytes(), true).unwrap();
    assert!(!credential_matches(&dir, hash));
    fs::remove_file(file).unwrap();
    fs::remove_dir(dir).unwrap();
}

fn parse(args: &[String]) -> Result<Value, &'static str> {
    let parts: Vec<&str> = args.iter().map(String::as_str).collect();
    let id = |v: &str| v.parse::<u64>().map_err(|_| USAGE);
    match parts.as_slice() {
        ["join", code] if code.len() == 32 && code.bytes().all(|c| c.is_ascii_hexdigit()) => {
            Ok(json!({"action":"join","code":code}))
        }
        [h, rest @ ..] if h.len() == 24 && h.bytes().all(|c| c.is_ascii_hexdigit()) => match rest {
            [action @ ("wait" | "check" | "listen")] => Ok(json!({"action":action})),
            ["pickup", n] => Ok(json!({"action":"pickup","reply_to":id(n)?})),
            // Keep a short multiline result from requiring another cloud turn.
            // Never change chat input, truncate a result or skip the public-text check.
            ["finish", n, text] if text.len() <= 1000 => {
                let line = text
                    .lines()
                    .filter(|s| !s.is_empty())
                    .collect::<Vec<_>>()
                    .join(" | ");
                if !clean(&line, 1000) {
                    return Err(USAGE);
                }
                Ok(json!({"action":"finish","reply_to":id(n)?,"text":line}))
            }
            [action @ ("reply" | "update"), n, text] if clean(text, 1000) => {
                Ok(json!({"action":action,"reply_to":id(n)?,"text":text}))
            }
            _ => Err(USAGE),
        },
        _ => Err(USAGE),
    }
}

#[test]
fn compact_only_safe_finish_lines_without_reissuing_work() {
    let call = |action: &str, text: &str| {
        parse(&["a".repeat(24), action.into(), "48".into(), text.into()])
    };
    let report = call("finish", "First\r\nSecond\n\nThird\n").unwrap();
    assert_eq!(
        report,
        json!({"action":"finish","reply_to":48,"text":"First | Second | Third"})
    );
    for action in ["reply", "update"] {
        assert!(call(action, "One\nTwo").is_err());
    }
    for bad in [
        "\r\n",
        "one\rtwo",
        "a\nb\u{202e}",
        "a\tb",
        "x\0y",
        &"a\n".repeat(400),
        &"x".repeat(1001),
    ] {
        assert!(call("finish", bad).is_err());
    }
}

pub fn command(args: &[String]) -> Result<Value, &'static str> {
    let call = parse(args)?;
    let dir = dirs::cache_dir()
        .ok_or(NO_KEY)?
        .join("com.sizo.agentcrew.bot");
    if !dir.exists() {
        fs::DirBuilder::new()
            .mode(0o700)
            .create(&dir)
            .map_err(|_| NO_KEY)?;
    }
    if !dir
        .symlink_metadata()
        .is_ok_and(|m| m.is_dir() && store::is_private(&m))
    {
        return Err(NO_KEY);
    }
    let joining = call["action"] == "join";
    let key = if joining {
        format!("{:032x}", rand::random::<u128>())
    } else {
        let data = store::read_bytes(&dir.join(&args[0]), 32)
            .map_err(|_| NO_KEY)?
            .ok_or(NO_KEY)?;
        String::from_utf8(data).map_err(|_| NO_KEY)?
    };
    let name = handle(digest(&key));
    if !joining && name != args[0] {
        return Err(NO_KEY);
    }
    let file = dir.join(&name);
    if joining {
        store::write(&file, key.as_bytes(), false).map_err(|_| NO_KEY)?;
    }
    let response = call_tool(App::Grokbot, &key, &json!({"arguments":call}));
    if joining && !matches!(&response,Ok(v) if v["data"]["seat"]=="grokbot") {
        let _ = fs::remove_file(file);
    }
    let mut response = response?;
    if response["data"].is_object() {
        response["data"]["handle"] = json!(name);
        response["data"]["usage"] = json!(USAGE);
    }
    Ok(response)
}

#[test]
fn bot_limits_commands_and_rejects_paths() {
    let parse_str = |args: &str| {
        parse(
            &args
                .split_whitespace()
                .map(str::to_string)
                .collect::<Vec<_>>(),
        )
    };
    let h = handle(digest("test"));
    assert!(parse_str(&format!("{h} check")).is_ok());
    assert!(parse_str(&format!("{h} reply 67 hello")).is_ok());
    for bad in [
        "../check check",
        "join bad",
        &format!("{h} approve 1"),
        &format!("{h} reply 67"),
        &format!("{h} leave"),
        &format!("{h} pickup -1"),
    ] {
        assert!(parse_str(bad).is_err());
    }
}
