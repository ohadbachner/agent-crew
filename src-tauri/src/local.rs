//! Local model servers on this Mac, found automatically when they run:
//! Ollama (port 11434) and LM Studio (port 1234). Each loaded model is a card.

use crate::model::Agent;
use serde_json::Value;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::time::Duration;

fn get(port: u16, path: &str) -> Option<Value> {
    let addr: SocketAddr = format!("127.0.0.1:{port}").parse().ok()?;
    let mut s = TcpStream::connect_timeout(&addr, Duration::from_millis(150)).ok()?;
    s.set_read_timeout(Some(Duration::from_millis(600))).ok()?;
    write!(s, "GET {path} HTTP/1.0\r\nHost: localhost\r\n\r\n").ok()?;
    let mut buf = String::new();
    s.read_to_string(&mut buf).ok()?;
    let body = buf.split("\r\n\r\n").nth(1)?;
    serde_json::from_str(body).ok()
}

fn model_card(source: &str, label: &str, name: &str, size: Option<u64>, now: i64) -> Agent {
    let mut a = Agent::default();
    a.id = format!("{source}-{name}");
    a.source = source.into();
    a.kind = "local model".into();
    a.title = name.to_string();
    a.model = Some(name.to_string());
    a.status = "idle".into();
    a.status_reason = "Model loaded";
    a.project = "Local models".into();
    a.last_activity = Some(match size {
        Some(b) => format!("Loaded in {label} · {:.1} GB", b as f64 / 1e9),
        None => format!("Loaded in {label}"),
    });
    a.started_at = now;
    a.updated_at = now;
    a.running = true;
    a
}

pub fn scan(now: i64) -> Vec<Agent> {
    let mut out = Vec::new();
    if let Some(v) = get(11434, "/api/ps") {
        for m in v["models"].as_array().into_iter().flatten() {
            if let Some(n) = m["name"].as_str() {
                out.push(model_card("ollama", "Ollama", n, m["size"].as_u64(), now));
            }
        }
    }
    if let Some(v) = get(1234, "/api/v0/models").or_else(|| get(1234, "/v1/models")) {
        for m in v["data"].as_array().into_iter().flatten() {
            let loaded = m["state"].as_str().map(|s| s == "loaded").unwrap_or(true);
            if let (true, Some(n)) = (loaded, m["id"].as_str()) {
                out.push(model_card("lmstudio", "LM Studio", n, None, now));
            }
        }
    }
    out
}

/// Which AI tools are on this Mac and whether they run now — for the Sources strip.
pub fn sources() -> Vec<Value> {
    use serde_json::json;
    let home = dirs::home_dir().unwrap_or_default();
    let app = |n: &str| std::path::Path::new(&format!("/Applications/{n}.app")).exists();
    let ps = std::process::Command::new("ps")
        .args(["-axo", "comm="])
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
        .unwrap_or_default();
    let up = |port: u16| {
        let addr: SocketAddr = format!("127.0.0.1:{port}").parse().unwrap();
        TcpStream::connect_timeout(&addr, Duration::from_millis(120)).is_ok()
    };
    vec![
        json!({"id":"claude","name":"Claude Code","found": home.join(".claude/projects").exists(),"running": ps.contains("claude.app/Contents/MacOS/claude") || ps.contains("/claude")}),
        json!({"id":"codex","name":"Codex · ChatGPT","found": home.join(".codex/sessions").exists() || app("ChatGPT"),"running": ps.contains("ChatGPT.app") || ps.contains("/codex")}),
        json!({"id":"cursor","name":"Cursor","found": app("Cursor"),"running": ps.contains("Cursor.app")}),
        json!({"id":"ollama","name":"Ollama","found": app("Ollama") || up(11434),"running": up(11434)}),
        json!({"id":"lmstudio","name":"LM Studio","found": app("LM Studio") || up(1234),"running": up(1234)}),
    ]
}

/// An installed app's icon as a PNG data URL, made once with `sips` and cached.
/// Logos come from the user's own apps instead of being shipped with Agent Crew.
pub fn app_icon(app: &str) -> Option<String> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    if !["Claude", "ChatGPT", "Cursor", "Antigravity", "Devin", "Visual Studio Code"].contains(&app) {
        return None;
    }
    let dir = dirs::data_dir()?.join("com.sizo.agentcrew").join("icons");
    std::fs::create_dir_all(&dir).ok()?;
    let out = dir.join(format!("{app}.png"));
    if !out.exists() {
        let plist = format!("/Applications/{app}.app/Contents/Info.plist");
        let o = std::process::Command::new("/usr/libexec/PlistBuddy").args(["-c", "Print :CFBundleIconFile", &plist]).output().ok()?;
        let name = String::from_utf8_lossy(&o.stdout).trim().trim_end_matches(".icns").to_string();
        if name.is_empty() {
            return None;
        }
        let icns = format!("/Applications/{app}.app/Contents/Resources/{name}.icns");
        std::process::Command::new("sips")
            .args(["-s", "format", "png", "-Z", "96", &icns, "--out"])
            .arg(&out)
            .output()
            .ok()?;
    }
    let bytes = std::fs::read(&out).ok()?;
    Some(format!("data:image/png;base64,{}", STANDARD.encode(bytes)))
}
