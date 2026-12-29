import { Rooms } from "./Rooms";
import { PageButtons, Settings, type Page } from "./Settings";
import { usage } from "./usage";
import { DailyReport } from "./DailyReport";
import { DRAFTS, UpdateBanner, UpdateButton, WhatsNew } from "./Updater";
import { BreakNotice, usePromptActivity } from "./Pace";
import { projectName, usePreferences, withNames, writeLocal } from "./personal";
import { emit } from "@tauri-apps/api/event";
import { MessageComposer, SessionFinder, supportsMessages, type Recipient } from "./Messages";
import { Reviews, ReviewSetup } from "./Reviews";
import { useEffect, useMemo, useRef, useState } from "react";
import { AgentCrew, type CrewAgent, type CrewHandoff } from "./affect/agent-crew";
import { watchConnection } from "./linearConnection";
import { Badge } from "./affect/badge";
import { SegmentedControl } from "./affect/segmented-control";
import { IconButton } from "./affect/icon-button";
import { ThinkingLoader } from "./affect/thinking-loader";
import { Tooltip } from "./affect/tooltip";
import { call, isMock, openRoomInDashboard, pollCrew, readCrew } from "./api";
import { HARNESS, harnessLogo } from "./logos";
import type { Agent, Status } from "./types";
import { FILTER_KEY, FILTER_NAMES, filterAgents, selectedFilter, activityText, flatten, groupByStatus, isBusy, isOpenAgent, selectedHours, trayCounts } from "./status";
import { useIssueMap } from "./linear";
import { BoardView, contextLimit, findOverlaps, plain, toCrew } from "./views";

type Mode = "board" | "graph" | "list";
const MODE_KEY = "agentCrew.miniView";

function ago(ms: number) {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  return `${Math.round(s / 86400)}d`;
}

