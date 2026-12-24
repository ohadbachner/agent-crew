import { useEffect, useRef, useState } from "react";
import { Button } from "./affect/button";
import { harnessLogo } from "./logos";
import { invalidTask } from "./roomChatWork";
import { localChat, nowLine } from "./roomWork";
import type { Agent } from "./types";
import type { Room } from "./Rooms";
import "./room-start.css";

import { names, providerOf, seat, type Target } from "./roomTeam";

import { AppName, type App } from "./LinkedApps";
import { inviteOptions, linkState, latestLinkedReports } from "./RoomLinks";

export function Now({room, agents, ready=[]}: {room: Room; agents: Agent[]; ready?:App[]}) {
  const reports=latestLinkedReports(room);
  return <section aria-label="Now" className="rm-now">
    <strong>Now</strong>
    <div className="rm-now-list" data-four={room.members.length+inviteOptions(ready,room.links??[]).length===4}>
    {room.members.map(m => {
      const line = nowLine(room, m, agents);
      const native = !room.paused && localChat(m, agents)?.status==="waiting";
      return <div key={seat(m)} className="rm-now-line" data-tone={line.tone}>
        {harnessLogo(m.provider,16)}<b>{names[seat(m)]}</b>
        <span title={line.label.length > 24 || line.label.includes(" · ") ? line.label : undefined}>{line.label.split(" · ", 1)[0]}</span>
        {line.time && <small>{line.time}</small>}
        {native && <small className="rp-jump">If there’s no crew prompt, open {names[seat(m)]} · chat ending in <code>{m.id.slice(-6)}</code></small>}
      </div>;
    })}
    {room.links && inviteOptions(ready,room.links).map(target=>{
      const link=room.links?.find(l=>l.app===target), state=linkState(link);
      const label=(state==="Linked" && (link?.task || reports.find(r=>r.app===target)?.text)) || state;
      return <div key={target} className="rm-now-line" data-tone={state==="Linked"?"ok":state==="Offline"?"warn":""}>
        <AppName target={target} size={16}/><span title={label}>{label}</span>
      </div>;
    })}
    </div>
  </section>;
}

export function StartWork({room, initial, busy, error, close, start}: {
  room: Room; initial: {target: Target; text: string}; busy: boolean; error: string;
  close: () => void; start: (target: Target, text: string) => Promise<void>;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const [target, choose] = useState(initial.target);
  const [text, change] = useState(initial.text);
  const clean = text.trim();
  const invalid = invalidTask(clean);
  const titles = {...names, both: room.members.length > 2 ? "All chats" : "Both chats"};
  const selected = room.members.filter(m => target === "both" || seat(m) === target);
  const waiting = room.pendingStarts?.some(s => target === "both" || seat(s) === target);
  const blocked = room.paused || room.members.length < 2 || room.members.some(m => m.connected === false);
  useEffect(() => {
    const dialog = modal.current!;
    dialog.showModal();
    dialog.querySelector("textarea")?.focus();
    return () => dialog.close();
  }, []);
  return <dialog ref={modal} className="rm-start-work" aria-label="Start work" onCancel={e=>{e.preventDefault();if(!busy)close();}}>
    <h2>Start work</h2>
    <small>{room.goal} · {room.members[0].cwd}</small>
    <fieldset disabled={busy}>
      <legend>Who should start?</legend>
      <div>{(["both", ...room.members.map(seat)] as Target[]).map(p =>
        <button type="button" key={p} aria-label={titles[p]} aria-pressed={target===p} onClick={()=>choose(p)}>
          {p==="both" ? <>{harnessLogo("codex",15)}{harnessLogo("claude",15)}</> : harnessLogo(providerOf(p),17)}{titles[p]}
        </button>)}</div>
    </fieldset>
    <label>What should {target==="both" ? "they" : titles[target]} do?
      <textarea disabled={busy} value={text} onChange={e=>change(e.target.value)} rows={3}
        placeholder="For example, Codex builds the settings page and Claude reviews the changes."/>
    </label>
    <small>Shared with the crew. Only {selected.map(m=>titles[seat(m)]+" · "+m.id.slice(-6)).join(", ")} will receive the start request. Normal tool permissions apply.</small>
    {invalid && <p role="alert">Use one line of up to 1,000 bytes without credentials.</p>}
    {blocked ? <p role="alert">Reconnect all chats and resume sharing first.</p> :
      waiting ? <p role="alert">A selected chat has a pending start. Wait for pickup or cancel it first.</p> :
      error && <p role="alert">{error}</p>}
    <div className="rm-actions">
      <Button variant="ghost" disabled={busy} onClick={close}>Cancel</Button>
      <Button disabled={busy || blocked || waiting || invalid || !clean} onClick={()=>start(target,clean)}>
        {target==="both" ? room.members.length > 2 ? "Start all chats" : "Start both chats" : "Start " + titles[target]}
      </Button>
    </div>
  </dialog>;
}
