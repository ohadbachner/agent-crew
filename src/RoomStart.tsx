import { useEffect, useRef, useState } from "react";
import { Button } from "./affect/button";
import { harnessLogo } from "./logos";
import { redact } from "./privacy";
import { nowLine } from "./roomWork";
import type { Agent } from "./types";
import type { Room } from "./Rooms";
import "./room-start.css";

type Provider = Room["members"][number]["provider"];
type Target = Provider | "both";
const titles = {codex:"Codex", claude:"Claude Code", both:"Both chats"};

export function Now({room, agents}: {room: Room; agents: Agent[]}) {
  return <section aria-label="Now" className="rm-now">
    <strong>Now</strong>
    {room.members.map(m => {
      const line = nowLine(room, m, agents);
      return <div key={m.provider} className="rm-now-line" data-tone={line.tone}>
        {harnessLogo(m.provider,16)}<b>{titles[m.provider]}</b>
        <span title={line.label.length > 24 ? line.label : undefined}>{line.label}</span>
        {line.time && <small>{line.time}</small>}
      </div>;
    })}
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
  const invalid = new TextEncoder().encode(clean).length > 1000 || redact(clean) !== clean
    || /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(clean);
  const selected = room.members.filter(m => target === "both" || m.provider === target);
  const waiting = room.pendingStarts?.some(s => target === "both" || s.provider === target);
  const blocked = room.paused || room.members.length !== 2 || room.members.some(m => m.connected === false);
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
      <div>{(["both","codex","claude"] as const).map(p =>
        <button type="button" key={p} aria-label={titles[p]} aria-pressed={target===p} onClick={()=>choose(p)}>
          {p==="both" ? <>{harnessLogo("codex",15)}{harnessLogo("claude",15)}</> : harnessLogo(p,17)}{titles[p]}
        </button>)}</div>
    </fieldset>
    <label>What should {target==="both" ? "they" : titles[target]} do?
      <textarea disabled={busy} value={text} onChange={e=>change(e.target.value)} rows={3}
        placeholder="For example, Codex builds the settings page and Claude reviews the changes."/>
    </label>
    <small>Shared with the room. Only {selected.map(m=>titles[m.provider]+" · "+m.id.slice(-6)).join(" and ")} will receive the start request. Normal tool permissions apply.</small>
    {invalid && <p role="alert">Use one line of up to 1,000 bytes without credentials.</p>}
    {blocked ? <p role="alert">Reconnect both chats and resume sharing first.</p> :
      waiting ? <p role="alert">A selected chat has a pending start. Wait for pickup or cancel it first.</p> :
      error && <p role="alert">{error}</p>}
    <div className="rm-actions">
      <Button variant="ghost" disabled={busy} onClick={close}>Cancel</Button>
      <Button disabled={busy || blocked || waiting || invalid || !clean} onClick={()=>start(target,clean)}>
        {target==="both" ? "Start both chats" : "Start " + titles[target]}
      </Button>
    </div>
  </dialog>;
}
