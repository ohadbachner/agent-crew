import { useEffect, useState } from "react";
import { call, isMock } from "./api";
import { Button } from "./affect/button";
import { SegmentedControl } from "./affect/segmented-control";
import { HARNESS, harnessLogo } from "./logos";
import { displayName, usePreferences } from "./personal";
import { plain } from "./views";

type Day = "today" | "yesterday";
type Entry = {
  id: string; source: "claude" | "codex"; title: string; project: string;
  lastAt: number; summary: string; earlier: string[]; prompts: number; tools: number;
};
type Report = Record<Day, Entry[]> & { date: string; incomplete: boolean };

function count(n: number, unit: string) {
  return n + " " + unit + (n === 1 ? "" : "s");
}

export function DayEntries({ rows }: { rows: Entry[] }) {
  const prefs = usePreferences();
  const groups = new Map<string, Entry[]>();
  for (const entry of rows) {
    if (!groups.has(entry.project)) groups.set(entry.project, []);
    groups.get(entry.project)!.push(entry);
  }
  if (!rows.length) return <p className="report-empty">No Claude Code or Codex activity recorded for this day.</p>;
  const requests = rows.reduce((sum, r) => sum + r.prompts, 0);
  return <>
    <div className="report-totals">
      <div><b>{groups.size}</b>{groups.size === 1 ? "Project" : "Projects"}</div>
      <div><b>{rows.length}</b>{rows.length === 1 ? "Session" : "Sessions"}</div>
      <div><b>{requests}</b>{requests === 1 ? "Request" : "Requests"}</div>
    </div>
    {[...groups].map(([name, entries]) => <section key={name} className="report-group">
      <h3>{name}<small>{count(entries.length, "session")}</small></h3>
      {entries.map(row => {
        const title = displayName(row, prefs);
        return <article key={row.source + row.id}>
          <div className="report-origin">
            {harnessLogo(row.source, 15)}{HARNESS[row.source].name}
            <time>{new Date(row.lastAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</time>
          </div>
          <strong>{title}</strong>
          {row.summary && <p>{plain(row.summary)}</p>}
          {row.earlier.length > 0 && <details>
            <summary>Earlier updates ({row.earlier.length})</summary>
            {row.earlier.map((update, i) => <p key={i}>{plain(update)}</p>)}
          </details>}
          <small>{count(row.prompts, "request")} · {count(row.tools, "tool call")}</small>
        </article>;
      })}
    </section>)}
  </>;
}

export function DailyReport({ onClose }: { onClose: () => void }) {
  const [day, setDay] = useState<Day>("today");
  const [report, setReport] = useState<Report>();
  const [error, setError] = useState(false);
  const [revision, refresh] = useState(0);
  useEffect(() => {
    let current = true;
    setError(false);
    setReport(undefined);
    const timer = setTimeout(() => {
      if (isMock) { setError(true); return; }
      void call<Report>("daily_report").then(data => {
        if (current) setReport(data);
      }, () => { if (current) setError(true); });
    }, 0);
    const midnight = setTimeout(() => refresh(r => r + 1), new Date().setHours(24, 0, 0, 200) - Date.now());
    return () => { current = false; clearTimeout(timer); clearTimeout(midnight); };
  }, [revision]);
  const date = report ? new Date(report.date + "T12:00:00") : new Date();
  if (day === "yesterday") date.setDate(date.getDate() - 1);
  return <section className="personal daily" aria-label="Daily report">
    <header><h2>Daily report</h2><Button size="sm" variant="secondary" onClick={onClose}>Done</Button></header>
    <div className="report-toolbar">
      <SegmentedControl<Day> aria-label="Report day" size="sm" value={day} onChange={setDay}
        options={[{value:"today", label:"Today"}, {value:"yesterday", label:"Yesterday"}]} />
      <button className="personal-link" disabled={!report && !error} onClick={() => refresh(r => r + 1)}>Refresh</button>
    </div>
    <div className="report-date">{date.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" })}</div>
    <p className="personal-intro">Local Claude Code and Codex sessions, grouped by project. Each entry shows the latest recorded update for that day.</p>
    {error ? <p role="alert">{isMock ? "Open the Mac app to see local session reports." : "Couldn’t load your report. Try Refresh."}</p> :
      !report ? <p role="status">Reading local activity…</p> :
      <>{report.incomplete && <p role="status">Some session logs couldn’t be read.</p>}
        <DayEntries rows={report[day]} /></>}
  </section>;
}
