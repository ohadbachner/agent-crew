import { useCallback, useEffect, useRef, useState } from "react";
import { call, isMock, pollCrew } from "./api";
import { HARNESS, harnessLogo } from "./logos";
import { Button } from "./affect/button";
import { redact } from "./privacy";
import type { Agent } from "./types";
import "./rooms.css";

type Provider = "claude" | "codex";
type Member = { provider: Provider; id: string; cwd: string; progress: string; task: string; file: string | null };
type Entry = { id: number; from: Provider | "you" | "crew"; to: Provider | "both"; text: string; at: number; kind: string; delivery: string };
export type Room = {
  id: string; goal: string; manager: Provider; members: Member[]; entries: Entry[];
  paused: boolean; pending: number | null; notices: number;
};
type Snapshot = { command: string; rooms: Room[] };
type Action = { action: "pause" | "resume" | "disconnect" | "renew" } |
  { action: "message"; text: string; target: Provider | "both" } |
  { action: "handoff"; file: string; target: Provider };
type Send = (action: Action) => Promise<void>;
const names = { claude: "Claude Code", codex: "Codex", both: "Both", you: "You", crew: "Agent Crew" };
const kinds: Record<string, string> = { assign: "Assignment", review: "Review requested", ask: "Question", reply: "Reply", update: "Progress", handoff: "File handoff" };
const receipts: Record<string, string> = {
  sending: "Sending notice…", room: "In room only", inbox: "Claude inbox", queued: "Queued in Codex",
  unconfirmed: "Notice unconfirmed",
};

export function instructions(command: string) {
  const path = "'" + command.replaceAll("'", "'\\''") + "' --mission-mcp";
  return "claude mcp add --scope user agent_crew -- " + path + "\ncodex mcp add agent_crew -- " + path;
}

function Copy({ value, label }: { value: string; label: string }) {
  const [result, set] = useState("");
  useEffect(() => { set(""); }, [value]);
  return <Button size="sm" variant="secondary" onClick={async () => {
    try { await navigator.clipboard.writeText(value); set("Copied"); }
    catch { set("Select and copy the text"); }
  }}>{result || label}</Button>;
}

function Start({ command }: { command: string }) {
  const [manager, choose] = useState<Provider>("codex");
  const [goal, change] = useState("");
  const invalid = redact(goal) !== goal || new TextEncoder().encode(goal.trim()).length > 160;
  const prompt = "Use the Agent Crew mission tool to invite " + names[manager === "codex" ? "claude" : "codex"] +
    " to work on " + (goal.trim() && !invalid ? goal.trim() : "this task") +
    ". Make " + names[manager] + " the manager. Show me the join code. Once paired, assign the first task, coordinate files and check each other’s work when unsure.";
  return <section className="rm-start">
    <div className="rm-sample" aria-hidden="true">{harnessLogo(manager, 28)}<Link />{harnessLogo(manager === "codex" ? "claude" : "codex", 28)}</div>
    <h2>Pair two chats on this Mac</h2>
    <p>Open the same folder in both tools. Start in the manager’s chat, then paste its one-time code in the other chat.</p>
    <div className="rm-actions">{(["codex","claude"] as const).map(p =>
      <button key={p} aria-pressed={manager === p} onClick={() => choose(p)}>{names[p]} manages</button>)}</div>
    <input aria-label="Mission goal" value={goal} onChange={e => change(e.target.value)} placeholder="What should they work on?" maxLength={160} />
    {invalid ? <p role="alert">Use a shorter goal without credentials.</p> :
      <div className="rm-instruction"><p>{prompt}</p><Copy value={prompt} label={"Copy for " + names[manager]} /></div>}
    <p>In the other chat, say <strong>Join Agent Crew</strong> followed by the code. Either tool can invite and either can manage.</p>
    <details><summary>First time? Connect both tools</summary>
      <p>With the installed app open, run these commands once in Terminal. Start fresh chats or reload the tools. Keep normal permission prompts enabled.</p>
      <pre>{instructions(command)}</pre><Copy value={instructions(command)} label="Copy commands" />
    </details>
    <p className="rm-note">Roles, shared updates, planned file names and messages are visible to both agents. Each provider can process what you share and use quota. Rooms clear when Agent Crew quits.</p>
  </section>;
}

function Link() {
  return <div className="rm-link" aria-hidden="true">
    <svg width="17" height="17" viewBox="0 0 24 24" strokeWidth="2" strokeLinecap="round" stroke="currentColor" fill="none">
      <path d="m9 15 6-6M11 6l2.5-2.5a5 5 0 0 1 7 7L18 13M13 18l-2.5 2.5a5 5 0 0 1-7-7L6 11" />
    </svg>
  </div>;
}

