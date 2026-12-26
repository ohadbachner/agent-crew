import { ApprovalNotice, recordDecision, useBreak } from "./Pace";
import { useUpdateStatus } from "./Updater";
import type { Agent } from "./types";
import { useEffect, useRef, useState } from "react";
import { call, isMock } from "./api";
import { edgeDrag } from "./edgeDrag";
import { Button } from "./affect/button";
import { HARNESS, harnessLogo } from "./logos";

export type Request = {
  id: string;
  session: string;
  provider: "claude" | "codex";
  cwd: string;
  command: string;
  kind?: "shell" | "edit" | "write" | "patch";
  timeoutMs?: number | null;
  path?: string | null;
  original?: string | null;
  replaceAll?: boolean;
  remainingMs: number;
  summary?: string;
  files?: string[];
  fileCount?: number;
  reason?: string | null;
  flags?: string[];
};
type Choice = "allow" | "deny" | "original";

// No decisions from logs, saved state or development snapshots.
function useLive<T>(cmd: string, empty: T) {
  const [value, setValue] = useState(empty);
  useEffect(() => {
    if (isMock) return;
    let current = true;
    let timer: number;
    async function poll() {
      const next = await call<T>(cmd).catch(() => null);
      if (current) {
        setValue(next ?? empty);
        timer = window.setTimeout(poll, 750);
      }
    }
    void poll();
    return () => { current = false; clearTimeout(timer); };
  }, [cmd, empty]);
  return value;
}

export function Edge() {
  const [handlers] = useState(() => edgeDrag(
    (top, save) => void call("move_edge", { top, save }),
    () => void call("toggle_mini"),
  ));
  const { due } = useBreak();
  const count = useLive("review_count", 0);
  const update = useUpdateStatus();
  const base = count ? `Open Agent Crew, ${count} request${count === 1 ? "" : "s"}` : due ? "Open Agent Crew panel for a break reminder" : "Open Agent Crew panel";
  const label = !update.version ? base : base + (update.phase === "installed" ? ", restart to update" : ", update available");
  return (
    <button className="edge" aria-label={label} title={label + " (⌥⌘J) · Drag up or down to move"} {...handlers}>
      {update.version && <i aria-hidden="true" className="edge-update" />}
      <svg width="23" height="23" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        {[0,1,2,3,4,5,6,7,8].map(i => <rect key={i} x={2 + i % 3 * 7} y={2 + Math.floor(i / 3) * 7}
          width="5" height="5" rx="1.5" opacity={0.35 + i * 0.08} />)}
      </svg>
      {count ? <strong>{count}</strong> : due ? <strong aria-hidden="true">Ⅱ</strong> : <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
        <path d="M9 3 5 7l4 4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      </svg>}
    </button>
  );
}

const EMPTY: Request[] = [];
export function usePendingApprovals() { return useLive("pending_approvals", EMPTY); }

// Open the first live request directly in a room. Never swap the decision
// under someone's pointer when a request expires or the queue reorders.
export function initialRoomReview(pending: Request[], hadRequests: boolean, selected: string, sent: string) {
  if (selected || hadRequests || pending.length !== 1 || pending[0].id === sent) return "";
  return pending[0].id;
}

// Rooms splits the requests between the open room and everything else. Each
// request must appear in exactly one place, so it is only offered once.
export function Reviews({ agents = [], only, room = false, roomName }: {
  agents?: Agent[];
  only?: (request: Request) => boolean;
  room?: boolean;
  roomName?: (request: Request) => string | undefined;
}) {
  const title = (r: Request) => room ? undefined : agents.find(a => a.source === r.provider && a.id === r.session && a.cwd === r.cwd)?.title;
  const all = usePendingApprovals();
  const pending = only ? all.filter(only) : all;
  const [notice, setNotice] = useState("");
  const [automatic, setAutomatic] = useState("");
  const [sent, setSent] = useState("");
  const [selected, setSelected] = useState("");
  const active = pending.find((p) => p.id === selected);
  const posting = useRef(false);
  const previous = useRef(false);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!room || posting.current) return;
    const open = initialRoomReview(pending, previous.current, selected, sent);
    previous.current = pending.length > 0;
    if (open) {
      setNotice("");
      setAutomatic(open);
      setSelected(open);
    }
  }, [pending, selected, sent, room]);
  useEffect(() => {
    if (panel.current) panel.current.scrollTop = 0;
  }, [selected]);
  useEffect(() => {
    if (selected && !active && !posting.current) {
      setSelected("");
      // Still live, but now shown in the room it belongs to.
      if (!all.some(p => p.id === selected)) setNotice("Request closed. Check the original session.");
    }
  }, [active, all, selected]);
  const pace = room ? null : <ApprovalNotice />;
  if (!pending.length && !notice) return pace;
  return (
    <section ref={panel} className="reviews" data-room={room} aria-label={room ? "Approvals in this crew" : "Live requests"}>
      {pace}
      {notice && <div role="status">{notice} <button onClick={() => setNotice("")}>Dismiss</button></div>}
      {active ? <Review key={active.id} request={active} automatic={automatic === active.id} title={title(active)} name={roomName?.(active)} queueSize={room ? pending.length : undefined} onBack={() => setSelected("")}
        onSend={async (decision, message, elapsed) => {
          if (posting.current) return;
          posting.current = true;
          const { id, session, provider } = active;
          try {
            await call("answer_approval", { id, session, provider, decision, message });
            recordDecision(decision === "allow", elapsed);
            setSent(id);
            setSelected("");
            setNotice(decision === "original" ? "Returned to the original tool." :
              `Sent your ${decision === "allow" ? "one-time approval" : "rejection"} to ${roomName?.(active) ?? HARNESS[provider].name}.`);
          } catch (e) {
            setNotice(typeof e === "string" ? e : "Delivery unconfirmed. Check the original session.");
          } finally {
            posting.current = false;
          }
        }} /> :
        pending.filter(p => p.id !== sent).map(p => <ReviewLine key={p.id} request={p} title={title(p)} name={roomName?.(p)} room={room}
          onOpen={() => { setNotice(""); setAutomatic(""); setSelected(p.id); }} />)}
    </section>
  );
}

