//! Read dated events on demand. A session's current status, lifetime totals
//! and most recent file modification cannot stand in for a day's work.
use crate::model::{clip, parse_ts, project_of};
use crate::{approvals, session_files, tail};
use chrono::{DateTime, Local, NaiveDate};
use serde::Serialize;
use serde_json::Value;
use std::fs::File;
use std::io::{self, BufRead, BufReader, Read};
use std::path::Path;
use tauri::WebviewWindow;

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Entry {
    source: String,
    id: String,
    project: String,
    title: String,
    summary: String,
    earlier: Vec<String>,
    tools: u32,
    prompts: u32,
    last_at: i64,
    #[serde(skip)]
    first_request: String,
    #[serde(skip)]
    latest_request: String,
    #[serde(skip)]
    last_input: i64,
}

impl Entry {
    fn prompt(&mut self, text: &str, ts: i64) {
        let text = text.trim();
        if text.is_empty() || text.starts_with('<') || text.starts_with("[Request interrupted") {
            return;
        }
        let request = clip(text, 180);
        // Codex can emit both a user_message and a completed UserMessage.
        if (ts - self.last_input).abs() < 1000 && request == self.latest_request {
            return;
        }
        if self.first_request.is_empty() {
            self.first_request = clip(text, 120);
        }
        self.prompts += 1;
        self.last_input = ts;
        if ts >= self.last_at {
            self.latest_request = request;
            if !self.summary.is_empty() {
                if self.earlier.len() == 3 {
                    self.earlier.remove(0);
                }
                self.earlier.push(std::mem::take(&mut self.summary));
            }
        }
        self.last_at = self.last_at.max(ts);
    }

    fn reply(&mut self, text: &str, ts: i64) {
        if !text.trim().is_empty() && ts >= self.last_at {
            self.summary = clip(text, 380);
            self.last_at = ts;
        }
    }

    fn tool(&mut self, ts: i64) {
        self.tools += 1;
        self.last_at = self.last_at.max(ts);
    }

