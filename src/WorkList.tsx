import { useEffect, useState } from "react";
import type { Agent } from "./types";
import type { Room } from "./Rooms";
import { call, isMock, pollCrew } from "./api";
import { HARNESS, harnessLogo } from "./logos";
import type { Filter } from "./status";
import { groupWork, labels, states, viewLabels, workRows, type SessionRef, type View, type Work } from "./workspace";
import "./workspace.css";

const paths = {
  rooms:"M3 4h18v13H10l-5 4v-4H3z M7 9h10M7 12h5",
  board:"M9 6h12M9 12h12M9 18h12M2 5l2 2 3-4M2 12l2 2 3-4M3 18h2",
  crew:"M14 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0M3 20a7 6 0 0 1 14 0M17 5a3.5 3.5 0 0 1 0 7M18 15q4 1 4 5",
  fleet:"M2 6q0-2 2-2h5l3 3h8q2 0 2 2v9q0 2-2 2H4q-2 0-2-2zM3 10h18",
  lanes:"M3 4v16M7 6h6M10 12h9M15 18h6",
  overlaps:"M12 3 2 20h20zM12 9v4m0 3v.2",
  open:"M9 6l6 6-6 6",
  plus:"M12 5v14M5 12h14",
};
function Icon({name}: {name:keyof typeof paths}) {
  return <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]}/></svg>;
}

export function Navigation({current, conflicts, change}: {
  current: View | "rooms" | null; conflicts:number; change:(v:View|"rooms")=>void;
}) {
  const tabs = {rooms:"Rooms",...viewLabels};
  return <nav className="ac-nav" aria-label="Workspace">
    {(Object.keys(tabs) as Array<keyof typeof tabs>).map(key=>
      <button key={key} aria-current={key===current ? "page":undefined} onClick={()=>change(key)}>
        <Icon name={key}/>{tabs[key]}{key==="overlaps" && conflicts>0 && <b>{conflicts}</b>}
      </button>)}
  </nav>;
}

function when(at: number) {
  if (!at) return null;
  const minutes = Math.max(0, Math.floor((Date.now()-at)/60000));
  return <time dateTime={new Date(at).toISOString()} title={new Date(at).toLocaleString()}>
    {minutes<1 ? "Now" : minutes<60 ? minutes+"m" : minutes<1440 ? Math.floor(minutes/60)+"h" : Math.floor(minutes/1440)+"d"}
  </time>;
}

function Team({rows}: {rows:Work[]}) {
  return <span className="ac-team">
    {rows.map(row=>row.source && <span key={row.key}>{harnessLogo(row.source,17)}{row.name || HARNESS[row.source].name}</span>)}
  </span>;
}

type Open = (row:Work)=>void;
function Task({group,open}: {group:Work[];open:Open}) {
  const first = group[0];
  const update = group.find(r=>r.step);
  const last = group.reduce((a,b)=>b.at>a.at ? b : a);
  return <button className="ac-task" onClick={()=>open(first)}>
    <span className="ac-subject"><strong>{first.title}</strong>
      <small>{first.project}{first.context!==first.title && " · " + first.context}</small>
    </span>
    <Team rows={group}/>
    <span className="ac-signal">
      <span data-state={first.state}>{first.status}</span>
      {update && <small data-step={update.stepState}>{update.step}</small>}
    </span>
    {when(last.at)}<Icon name="open"/>
  </button>;
}

function Tasks({rows,open}: {rows:Work[];open:Open}) {
  const groups = groupWork(rows,"taskKey");
  return <div className="ac-list">{states.map(state=>{
    const items = groups.filter(g=>g[0].state===state);
    if (!items.length) return null;
    return <section key={state}>
      <h2><i data-state={state}/>{labels[state]} <small>{items.length}</small></h2>
      {items.map(group=><Task key={group[0].taskKey} group={group} open={open}/>)}
    </section>;
  })}</div>;
}

