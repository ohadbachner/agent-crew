//! Linear, connected like any MCP client: browser sign-in (OAuth 2.1 with
//! dynamic client registration + PKCE) against Linear's MCP server, then
//! issue lookups through its `get_issue` / `list_issues` tools.
//! Tokens live in a private file in Application Support and refresh themselves.

use crate::privacy::{mask_key, redact};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use once_cell::sync::Lazy;
use rand::{distr::Alphanumeric, Rng};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::sync::Mutex;
use std::time::{Duration, Instant};

const BASE: &str = "https://mcp.linear.app";
const MCP_URL: &str = "https://mcp.linear.app/mcp";
const TTL: Duration = Duration::from_secs(120);

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Issue {
    pub identifier: String,
    pub title: String,
    pub url: String,
    pub state: String,
    pub branch: Option<String>,
    pub assignee: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Tokens {
    client_id: String,
    #[serde(default)]
    tracking: bool,
    access_token: String,
    refresh_token: Option<String>,
    expires_at: i64, // unix seconds
}

static CACHE: Lazy<Mutex<HashMap<String, (Instant, Option<Issue>)>>> = Lazy::new(Default::default);
static MINE: Lazy<Mutex<Option<(Instant, Vec<Issue>)>>> = Lazy::new(Default::default);
static SESSION: Lazy<Mutex<Option<String>>> = Lazy::new(Default::default);

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

// ---------- token storage ----------
// A private file (mode 600) in Application Support. Unsigned builds can't share a
// Keychain item without macOS asking every time, so the file is what every build reads.

fn token_file() -> Option<std::path::PathBuf> {
    Some(dirs::data_dir()?.join("com.sizo.agentcrew").join("linear.json"))
}

fn load() -> Option<Tokens> {
    serde_json::from_str(&std::fs::read_to_string(token_file()?).ok()?).ok()
}

fn save(t: &Tokens) -> Result<(), String> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let p = token_file().ok_or("no Application Support folder")?;
    std::fs::create_dir_all(p.parent().unwrap()).map_err(|e| e.to_string())?;
    let mut f = std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(&p)
        .map_err(|e| e.to_string())?;
    f.write_all(serde_json::to_string(t).unwrap().as_bytes()).map_err(|e| e.to_string())
}

pub fn is_connected() -> bool {
    load().is_some()
}

pub fn disconnect() {
    if let Some(p) = token_file() {
        let _ = std::fs::remove_file(p);
    }
    CACHE.lock().unwrap().clear();
    *MINE.lock().unwrap() = None;
    *SESSION.lock().unwrap() = None;
}

// ---------- sign-in ----------

/// Opens Linear's sign-in page in the browser and waits (up to 5 min) for the
/// redirect back to a one-time local port.
pub async fn connect() -> Result<(), String> {
    authorize(false).await
}

pub(crate) async fn authorize(tracking: bool) -> Result<(), String> {
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let redirect = format!("http://127.0.0.1:{port}/callback");
    let http = reqwest::Client::new();

    // 1. Register this app as a public OAuth client.
    let reg: Value = http
        .post(format!("{BASE}/register"))
        .json(&json!({
            "client_name": "Agent Crew",
            "redirect_uris": [redirect],
            "grant_types": ["authorization_code", "refresh_token"],
            "response_types": ["code"],
            "token_endpoint_auth_method": "none"
        }))
        .send()
        .await
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;
    let client_id = reg["client_id"].as_str().ok_or("Linear did not register the app")?.to_string();

    // 2. PKCE + state.
    let verifier: String = rand::rng().sample_iter(&Alphanumeric).take(64).map(char::from).collect();
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let state: String = rand::rng().sample_iter(&Alphanumeric).take(24).map(char::from).collect();

    let mut auth_url = reqwest::Url::parse_with_params(
        &format!("{BASE}/authorize"),
        &[
            ("response_type", "code"),
            ("client_id", &client_id),
            ("redirect_uri", &redirect),
            ("code_challenge", &challenge),
            ("code_challenge_method", "S256"),
            ("state", &state),
            ("resource", MCP_URL),
        ],
    )
    .map_err(|e| e.to_string())?;
    // The regular connection remains read-only. Linear offers its standard
    // consent screen only for an explicit tracking sign-in from Settings.
    if !tracking { auth_url.query_pairs_mut().append_pair("scope", "read"); }
    std::process::Command::new("open").arg(auth_url.as_str()).spawn().map_err(|e| e.to_string())?;

    // 3. Wait for the browser to come back with ?code=.
    let expected_state = state.clone();
    let code = tauri::async_runtime::spawn_blocking(move || wait_for_code(listener, &expected_state))
        .await
        .map_err(|e| e.to_string())??;

    // 4. Exchange the code for tokens.
    let tok: Value = http
        .post(format!("{BASE}/token"))
        .form(&[
            ("grant_type", "authorization_code"),
            ("code", &code),
            ("redirect_uri", &redirect),
            ("client_id", &client_id),
            ("code_verifier", &verifier),
            ("resource", MCP_URL),
        ])
        .send()
        .await
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;
    let mut tokens = to_tokens(&tok, client_id, None)?;
    tokens.tracking = tracking && tok["scope"].as_str() != Some("read");
    save(&tokens)?;
    CACHE.lock().unwrap().clear();
    *MINE.lock().unwrap() = None;
    *SESSION.lock().unwrap() = None;
    Ok(())
}