export function ReviewLine({ request: r, title, name, room, onOpen }: {
  request: Request;
  title?: string;
  name?: string;
  room: boolean;
  onOpen: () => void;
}) {
  const file = r.kind && r.kind !== "shell";
  return <button className="review-line" onClick={onOpen}>
    {harnessLogo(r.provider, 18)}
    {room ? <span>{name ?? HARNESS[r.provider].name} {file ? "wants to change" : "wants to run"} <code dir="ltr">{literal(r.path || r.command)}</code></span> :
      <span>{HARNESS[r.provider].name} · {title || r.cwd.split("/").pop() || r.cwd} · {r.session.slice(-6)}</span>}
    <b>{file ? "Review changes" : "Review command"}</b>
    {room && <small className="review-time">{Math.ceil(r.remainingMs / 1000)}s</small>}
  </button>;
}

// Keep the character order of the actual operation, including in mixed
// right-to-left commands. Distinguish lookalikes without rewriting the input.
function literal(value: string) {
  if (!/[^\x20-\x7e\n]/.test(value)) return value;
  return value.split(/(\t|[^\x00-\x7f]+)/u).map((part,i)=>{
    if (part === "\t") return <span key={i} className="review-tab" aria-label="Tab">⇥</span>;
    if (/[^\x00-\x7f]/.test(part)) {
      const chars=Array.from(part,c=>"U+"+c.codePointAt(0)!.toString(16).toUpperCase().padStart(4,"0"));
      return <mark key={i} dir="ltr" title={chars.join(" ")}>{part}</mark>;
    }
    return part;
  });
}
function ExactText({ value }: { value: string }) {
  return value.length ? <pre dir="ltr">{literal(value)}</pre> : <em>Empty text</em>;
}

const cautions = new Map([
  ["deletes", "May delete files"],
  ["network", "May use the network"],
  ["publishes", "May publish changes"],
  ["admin", "May use administrator privileges"],
]);