    fn claude(&mut self, v: &Value, ts: i64) {
        let content = &v["message"]["content"];
        match v["type"].as_str() {
            Some("user") if v["isMeta"] != true => {
                if let Some(s) = content.as_str().or_else(|| text_item(content)) {
                    self.prompt(s, ts);
                }
            }
            Some("assistant") => {
                for item in content.as_array().into_iter().flatten() {
                    match item["type"].as_str() {
                        Some("tool_use") => self.tool(ts),
                        Some("text") => self.reply(item["text"].as_str().unwrap_or(""), ts),
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }

    fn codex(&mut self, v: &Value, ts: i64) {
        let p = &v["payload"];
        match (v["type"].as_str(), p["type"].as_str()) {
            (Some("event_msg"), Some("item_completed")) if p["item"]["type"] == "UserMessage" => {
                if let Some(text) = text_item(&p["item"]["content"]) {
                    self.prompt(text, ts);
                }
            }
            (Some("event_msg"), Some("user_message")) => {
                self.prompt(p["message"].as_str().unwrap_or(""), ts)
            }
            (Some("response_item"), Some("function_call" | "custom_tool_call")) => self.tool(ts),
            (Some("response_item"), Some("message")) if p["role"] == "assistant" => {
                if let Some(text) = text_item(&p["content"]) {
                    self.reply(text, ts);
                }
            }
            (Some("event_msg"), Some("task_complete" | "turn_complete")) => {
                self.reply(p["last_agent_message"].as_str().unwrap_or(""), ts);
            }
            (Some("event_msg"), Some("error")) => self.reply(
                p["message"].as_str().unwrap_or("Agent reported an error"),
                ts,
            ),
            (Some("event_msg"), Some("turn_aborted" | "task_cancelled")) => {
                self.reply("Turn stopped", ts)
            }
            _ => {}
        }
    }
}

fn text_item(content: &Value) -> Option<&str> {
    content
        .as_array()?
        .iter()
        .find_map(|item| item["text"].as_str())
}

#[derive(Default, Serialize)]
pub(crate) struct Report {
    date: String,
    today: Vec<Entry>,
    yesterday: Vec<Entry>,
    incomplete: bool,
}

fn read_file(
    path: &Path,
    source: &str,
    id: &str,
    today: NaiveDate,
    now: i64,
    report: &mut Report,
) -> io::Result<()> {
    let mut reader = BufReader::with_capacity(64 * 1024, File::open(path)?);
    let mut line = Vec::new();
    let mut days = [Entry::default(), Entry::default()];
    let mut project = String::new();
    let mut title = String::new();
    let mut codex_header = false;
    loop {
        line.clear();
        // Skip large tool outputs and provider blobs without retaining them.
        let len = reader
            .by_ref()
            .take(2 * 1024 * 1024)
            .read_until(b'\n', &mut line)?;
        if len == 0 {
            break;
        }
        if line.last() != Some(&b'\n') {
            reader.skip_until(b'\n')?;
            continue;
        }
        let Ok(row) = serde_json::from_slice::<Value>(&line) else {
            continue;
        };
        let v = &row;
        if source == "codex" {
            if v["type"] == "session_meta" {
                let p = &v["payload"];
                if p["id"] != id || !p["source"]["subagent"].is_null() {
                    return Ok(());
                }
                project = project_of(p["cwd"].as_str().unwrap_or(""));
                codex_header = true;
                continue;
            }
            if !codex_header {
                continue;
            }
            if v["type"] == "turn_context" {
                if let Some(cwd) = v["payload"]["cwd"].as_str() {
                    project = project_of(cwd);
                }
            }
        } else {
            if v["sessionId"] != id || v["isSidechain"] == true {
                continue;
            }
            if let Some(name) = v["customTitle"].as_str() {
                title = clip(name, 120);
            }
            if let Some(cwd) = v["cwd"].as_str() {
                project = project_of(cwd);
            }
        }
        let Some(ts) = parse_ts(v.get("timestamp")).filter(|&t| t <= now) else {
            continue;
        };
        let Some(date) =
            DateTime::from_timestamp_millis(ts).map(|t| t.with_timezone(&Local).date_naive())
        else {
            continue;
        };
        let index = match (today - date).num_days() {
            0 => 0,
            1 => 1,
            _ => continue,
        };
        let day = &mut days[index];
        if source == "claude" {
            day.claude(v, ts);
        } else {
            day.codex(v, ts);
        }
        if day.last_at == ts && !project.is_empty() {
            day.project = clip(&project, 100);
        }
    }
    for (i, mut row) in days.into_iter().enumerate() {
        if row.last_at == 0 {
            continue;
        }
        row.id = id.to_owned();
        row.source = source.to_owned();
        if row.project.is_empty() {
            row.project = "Other".into();
        }
        row.title = if title.is_empty() {
            row.first_request.clone()
        } else {
            title.clone()
        };
        if !row.latest_request.is_empty() && row.summary.is_empty() {
            row.summary = format!("Requested · {}", row.latest_request);
        }
        if i == 0 {
            report.today.push(row);
        } else {
            report.yesterday.push(row);
        }
    }
    Ok(())
}

fn build(home: &Path, now: DateTime<Local>) -> Report {
    let today = now.date_naive();
    let mut report = Report {
        date: today.to_string(),
        ..Report::default()
    };
    let names = session_files::codex_names(home);
    for source in ["codex", "claude"] {
        session_files::visit(home, source, |path, id| {
            if !session_files::owned_file(path) {
                report.incomplete = true;
                return;
            }
            let Some(modified) = tail::mtime_ms(path).and_then(DateTime::from_timestamp_millis)
            else {
                report.incomplete = true;
                return;
            };
            if (today - modified.with_timezone(&Local).date_naive()).num_days() > 1 {
                return;
            }
            if read_file(path, source, id, today, now.timestamp_millis(), &mut report).is_err() {
                report.incomplete = true;
            }
        });
    }
    for rows in [&mut report.today, &mut report.yesterday] {
        for row in rows.iter_mut().filter(|r| r.source == "codex") {
            if let Some(name) = names.get(&row.id) {
                row.title = name.clone();
            }
        }
        rows.sort_by_key(|r| std::cmp::Reverse(r.last_at));
        let mut seen = std::collections::HashSet::new();
        rows.retain(|r| seen.insert((r.source.clone(), r.id.clone())));
    }
    report
}

#[tauri::command]
pub async fn daily_report(window: WebviewWindow) -> Result<Report, &'static str> {
    if !approvals::trusted_window(&window) {
        return Err("Open reports in Agent Crew.");
    }
    let home = dirs::home_dir().ok_or("Cannot find your home folder.")?;
    tauri::async_runtime::spawn_blocking(move || build(&home, Local::now()))
        .await
        .map_err(|_| "Couldn’t read the local sessions.")
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;
    use serde_json::json;
    use std::fs;
    use std::io::Write;

    const ID: &str = "11223344-1111-4444-abcd-112233445566";
    fn sample(source: &str, lines: Vec<Value>) -> Report {
        let now = Local.with_ymd_and_hms(2026, 12, 14, 12, 0, 0).unwrap();
        let file =
            std::env::temp_dir().join(format!("crew-report-{:032x}", rand::random::<u128>()));
        let mut f = File::create_new(&file).unwrap();
        for row in lines {
            writeln!(f, "{row}").unwrap();
        }
        // The last record is still being written.
        write!(f, "{{\"type\":").unwrap();
        let mut report = Report::default();
        read_file(
            &file,
            source,
            ID,
            now.date_naive(),
            now.timestamp_millis(),
            &mut report,
        )
        .unwrap();
        fs::remove_file(file).unwrap();
        report
    }

    fn stamp(day: u32, hour: u32) -> String {
        Local
            .with_ymd_and_hms(2026, 12, day, hour, 0, 0)
            .unwrap()
            .to_utc()
            .to_rfc3339()
    }

    #[test]
    fn local_midnight_splits_one_session_and_never_copies_lifetime_activity() {
        let prompt = |day, hour, text: &str| json!({"sessionId":ID,"type":"user","cwd":"/work/Studio","timestamp":stamp(day,hour),"message":{"content":text}});
        let report = sample(
            "claude",
            vec![
                prompt(12, 22, "Ancient"),
                prompt(13, 23, "Old request"),
                json!({"sessionId":ID,"type":"assistant","timestamp":stamp(13,23),"message":{"content":[{"type":"text","text":"Finished the review"}]}}),
                prompt(14, 0, "New request"),
                json!({"sessionId":ID,"type":"assistant","timestamp":stamp(14,8),"message":{"content":[{"type":"tool_use"},{"type":"text","text":"API_KEY=sample-only"}]}}),
                prompt(14, 13, "Future"),
            ],
        );
        assert_eq!(report.yesterday.len(), 1);
        assert_eq!(report.today.len(), 1);
        let old = &report.yesterday[0];
        assert_eq!(
            (
                old.title.as_str(),
                old.summary.as_str(),
                old.prompts,
                old.tools
            ),
            ("Old request", "Finished the review", 1, 0)
        );
        let new = &report.today[0];
        assert_eq!(
            (new.title.as_str(), new.prompts, new.tools),
            ("New request", 1, 1)
        );
        let result = serde_json::to_string(&report).unwrap();
        assert!(
            !result.contains("sample-only")
                && !result.contains("Ancient")
                && !result.contains("Future")
        );
        assert!(result.contains("••••"));
    }

    #[test]
    fn codex_metadata_subagents_and_tool_outputs_are_not_work_summaries() {
        let header =
            json!({"type":"session_meta","payload":{"id":ID,"source":"cli","cwd":"/work/Studio"}});
        let item = json!({"type":"event_msg","timestamp":stamp(14,7),"payload":{"type":"item_completed","item":{"type":"UserMessage","content":[{"text":"Review UI"}]}}});
        let mut sub = header.clone();
        sub["payload"]["source"] = json!({"subagent":"review"});
        assert!(sample("codex", vec![sub, item.clone()]).today.is_empty());
        let report = sample(
            "codex",
            vec![
                header,
                item,
                json!({"type":"event_msg","timestamp":stamp(14,7),"payload":{"type":"user_message","message":"Review UI"}}),
                json!({"type":"response_item","timestamp":stamp(14,8),"payload":{"type":"function_call"}}),
                json!({"type":"response_item","timestamp":stamp(14,9),"payload":{"type":"function_call_output","output":"x".repeat(2*1024*1024+10)}}),
                json!({"type":"event_msg","timestamp":stamp(14,10),"payload":{"type":"task_complete","last_agent_message":"Verified labels"}}),
            ],
        );
        assert_eq!(report.today.len(), 1);
        assert!(report.yesterday.is_empty());
        let row = &report.today[0];
        assert_eq!(
            (
                row.project.as_str(),
                row.title.as_str(),
                row.summary.as_str(),
                row.prompts,
                row.tools
            ),
            ("Studio", "Review UI", "Verified labels", 1, 1)
        );
    }

    #[test]
    fn later_requests_preserve_earlier_updates_and_count_distinct_requests() {
        let mut row = Entry::default();
        row.prompt("First", 1000);
        row.prompt("First", 1030);
        row.reply("Working", 3000);
        row.reply("Fixed login", 4000);
        row.prompt("Next", 6000);
        assert_eq!(row.prompts, 2);
        assert_eq!(row.earlier, ["Fixed login"]);
        assert!(row.summary.is_empty());
        assert_eq!(row.latest_request, "Next");
        for i in 1..=4 {
            row.reply(&format!("Done {i}"), 6000 + 2000 * i);
            row.prompt("Again", 6100 + 2000 * i);
        }
        assert_eq!(row.earlier, ["Done 2", "Done 3", "Done 4"]);
    }

    #[test]
    fn automatic_events_and_other_session_records_do_not_count_as_user_work() {
        let rows = vec![
            json!({"sessionId":ID,"type":"user","timestamp":stamp(14,4),"message":{"content":[{"type":"tool_result","content":"output"}]}}),
            json!({"sessionId":ID,"type":"user","timestamp":stamp(14,5),"message":{"content":"<system-reminder>test"}}),
            json!({"sessionId":ID,"type":"user","timestamp":stamp(14,6),"isMeta":true,"message":{"content":"meta"}}),
            json!({"sessionId":"other","type":"user","timestamp":stamp(14,7),"message":{"content":"other"}}),
        ];
        assert!(sample("claude", rows).today.is_empty());
    }
}