export default function Mini() {
  const [classic, setClassic] = useState(false);
  const [page, setPage] = useState<Page>("rooms");
  const [roomId, setRoomId] = useState<string | null>(null);
  const [expandFailed, setExpandFailed] = useState(false);
  const prefs = usePreferences();
  const [recipient, setRecipient] = useState<Recipient | null>(null);
  const [finding, setFinding] = useState(false);
  const select = (agent: Recipient) => {
    setFinding(false);
    setRecipient(agent);
  };
  const [sending, setSending] = useState(false);
  const drafts = useRef(new Map<string, string>());
  useEffect(() => { writeLocal(DRAFTS, sending || drafts.current.size > 0); }, [sending]);
  const [setup, setSetup] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const [snapshot, setSnapshot] = useState<{ agents: Agent[]; hours: string; scannedAt: number } | null>(null);
  const agents = useMemo(() => snapshot ? withNames(snapshot.agents, prefs) : undefined, [snapshot, prefs]);
  usePromptActivity(agents);
  const [mode, setMode] = useState<Mode>(() => {
    const saved = localStorage.getItem(MODE_KEY);
    return saved === "graph" || saved === "list" ? saved : "board";
  });
  const [filter, setFilter] = useState(selectedFilter);
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === FILTER_KEY) setFilter(selectedFilter());
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);
  const [linear, setLinear] = useState(false);
  useEffect(() => localStorage.setItem(MODE_KEY, mode), [mode]);
  useEffect(() => {
    return watchConnection(setLinear);
  }, []);
  // The main window owns the time selector. Read it on each poll so a panel
  // that was hidden during a change still catches up on its first refresh.
  useEffect(() => pollCrew(async (current) => {
    const hours = selectedHours();
    try {
      const projects = await readCrew(hours, () => current() && hours === selectedHours());
      if (projects) setSnapshot({ agents: projects.flatMap((p) => p.agents), hours, scannedAt: Date.now() });
    } catch {
      // Keep the last complete snapshot and its original time window.
      if (current()) setSnapshot(last => last && { ...last, scannedAt: 0 });
    }
  }), []);

  const groups = useMemo(() => groupByStatus(agents ?? []), [agents]);
  const { working, waiting, failed } = trayCounts(groups);
  const overlaps = useMemo(() => findOverlaps(agents ?? []).live, [agents]);

  // Keep a single tree per lead even when multiple descendants need attention.
  const open = useMemo(() => (agents ?? []).filter((a) =>
    (a.source === "claude" && a.running) || flatten([a]).some(isBusy)), [agents]);
  const visible = useMemo(() => filterAgents(agents ?? [], filter), [agents, filter]);
  const issues = useIssueMap(mode === "board" ? visible : open, linear);
  const graph = useMemo(() => {
    const kids = open.map((a) => toCrew(a, issues, prefs.branches));
    const root: CrewAgent = {
      id: "you",
      name: "You",
      status: "idle",
      model: `${open.length} open session${open.length === 1 ? "" : "s"}`,
      activity: [working && `${working} working`, waiting && `${waiting} need you`, failed && `${failed} failed`].filter(Boolean).join(" · ") || "All quiet",
      children: kids,
    };
    // A light runs from you each time you send a session a message, and from a session to each new sub-agent
    const handoffs: CrewHandoff[] = open.flatMap((a) => [
      ...(a.lastPrompt ? [{ id: `${a.id}:${hash(a.lastPrompt)}`, from: "you", to: a.id, label: "You" }] : []),
      ...a.children.map((c) => ({ id: c.id, from: a.id, to: c.id, label: c.kind })),
    ]);
    return { root, handoffs };
  }, [open, issues, working, waiting, failed, prefs.branches]);

  // Counts next to the menu bar icon
  useEffect(() => {
    if (snapshot && !isMock) void call("set_tray_status", { working, waiting, failed, hours: Number(snapshot.hours) }).catch(() => {});
  }, [snapshot?.hours, working, waiting, failed]);

  const onMessage = sending || isMock ? undefined : select;
  const openAgent = (id?: string) => void call("open_main", { agent: id ?? null }).catch(() => {});
  const hide = () => void call("toggle_mini").catch(() => {});
  const expandLabel = page !== "rooms" ? "Open Agent Crew" :
    roomId ? "Open this crew in the dashboard" : "Open the new crew form in the dashboard";

  function expand() {
    if (page !== "rooms") return openAgent();
    setExpandFailed(false);
    void openRoomInDashboard(roomId).catch(() => setExpandFailed(true));
  }

  function show(next: Page) {
    if (sending) return;
    setSetup(false);
    setFinding(false);
    setRecipient(null);
    setRoomId(null);
    setExpandFailed(false);
    setPage(next);
    body.current?.scrollTo(0, 0);
  }

  if (!classic) return <Rooms agents={agents ?? []} scannedAt={snapshot?.scannedAt ?? 0}
    close={hide} onRoomChange={setRoomId} classic={() => setClassic(true)}/>;
  return (
    <div className="mini">
      <button className="ap-back" disabled={sending} onClick={() => setClassic(false)}>‹ Activity</button>
      <header className="mini__bar" data-tauri-drag-region>
        <SegmentedControl<Mode | "rooms">
          size="sm"
          aria-label="Side panel view"
          value={page === "rooms" ? "rooms" : mode}
          onChange={next => {
            if (sending) return;
            show(next === "rooms" ? "rooms" : null);
            if (next === "rooms") return;
            setMode(next);
            void usage?.({ event: "mac_view_selected", surface: "panel", view: next });
          }}
          options={[
            { value: "rooms", label: "Crews" },
            { value: "board", label: "Map" },
            { value: "graph", label: "Graph" },
            { value: "list", label: "Agents" },
          ]}
        />
        <span className="mini__spacer" data-tauri-drag-region />
        <Tooltip content="Set up approvals">
          <IconButton label="Set up approvals" variant="ghost" size="sm" aria-expanded={setup}
            onClick={() => {
              setPage(null);
              if (!setup) body.current?.scrollTo(0, 0);
              setSetup(!setup);
            }} icon={
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
                <path d="M3 2h10a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H7l-4 2v-2a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1Z" />
                <path d="m5 7 2 2 4-4" />
              </svg>
            } />
        </Tooltip>
        <Tooltip content={expandLabel}>
          <IconButton label={expandLabel} variant="ghost" size="sm" onClick={expand} icon={<ExpandGlyph />} />
        </Tooltip>
        <Tooltip content="Hide (⌥⌘J)">
          <IconButton label="Hide" variant="ghost" size="sm" onClick={hide} icon={<CloseGlyph />} />
        </Tooltip>
      </header>
      <UpdateBanner />

      {page !== "rooms" && <Reviews agents={agents} />}
      {!page && <BreakNotice />}
      <div className="mini__body" ref={body}>
        {page === "rooms" && expandFailed && <p role="alert" className="mini__empty">Couldn’t open Crews in the dashboard. Please try again.</p>}
        {page === "rooms" ? <Rooms agents={agents ?? []} scannedAt={snapshot?.scannedAt ?? 0} onRoomChange={setRoomId} close={() => show(null)} /> :
          page === "settings" ? <Settings onClose={() => show(null)} onUpdates={() => show("updates")} /> :
          page === "updates" ? <WhatsNew onClose={() => show(null)} /> :
          page === "report" ? <DailyReport onClose={() => show(null)} /> : <>
        <div className="mini-pages">
          <span>{snapshot ? (mode === "board" ? FILTER_NAMES[filter] + " · " : "") + "Last " + snapshot.hours + " hours" : "Agent Crew"}</span>
          <PageButtons page={page} onPage={show} />
        </div>
        <UpdateButton onOpen={() => show("updates")} />
        {setup && <ReviewSetup onClose={() => setSetup(false)} />}
        {snapshot && mode !== "board" && !!(working || waiting || failed) && (
          <div className="mini__window">
            <span className="mini__counts" aria-label={`${working} working, ${waiting} need you, ${failed} failed`}>
              {working > 0 && <Badge tone="info" dot live size="sm">{working}</Badge>}
              {waiting > 0 && <Badge tone="warning" dot size="sm">{waiting}</Badge>}
              {failed > 0 && <Badge tone="danger" dot size="sm">{failed}</Badge>}
            </span>
          </div>
        )}
        {overlaps.length > 0 && (
          <button className="mini__alert" onClick={() => {
            openAgent();
            if (!isMock) void emit("show-overlaps").catch(() => {});
          }}>
            <Badge tone="danger" dot live size="sm">Conflicts · {overlaps.length}</Badge>
            <span>
              {overlaps[0].kind === "files"
                ? `${overlaps[0].files[0].path} · ${overlaps[0].files[0].editors.map((side) => plain(side[0].title)).join(" & ")}`
                : `${overlaps[0].sessions.length} sessions on ${overlaps[0].branch}`}
            </span>
          </button>
        )}

        {!agents && <p className="mini__empty">Reading your agents…</p>}
        {agents && mode === "board" && (visible.length ? (
          <div className="mini__board">
            <BoardView agents={visible} issues={issues} onSelect={openAgent} />
          </div>
        ) : (
          <p className="mini__empty">No agents match this filter. <button onClick={() => openAgent()}>Open Agent Crew</button></p>
        ))}
        {agents && mode !== "board" && !waiting && !working && !failed && (
          <p className="mini__empty">All quiet. No agent is working or waiting for you.</p>
        )}

        {mode === "graph" && open.length > 0 && (
          <AgentCrew
            className="mini__crew"
            title="Your agents"
            root={graph.root}
            handoffs={graph.handoffs}
            onSelect={(a) => a.id !== "you" && openAgent(a.id)}
          />
        )}
        {agents && (
          <section className="missions" aria-label="All agents">
            <div className="mission-heading">
              <h3>Agents <span>{flatten(agents).length}</span></h3>
              {!isMock && <button disabled={sending} aria-expanded={finding}
                onClick={() => { setRecipient(null); setFinding(!finding); }}>Find session</button>}
            </div>
            <Section title="Needs you" list={groups.waiting} onOpen={openAgent} onMessage={onMessage} />
            <Section title="Failed" list={groups.failed} onOpen={openAgent} onMessage={onMessage} />
            <Section title="Working" list={groups.active} onOpen={openAgent} onMessage={onMessage} />
            <Section title="Idle" list={groups.idle} onOpen={openAgent} onMessage={onMessage} quiet />
            <Section title="Open in Claude Code" list={groups.done.filter(isOpenAgent)} onOpen={openAgent} onMessage={onMessage} quiet />
            <Section title="Finished" list={groups.done.filter((a) => !isOpenAgent(a))} onOpen={openAgent} onMessage={onMessage} quiet />
          </section>
        )}
        </>}
      </div>
      {finding && <SessionFinder onSelect={select} onClose={() => setFinding(false)} />}
      {recipient && <MessageComposer key={recipient.source + recipient.id + recipient.cwd} agent={recipient}
        drafts={drafts.current} onClose={() => setRecipient(null)} setBusy={setSending} />}
    </div>
  );
}

