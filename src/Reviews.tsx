import { useEffect, useRef, useState } from "react";
import { call, isMock } from "./api";
import { Button } from "./affect/button";
import { HARNESS, harnessLogo } from "./logos";

type Request = {
  id: string;
  session: string;
  provider: "claude" | "codex";
  cwd: string;
  command: string | null;
  preview: string | null;
  remainingMs: number;
};
type Choice = "allow" | "deny" | "original" | "reply";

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
  const count = useLive("review_count", 0);
  const label = count ? `Open Agent Crew, ${count} request${count === 1 ? "" : "s"}` : "Open Agent Crew panel";
  return (
    <button className="edge" aria-label={label} title={label + " (⌥⌘J)"} onClick={() => void call("toggle_mini")}>
      <svg width="23" height="23" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        {[0,1,2,3,4,5,6,7,8].map(i => <rect key={i} x={2 + i % 3 * 7} y={2 + Math.floor(i / 3) * 7}
          width="5" height="5" rx="1.5" opacity={0.35 + i * 0.08} />)}
      </svg>
      {count ? <strong>{count}</strong> : <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
        <path d="M9 3 5 7l4 4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      </svg>}
    </button>
  );
}

const EMPTY: Request[] = [];

export function Reviews() {
  const pending = useLive("pending_approvals", EMPTY);
  const [notice, setNotice] = useState("");
  const [sent, setSent] = useState("");
  const [selected, setSelected] = useState("");
  const active = pending.find((p) => p.id === selected);
  const posting = useRef(false);
  useEffect(() => {
    if (selected && !active && !posting.current) {
      setSelected("");
      setNotice("Request closed. Check the original session.");
    }
  }, [active, selected]);
  if (!pending.length && !notice) return null;
  return (
    <section className="reviews" aria-label="Live requests">
      {notice && <div role="status">{notice} <button onClick={() => setNotice("")}>Dismiss</button></div>}
      {active ? <Review key={active.id} request={active} onBack={() => setSelected("")}
        onSend={async (decision, message) => {
          if (posting.current) return;
          posting.current = true;
          const { id, session, provider } = active;
          try {
            await call("answer_approval", { id, session, provider, decision, message });
            setSent(id);
            setSelected("");
            setNotice(decision === "original" ? "Returned to the original tool." :
              `Sent to ${HARNESS[provider].name}. Check the session for the outcome.`);
          } catch (e) {
            setNotice(typeof e === "string" ? e : "Delivery unconfirmed. Check the original session.");
          } finally {
            posting.current = false;
          }
        }} /> :
        pending.filter(p => p.id !== sent).map(p => (
          <button key={p.id} className="review-line" onClick={() => { setNotice(""); setSelected(p.id); }}>
            {harnessLogo(p.provider, 18)}
            <span>{HARNESS[p.provider].name} · {p.cwd.split("/").pop() || p.cwd} · {p.session.slice(-6)}</span>
            <b>{p.command ? "Review command" : "Reply"}</b>
          </button>
        ))}
    </section>
  );
}

export function Review({ request: r, onSend, onBack }: {
  request: Request;
  onSend: (decision: Choice, message: string) => Promise<void>;
  onBack: () => void;
}) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const expires = useRef(Date.now() + r.remainingMs);
  const send = async (decision: Choice) => {
    if (sending || Date.now() >= expires.current) return;
    setSending(true);
    try { await onSend(decision, text.trim()); } finally { setSending(false); }
  };
  const busy = sending || r.remainingMs < 500;
  return <div className="review-detail">
    <div className="review-head">
      {harnessLogo(r.provider, 18)}
      <strong>{HARNESS[r.provider].name}</strong>
      <span>{Math.ceil(r.remainingMs / 1000)}s</span>
      <button onClick={onBack} disabled={sending}>Back</button>
    </div>
    <div className="review-identity">Session {r.session}</div>
    <code dir="ltr">{r.cwd}</code>
    {r.command ? <>
      <strong>Allow this shell command once?</strong>
      <pre dir="ltr">{r.command}</pre>
      {r.provider === "codex" && <p>Codex may run this outside its sandbox. Check the full command and folder.</p>}
    </> : <p>{r.preview || "The agent finished this turn."}</p>}
    <textarea aria-label={r.command ? "Feedback on rejection" : "Follow-up message"}
      placeholder={r.command ? "Optional feedback if you reject" : "Reply to this session…"}
      value={text} disabled={busy} onChange={e => setText(e.target.value)} rows={2} />
    {sending && <div role="status">Sending…</div>}
    <div className="review-actions">
      {r.command ? <>
        <Button size="sm" variant="primary" disabled={busy || !!text.trim()} onClick={() => void send("allow")}>Approve once</Button>
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => void send("deny")}>
          {text.trim() ? "Reject and send" : "Reject"}
        </Button>
      </> : <Button size="sm" disabled={busy || !text.trim()} onClick={() => void send("reply")}>Send reply</Button>}
      <button disabled={busy || !!text.trim()} onClick={() => void send("original")}>
        {r.command ? "Use original tool" : "Finish"}
      </button>
    </div>
  </div>;
}

// This configuration is displayed for the user to merge. Never write to a
// provider's settings, change its trust state, or enable replies implicitly.
export function hookConfig(command: string, replies: boolean) {
  const hooks = [{ type: "command", command, timeout: 55 }];
  return JSON.stringify({ hooks: {
    PermissionRequest: [{ matcher: "Bash", hooks }],
    ...(replies ? { Stop: [{ hooks }] } : {}),
  } }, null, 2);
}

export function ReviewSetup({ onClose }: { onClose: () => void }) {
  const [command, setCommand] = useState<string | null>();
  const [replies, setReplies] = useState(false);
  const [copyStatus, setCopyStatus] = useState("");
  useEffect(() => {
    void call<string | null>("review_command").then(setCommand, () => setCommand(null));
  }, []);
  const config = command && hookConfig(command, replies);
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
  return <section className="review-setup" aria-label="Set up approvals and replies">
    <div className="review-head"><strong>Approvals and replies</strong>
      <Button variant="ghost" size="sm" onClick={onClose}>Close</Button>
    </div>
    {config ? <>
      <p>Merge this JSON into your CLI settings. Keep existing hooks and permissions.</p>
      <p>Claude Code · <code>~/.claude/settings.json</code><br />
        Codex · <code>~/.codex/hooks.json</code></p>
      <label><input type="checkbox" checked={replies} onChange={e => {
        setReplies(e.target.checked);
        setCopyStatus("");
      }} /> Include end-of-turn replies</label>
      <p>{replies ? "Each turn can pause for up to 45 seconds for your reply. Choose Finish to skip." :
        "Review individual shell commands and send feedback when rejecting."}</p>
      <textarea ref={field} rows={5} readOnly aria-label="Hook configuration" value={config} />
      <Button size="sm" variant="secondary" onClick={() => void copy()}>{copyStatus || "Copy configuration"}</Button>
      <p>Start a new session. Review the command in <code>/hooks</code> and trust it only if the app path is correct. Remove these entries to disconnect.</p>
    </> : <p>{command === undefined ? "Checking the app…" :
      "Live controls are unavailable. Run one installed copy of Agent Crew. You can still monitor sessions."}</p>}
  </section>;
}
