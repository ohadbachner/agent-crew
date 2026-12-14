import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useMemo, useState } from "react";
import { AgentCrew, type CrewAgent, type CrewHandoff } from "./affect/agent-crew";
import { watchConnection } from "./linearConnection";
import { Badge } from "./affect/badge";
import { SegmentedControl } from "./affect/segmented-control";
import { IconButton } from "./affect/icon-button";
import { ThinkingLoader } from "./affect/thinking-loader";
import { Tooltip } from "./affect/tooltip";
import { call, isMock, pollCrew, readCrew } from "./api";
import { harnessLogo } from "./logos";
import type { Agent, Status } from "./types";
import { activityText, flatten, groupByStatus, isBusy, selectedHours, trayCounts } from "./status";
import { useIssueMap } from "./linear";
import { contextLimit, findOverlaps, plain, toCrew } from "./views";

/**
 * The side panel: a small always-on-top window at the edge of the screen.
 * What needs you first, then what works now, then what just finished.
 */

function ago(ms: number) {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  return `${Math.round(s / 86400)}d`;
}

export default function Mini() {
  const [snapshot, setSnapshot] = useState<{ agents: Agent[]; hours: string } | null>(null);
  const agents = snapshot?.agents;
  const [mode, setMode] = useState<"graph" | "list">(() => (localStorage.getItem("agentCrew.mini") as "graph" | "list") || "graph");
  const [linear, setLinear] = useState(false);
  useEffect(() => localStorage.setItem("agentCrew.mini", mode), [mode]);
  useEffect(() => {
    return watchConnection(setLinear);
  }, []);
  // The main window owns the time selector. Read it on each poll so a panel
  // that was hidden during a change still catches up on its first refresh.
  useEffect(() => pollCrew(async (current) => {
    const hours = selectedHours();
    try {
      const projects = await readCrew(hours, () => current() && hours === selectedHours());
      if (projects) setSnapshot({ agents: projects.flatMap((p) => p.agents), hours });
    } catch {
      // Keep the last complete snapshot and its original time window.
    }
  }), []);

  const groups = useMemo(() => groupByStatus(agents ?? []), [agents]);
  const { working, waiting, failed } = trayCounts(groups);
  const overlaps = useMemo(() => findOverlaps(agents ?? []).filter((o) => o.agents.filter((a) => a.status !== "done").length >= 2), [agents]);

  // Keep a single tree per lead even when multiple descendants need attention.
  const open = useMemo(() => (agents ?? []).filter((a) => flatten([a]).some(isBusy)), [agents]);
  const issues = useIssueMap(open, linear);
  const graph = useMemo(() => {
    const kids = open.map((a) => toCrew(a, issues));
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
  }, [open, issues, working, waiting, failed]);

  // Counts next to the menu bar icon
  useEffect(() => {
    if (snapshot && !isMock) void call("set_tray_status", { working, waiting, failed, hours: Number(snapshot.hours) }).catch(() => {});
  }, [snapshot?.hours, working, waiting, failed]);

  const openAgent = (id?: string) => void call("open_main", { agent: id ?? null }).catch(() => {});
  const hide = () => void (isMock ? undefined : getCurrentWindow().hide());

  return (
    <div className="mini">
      <header className="mini__bar" data-tauri-drag-region>
        <SegmentedControl<"graph" | "list">
          size="sm"
          aria-label="Side panel view"
          value={mode}
          onChange={setMode}
          options={[
            { value: "graph", label: "Graph" },
            { value: "list", label: "List" },
          ]}
        />
        <span className="mini__counts" data-tauri-drag-region aria-label={`${working} working, ${waiting} need you, ${failed} failed`}>
          {working > 0 && (
            <Badge tone="info" dot live size="sm">
              {working}
            </Badge>
          )}
          {waiting > 0 && (
            <Badge tone="warning" dot size="sm">
              {waiting}
            </Badge>
          )}
          {failed > 0 && <Badge tone="danger" dot size="sm">{failed}</Badge>}
        </span>
        <Tooltip content="Open Agent Crew">
          <IconButton label="Open Agent Crew" variant="ghost" size="sm" onClick={() => openAgent()} icon={<ExpandGlyph />} />
        </Tooltip>
        <Tooltip content="Hide (⌥⌘J)">
          <IconButton label="Hide" variant="ghost" size="sm" onClick={hide} icon={<CloseGlyph />} />
        </Tooltip>
      </header>

      <div className="mini__body">
        {snapshot && <div className="mini__window">Last {snapshot.hours} hours</div>}
        {overlaps.length > 0 && (
          <button className="mini__alert" onClick={() => openAgent(overlaps[0].agents[0].id)}>
            <Badge tone="danger" dot live size="sm">
              Same code
            </Badge>
            <span>
              {overlaps[0].kind === "files"
                ? `${overlaps[0].agents.map((a) => a.title.split(" ").slice(0, 2).join(" ")).join(" & ")} edit ${overlaps[0].files[0]}`
                : `${overlaps[0].agents.length} agents on ${overlaps[0].branch}`}
              {overlaps.length > 1 && ` · +${overlaps.length - 1} more`}
            </span>
          </button>
        )}

        {!agents && <p className="mini__empty">Reading your agents…</p>}
        {agents && !waiting && !working && !failed && (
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
        {mode === "list" && (
          <>
            <Section title="Needs you" list={groups.waiting} onOpen={openAgent} />
            <Section title="Failed" list={groups.failed} onOpen={openAgent} />
            <Section title="Working" list={groups.active} onOpen={openAgent} />
            <Section title="Idle" list={groups.idle} onOpen={openAgent} quiet />
            <Section title="Just finished" list={groups.done.slice(0, 3)} onOpen={openAgent} quiet />
          </>
        )}
      </div>
    </div>
  );
}

function hash(s: string) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

function Section({ title, list, onOpen, quiet }: { title: string; list: Agent[]; onOpen: (id: string) => void; quiet?: boolean }) {
  if (!list.length) return null;
  return (
    <section className="mini__section" data-quiet={quiet || undefined}>
      <h4>
        {title} <span>{list.length}</span>
      </h4>
      {list.map((a) => (
        <MiniRow key={a.id} a={a} onOpen={onOpen} />
      ))}
    </section>
  );
}

const DOT: Record<Status, string> = { active: "#3b82f6", waiting: "#f59e0b", idle: "#a1a1aa", done: "#22c55e", failed: "#ef4444" };

function MiniRow({ a, onOpen }: { a: Agent; onOpen: (id: string) => void }) {
  const pct = Math.min(100, (a.contextTokens / contextLimit(a)) * 100);
  const working = a.children.filter((c) => c.status === "active").length;
  return (
    <button className="mini__row" onClick={() => onOpen(a.id)}>
      <span className="mini__logo">
        {harnessLogo(a.source, 22)}
        <i style={{ background: DOT[a.status] }} data-live={a.status === "active" || undefined} />
      </span>
      <span className="mini__main">
        <span className="mini__name">{a.title}</span>
        {a.status === "active" ? (
          <span className="mini__now">
            <ThinkingLoader size="sm" variant="plain" phases={[plain(a.lastActivity) ?? "Working…"]} />
          </span>
        ) : (
          <span className="mini__act">{plain(activityText(a)) ?? "—"}</span>
        )}
        <span className="mini__meta">
          {a.repoName && <span>{a.repoName}</span>}
          {a.branch && a.branch !== a.repoName && <span className="mono">{a.branch}</span>}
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
