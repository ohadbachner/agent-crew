import { useCallback, useEffect, useRef, useState } from "react";
import { call, isMock, pollCrew } from "./api";
import { HARNESS, harnessLogo } from "./logos";
import { Button } from "./affect/button";
import { redact } from "./privacy";
import type { Agent } from "./types";
import "./rooms.css";

type Provider = "claude" | "codex";
type Chat = { provider: Provider; id: string; cwd: string };
type Member = Chat & { connected?: boolean; progress: string; task: string; files: string[]; excluded: string[] };
type Entry = { id: number; from: Provider | "you" | "crew"; to: Provider | "both" | "you"; text: string; at: number; kind: string; delivery: string; reply_to?: number | null; fetched_by?: Provider[] };
export type Room = {
  id: string; goal: string; manager: Provider; members: Member[]; entries: Entry[];
  architect: Chat | null; architect_code: string | null; delegate: boolean; conflicts: string[];
  paused: boolean; pending: number | null; notices: number;
  invitation?: { code: string; expiresInSeconds: number };
};
type Snapshot = { command: string; rooms: Room[] };
type Action = { action: "pause" | "resume" | "disconnect" | "renew" } |
  { action: "invite_architect" | "remove_architect" | "delegate" | "revoke" } |
  { action: "task"; text: string; target: Provider } |
  { action: "manager"; target: Provider } |
  { action: "cancel"; reply_to: number } |
  { action: "message"; text: string; target: Provider | "both" } |
  { action: "handoff"; file: string; target: Provider };
type Send = (action: Action) => Promise<void>;
type Post = (action: Action) => Promise<boolean>;
const names = { claude: "Claude Code", codex: "Codex", both: "Both", you: "You", crew: "Agent Crew" };
const kinds: Record<string, string> = { assign: "Assignment", review: "Review requested", ask: "Question", reply: "Reply", update: "Progress", handoff: "File handoff", task: "Task", cancel: "Closed", overlap: "File conflict", roles: "Roles", observer: "Architect" };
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
    ". Make " + names[manager] + " the manager. Show me the join code. Once paired, answer my chat messages inside Agent Crew and wait for my assignments. Coordinate files and check each other’s work when unsure.";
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
    <p className="rm-note">Roles, shared updates, planned file names and messages are visible to both agents. Each provider can process what you share and use quota. Shared messages are saved on this Mac until you disconnect or leave the room unused for 7 days.</p>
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
    {m.connected === false && <p><strong>Waiting to reconnect</strong></p>}
    <h3>{m.task || "Waiting for your assignment"}</h3>
    {m.progress && <p>{m.progress}</p>}
    {m.files.map(file => <div key={file} className="rm-file">Plans to edit <code>{file}</code></div>)}
    {m.excluded.map(file => <div key={file} className="rm-file">Handed off <code>{file}</code></div>)}
    {latest && <div className="rm-file">Last edit <code>{latest}</code></div>}
    <small>{agent?.title || names[m.provider]} · {m.id.slice(-6)}</small>
  </section>;
}

function Flow({ room }: { room: Room }) {
  const [manager, worker] = room.members;
  const messages = room.entries.filter(e =>
    (e.from === manager.provider && e.to === worker.provider) ||
    (e.from === worker.provider && e.to === manager.provider));
  const last = messages.at(-1);
  const forward = messages.filter(e => e.from === manager.provider).length;
  const summary = last ? names[last.from] + " → " + names[last.to] + " · " + (kinds[last.kind] ?? "Message") : "Ready for a conversation";
  return <div className="rm-flow" aria-label={summary} role="img" title={summary}>
    <div data-live={last?.from === manager.provider}>→ <b>{forward}</b></div>
    <div data-live={last?.from === worker.provider}>← <b>{messages.length - forward}</b></div>
  </div>;
}

