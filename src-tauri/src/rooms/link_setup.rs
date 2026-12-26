//! Register a local stdio helper on an explicit setup click. No secrets,
//! room ids, auto-approvals or permissions are put in vendor settings.
use super::*;
use std::{
    fs,
    os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
    path::Path,
};

fn settings(home: &Path, command: &Path, target: &str, install: bool) -> io::Result<Value> {
    let primary = matches!(target, "codex" | "claude");
    // Clients own these files. The user can run the per-client add command.
    if primary && install {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let (subdir, filename): (&[&str], _) = match target {
        "codex" => (&[".codex"], "config.toml"),
        "claude" => (&[], ".claude.json"),
        "antigravity" => (&[".gemini", "config"], "mcp_config.json"),
        "devin" => (&[".config", "devin"], "mcp_config.json"),
        "copilot" => (&[".copilot"], "mcp-config.json"),
        "desktop" => (
            &["Library", "Application Support", "Claude"],
            "claude_desktop_config.json",
        ),
        "cursor" => (&[".cursor"], "mcp.json"),
        "grok" => (&[".grok"], "config.toml"),
        "gemini" => (&[".gemini"], "settings.json"),
        _ => return Err(io::ErrorKind::InvalidInput.into()),
    };
    let mut dir = home.to_owned();
    let owner = unsafe { libc::geteuid() };
    for part in subdir {
        dir.push(part);
        if install && !dir.try_exists()? {
            fs::DirBuilder::new().mode(0o700).create(&dir)?;
        }
        match dir.symlink_metadata() {
            Ok(m) if m.is_dir() && m.uid() == owner && m.mode() & 0o022 == 0 => (),
            Err(e) if e.kind() == io::ErrorKind::NotFound && !install => (),
            _ => return Err(io::ErrorKind::PermissionDenied.into()),
        }
    }
    let path = dir.join(filename);
    let mut helper = json!({"command":command,"args":["--mission-link",target]});
    if primary {
        helper["args"] = json!(["--mission-mcp"]);
    }
    if target == "copilot" {
        helper["type"] = json!("stdio");
        helper["tools"] = json!(["mission_link"]);
    }
    let sample = json!({"mcpServers":{"agent_crew":helper}});
    let snippet = (target == "grok").then(|| {
        format!(
            "[mcp_servers.agent_crew]\ncommand = {}\nargs = {}",
            helper["command"], helper["args"]
        )
    });
    let contents = match &snippet {
        Some(s) => s.clone(),
        None => serde_json::to_string_pretty(&sample)?,
    };
    let configured = |file: fs::File| {
        let mut input = String::new();
        if file
            .take(1024 * 1024 + 1)
            .read_to_string(&mut input)
            .is_err()
            || input.len() > 1024 * 1024
        {
            return false;
        }
        let parsed = if matches!(target, "grok" | "codex") {
            toml::from_str::<Value>(&input)
                .ok()
                .map(|v| v["mcp_servers"]["agent_crew"].clone())
        } else {
            serde_json::from_str::<Value>(&input)
                .ok()
                .map(|v| v["mcpServers"]["agent_crew"].clone())
        };
        parsed.is_some_and(|v| {
            if primary {
                v["command"] == helper["command"]
                    && v["args"] == helper["args"]
                    && v["enabled"] != false
                    && (v["type"].is_null() || v["type"] == "stdio")
            } else {
                v == helper
            }
        })
    };
    let file = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(&path);
    let state = match file {
        Ok(file) => {
            let meta = file.metadata()?;
            if !meta.is_file()
                || meta.uid() != owner
                || meta.nlink() != 1
                || meta.mode() & 0o022 != 0
            {
                return Err(io::ErrorKind::PermissionDenied.into());
            }
            if meta.len() == 0 {
                if install {
                    // Only fill the same empty file. Never rewrite existing servers,
                    // credentials, comments or unknown settings.
                    let mut out = fs::OpenOptions::new()
                        .append(true)
                        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
                        .open(&path)?;
                    out.try_lock().map_err(io::Error::other)?;
                    let now = out.metadata()?;
                    if meta.ino() != now.ino()
                        || meta.dev() != now.dev()
                        || now.len() != 0
                        || now.nlink() != 1
                    {
                        return Err(io::ErrorKind::AlreadyExists.into());
                    }
                    writeln!(out, "{contents}")?;
                    out.sync_all()?;
                    "ready"
                } else {
                    "empty"
                }
            } else if meta.len() <= 1024 * 1024 && configured(file) {
                "ready"
            } else {
                "manual"
            }
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            if install {
                store::write(&path, contents.as_bytes(), false)?;
                "ready"
            } else {
                "empty"
            }
        }
        Err(e) => return Err(e),
    };
    Ok(json!({"state":state,"path":path,"sample":sample,"snippet":snippet}))
}

#[tauri::command]
pub fn mission_link_setup(
    window: WebviewWindow,
    target: String,
    install: bool,
) -> Result<Value, &'static str> {
    let primary = matches!(target.as_str(), "codex" | "claude");
    if !approvals::trusted_window(&window)
        || window.try_state::<Ready>().is_none()
        || (!primary && window.try_state::<LinkReady>().is_none())
    {
        return Err(OFFLINE);
    }
    let mut setup = settings(
        &dirs::home_dir().ok_or(OFFLINE)?,
        &std::env::current_exe().map_err(|_| OFFLINE)?,
        &target,
        install,
    )
    .map_err(|_| {
        "Couldn’t safely open these settings. Check the MCP configuration in the other app."
    })?;
    if matches!(target.as_str(), "devin" | "antigravity") {
        setup["automatic"] =
            json!(super::automatic::available().contains(&super::links::App::parse(&target)?));
    }
    Ok(setup)
}

