import {agentName} from "./roomTeam";
import { useEffect, useRef, useState } from "react";
import { Button } from "./affect/button";
import { harnessLogo } from "./logos";
import { invalidTask } from "./roomChatWork";
import { localChat, nowLine } from "./roomWork";
import type { Agent } from "./types";
import type { Room } from "./Rooms";
import "./room-start.css";

import { names, providerOf, seat, type Target } from "./roomTeam";

import { linkedProblem, linkedStatus, workLabel, linkedTargets, type LinkedTarget, type WorkChoice } from "./linkedWork";
import { AppName, apps, type App } from "./LinkedApps";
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
      const label=(state==="Linked" && (work || chat || link?.task ||
        (latest?.kind==="linked_work" ? workLabel(latest.delivery) : latest?.text))) || state;
      const warn=link?.work?.permission || state==="Offline" || (!work && chat && chat!=="Listening");
      return <div key={target} className="rm-now-line" data-tone={warn?"warn":state==="Linked"?"ok":""}>
        <AppName target={target} size={16} iconOnly/><b>{agentName(room,target)}</b><span title={label}>{label}</span>
      </div>;
    })}
    </div>
  </section>;
}

export function StartWork({room, initial, busy, error, close, start, bar, expand, allowed}: {
  allowed?: import("./roomTeam").AgentId[];
  bar?: boolean; expand?: () => void;
  room: Room; initial: {target: Target | ""; linked?:LinkedTarget[]; text: string}; busy: boolean; error: string;
  close: () => void; start: (choice: WorkChoice, text: string) => Promise<void>;
}) {
  const [confirm, setConfirm] = useState(false);
  const modal = useRef<HTMLDialogElement>(null);
  const [target, choose] = useState(initial.target);
  const [linked, setLinked] = useState<LinkedTarget[]>(initial.linked ?? []);
  const options = linkedTargets(room).filter(([id])=>!allowed || allowed.includes(id));
  const problem = linkedProblem(room,linked);
  const [text, change] = useState(initial.text);
  const clean = text.trim();
  const invalid = invalidTask(clean);
  const titles = {...names, both: options.length ? room.members.length > 2 ? "All paired chats" : "Codex + Claude Code" : room.members.length > 2 ? "All chats" : "Both chats"};
  const selected = room.members.filter(m => target === "both" || seat(m) === target);
  const waiting = room.pendingStarts?.some(s => target === "both" || seat(s) === target);
  const participants=[...selected.map(m=>agentName(room,seat(m))+" · "+m.id.slice(-6)),...linked.map(([app])=>agentName(room,app))];
  const blocked = room.paused || (!!target && (room.members.length < 2 || room.members.some(m => m.connected === false)));
  const label = linked.length ? participants.length===1 ? "Start "+participants[0] : "Start "+participants.length+" agents" :
    target==="both" ? room.members.length > 2 ? "Start all chats" : "Start both chats" : target ? "Start "+agentName(room,target) : "Start task";
  useEffect(() => {
    const dialog = modal.current!;
    dialog.showModal();
    dialog.querySelector("textarea")?.focus();
    return () => dialog.close();
  }, []);
  const ready = !busy && !blocked && !waiting && !invalid && !!clean && !problem && !!participants.length;
  const editing = bar && !confirm;
  return <dialog ref={modal} className="rm-start-work" aria-label="Start work" onCancel={e=>{e.preventDefault();if(!busy)close();}}>
    {expand ? <button onClick={expand} aria-label="Expand task">↗</button> : <>
    <h2>Start work</h2>
    {!bar && <small>{room.goal}{room.members[0]?.cwd && " · "+room.members[0].cwd}</small>}
    {(!bar || editing) && <>
    <fieldset disabled={busy}>
      <legend>Who should start?</legend>
      <div>{!room.chat_only && (["both", ...room.members.map(seat)] as Target[]).filter(p=>!allowed || (p!=="both" && allowed.includes(p))).map(p =>
        <button type="button" key={p} aria-label={(p==="both"?titles.both:agentName(room,p))} aria-pressed={target===p} onClick={()=>choose(p===target && options.length ? "" : p)}>
          {p==="both" ? <>{harnessLogo("codex",15)}{harnessLogo("claude",15)}</> : harnessLogo(providerOf(p),17)}{(p==="both"?titles.both:agentName(room,p))}
        </button>)}
        {options.map(([app,revision])=>{
          const picked=linked.some(([a])=>a===app);
          const busyApp=room.links?.find(l=>l.app===app)?.work?.current;
          return <button key={app} type="button" disabled={!!busyApp && !picked} aria-pressed={picked} aria-label={agentName(room,app)}
            onClick={()=>setLinked(picked ? linked.filter(([a])=>a!==app) : [...linked,[app,revision]])}>
            <AppName target={app} size={17} iconOnly/>{agentName(room,app)}{busyApp && " · Busy"}
          </button>;
        })}</div>
    </fieldset>
    <label>What should {participants.length===1 ? participants[0].split(" · ")[0] : "they"} do?
      <textarea disabled={busy} value={text} onChange={e=>change(e.target.value)} rows={3}
        placeholder="For example, check the checkout totals and report any differences."/>
    </label>
    </>}
    <div className="rm-audience-check">
    {bar && <strong>{room.goal}{room.members[0]?.cwd && " · "+room.members[0].cwd}</strong>}
    {bar && confirm && <p>{clean}</p>}
    {!editing && <>
    <small aria-live="polite">{participants.length ? "Shared with the crew. Sending to "+participants.join(", ")+". Normal permissions apply." : "Choose at least one agent."}</small>
    {linked.map(([app])=>{
      const folder=room.links?.find(l=>l.app===app)?.automatic;
      return folder && <small key={app} style={{overflowWrap:"anywhere"}}>{agentName(room,app)} · Automatic pickup in <code>{folder}</code>. Review requests here. {app.startsWith("devin") && "Devin Code mode can edit files without prompting."}</small>;
    })}
    {linked.some(([app])=>!room.links?.find(l=>l.app===app)?.automatic) && <small>Manually linked apps pick up tasks at check-in. Any chat sharing the connection can collect the task. Check the project in each app.</small>}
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
      <Button key={label} disabled={!ready} onClick={()=>start({target,linked_targets:linked},clean)}>
        {label}
      </Button>}
    </div>
    </>}
  </dialog>;
}