function Person({ member: m, lead, agents }: { member: Member; lead: boolean; agents: Agent[] }) {
  const agent = agents.find(a => a.source === m.provider && a.id === m.id && a.cwd === m.cwd);
  const latest = agent?.files.at(-1);
  return <section className="rm-person">
    <div>{harnessLogo(m.provider, 21)}<strong>{HARNESS[m.provider].name}</strong>
      <span className="rm-role" data-lead={lead}>{lead ? "Manager" : "Worker"}</span>
    </div>
    <h3>{m.task || (lead ? "Plan and review" : "Waiting for a task")}</h3>
    {m.progress && <p>{m.progress}</p>}
    {m.file && <div className="rm-file">Plans to edit <code>{m.file}</code></div>}
    {latest && <div className="rm-file">Last edit <code>{latest}</code></div>}
    <small>{agent?.title || names[m.provider]} · {m.id.slice(-6)}</small>
  </section>;
}

export function overlap(room: Room) {
  const [a,b] = room.members;
  return a?.file && b?.file && a.file.replace(/[A-Z]/g, s => s.toLowerCase()) === b.file.replace(/[A-Z]/g, s => s.toLowerCase()) ? b.file : null;
}

function receipt(entry: Entry) {
  if (entry.delivery === "room" && ["update","joined"].includes(entry.kind)) return null;
  return entry.delivery.split(", ").map(part => {
    const [who, status] = part.split(" · ");
    return status === "unconfirmed" || status === "room" ? names[who as Provider] + " · " + receipts[status] : receipts[status ?? who];
  }).join(" / ");
}

const drafts = new Map<string, { target: Provider | "both"; text: string }>();
export function Mission({ room, agents, send }: {room: Room; agents: Agent[]; send: Send}) {
  const [draft, change] = useState(() => drafts.get(room.id) ?? { target: "both" as const, text: "" });
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [history, showHistory] = useState(false);
  const file = overlap(room);
  const waiting = room.members.length === 1;
  const pending = room.entries.find(e => e.id === room.pending);
  const post = async (action: Action) => {
    setError(""); setBusy(true);
    try {
      await send(action);
      if (action.action === "message" || action.action === "disconnect") {
        drafts.delete(room.id); change({ ...draft, text: "" });
      }
    } catch (e) {
      setError(typeof e === "string" ? e : "Check the room before trying again.");
    } finally { setBusy(false); }
  };
  function edit(next: typeof draft) {
    change(next);
    if (next.text) drafts.set(room.id, next);
    else drafts.delete(room.id);
  }
  const disabled = busy || room.paused;
  const recent = history ? room.entries : room.entries.slice(-8);
  return <article className="rm-active">
    <div className="rm-title">
      <div><h2>{room.goal}</h2><small>{room.members[0].cwd}</small></div>
      <div className="rm-actions">
        {!waiting && <Button size="sm" disabled={busy} variant="secondary" onClick={() => post({ action: room.paused ? "resume" : "pause" })}>{room.paused ? "Resume" : "Pause"}</Button>}
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirm(!confirm)}>{confirm ? "Cancel" : "Disconnect"}</Button>
      </div>
    </div>
    {confirm && <div className="rm-alert">Disconnect both chats and clear this room?
      <Button size="sm" disabled={busy} onClick={() => post({ action: "disconnect" })}>Disconnect now</Button>
    </div>}
    {error && <div role="alert" className="rm-alert">{error}</div>}
    {waiting ? <div className="rm-start">
      <h3>Waiting for {room.members[0].provider === "codex" ? "Claude Code" : "Codex"}</h3>
      <p>{names[room.manager]} will manage. In the other chat, type <strong>Join Agent Crew</strong> and the code from the invitation. Use the same folder within 10 minutes.</p>
      <p>Ask the first chat to check Agent Crew if you need the code again.</p>
    </div> : <>
      <div className="rm-pair">
        <Person member={room.members[0]} agents={agents} lead /><Link />
        <Person member={room.members[1]} agents={agents} lead={false} />
      </div>
      {room.paused && <div className="rm-alert">Sharing paused. Notices already submitted may still arrive.</div>}
      {room.notices >= 8 && <div className="rm-alert">Automatic notices are on hold. Both chats can still check the room.
        <Button size="sm" disabled={disabled} onClick={() => post({action:"renew"})}>Allow 8 more notices</Button></div>}
      {file && <div className="rm-alert"><strong>Who should edit <code>{file}</code>?</strong>
        <span>Both agents plan to edit this file. Your choice sends a handoff to both.</span>
        <div className="rm-actions">{room.members.map(m=><Button disabled={disabled} key={m.provider} size="sm" variant="secondary" icon={harnessLogo(m.provider,16)}
          onClick={() => post({ action:"handoff", target:m.provider, file })}>{names[m.provider]}</Button>)}</div>
      </div>}
      <section className="rm-thread">
        <header><strong>Shared chat</strong><small aria-live="polite">{pending ? (pending.kind === "review" ? "Review requested from " : "Waiting for ") + names[pending.to] : "One reply per question"}</small></header>
        {room.entries.length > 8 && <button className="personal-link" onClick={()=>showHistory(!history)}>{history ? "Show latest" : "Show earlier messages"}</button>}
        {room.entries.filter(e => recent.includes(e) || e.id === room.pending).map(e=><div className="rm-entry" key={e.id} data-pending={e.id === room.pending}>
          <span className="rm-avatar">{e.from === "crew" ? "AC" : e.from === "you" ? "Y" : harnessLogo(e.from,17)}</span>
          <div><div className="rm-meta"><strong>{names[e.from]}</strong>
            {e.to !== "both" && <span>→ {names[e.to]}</span>}
            {kinds[e.kind] && <small>{kinds[e.kind]}</small>}
            <time>{new Date(e.at).toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"})}</time></div>
            <p>{e.text}</p>{receipt(e) && <small>{receipt(e)}</small>}
          </div>
        </div>)}
        <form className="rm-compose" onSubmit={e=>{e.preventDefault();if (!disabled && draft.text.trim()) void post({ action:"message", ...draft });}}>
          <select aria-label="Recipient" disabled={disabled} value={draft.target} onChange={e=>edit({...draft,target:e.target.value as typeof draft.target})}>
            <option value="both">Both</option><option value="claude">Claude Code</option><option value="codex">Codex</option>
          </select>
          <input aria-label="Mission message" disabled={disabled} placeholder={room.paused?"Paused":"Message…"} value={draft.text} maxLength={1000} onChange={e=>edit({...draft,text:e.target.value})}/>
          <button type="submit" disabled={disabled || !draft.text.trim()} aria-label="Send message">↑</button>
        </form>
      </section>
      <p className="rm-note">Agents see the goal, assignments, updates and planned files. Last edits are visible here on your Mac. Delivery can wait for the next turn. Ask either chat to check Agent Crew.</p>
    </>}
  </article>;
}