function hash(s: string) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

function Section({ title, list, onOpen, onMessage, quiet }: { onMessage?: (agent: Agent) => void; title: string; list: Agent[]; onOpen: (id: string) => void; quiet?: boolean }) {
  if (!list.length) return null;
  return (
    <section className="mini__section" data-quiet={quiet || undefined}>
      <h4>
        {title} <span>{list.length}</span>
      </h4>
      {list.map((a) => (
        <div className="mission-row" key={a.source + a.id}>
          <MiniRow a={a} onOpen={onOpen} />
          {supportsMessages(a) && <button className="mission-write" disabled={!onMessage}
            aria-label={`Message ${a.title}`} title={`Message ${a.title}`}
            onClick={() => onMessage?.(a)}>
            <svg width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
              <path d="M4.5 3h11A2.5 2.5 0 0 1 18 5.5v7a2.5 2.5 0 0 1-2.5 2.5h-7L3 18v-3.5a2.5 2.5 0 0 1-1-2v-7A2.5 2.5 0 0 1 4.5 3Z" />
              <path d="M6.5 7.5h7m-7 3h4" />
            </svg>
          </button>}
        </div>
      ))}
    </section>
  );
}

const DOT: Record<Status, string> = { active: "#3b82f6", waiting: "#f59e0b", idle: "#a1a1aa", done: "#22c55e", failed: "#ef4444" };