#[test]
fn setup_creates_only_the_chosen_server_and_respects_user_files() {
    use std::os::unix::fs::symlink;
    let dir = std::env::temp_dir().join(format!("crew-settings-{:032x}", rand::random::<u128>()));
    fs::DirBuilder::new().mode(0o700).create(&dir).unwrap();
    let exe = Path::new("/Applications/Agent Crew.app/Contents/MacOS/agent-crew");
    let setup = |app, install| settings(&dir, exe, app, install);
    assert!(setup("other", true).is_err());
    for (app, suffix) in [
        ("antigravity", ".gemini/config/mcp_config.json"),
        ("devin", ".config/devin/mcp_config.json"),
        ("copilot", ".copilot/mcp-config.json"),
        (
            "desktop",
            "Library/Application Support/Claude/claude_desktop_config.json",
        ),
        ("cursor", ".cursor/mcp.json"),
        ("gemini", ".gemini/settings.json"),
        ("grok", ".grok/config.toml"),
    ] {
        let before = setup(app, false).unwrap();
        assert_eq!(before["state"], "empty");
        let path = Path::new(before["path"].as_str().unwrap());
        assert_eq!(path, dir.join(suffix));
        assert!(!path.exists());
        if app == "antigravity" {
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, "").unwrap();
        }
        assert_eq!(setup(app, true).unwrap()["state"], "ready");
        let contents = fs::read(path).unwrap();
        let server = if app == "grok" {
            let contents = std::str::from_utf8(&contents).unwrap();
            assert_eq!(before["snippet"], contents);
            toml::from_str::<Value>(contents).unwrap()["mcp_servers"]["agent_crew"].clone()
        } else {
            serde_json::from_slice::<Value>(&contents).unwrap()["mcpServers"]["agent_crew"].clone()
        };
        assert_eq!(server["command"], json!(exe));
        assert_eq!(server["args"], json!(["--mission-link", app]));
        if app == "copilot" {
            assert_eq!(server["tools"], json!(["mission_link"]));
            assert_eq!(server["type"], "stdio");
        }
        assert_eq!(setup(app, true).unwrap()["state"], "ready");
        assert_eq!(fs::read(path).unwrap(), contents);
        for input in [
            r#"{"mcpServers":{"mine":{"command":"mine"}}}"#,
            "partial user json",
        ] {
            fs::write(path, input).unwrap();
            assert_eq!(setup(app, true).unwrap()["state"], "manual");
            assert_eq!(fs::read_to_string(path).unwrap(), input);
        }
        fs::remove_file(path).unwrap();
        symlink(exe, path).unwrap();
        assert!(setup(app, true).is_err());
    }
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn primary_setup_is_read_only_and_does_not_return_user_settings() {
    let dir = std::env::temp_dir().join(format!("crew-prefs-{:032x}", rand::random::<u128>()));
    fs::create_dir_all(dir.join(".codex")).unwrap();
    for (target, path, contents) in [
        (
            "codex",
            ".codex/config.toml",
            "private='hidden'\n[mcp_servers.agent_crew]\ncommand='/app'\nargs=['--mission-mcp']\n",
        ),
        (
            "claude",
            ".claude.json",
            r#"{"private":"hidden","mcpServers":{"agent_crew":{"type":"stdio","command":"/app","args":["--mission-mcp"],"env":{}}}}"#,
        ),
    ] {
        let setup = |install| settings(&dir, Path::new("/app"), target, install);
        assert_eq!(setup(false).unwrap()["state"], "empty");
        assert!(setup(true).is_err());
        assert!(!dir.join(path).exists());
        fs::write(dir.join(path), contents).unwrap();
        let v = setup(false).unwrap();
        assert_eq!(v["state"], "ready");
        assert!(!v.to_string().contains("hidden"));
        assert!(setup(true).is_err());
        assert_eq!(fs::read_to_string(dir.join(path)).unwrap(), contents);
        fs::write(dir.join(path), contents.replace("/app", "/other")).unwrap();
        assert_eq!(setup(false).unwrap()["state"], "manual");
    }
    fs::remove_dir_all(dir).unwrap();
}