function Impact({request: r, owner}: {request: Request; owner: string}) {
  const files = r.files ?? [];
  const more = (r.fileCount ?? files.length) - files.length;
  const flags = Array.from(new Set(r.flags ?? []));
  return <>
    {r.reason && <p className="review-reason"><b>{owner} says</b> <q dir="ltr">{literal(r.reason)}</q></p>}
    {flags.length > 0 && <ul className="review-warnings" aria-label="Possible effects">
      {flags.map(flag => <li key={flag}>{cautions.get(flag) ?? "Check the exact operation"}</li>)}
    </ul>}
    {files.length > 0 && (!r.path || files.length > 1) && <div className="review-files">
      <strong>{r.summary || "Files affected"}</strong>
      {files.map((file,i) => <code key={i} dir="ltr">{literal(file)}</code>)}
      {more > 0 && <small>{more} more in the full change below</small>}
    </div>}
  </>;
}

export function Review({ request: r, title, name, automatic, queueSize, onSend, onBack }: {
  request: Request;
  title?: string;
  name?: string;
  queueSize?: number;
  automatic?: boolean;
  onSend: (decision: Choice, message: string, elapsed: number) => Promise<void>;
  onBack: () => void;
}) {
  const owner = name ?? HARNESS[r.provider].name;
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  // Live requests appear without stealing focus. Ignore a click that was
  // already headed for the work underneath when the approval appeared.
  const [guarded, guard] = useState(!!automatic);
  useEffect(() => {
    if (!automatic) return;
    const timer = window.setTimeout(() => guard(false), 1000);
    return () => window.clearTimeout(timer);
  }, [automatic]);
  const opened = useRef(performance.now());
  const expires = useRef(Date.now() + r.remainingMs);
  const send = async (decision: Choice) => {
    if (guarded || sending || Date.now() >= expires.current) return;
    setSending(true);
    try { await onSend(decision, text.trim(), performance.now() - opened.current); } finally { setSending(false); }
  };
  const busy = guarded || sending || r.remainingMs < 500;
  const feedback = <textarea aria-label="Feedback on rejection"
    placeholder="Optional feedback if you reject"
    value={text} disabled={busy} onChange={e => setText(e.target.value)} rows={2} />;
  return <div className="review-detail">
    <div className="review-head">
      {harnessLogo(r.provider, 18)}
      <strong>{owner}</strong>
      {queueSize && <b>Needs approval</b>}
      <span>{Math.ceil(r.remainingMs / 1000)}s</span>
      <button onClick={onBack} disabled={sending}>{queueSize ? queueSize > 1 ? `All requests (${queueSize})` : "Collapse" : "Back"}</button>
    </div>
    {title && <strong>{title}</strong>}
    {queueSize ? <div className="review-folder"><code dir="ltr">{literal(r.cwd)}</code>
        <details><summary>Session {r.session.slice(-6)}</summary><code>{r.session}</code></details>
    </div> : <div className="review-identity">Session {r.session}</div>}
    <Impact request={r} owner={owner}/>
    {[r.command,r.path,r.original,r.cwd,r.reason,...(r.files ?? [])].some(s=>s && /[^\x00-\x7f]/.test(s)) &&
      <small>Highlighted characters are outside ASCII. Hover to see their Unicode values. Text follows command order.</small>}
    {!queueSize && <code dir="ltr">{literal(r.cwd)}</code>}
    {r.path && <><strong>{r.summary || "File"}</strong><code dir="ltr">{literal(r.path)}</code></>}
    {r.kind === "edit" ? <>
      <strong>{r.replaceAll ? "Replace every match?" : "Replace this text?"}</strong>
      <small>Original</small><ExactText value={r.original ?? ""}/>
      <small>Replacement</small>
    </> : <strong>{r.kind === "write" ? "Write the entire file, replacing any existing contents?" :
      r.kind === "patch" ? "Apply these file changes once?" : queueSize ? "Exact command" : "Allow this shell command once?"}</strong>}
    <ExactText value={r.command}/>
    {r.timeoutMs != null && <small>Command timeout · {r.timeoutMs / 1000} seconds</small>}
    {r.provider === "codex" && r.kind !== "patch" && <p>Codex may run this outside its sandbox. Check the full command and folder.</p>}
    {queueSize ? <details><summary>{text.trim() ? "Edit rejection feedback" : "Add feedback if rejecting"}</summary>{feedback}</details> : feedback}
    {sending && <div role="status">Sending…</div>}
    <div className="review-actions">
      <Button size="sm" variant="primary" disabled={busy || !!text.trim()} onClick={() => void send("allow")}>Approve once</Button>
      <Button size="sm" variant="secondary" disabled={busy} onClick={() => void send("deny")}>
        {text.trim() ? "Reject and send" : "Reject"}
      </Button>
      <button disabled={busy || !!text.trim()} onClick={() => void send("original")}>
        Use original tool
      </button>
    </div>
  </div>;
}

