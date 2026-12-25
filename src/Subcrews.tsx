import {agentName} from "./roomTeam";
import { useState } from "react";
import { Button } from "./affect/button";
import { apps, type App } from "./LinkedApps";
import { isApp, names, seat, type Seat } from "./roomTeam";
import type { Room } from "./Rooms";
import { redact } from "./privacy";
import "./subcrews.css";

type Part = { name: Seat | App; since: number; task: string };
export type Subcrew = { id: number; revision: number; name: string; goal: string; parts: Part[]; done: boolean };
export type GroupEdit = {action: "save_subcrew" | "remove_subcrew"; subcrew: Subcrew};
type Props = {newTask?:(app:App,text:string)=>void;room: Room; post: (edit: GroupEdit) => Promise<boolean>; disabled: boolean};

const empty: Subcrew = {id:0,revision:0,name:"",goal:"",done:false,parts:[]};

export function participants(room: Room): Part[] {
  return [
    ...room.members.map(m=>({name:seat(m),since:m.since ?? 0,task:""})),
    ...(room.links ?? []).filter(l=>l.lastSeen>0 && l.status!=="invited")
      .map(l=>({name:l.app,since:l.sinceEntry,task:""})),
  ];
}

export function planProblem(room: Room, draft: Subcrew) {
  const groups=room.subcrews ?? [];
  const available=participants(room);
  if ((draft.id && !groups.some(g=>g.id===draft.id && g.revision===draft.revision)) ||
      draft.parts.some(p=>!available.some(v=>v.name===p.name && v.since===p.since)))
    return "This plan or its members changed. Cancel and reopen it to see the latest version.";
  if (groups.some(g=>g.id!==draft.id && g.name.toLowerCase()===draft.name.trim().toLowerCase()))
    return "Choose a different name.";
  const text=[draft.name,draft.goal,...draft.parts.map(p=>p.task)];
  if (text.some(s=>s!==redact(s))) return "Remove credentials before sharing.";
  if (text.some((s,i)=>new TextEncoder().encode(s).length>(i===0?64:240))) return "Shorten the name, goal or responsibility.";
  return "";
}

export function Subcrews({room,post,disabled,newTask}: Props) {
  const groups=room.subcrews ?? [];
  const [draft,edit]=useState<Subcrew>();
  const [removing,remove]=useState<Subcrew>();
  const blocked=disabled || room.paused;
  const problem=draft && planProblem(room,draft);
  const save=(subcrew:Subcrew)=>post({action:"save_subcrew",subcrew});
  return <section aria-label="Subcrews" className="sc">
    <header>
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
        <rect x="7" y="1" width="6" height="5" rx="1.5"/><path d="M10 6v4M4 14v-3q0-1 1-1h10q1 0 1 1v3"/>
        <rect x="1" y="14" width="6" height="5" rx="1.5"/><rect x="13" y="14" width="6" height="5" rx="1.5"/>
      </svg>
      <strong>Subcrews</strong>
      {!draft && <button type="button" className="personal-link" disabled={blocked || groups.length>=8}
        onClick={()=>{remove(undefined);edit(empty)}}>+ New subcrew</button>}
    </header>
    {!draft && !groups.length && <p>Split the goal into smaller plans and choose who does what.</p>}
    {draft && <form onSubmit={async e=>{
      e.preventDefault();
      if (!blocked && !problem && await save(draft)) edit(undefined);
    }}>
      <p>Everyone in this crew can see the plan in MISSION.md. Saving it doesn’t start work.</p>
      <label>Name<input required autoFocus placeholder="Launch checks" value={draft.name} maxLength={64}
        onChange={e=>edit({...draft,name:e.target.value})}/></label>
      <label>Goal<input required placeholder="Verify the first sign-in on a clean Mac" value={draft.goal} maxLength={240}
        onChange={e=>edit({...draft,goal:e.target.value})}/></label>
      <fieldset>
        <legend>Responsibilities</legend>
        {participants(room).map(p=>{
          const chosen=draft.parts.find(v=>v.name===p.name);
          const rest=draft.parts.filter(v=>v.name!==p.name);
          return <div key={p.name} className="sc-member">
            <label><input type="checkbox" checked={!!chosen}
              onChange={()=>edit({...draft,parts:chosen ? rest : [...rest,p]})}/>{agentName(room,p.name)}</label>
            {chosen && <input aria-label={agentName(room,p.name)+" responsibility"} required placeholder="What should they do?" maxLength={240}
              value={chosen.task} onChange={e=>edit({...draft,parts:draft.parts.map(v=>v===chosen ? {...v,task:e.target.value}:v)})}/>}
          </div>;
        })}
      </fieldset>
      <small>After saving, choose a task separately for each agent you want to start.</small>
      {problem && <p role="alert">{problem}</p>}
      <div className="rm-actions">
        <Button size="sm" type="submit" disabled={blocked || !!problem || !draft.name.trim() || !draft.goal.trim() || draft.parts.some(p=>!p.task.trim())}>{draft.id?"Save plan":"Create subcrew"}</Button>
        <Button size="sm" variant="ghost" type="button" onClick={()=>edit(undefined)}>Cancel</Button>
      </div>
    </form>}
    {groups.map(g=><article key={g.id}>
      <header><strong>{g.name}</strong><span className="rm-state" data-tone={g.done?"ok":"neutral"}>{g.done?"Completed":"Planned"}</span></header>
      <div>{g.goal}</div>
      {!g.parts.length ? <small>No members yet</small> : <dl>{g.parts.map(p=><div key={p.name}>
        <dt>{agentName(room,p.name)}</dt><dd>{p.task}
          {!draft && !g.done && newTask && isApp(p.name) && room.links?.some(l=>l.app===p.name && l.sinceEntry===p.since && l.status==="linked" && l.work?.revision && !l.work.current) &&
            <button className="personal-link" disabled={blocked} onClick={()=>{if(isApp(p.name)) newTask(p.name,p.task)}}>Start with {agentName(room,p.name)}…</button>}
        </dd>
      </div>)}</dl>}
      {!draft && <div className="rm-actions">
        {removing?.id===g.id ? <>
          <span>Remove this shared plan?</span>
          <Button variant="secondary" size="sm" disabled={blocked} onClick={async()=>{
            if (await post({action:"remove_subcrew",subcrew:removing})) remove(undefined);
          }}>Remove plan</Button>
          <Button variant="ghost" size="sm" onClick={()=>remove(undefined)}>Cancel</Button>
        </> : <>
          <button className="personal-link" disabled={blocked} onClick={()=>{remove(undefined);edit(g)}}>Edit</button>
          <button className="personal-link" disabled={blocked} onClick={()=>save({...g,done:!g.done})}>{g.done?"Reopen":"Mark complete"}</button>
          <button className="personal-link" disabled={blocked} onClick={()=>remove(g)}>Remove</button>
        </>}
      </div>}
    </article>)}
  </section>;
}