export function Rooms({ agents, close }: { agents: Agent[]; close: () => void }) {
  const [data, setData] = useState<Snapshot>();
  const [offline, setOffline] = useState(false);
  const [id, select] = useState("");
  const version = useRef(0);
  const refresh = useCallback(async (current: () => boolean) => {
    const now = ++version.current;
    try {
      const snapshot = await call<Snapshot>("mission_rooms");
      if (!current() || now !== version.current) return;
      if (!snapshot) throw Error();
      setOffline(false);
      setData(snapshot);
      select(previous => snapshot.rooms.some(r => r.id === previous) ? previous : snapshot.rooms[0]?.id ?? "");
      for (const key of drafts.keys()) if (!snapshot.rooms.some(r => r.id === key)) drafts.delete(key);
    } catch {
      if (current() && now === version.current) setOffline(true);
    }
  }, []);
  useEffect(() => pollCrew(refresh), [refresh]);
  const selected = data?.rooms.find(r=>r.id===id);
  return <div className="rm">
    <header className="rm-title"><h1>Mission rooms</h1><Button variant="ghost" size="sm" onClick={close}>Back</Button></header>
    {offline ? <p role="alert">{isMock ? "Pairing is available in the installed Mac app." : "Open one installed copy of Agent Crew to connect your chats."}</p> :
      !data ? <p>Checking rooms…</p> : <>
        {data.rooms.length > 1 && <select aria-label="Choose mission" value={selected?.id} onChange={e => select(e.target.value)}>
          {data.rooms.map(r => <option key={r.id} value={r.id}>{r.goal} · {r.members[0].id.slice(-6)}</option>)}
        </select>}
        {selected ? <Mission key={selected.id} room={selected} agents={agents} send={async action => {
          await call("mission_action", { id:selected.id, action });
          await refresh(()=>true);
        }}/> : <Start command={data.command} />}
      </>}
  </div>;
}