// This configuration is displayed for the user to merge. Never write to a
// provider's settings or change its trust state.
export function hookConfig(command: string, files = false) {
  const hooks = [{ type: "command", command, timeout: 55 }];
  return JSON.stringify({ hooks: {
    PermissionRequest: [{ matcher: files ? "Bash|Edit|Write|apply_patch" : "Bash", hooks }],
  } }, null, 2);
}

export function ReviewSetup({ onClose }: { onClose: () => void }) {
  const [command, setCommand] = useState<string | null>();
  const [copyStatus, setCopyStatus] = useState("");
  useEffect(() => {
    void call<string | null>("review_command").then(setCommand, () => setCommand(null));
  }, []);
  const [files, setFiles] = useState(false);
  const [links, setLinks] = useState<Record<string,string|null>>();
  useEffect(() => {
    if (command) void call<Record<string,string|null>>("approval_links").then(setLinks,()=>setLinks({}));
  }, [command]);
  const config = command && hookConfig(command,files);
  const labels: Record<string,string> = {shell:"Shell commands", files:"Shell commands and file changes", disabled:"Hooks disabled", missing:"No matching hook", custom:"Custom hook"};

  const field = useRef<HTMLTextAreaElement>(null);
  async function copy() {
    if (!config) return;
    try {
      await navigator.clipboard.writeText(config);
      setCopyStatus("Copied");
    } catch {
      field.current?.focus();
      field.current?.select();
      setCopyStatus("Press ⌘C to copy");
    }
  }
  return <section className="review-setup" aria-label="Set up approvals">
    <div className="review-head"><strong>Approvals</strong>
      <Button variant="ghost" size="sm" onClick={onClose}>Close</Button>
    </div>
    {config ? <>
      <div className="review-links">{(["codex","claude"] as const).map(p=>
        <div key={p}>{harnessLogo(p,16)} <b>{HARNESS[p].name}</b><span>{links ? labels[links[p] ?? ""] || "Unable to check" : "Checking…"}</span></div>)}</div>
      <p>These are settings on this Mac. Each chat must also trust its hook. Only requests the chat sends here can be reviewed. You decide once per request. After 45 seconds, check the original chat.</p>
      <details><summary>Set up or change approval routing</summary>
      <p>Merge this example into your settings, replacing only the Agent Crew permission hook. Keep other hooks and permissions.</p>
      <label><input type="checkbox" checked={files} onChange={e=>{setFiles(e.target.checked);setCopyStatus("");}}/>Include file changes in the example</label>
      <p>Claude Code · <code>~/.claude/settings.json</code><br />
        Codex · <code>~/.codex/hooks.json</code></p>

      <textarea ref={field} rows={5} readOnly aria-label="Hook configuration" value={config} />
      <Button size="sm" variant="secondary" onClick={() => void copy()}>{copyStatus || "Copy configuration"}</Button>
      <p>Start a new session. Review the command in <code>/hooks</code> and trust it only if the app path is correct. Remove these entries to disconnect.</p></details>
    </> : <p>{command === undefined ? "Checking the app…" :
      "Live controls are unavailable. Run one installed copy of Agent Crew. You can still monitor sessions."}</p>}
  </section>;
}