function Agents({rows,open,onSelect}: {rows:Work[];open:Open;onSelect:(id:SessionRef)=>void}) {
  return <div className="ac-list">
    <div className="ac-agent ac-head"><span>Agent</span><span>Task</span><span>Activity and next step</span></div>
    {rows.filter(r=>r.source).map(r=><div className="ac-agent" key={r.key}>
      <span><Team rows={[r]}/><small data-state={r.state}>{r.status}</small></span>
      <button className="ac-subject" onClick={()=>open(r)}>
        <strong>{r.title}</strong><small>{r.project}{r.context!==r.title && " · " + r.context}</small>
      </button>
      <span className="ac-note">
        <span>{r.progress || r.step || (r.room ? "No recent update" : "Local session")}</span>
        {r.next && <small><b>Next</b> {r.next}</small>}
      </span>
      <span className="ac-more">
        {when(r.at)}
        {r.agent ? <button onClick={()=>onSelect(r.agent!)}>Details</button> :
          <button onClick={()=>open(r)}>Open room</button>}
      </span>
    </div>)}
  </div>;
}

function Projects({rows,open}: {rows:Work[];open:Open}) {
  return <div className="ac-list">{groupWork(rows,"folder").map(group=>{
    const first = group[0];
    const n = group.filter(g=>g.source).length;
    const tasks = groupWork(group,"taskKey");
    const needs = tasks.filter(t=>t[0].state==="waiting").length;
    const failed = tasks.filter(t=>t[0].state==="failed").length;
    return <details className="ac-project" key={first.folder}>
      <summary>
        <Icon name="open"/><Icon name="fleet"/>
        <span className="ac-subject"><strong>{first.project}</strong>
          <small>{first.folder.startsWith("/") ? first.folder : first.context}</small></span>
        <span className="ac-count">{tasks.length} {tasks.length===1 ? "task" : "tasks"} · {n} {n===1 ? "agent" : "agents"}</span>
        <span className="ac-signal"><span data-state={first.state}>
          {needs ? needs+" need"+(needs===1?"s":"")+" you" : failed ? failed+" failed" : labels[first.state]}
        </span><small>{first.title}</small></span>
        {when(Math.max(...group.map(g=>g.at)))}
      </summary>
      {tasks.map(task=><Task key={task[0].taskKey} group={task} open={open}/>)}
    </details>;
  })}</div>;
}

type Board = "board"|"crew"|"fleet";
type Props = {
  view: Board; agents: Agent[]; filter: Filter; onSelect: (id:SessionRef)=>void;
  onRoom:(id:string|null)=>void; reset:()=>void;
};
export function WorkList({view,rows,onSelect,onRoom,reset}: Omit<Props,"agents"|"filter"> & {rows:Work[]}) {
  const open = (r:Work) => r.room ? onRoom(r.room) : r.agent && onSelect(r.agent);
  const count = view==="crew" ? rows.filter(r=>r.source).length : groupWork(rows,view==="board" ? "taskKey":"folder").length;
  return <section className="ac-work">
    <header><h1>{viewLabels[view]} <small>{count}</small></h1>
      <button className="ac-create" onClick={()=>onRoom(null)}><Icon name="plus"/>New room</button>
    </header>
    {!count ? <div className="ac-empty">
      <h2>No matching {viewLabels[view].toLowerCase()}</h2>
      <p>Choose another time window, or open a room to work together.</p>
      <button className="personal-link" onClick={reset}>Show all sessions</button>
    </div> : view==="board" ? <Tasks rows={rows} open={open}/> :
      view==="crew" ? <Agents rows={rows} open={open} onSelect={onSelect}/> :
      <Projects rows={rows} open={open}/>}
  </section>;
}

export function Workspace({agents,filter,scannedAt,...props}: Props & {scannedAt:number}) {
  const [data,set] = useState<{rooms:Room[];offline:boolean}>();
  useEffect(()=>pollCrew(async current=>{
    try {
      const snapshot = await call<{rooms:Room[]}>("mission_rooms");
      if (current()) set({rooms:snapshot?.rooms ?? [],offline:!snapshot && !isMock});
    } catch {
      if (current()) set({rooms:[],offline:true});
    }
  }),[]);
  if (!data) return <p role="status">Loading work…</p>;
  const fresh = Date.now() - scannedAt < 15_000;
  return <>
    {data.offline && <p role="alert">Rooms unavailable.</p>}
    {!fresh && <p role="status">Waiting for current local activity.</p>}
    <WorkList {...props} rows={workRows(data.rooms,fresh ? agents : [],filter)}/>
  </>;
}
