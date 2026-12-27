import { AddAgent } from "./AddAgent";
import {agentName, audience} from "./roomTeam";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "./affect/button";
import { harnessLogo } from "./logos";
import { invalidTask } from "./roomChatWork";
import { localChat, nowLine } from "./roomWork";
import type { Agent } from "./types";
import type { Room } from "./Rooms";
import "./room-start.css";

import { seat, type Seat, type Target } from "./roomTeam";

import { linkedProblem, linkedStatus, workLabel, linkedTargets, type LinkedTarget, selectedStart, type StartAction } from "./linkedWork";
import { AppName, type App } from "./LinkedApps";
import { chatState, inviteOptions, linkState, latestLinkedReports } from "./RoomLinks";

export function Now({room, agents, ready=[]}: {room: Room; agents: Agent[]; ready?:App[]}) {
  const reports=latestLinkedReports(room);
  return <section aria-label="Now" className="rm-now">
    <strong>Now</strong>
    <div className="rm-now-list" data-four={room.members.length+inviteOptions(ready,room.links??[]).length===4}>
    {room.members.map(m => {
      const line = nowLine(room, m, agents);
      const native = !room.paused && localChat(m, agents)?.status==="waiting";
      return <div key={seat(m)} className="rm-now-line" data-tone={line.tone}>
        {harnessLogo(m.provider,16)}<b>{agentName(room,seat(m))}</b>
        <span title={line.label.length > 24 || line.label.includes(" · ") ? line.label : undefined}>{line.label.split(" · ", 1)[0]}</span>
        {line.time && <small>{line.time}</small>}
        {native && <small className="rp-jump">If there’s no crew prompt, open {agentName(room,seat(m))} · chat ending in <code>{m.id.slice(-6)}</code></small>}
      </div>;
    })}
    {room.links && inviteOptions(ready,room.links).map(target=>{
      const link=room.links?.find(l=>l.app===target), state=linkState(link);
      const chat=link?.chatSince!=null && !room.paused ? chatState(link) : "";
      const work=linkedStatus(link);
      const latest=reports.find(r=>r.app===target);
      const label=(state==="Linked" && (work || (link?.botAutomatic && "Automatic pickup") || chat || link?.task ||
        (latest?.kind==="linked_work" ? workLabel(latest.delivery) : latest?.text))) || state;
      const warn=link?.work?.permission || state==="Offline" || (!work && chat && chat!=="Listening" && !link?.botAutomatic);
      return <div key={target} className="rm-now-line" data-tone={warn?"warn":state==="Linked"?"ok":""}>
        <AppName target={target} size={16} iconOnly/><b>{agentName(room,target)}</b><span title={label}>{label}</span>
      </div>;
    })}
    </div>
  </section>;
}