fn wait_for_code(listener: TcpListener, state: &str) -> Result<String, String> {
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let deadline = Instant::now() + Duration::from_secs(300);
    loop {
        if Instant::now() > deadline {
            return Err("Linear sign-in timed out".into());
        }
        let (mut stream, _) = match listener.accept() {
            Ok(s) => s,
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(200));
                continue;
            }
            Err(e) => return Err(e.to_string()),
        };
        stream.set_nonblocking(false).ok();
        let mut line = String::new();
        BufReader::new(&stream).read_line(&mut line).ok();
        let path = line.split_whitespace().nth(1).unwrap_or("");
        let url = reqwest::Url::parse(&format!("http://localhost{path}")).map_err(|e| e.to_string())?;
        if url.path() != "/callback" {
            let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n");
            continue;
        }
        let q: HashMap<String, String> = url.query_pairs().into_owned().collect();
        let (ok, msg) = match (q.get("code"), q.get("state"), q.get("error")) {
            (Some(c), Some(s), _) if s == state => (Some(c.clone()), "Linear is connected. You can close this tab."),
            (_, _, Some(_)) => (None, "Linear sign-in was cancelled."),
            _ => (None, "Sign-in answer did not match. Try again from Agent Crew."),
        };
        let body = format!(
            "<html><body style=\"font-family:-apple-system;background:#F6EFE3;color:#175E49;display:grid;place-items:center;height:100vh;margin:0\"><h2>{msg}</h2></body></html>"
        );
        let _ = stream.write_all(
            format!("HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\n\r\n{body}", body.len())
                .as_bytes(),
        );
        return ok.ok_or_else(|| msg.to_string());
    }
}

fn to_tokens(v: &Value, client_id: String, old_refresh: Option<String>) -> Result<Tokens, String> {
    let access = v["access_token"]
        .as_str()
        .ok_or_else(|| format!("Linear token error: {}", v["error_description"].as_str().or(v["error"].as_str()).unwrap_or("unknown")))?;
    Ok(Tokens {
        client_id,
        tracking: false,
        access_token: access.to_string(),
        refresh_token: v["refresh_token"].as_str().map(String::from).or(old_refresh),
        expires_at: now() + v["expires_in"].as_i64().unwrap_or(3600),
    })
}

async fn access_token(force_refresh: bool) -> Result<String, String> {
    let t = load().ok_or("not-connected")?;
    if !force_refresh && t.expires_at - 60 > now() {
        return Ok(t.access_token);
    }
    let Some(rt) = t.refresh_token.clone() else { return Err("not-connected".into()) };
    let v: Value = reqwest::Client::new()
        .post(format!("{BASE}/token"))
        .form(&[
            ("grant_type", "refresh_token"),
            ("refresh_token", &rt),
            ("client_id", &t.client_id),
            ("resource", MCP_URL),
        ])
        .send()
        .await
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;
    let mut nt = to_tokens(&v, t.client_id.clone(), Some(rt)).map_err(|_| "not-connected".to_string())?;
    nt.tracking = t.tracking;
    if !load().is_some_and(|current| current.client_id == t.client_id && current.access_token == t.access_token) {
        return Err("connection changed".into());
    }
    save(&nt)?;
    Ok(nt.access_token)
}

// ---------- MCP over streamable HTTP ----------