function MiniRow({ a, onOpen }: { a: Agent; onOpen: (id: string) => void }) {
  const prefs = usePreferences();
  const pct = Math.min(100, (a.contextTokens / contextLimit(a)) * 100);
  const working = a.children.filter((c) => c.status === "active").length;
  return (
    <button className="mini__row" onClick={() => onOpen(a.id)}>
      <span className="mini__logo">
        {harnessLogo(a.source, 22)}
        <i style={{ background: DOT[a.status] }} data-live={a.status === "active" || undefined} />
      </span>
      <span className="mini__main">
        <span className="mini__name" title={a.title}>{a.title}</span>
        {a.status === "active" ? (
          <span className="mini__now">
            <ThinkingLoader size="sm" variant="plain" phases={[plain(a.lastActivity) ?? "Working…"]} />
          </span>
        ) : (
          <span className="mini__act">{plain(activityText(a)) ?? "—"}</span>
        )}
        <span className="mini__meta">
          <span>{HARNESS[a.source].name}</span>
          {prefs.names !== "project" && projectName(a) && <span>{projectName(a)}</span>}
          {prefs.branches && a.branch && a.branch !== a.repoName && <span className="mono">{a.branch}</span>}
          {working > 0 && <span>+{working} sub-agent{working > 1 ? "s" : ""}</span>}
        </span>
        <span className="mini__ctx">
          <span style={{ width: `${pct}%` }} data-hot={pct > 85 || undefined} />
        </span>
      </span>
      <span className="mini__ago">{ago(a.updatedAt)}</span>
    </button>
  );
}

function CloseGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  );
}

function ExpandGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <path d="M9.5 2.5h4v4M13.5 2.5l-5 5M6.5 13.5h-4v-4M2.5 13.5l5-5" />
    </svg>
  );
}