export function StartWork({room, initial, busy, error, close, start, bar, expand, group, send}: {
  send?: import("./Rooms").Send;
  group?: import("./Subcrews").Subcrew;
  bar?: boolean; expand?: () => void;
  room: Room; initial: {target: Target | ""; linked?:LinkedTarget[]; text: string}; busy: boolean; error: string;
  close: () => void; start: (action: StartAction) => Promise<void>;
}) {
  const [confirm, setConfirm] = useState(false);
  const modal = useRef<HTMLDialogElement>(null);
  const allowed = (id:string) => !group || group.parts.some(p=>p.name===id);
  const chats = room.chat_only ? [] : room.members.filter(m=>allowed(seat(m)));
  const [picked, choose] = useState<Seat[]>(()=>chats.map(seat).filter(id=>initial.target==="both" || initial.target===id));
  const [linked, setLinked] = useState<LinkedTarget[]>(initial.linked ?? []);
  const options = linkedTargets(room).filter(([id])=>allowed(id));
  // Never reuse a confirmation across membership changes. Retain the task
  // and selections on a pure addition, never select the newcomer implicitly.
  const snapshot = audience(room);
  const previous = useRef(room);
  const priorGroup=useRef(group?.revision);
  const [changed, warn] = useState(false);
  useLayoutEffect(()=>{
    const before=previous.current;
    previous.current=room;
    const groupChanged=priorGroup.current!==group?.revision;
    priorGroup.current=group?.revision;
    if(!groupChanged && audience(before)===snapshot) return;
    setConfirm(false);
    if(groupChanged || before.members.some(m=>!room.members.some(next=>seat(next)===seat(m) && next.id===m.id && next.since===m.since))
       || JSON.stringify(before.chatAudience)!==JSON.stringify(room.chatAudience)
       || Object.entries(before.aliases??{}).some(([id,name])=>room.aliases?.[id as keyof typeof room.aliases]!==name)) {
      choose([]);setLinked([]);warn(true);
    }
  },[snapshot,room,group?.revision]);
  const selected = chats.filter(m=>picked.includes(seat(m)));
  const problem = selected.length!==picked.length || linked.some(([app])=>!allowed(app)) || group?.done
    ? "The crew changed. Reopen the task." : linkedProblem(room,linked);
  const [text, change] = useState(initial.text);
  const clean = text.trim();
  const invalid = invalidTask(clean);
  const waiting = room.pendingStarts?.some(s=>picked.includes(seat(s)));
  const participants = [...selected.map(seat), ...linked.map(([app])=>app)];
  const blocked = room.paused || (picked.length>0 && (room.members.length<2 || room.members.some(m=>m.connected===false)));
  const label = participants.length===1 ? "Start "+agentName(room,participants[0]) :
    participants.length ? "Start "+participants.length+" agents" : "Start";
  const folder = room.project||room.members[0]?.cwd;
  const botAuto = room.links?.some(l=>l.app==="grokbot" && l.botAutomatic);
  const automatic = (app:App)=>room.links?.find(l=>l.app===app)?.automatic;
  const folders = [...new Set([...(selected.length ? selected.map(m=>m.cwd) : [folder]),...linked.map(([app])=>automatic(app))].filter(Boolean))];
  const [acceptedPaths,acceptPaths]=useState("");
  const pathChoice=JSON.stringify([room.id,participants,folders]);
  const devin = linked.some(([app])=>app.startsWith("devin") && automatic(app));
  useEffect(() => {
    const dialog = modal.current!;
    dialog.showModal();
    dialog.querySelector("textarea")?.focus();
    return () => dialog.close();
  }, []);
  const ready = (bar&&!confirm||folders.length<2||acceptedPaths===pathChoice) && !busy && !blocked && !waiting && !invalid && !!clean && !problem && !!participants.length;
  const editing = bar && !confirm;
  return <dialog ref={modal} className="rm-start-work" aria-label="Start work" onCancel={e=>{e.preventDefault();if(!busy)close();}}>
    {expand ? <button onClick={expand} aria-label="Expand task">↗</button> : <>
    {bar ? <h2>Start work</h2> : <div className="rm-start-heading">
      <h2>Start work</h2>
      <small className="rm-start-context" title={room.goal}>{group?.name ?? room.goal}</small>
    </div>}
    {(!bar || editing) && <>
    {send && <AddAgent room={room} group={group} send={send} disabled={busy || !!room.paused}/>}
    {changed && !participants.length && <small>Team changed. Select agents again.</small>}
    <fieldset disabled={busy}>
      <legend className={send?"rm-sr-agents":undefined}>Agents</legend>
      <div>{chats.map(m=>{
        const id=seat(m), on=picked.includes(id);
        return <button type="button" key={id} aria-label={agentName(room,id)} aria-pressed={on}
          onClick={()=>choose(on ? picked.filter(p=>p!==id) : [...picked,id])}>
          {harnessLogo(m.provider,17)}<span>{agentName(room,id)}</span>
        </button>;
      })}
      {options.map(([app,revision])=>{
        const on=linked.some(([a])=>a===app);
        const busyApp=room.links?.find(l=>l.app===app)?.work?.current;
        return <button key={app} type="button" disabled={!!busyApp && !on} aria-pressed={on} aria-label={agentName(room,app)}
          onClick={()=>setLinked(on ? linked.filter(([a])=>a!==app) : [...linked,[app,revision]])}>
          <AppName target={app} size={17} iconOnly/><span>{agentName(room,app)}{busyApp && " · Busy"}</span>
        </button>;
      })}</div>
      {!chats.length && !options.length && <small>No agents available for work.</small>}
    </fieldset>
    <label>Task
      <textarea disabled={busy} value={text} onChange={e=>change(e.target.value)} rows={3}
        placeholder="What should they do?"/>
    </label>
    </>}
    <div className="rm-audience-check">
    {bar && confirm && <><strong>{room.goal}</strong><p>{clean}</p>
      <small>{participants.map(id=>agentName(room,id)).join(", ")}</small></>}
    {!editing && <>
      <small>Visible to the whole crew.{devin && " Devin can edit files without asking."}</small>
      {linked.some(([app])=>app==="grokbot") && (botAuto ? <small>Grok Bot picks up automatically. Review requests in Grok Bot.</small> : <small>Grok Bot checks in manually. After starting, use Copy for Grok Bot on its crew card within 15 minutes.</small>)}
      {linked.some(([app])=>app!=="grokbot" && !automatic(app)) && <small>Any chat sharing a manual connection can pick up its task. Check the project first.</small>}
      {folders.length>1 && <label><input type="checkbox" checked={acceptedPaths===pathChoice} onChange={e=>acceptPaths(e.target.checked?pathChoice:"")}/> Use separate folders for this task</label>}
      <details open={folders.length>1}>
        <summary>Details</summary>
        <small>{group ? room.goal+" · " : ""}Normal permissions apply.</small>
        {folders.length===1 && <small>{folders[0]}</small>}
        {selected.map(m=><small key={seat(m)}>{agentName(room,seat(m))} · {m.id.slice(-6)}{folders.length>1 && " · "+m.cwd}</small>)}
        {linked.map(([app])=><small key={app}>{agentName(room,app)} · {automatic(app) ? "Automatic pickup. Review requests here." : app==="grokbot" && botAuto ? "Automatic pickup via Grok Bot." : "Manual pickup."}
          {folders.length>1 && automatic(app) && " "+automatic(app)}</small>)}
      </details>
    </>}
    {invalid && <p role="alert">Use one line of up to 1,000 bytes without credentials.</p>}
    {problem ? <p role="alert">{problem}</p> : blocked ? <p role="alert">Reconnect all chats and resume sharing first.</p> :
      waiting ? <p role="alert">A selected chat has a pending start. Wait for pickup or cancel it first.</p> :
      error && <p role="alert">{error}</p>}
    </div>
    <div className="rm-actions">
      {bar && confirm ? <Button variant="ghost" disabled={busy} onClick={()=>setConfirm(false)}>Back</Button> :
        <Button variant="ghost" disabled={busy} onClick={close}>Cancel</Button>}
      {editing ? <Button key="review" disabled={!ready} onClick={()=>setConfirm(true)}>Review</Button> :
      <Button key={label} disabled={!ready} onClick={()=>start(selectedStart(room,picked,linked,clean,group))}>
        {label}
      </Button>}
    </div>
    </>}
  </dialog>;
}