async fn rpc(token: &str, session: Option<&str>, body: Value) -> Result<(u16, Option<String>, Option<Value>), String> {
    let mut req = reqwest::Client::new()
        .post(MCP_URL)
        .bearer_auth(token)
        .header("Accept", "application/json, text/event-stream")
        .json(&body)
        .timeout(Duration::from_secs(20));
    if let Some(s) = session {
        req = req.header("Mcp-Session-Id", s);
    }
    let res = req.send().await.map_err(|e| e.to_string())?;
    let status = res.status().as_u16();
    let sid = res.headers().get("mcp-session-id").and_then(|h| h.to_str().ok()).map(String::from);
    let ctype = res.headers().get("content-type").and_then(|h| h.to_str().ok()).unwrap_or("").to_string();
    let text = res.text().await.map_err(|e| e.to_string())?;
    let value = if ctype.contains("event-stream") {
        // Last JSON-RPC message in the stream.
        text.lines()
            .filter_map(|l| l.strip_prefix("data:"))
            .filter_map(|d| serde_json::from_str::<Value>(d.trim()).ok())
            .filter(|v| v.get("id").is_some())
            .last()
    } else {
        serde_json::from_str(&text).ok()
    };
    Ok((status, sid, value))
}

async fn session(token: &str) -> Result<Option<String>, String> {
    if let Some(s) = SESSION.lock().unwrap().clone() {
        return Ok(Some(s));
    }
    let (status, sid, _) = rpc(
        token,
        None,
        json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{
            "protocolVersion":"2025-06-18","capabilities":{},
            "clientInfo":{"name":"agent-crew","version":"0.1.0"}}}),
    )
    .await?;
    if status == 401 {
        return Err("unauthorized".into());
    }
    let _ = rpc(token, sid.as_deref(), json!({"jsonrpc":"2.0","method":"notifications/initialized"})).await;
    *SESSION.lock().unwrap() = sid.clone();
    Ok(sid)
}

/// Calls a Linear MCP tool and returns its result parsed as JSON when possible.
async fn call_tool(name: &str, args: Value) -> Result<Value, String> {
    invoke(name, args, None).await
}

// Dynamic client registration gives each browser login its own client ID.
// A replacement login must explicitly select its own projects.
pub(crate) fn tracking_login() -> Option<String> {
    load().filter(|t| t.tracking).map(|t| t.client_id)
}

pub(crate) async fn tracking_tool(login: &str, name: &str, args: Value) -> Result<Value, String> {
    invoke(name, args, Some(login)).await
}

async fn invoke(name: &str, args: Value, login: Option<&str>) -> Result<Value, String> {
    for attempt in 0..2 {
        let token = access_token(attempt > 0).await?;
        if let Some(id) = login {
            if !load().is_some_and(|t| t.tracking && t.client_id == id && t.access_token == token) {
                return Err("connection changed".into());
            }
        }
        let sid = match session(&token).await {
            Ok(s) => s,
            Err(e) if e == "unauthorized" && attempt == 0 => {
                *SESSION.lock().unwrap() = None;
                continue;
            }
            Err(e) => return Err(e),
        };
        let body = if name == "tools/list" {
            json!({"jsonrpc":"2.0","id":2,"method":"tools/list","params":args})
        } else {
            json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":name,"arguments":args}})
        };
        let (status, _, v) = rpc(&token, sid.as_deref(), body).await?;
        if status == 401 || status == 404 || status == 400 {
            *SESSION.lock().unwrap() = None;
            if attempt == 0 && !matches!(name,"create_issue" | "save_issue" | "update_issue" | "CreateIssue" | "UpdateIssue") {
                continue;
            }
            return Err(if status == 401 { "not-connected".into() } else { format!("Linear MCP error {status}") });
        }
        let v = v.ok_or("empty Linear reply")?;
        if let Some(err) = v.get("error") {
            return Err(err["message"].as_str().unwrap_or("Linear error").to_string());
        }
        let result = &v["result"];
        if name == "tools/list" { return Ok(result.clone()); }
        if result["isError"].as_bool().unwrap_or(false) {
            return tool_error(name, result);
        }
        if !result["structuredContent"].is_null() {
            return Ok(result["structuredContent"].clone());
        }
        let text = result["content"]
            .as_array()
            .and_then(|a| a.iter().find_map(|c| c["text"].as_str()))
            .unwrap_or("");
        return Ok(serde_json::from_str(text).unwrap_or(Value::String(text.to_string())));
    }
    Err("Linear unavailable".into())
}

