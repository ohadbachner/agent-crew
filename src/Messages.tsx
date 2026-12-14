import { displayName, usePreferences, writeLocal } from "./personal";
import { DRAFTS } from "./Updater";
import { Rename } from "./Settings";
import { redact } from "./privacy";
import { recordInput } from "./Pace";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Agent } from "./types";
import { call } from "./api";
import { HARNESS, harnessLogo } from "./logos";
import { Button } from "./affect/button";

export type Recipient = Pick<Agent, "id" | "source" | "cwd" | "title" | "originalTitle">;
type Route = "queue" | "inbox" | "resume";
export function supportsMessages(a: Agent) {
  return (a.source === "claude" || a.source === "codex") && a.kind === "session"
    && !!a.cwd?.startsWith("/") && !a.cwd.includes("•")
    && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(a.id);
}

export const actions = {
  inbox: { label: "Send", hint: "Send to this open Claude Code session." },
  queue: { label: "Queue message", hint: "Codex will pick this up when the thread processes its queue." },
  resume: { label: "Resume & send", hint: "Restart this session in its folder. This uses your model quota." },
};

export function MessageComposer({ agent, drafts, onClose, setBusy }: {
  agent: Recipient; drafts: Map<string, string>; onClose: () => void; setBusy: (value: boolean) => void;
}) {
  const prefs = usePreferences();
  const key = agent.source + agent.id + agent.cwd;
  const [text, setText] = useState(() => drafts.get(key) ?? "");
  const [route, setRoute] = useState<Route>();
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const posting = useRef(false);
  const session = useRef({ id: agent.id, provider: agent.source, cwd: agent.cwd }).current;
  const check = useCallback(async () => {
    setRoute(undefined);
    try {
      setRoute(await call<Route>("message_target", { session }));
    } catch (e) {
      setError(typeof e === "string" ? e : "Couldn’t verify the session.");
    }
  }, [session]);
  useEffect(() => { void check(); }, [check]);
  function edit(value: string) {
    // A one-turn resume can finish while the receipt is still visible.
    if (value && notice && !posting.current) void check();
    if (value) drafts.set(key, value);
    else drafts.delete(key);
    writeLocal(DRAFTS, drafts.size > 0 || posting.current);
    setText(value);
    setNotice("");
    if (route) setError("");
  }
  async function send() {
    if (!route || !text.trim() || posting.current) return;
    posting.current = true;
    setSending(true);
    setBusy(true);
    setError("");
    try {
      const receipt = await call<string>("send_message", { session, expected: route, text });
      recordInput();
      edit("");
      setNotice(receipt);
    } catch (e) {
      setError(typeof e === "string" ? e : "Delivery unconfirmed. Check the original session.");
    } finally {
      await check();
      posting.current = false;
      setSending(false);
      setBusy(false);
    }
  }
  return <section className="message-box" aria-label="Message session">
    <header>{harnessLogo(agent.source, 17)}
      <strong>{HARNESS[agent.source].name}</strong>
      <span title={agent.id}>…{agent.id.slice(-8)}</span>
      <button onClick={onClose} disabled={sending} aria-label="Close message">×</button>
    </header>
    <div className="message-title" title={redact(agent.originalTitle ?? agent.title)}>{displayName(agent, prefs)}</div>
    <Rename agent={agent} />
    <div className="message-path" dir="ltr">{agent.cwd}</div>
    <textarea rows={3} autoFocus autoCorrect="off" autoCapitalize="none" spellCheck={false} value={text} disabled={sending} aria-label="Message text"
      placeholder="Write a message…" onChange={e => edit(e.target.value)} />
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    <footer>
      <span>{route ? actions[route].hint : error ? "" : "Checking session…"}</span>
      {!route && error ? <Button size="sm" variant="secondary" onClick={() => { setError(""); void check(); }}>Refresh</Button> :
        <Button size="sm" onClick={() => void send()} disabled={!route || !text.trim() || sending}>
          {sending ? "Sending…" : route ? actions[route].label : "Send"}
        </Button>}
    </footer>
  </section>;
}

type Saved = { originalTitle?: string; provider: "claude" | "codex"; cwd: string; title: string; id: string; updatedAt: number };

export function filterSessions(rows: Saved[], query: string) {
  const words = query.toLowerCase().trim().split(/\s+/);
  return rows.filter(row => {
    const match = [HARNESS[row.provider].name, row.title, row.originalTitle, row.cwd, row.id].join(" ").toLowerCase();
    return words.every(w => match.includes(w));
  });
}

export function SessionFinder({ onSelect, onClose }: { onSelect: (a: Recipient) => void; onClose: () => void }) {
  const [rows, setRows] = useState<Saved[]>();
  const [query, setQuery] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    void call<Saved[]>("message_history").then(setRows, () => setFailed(true));
  }, []);
  const prefs = usePreferences();
  const matches = rows && filterSessions(rows.map(row => ({
    ...row, originalTitle: row.title, title: displayName({ ...row, source: row.provider }, prefs),
  })), query);
  return <section className="message-box" aria-label="Find session">
    <header><strong>All local sessions</strong><button aria-label="Close search" onClick={onClose}>×</button></header>
    <input type="search" autoFocus value={query} onChange={e => setQuery(e.target.value)}
      placeholder="Search by title, tool, folder or ID" aria-label="Search sessions" />
    {failed ? <p role="alert">Couldn’t read local sessions.</p> : !matches ? <p>Reading session history…</p> :
      matches.length === 0 ? <p>No matching sessions.</p> :
      <div className="session-results">{matches.map(({provider, id, title, originalTitle, cwd, updatedAt}) =>
        <button key={provider + id} onClick={() => onSelect({ source: provider, id, title: originalTitle ?? title, cwd })}>
          {harnessLogo(provider, 17)}
          <span><strong>{title}</strong><small dir="ltr">{HARNESS[provider].name} · {cwd}</small>
            <small>{new Date(updatedAt).toLocaleString()} · …{id.slice(-8)}</small></span>
        </button>)}</div>}
  </section>;
}