function Architect({room, post, disabled}: {room: Room; post: Post; disabled: boolean}) {
  const {architect, architect_code: code} = room;
  const join = "Join Agent Crew " + code + " as the read-only Architect. Check the shared conversation.";
  return <section className="rm-observer">
    <div className="rm-observer-row">
      <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="M2 12Q12 -3 22 12Q12 27 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>
      <strong>Architect</strong><small>Read only</small>
      {architect && <span>{names[architect.provider]} · {architect.id.slice(-6)}</span>}
      <Button size="sm" variant="secondary" disabled={disabled && !architect}
        onClick={()=>post({action:architect || code ? "remove_architect":"invite_architect"})}>
        {architect ? "Remove" : code ? "Revoke code" : "Invite a chat"}
      </Button>
    </div>
    {code ? <div className="rm-invite">
      <p>Use a third Claude Code or Codex chat in this folder within 10 minutes. It can check the shared history and assignments. Private messages stay hidden.</p>
      <code>{join}</code><Copy label="Copy invitation" value={join}/>
    </div> : <small>{architect ? "Can check shared exchanges. Private messages stay hidden." : "Open seat · Follow the shared chat without taking part."}</small>}
  </section>;
}

function Assignments({ room, post, disabled }: {room: Room; post: Post; disabled: boolean}) {
  const [target, choose] = useState<Provider>(room.members[0].provider);
  const [task, edit] = useState("");
  const worker = room.members[1].provider;
  return <details className="rm-assign">
    <summary>Roles and assignments <small>{room.delegate ? "Manager can assign" : "You assign work"}</small></summary>
    <form onSubmit={async e => {
      e.preventDefault();
      if (!disabled && task.trim() && await post({ action: "task", target, text: task })) edit("");
    }}>
      <select aria-label="Assign to" value={target} disabled={disabled} onChange={e=>choose(e.target.value as Provider)}>
        {room.members.map(m=><option key={m.provider} value={m.provider}>{names[m.provider]}</option>)}
      </select>
      <input aria-label="Assignment" placeholder="What should they do?" value={task} maxLength={1000} disabled={disabled} onChange={e=>edit(e.target.value)}/>
      <Button size="sm" type="submit" disabled={disabled || !task.trim()}>Assign</Button>
    </form>
    <div className="rm-actions">
      <Button size="sm" variant="secondary" disabled={disabled || !!room.pending} onClick={()=>post({action:"manager",target:worker})}>Make {names[worker]} manager</Button>
      <label><input type="checkbox" checked={room.delegate} disabled={disabled}
        onChange={()=>post({action:room.delegate ? "revoke":"delegate"})}/> Let the manager assign the worker</label>
    </div>
    <small>Assignments are shared. {room.pending ? "Close the request before switching roles." : "Switching roles keeps each chat’s task and returns assignments to you."}</small>
  </details>;
}

function receipt(entry: Entry) {
  if (entry.delivery === "room" && (["update","joined"].includes(entry.kind) || entry.reply_to)) return null;
  return entry.delivery.split(", ").map(part => {
    const [who, status] = part.split(" · ");
    return status === "unconfirmed" || status === "room" ? names[who as Provider] + " · " + receipts[status] : receipts[status ?? who];
  }).join(" / ");
}

function ChatStatus({ entry, room }: {entry: Entry; room: Room}) {
  if (entry.kind !== "message" || entry.from !== "you") {
    const info = receipt(entry);
    return info ? <small>{info}</small> : null;
  }
  return <div className="rm-receipts">{room.members.map(({provider}) => {
    if (entry.to !== "both" && entry.to !== provider) return null;
    const answered = room.entries.some(e => e.reply_to === entry.id && e.from === provider);
    const fetched = entry.fetched_by?.includes(provider);
    const part = entry.delivery.split(", ").find(s => s.startsWith(provider + " · "));
    const status = part?.split(" · ")[1] ?? (entry.delivery === "sending" ? "sending" : "room");
    const label = answered ? "Replied" : fetched ? "Checked" :
      status === "inbox" ? "In inbox" : status === "queued" ? "Queued" : receipts[status];
    return <small key={provider} data-answered={answered}>{names[provider]} · {label}</small>;
  })}</div>;
}

function ReplyContext({ entry, room }: {entry: Entry; room: Room}) {
  if (!entry.reply_to) return null;
  const source = room.entries.find(e => e.id === entry.reply_to);
  return <div className="rm-quote">{source ? <><strong>{names[source.from]}</strong> {source.text}</> :
    "Reply to #" + entry.reply_to}</div>;
}

