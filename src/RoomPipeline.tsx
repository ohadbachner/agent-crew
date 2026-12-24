import { useState } from "react";
import { pipelineView, stageName, stateName, type Step } from "./pipelineView";
import { names } from "./roomTeam";
import type { Room } from "./Rooms";
import "./room-pipeline.css";

function Mark({state}: {state: Step["state"]}) {
  return <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true"
    fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    {state === "passed" ? <>
      <circle cx="10" cy="10" r="9" fill="currentColor" stroke="none" />
      <path d="m6 10 2.7 2.8 5.4-5.5" stroke="var(--panel)"/>
    </> : <>
      <circle cx="10" cy="10" r={state === "waiting" ? 6.5 : 8.5}/>
      {state === "active" && <circle cx="10" cy="10" r="4.5" fill="currentColor" stroke="none"/>}
      {state === "stale" && <path d="M10 5.5V10l3 1.8"/>}
      {state === "failed" && <path d="m7 7 6 6m0-6-6 6"/>}
    </>}
  </svg>;
}

export function RoomPipeline({room, openEntry}: {room: Room; openEntry: (id:number) => void}) {
  const [selected, select] = useState<Step["step"]>();
  const {steps, summary, focus, reconnect} = pipelineView(room);
  const shown = steps.find(s => s.step === selected);
  const report = room.pipeline;
  const image = report && room.entries.slice().reverse().find(e => e.kind === "update" && e.to === "both"
    && e.reply_to === report.task && e.image && e.image.kind !== "removed");
  return <section className="rm-pipeline" aria-label="Task pipeline">
    <header>
      <h3>Pipeline</h3>
      <span role="status" data-state={focus.state}>{summary}</span>
      {report && <small>Task #{report.task}{report.version && <> · <code title={report.version}>{report.version.slice(0,8)}</code></>}</small>}
    </header>
    {reconnect && <p role="status" data-state="stale">{reconnect}</p>}
    <ol>
      {steps.map(s => <li key={s.step} data-state={s.state}>
        <button type="button" onClick={()=>select(s.step === selected ? undefined : s.step)}
          aria-label={stageName[s.step] + ", " + stateName[s.state] + (s.by ? ", reported by " + names[s.by] : "")}
          aria-expanded={selected === s.step} title={stateName[s.state] + (s.by ? " · " + names[s.by] : "")}>
          <Mark state={s.state}/><span>{stageName[s.step]}</span>
        </button>
      </li>)}
    </ol>
    {shown && <div className="rm-evidence">
      <strong data-state={shown.state}>{stageName[shown.step]} · {stateName[shown.state]}</strong>
      {shown.state !== "waiting" && <span>Reported by {shown.by ? names[shown.by] : "a chat that left"}</span>}
      {shown.at != null && <time>{new Date(shown.at).toLocaleString()}</time>}
      {shown.version && <code>{shown.version}</code>}
      {shown.state === "stale" && <p>This report covers an older build. Check the current version again.</p>}
      {shown.note && <p>{shown.note}</p>}
      {shown.step === "preview" && image && <button type="button" className="personal-link"
        onClick={()=>openEntry(image.id)}>View task image in chat</button>}
      {shown.state === "waiting" && <p>No one has reported this step for this task yet.</p>}
      {shown.state === "waiting" && report && focus.state === "waiting" &&
        <p>Recent activity shows work as it happens. Pipeline steps need a separate report. After an app update, reconnect the Agent Crew tool in any chat still using the older version.</p>}
    </div>}
  </section>;
}