// A failed request is not a cacheable negative match. Do not send raw
// server messages to the webview, as they can include account data.
fn tool_error(name: &str, result: &Value) -> Result<Value, String> {
    let message = result["content"][0]["text"].as_str().unwrap_or("").to_lowercase();
    if name == "get_issue" && (message.contains("not found") || message.contains("could not find") || message.contains("does not exist")) {
        return Ok(Value::Null);
    }
    Err("Linear lookup failed".into())
}

fn to_issue(v: &Value) -> Option<Issue> {
    let ident = v["identifier"].as_str().or(v["id"].as_str().filter(|s| s.contains('-') && s.len() < 16))?;
    let state = v["status"]
        .as_str()
        .or(v["state"].as_str())
        .or(v["status"]["name"].as_str())
        .or(v["state"]["name"].as_str())
        .unwrap_or("");
    let assignee = v["assignee"].as_str().or(v["assignee"]["name"].as_str()).map(|s| redact(s).into_owned());
    let mut branch = v["gitBranchName"].as_str().or(v["branchName"].as_str()).map(String::from);
    if let Some(name) = &mut branch {
        mask_key(name);
    }
    let url = v["url"].as_str().unwrap_or("");
    Some(Issue {
        identifier: redact(ident).into_owned(),
        title: redact(v["title"].as_str().unwrap_or("")).into_owned(),
        url: if redact(url) == url { url.to_string() } else { String::new() },
        state: redact(state).into_owned(),
        branch,
        assignee,
    })
}

/// My open issues, cached 2 min — used to match a git branch to its issue.
async fn my_issues() -> Result<Vec<Issue>, String> {
    if let Some((at, v)) = MINE.lock().unwrap().as_ref() {
        if at.elapsed() < TTL {
            return Ok(v.clone());
        }
    }
    let v = call_tool("list_issues", json!({"assignee":"me","limit":100,"orderBy":"updatedAt"})).await?;
    let arr = v.as_array().cloned().or_else(|| v["issues"].as_array().cloned()).or_else(|| v["nodes"].as_array().cloned()).unwrap_or_default();
    let list: Vec<Issue> = arr.iter().filter_map(to_issue).collect();
    *MINE.lock().unwrap() = Some((Instant::now(), list.clone()));
    Ok(list)
}

/// Issue by explicit id (e.g. OHA-83), else by matching the git branch.
pub async fn lookup(id: Option<String>, branch: Option<String>) -> Result<Option<Issue>, String> {
    let key = format!("{}|{}", id.clone().unwrap_or_default(), branch.clone().unwrap_or_default());
    if let Some((at, v)) = CACHE.lock().unwrap().get(&key) {
        if at.elapsed() < TTL {
            return Ok(v.clone());
        }
    }
    if !is_connected() {
        return Err("not-connected".into());
    }
    let mut found = None;
    if let Some(id) = id.as_deref() {
        let v = call_tool("get_issue", json!({ "id": id })).await?;
        found = to_issue(&v).or_else(|| to_issue(&v["issue"]));
    }
    if found.is_none() {
        if let Some(b) = branch.as_deref() {
            found = my_issues().await?.into_iter().find(|i| i.branch.as_deref() == Some(b));
        }
    }
    CACHE.lock().unwrap().insert(key, (Instant::now(), found.clone()));
    Ok(found)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn distinguishes_missing_issue_from_failed_lookup() {
        let missing = json!({"content":[{"text":"Issue not found"}]});
        let failed = json!({"content":[{"text":"Rate limit reached"}]});
        assert_eq!(tool_error("get_issue", &missing), Ok(Value::Null));
        assert!(tool_error("list_issues", &missing).is_err());
        assert_eq!(tool_error("get_issue", &failed).unwrap_err(), "Linear lookup failed");
    }

    #[test]
    fn protects_issue_text_and_preserves_normal_links() {
        let mut data = json!({
            "identifier": "OHA-161",
            "title": "Test sk-synthetic-only",
            "state": {"name": "Review"},
            "assignee": {"name": "Bearer synthetic-only"},
            "gitBranchName": "codex/oha-161-privacy",
            "url": "https://linear.app/example/issue/OHA-161"
        });
        let issue = to_issue(&data).unwrap();
        assert_eq!(issue.title, "Test ••••");
        assert_eq!(issue.state, "Review");
        assert_eq!(issue.branch.as_deref(), Some("codex/oha-161-privacy"));
        assert_eq!(issue.url, data["url"]);
        assert!(!serde_json::to_string(&issue).unwrap().contains("synthetic"));
        data["url"] = json!("https://example.org/?token=synthetic-only");
        assert!(to_issue(&data).unwrap().url.is_empty());
    }
}
