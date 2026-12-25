import {participants} from "./Subcrews";
import {agentName} from "./roomTeam";
import { PlanEditor } from "./RoomPlan";
import { Screenshot } from "./RoomImages";
import { harnessLogo } from "./logos";
import { Button } from "./affect/button";
import { useState } from "react";
import { pipelineView, stageName, stateName, type Plan, type Pipeline, type Step } from "./pipelineView";
import { names, providerOf } from "./roomTeam";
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

const time=(stamp:number)=><time title={new Date(stamp).toLocaleString()}>{new Date(stamp).toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"})}</time>;

type Change = {action:"set_plan";plan:Plan}|{action:"close_work"|"remove_image";reply_to:number};
type Props = {room:Room;openEntry:(id:number)=>void;disabled:boolean;post:(a:Change)=>Promise<boolean>};

function Source({room,step:s}:{room:Room;step:Step}) {
  return <div className="rp-proof">
    <div><strong data-state={s.state}>{stageName[s.step]} · {stateName[s.state]}</strong>
      {s.state!=="waiting" && <span>{s.verified?"Confirmed by Agent Crew":s.by?"Reported by "+agentName(room,s.by):"Former chat"}</span>}
      {s.at!=null && time(s.at)}
      {s.version && <code title={s.version}>{s.version.slice(0,8)}</code>}
    </div>
    {s.state==="stale" && <p>This report covers an older build.</p>}
    {s.note && <p>{s.note}</p>}
    {s.state==="waiting" && <p>Waiting for a stage report. A chat update alone doesn’t pass this step.</p>}
  </div>;
}

function Checks({checks:c}:{checks:NonNullable<Pipeline["checks"]>}) {
  const total=c.passed+c.failed+c.running+c.skipped;
  return <div className="rp-checks" data-state={c.stale?"stale":c.failed?"failed":c.running?"active":"waiting"}>
    <strong>GitHub · {c.repo} #{c.number}</strong>
    <code title={c.sha}>{c.sha.slice(0,8)}</code>{time(c.at)}
    {c.stale && <strong>Older build</strong>}
    {total ? <span>{c.passed} passed · {c.failed} failed · {c.running} running · {c.skipped} skipped</span> :
      <span>No checks reported</span>}
  </div>;
}

function History({room,item}:{room:Room;item:Pipeline}) {
  const steps=item.steps.filter(s=>s.state!=="waiting");
  return <details className="rp-history">
    <summary>{item.state==="finished"?"Finished":"Closed unfinished"} · {item.title||"Task #"+item.task}</summary>
    {item.endedAt && <small>Ended {new Date(item.endedAt).toLocaleString()}</small>}
    {item.people?.map(p=><p key={p.name}>{agentName(room,p.name)} · {p.done?"Done":"Unfinished"}{p.note && " · "+p.note}</p>)}
    {steps.length ? steps.map(s=><Source room={room} key={s.step} step={s}/>) : <p>No stage reports were recorded.</p>}
    {item.checks && <Checks checks={item.checks}/>}
  </details>;
}

export function RoomPipeline(props:Props) {
  const [editing,edit]=useState(false);
  const {room,post,disabled}=props;
  return <section className="rm-pipeline" aria-label="Task pipeline">
    <header><h3>Pipeline</h3>
      <small>{room.plan?"Your plan":"Default stages"}</small>
      <button type="button" disabled={disabled} className="personal-link" onClick={()=>edit(!editing)}>
        {editing?"Close editor":room.plan?"Edit plan":"Set up plan"}
      </button>
    </header>
    {editing && <PlanEditor ids={participants(room).map(p=>p.name)} aliases={room.aliases} saved={room.plan??undefined} disabled={disabled} close={()=>edit(false)} save={plan=>post({action:"set_plan",plan})}/>}
    {room.chat_only ? <p className="rp-empty">Planning only{room.plan && " · " + room.plan.stages.map(s=>stageName[s.step]+(s.lead==="team"?"":" · "+agentName(room,s.lead))).join(" → ")}</p> : <Progress key={room.pipeline?.task??"empty"} {...props}/>}
  </section>;
}

function Progress({room,openEntry,disabled,post}:Props) {
  const [selected,select]=useState<Step["step"]>();
  const [closing,confirm]=useState(false);
  const {steps,summary,focus,reconnect,report,previous,other,plan,pending}=pipelineView(room);
  const shown=steps.find(s=>s.step===selected) ?? (selected==="preview" ? report?.steps.find(s=>s.step==="preview") : undefined);
  const passed=steps.filter(s=>s.state==="passed").length;
  const title=report?.title || (report && room.entries.find(e=>e.kind==="work" && e.id===report.task)?.text);
  const image=report && !room.paused ? room.entries.slice().reverse().find(e=>e.kind==="update" && e.to==="both"
    && e.reply_to===report.task && e.image && e.image.kind!=="removed") : undefined;
  const running=room.team?.state==="active" && room.team.parts.some(p=>p.entry===report?.task && !p.done);
  const bad=report?.checks?.failed && !report.checks.stale || other.some(s=>s.state==="failed");
  return <>
    {plan.outcome && <p className="rp-goal"><small>Goal · </small>{plan.outcome}</p>}
    <div className="rp-heading">
      <div>{title && <strong>{title}</strong>}
        <span role="status" data-state={bad?"failed":room.paused||pending?"waiting":focus.state}>{summary}</span>
      </div>
      {report && <small>#{report.task} {report.version && <code title={report.version}>· {report.version.slice(0,8)}</code>}</small>}
    </div>
    {reconnect && <p role="status" data-state="stale">{reconnect}</p>}
    <ol style={{"--count":steps.length} as React.CSSProperties}>
      {steps.map((s,i)=>{
        const lead=plan.stages[i].lead;
        return <li key={s.step} data-state={s.state}>
          <button type="button" onClick={()=>select(s.step===selected?undefined:s.step)}
            aria-label={stageName[s.step]+", "+stateName[s.state]+(s.by?", reported by "+agentName(room,s.by):"")}
            aria-expanded={selected===s.step} title={stateName[s.state]+(s.by?" · "+agentName(room,s.by):"")}>
            <Mark state={s.state}/><span>{stageName[s.step]}</span>
            {lead!=="team" && <small>{agentName(room,lead)}</small>}
          </button>
        </li>;
      })}
    </ol>
    {shown && <div className="rm-evidence">
      <Source room={room} step={shown}/>
      {shown.step==="preview" && image?.image && <>
        <small>Task screenshot{image.from!=="you" && image.from!=="crew" && " from "+agentName(room,image.from)} · {time(image.at)}
          {steps.some(s=>s.step==="build" && s.at && s.at>image.at) && " · Before this build"}</small>
        <Screenshot key={image.id} room={room.id} entry={image.id} image={image.image} agent disabled={disabled}
          remove={()=>void post({action:"remove_image",reply_to:image.id})}/>
        <button type="button" className="personal-link" onClick={()=>openEntry(image.id)}>View task image in chat</button>
      </>}
    </div>}
    {!report && !pending && !room.paused && <p className="rp-empty">Start a task in chat or have a connected agent report work you gave it in its own app.</p>}
    {report && <>
      <div className="rp-progress">
        <progress max={steps.length} value={passed} aria-label="Stages passed"/>
        <small>{passed} of {steps.length} passed</small>
        {image && <button className="personal-link" onClick={()=>steps.some(s=>s.step==="preview")?select("preview"):openEntry(image.id)}>View preview</button>}
      </div>
      {!!report.people?.length && <div className="rp-people">
        {report.people.map(p=>{
          const source=room.entries.slice().reverse().find(e=>e.id>=report.task && e.kind==="update" && e.to==="both" && e.from===p.name && e.text===p.note);
          return <div key={p.name}>
            <div>{harnessLogo(providerOf(p.name),15)}<b>{agentName(room,p.name)}</b>
              <small>{p.done?"Done":p.note?"Updated":"Joined"}{p.at && <> · {time(p.at)}</>}</small>
            </div>
            {p.note && (source?<button className="rp-note" title="View in chat" onClick={()=>openEntry(source.id)}>{p.note}</button>:<p>{p.note}</p>)}
          </div>;
        })}
      </div>}
      {report.checks && <Checks checks={report.checks}/>}
      {!!other.length && <details className="rp-history"><summary>Reports outside your plan · {other.length}</summary>
        {other.map(s=><Source room={room} key={s.step} step={s}/>)}</details>}
      {!running && !pending && <div className="rp-end">
        {closing ? <>
          <p>This moves the item to history as unfinished. Each chat keeps running in its own app.</p>
          <Button size="sm" variant="ghost" onClick={()=>confirm(false)}>Cancel</Button>
          <Button size="sm" disabled={disabled} onClick={()=>post({action:"close_work",reply_to:report.task})}>Close tracking</Button>
        </> : <button className="personal-link" disabled={disabled} onClick={()=>confirm(true)}>Stop tracking…</button>}
      </div>}
    </>}
    {previous && <History room={room} key={previous.task} item={previous}/>}
  </>;
}