const drafts = new Map<string, { target: Provider | "both"; text: string }>();
export function Mission({ room, agents, send }: {room: Room; agents: Agent[]; send: Send}) {
  const [draft, change] = useState(() => drafts.get(room.id) ?? { target: "both" as const, text: "" });
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [history, showHistory] = useState(false);

  const waiting = room.members.length === 1;
  const invitation = room.invitation;
  const joinPrompt = invitation && "Join Agent Crew " + invitation.code +
    " using the mission tool. Check the shared chat and answer my messages inside Agent Crew using reply and reply_to. Wait for my assignments.";
  const pending = room.entries.find(e => e.id === room.pending);
  const post = async (action: Action) => {
    setError(""); setBusy(true);
    try {
      await send(action);
      if (action.action === "message" || action.action === "disconnect") {
        drafts.delete(room.id); change({ ...draft, text: "" });
      }
      return true;
    } catch (e) {
      setError(typeof e === "string" ? e : "Check the room before trying again.");
      return false;
    } finally { setBusy(false); }
  };
  function edit(next: typeof draft) {
    change(next);
    if (next.text) drafts.set(room.id, next);
    else drafts.delete(room.id);
  }
  const disabled = busy || room.paused;
  const missing = waiting ? [] : room.members.filter(m => m.connected === false);
  const recent = history ? room.entries : room.entries.slice(-8);
  const latest = useRef<HTMLDivElement>(null);
  const timeline = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const lastId = room.entries.at(-1)?.id;
  useEffect(() => {
    // A direct Rooms launch follows the exchange until the user starts
    // typing or opens the earlier history. No message text leaves this view.
    if (!lastId || history) return;
    const frame = requestAnimationFrame(() => {
      const row = latest.current;
      if (!row || !following.current) return;
      const log = timeline.current;
      if (log) log.scrollTop = log.scrollHeight;
      if (!new URLSearchParams(location.search).has("rooms") || document.activeElement?.matches("input,select,textarea")) return;
      row.scrollIntoView({ block: "nearest" });
      const bounds = row.getBoundingClientRect();
      if (bounds.height && bounds.bottom > 0 && bounds.top < innerHeight) {
        void call("mission_rendered", { entry: lastId }).catch(() => {});
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [history, lastId]);
  return <article className="rm-active">
    <div className="rm-title">
      <div><h2>{room.goal}</h2><small>{room.members[0].cwd}</small></div>
      <div className="rm-actions">
        {!waiting && <Button size="sm" disabled={busy || missing.length > 0} variant="secondary" onClick={() => post({ action: room.paused ? "resume" : "pause" })}>{room.paused ? "Resume" : "Pause"}</Button>}
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirm(!confirm)}>{confirm ? "Cancel" : "Disconnect"}</Button>
      </div>
    </div>
    {confirm && <div className="rm-alert">Disconnect all chats and clear this room?
      <Button size="sm" disabled={busy} onClick={() => post({ action: "disconnect" })}>Disconnect now</Button>
    </div>}
    {error && <div role="alert" className="rm-alert">{error}</div>}
    {waiting ? <div className="rm-start">
      <h3>Waiting for {room.members[0].provider === "codex" ? "Claude Code" : "Codex"}</h3>
      <p>{names[room.manager]} will manage. In the other chat, type <strong>Join Agent Crew</strong> and the code from the invitation. Use the same folder within 10 minutes.</p>
      {invitation && joinPrompt ? <div className="rm-invite">
        <code>{joinPrompt}</code>
        <div className="rm-actions"><Copy value={joinPrompt} label="Copy invitation" />
          <small>Single use · {Math.max(1, Math.ceil(invitation.expiresInSeconds / 60))} min left</small>
        </div>
      </div> : <p>Ask the first chat to check Agent Crew if you need the code again.</p>}
    </div> : <>
      <div className="rm-pair">
        <Person member={room.members[0]} agents={agents} lead /><Flow room={room} />
        <Person member={room.members[1]} agents={agents} lead={false} />
      </div>
      <Architect room={room} post={post} disabled={disabled} />
      <Assignments room={room} post={post} disabled={disabled} />
      {missing.length > 0 ? <div className="rm-alert">Agent Crew restarted. Open the same {missing.map(m => names[m.provider]).join(" and ")} {missing.length > 1 ? "chats" : "chat"} and say “Check Agent Crew”. Then choose Resume. To use a different chat, disconnect and pair again.</div> :
        room.paused && <div className="rm-alert">Sharing paused. Choose Resume to continue. Notices already submitted may still arrive.</div>}
      {room.notices >= 8 && <div className="rm-alert">Automatic notices are on hold. Both chats can still check the room.
        <Button size="sm" disabled={disabled} onClick={() => post({action:"renew"})}>Allow 8 more notices</Button></div>}
      {room.conflicts.map(file => <div key={file} className="rm-alert"><strong>Who should edit <code>{file}</code>?</strong>
        <span>Both plans include this path. A handoff tells both agents who owns it.</span>
        <div className="rm-actions">{room.members.map(m=><Button disabled={disabled} key={m.provider} size="sm" variant="secondary" icon={harnessLogo(m.provider,16)}
          onClick={() => post({ action:"handoff", target:m.provider, file })}>{names[m.provider]}</Button>)}</div>
      </div>)}
      <section className="rm-thread">
        <header><strong>Shared chat</strong><small aria-live="polite">{pending ? (pending.kind === "review" ? "Review requested from " : "Waiting for ") + names[pending.to] : "Each recipient can answer"}</small>
          {pending && <Button size="sm" disabled={disabled} variant="secondary" onClick={()=>post({action:"cancel", reply_to:pending.id})}>Close request</Button>}
        </header>
        {room.entries.length > 8 && <button className="personal-link" onClick={()=>showHistory(!history)}>{history ? "Show latest" : "Show earlier messages"}</button>}
        <div ref={timeline} className="rm-log" role="log" aria-label="Room messages" aria-relevant="additions"
          onScroll={e => {
            const log = e.currentTarget;
            following.current = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
          }}>
        {room.entries.filter(e => recent.includes(e) || e.id === room.pending).map(e=><div ref={e.id===lastId?latest:undefined} className="rm-entry" key={e.id} data-pending={e.id === room.pending}>
          <span className="rm-avatar">{e.from === "crew" ? "AC" : e.from === "you" ? "Y" : harnessLogo(e.from,17)}</span>
          <div className="rm-bubble" data-mine={e.from === "you"}><div className="rm-meta"><strong>{names[e.from]}</strong>
            {e.to !== "both" && <span>→ {names[e.to]}</span>}
            {((e.from === "you" && e.kind === "message" && e.to !== "both") || e.to === "you") && <small>Private</small>}
            {kinds[e.kind] && <small>{kinds[e.kind]}</small>}
            <time>{new Date(e.at).toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"})}</time></div>
            <ReplyContext entry={e} room={room} />
            <p>{e.text}</p>
            <ChatStatus entry={e} room={room} />
          </div>
        </div>)}
        </div>
        <form className="rm-compose" onSubmit={e=>{e.preventDefault();if (!disabled && draft.text.trim()) { following.current = true; showHistory(false); void post({ action:"message", ...draft }); }}}>
          <select aria-label="Recipient" disabled={disabled} value={draft.target} onChange={e=>edit({...draft,target:e.target.value as typeof draft.target})}>
            <option value="both">Both</option><option value="claude">Claude Code</option><option value="codex">Codex</option>
          </select>
          <input aria-label="Mission message" disabled={disabled} placeholder={room.paused ? "Paused" : draft.target === "both" ? "Ask both agents…" : "Private message to " + names[draft.target] + "…"} value={draft.text} maxLength={1000} onChange={e=>edit({...draft,text:e.target.value})}/>
          <button type="submit" disabled={disabled || !draft.text.trim()} aria-label="Send message">↑</button>
        </form>
      </section>
      <p className="rm-note">Messages to both are shared with the Architect. Direct messages and their replies stay private. Checked means the chat retrieved your message. Use Roles and assignments to give out work.</p>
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
