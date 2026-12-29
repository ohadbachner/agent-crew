import { Rooms } from "./Rooms";
import { PageButtons, Rename, Settings, type Page } from "./Settings";
import { DailyReport } from "./DailyReport";
import { BreakNotice, usePromptActivity } from "./Pace";
import { usePreferences, withNames } from "./personal";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { usage } from "./usage";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import appIcon from "../src-tauri/icons/64x64.png";
import { Badge, type BadgeTone } from "./affect/badge";
import { Button } from "./affect/button";
import { EmptyState } from "./affect/empty-state";
import { IconButton } from "./affect/icon-button";
import { SegmentedControl } from "./affect/segmented-control";
import { Select } from "./affect/select";
import { Skeleton } from "./affect/skeleton";
import { ThinkingLoader } from "./affect/thinking-loader";
import { ToolCallCard, ToolCallGroup } from "./affect/tool-call-card";
import { Tooltip } from "./affect/tooltip";
import { call, isLive, isMock, listenForRoomRequests, pollCrew, readCrew, type RoomRequest } from "./api";
import { clearIssueCache, useIssue, useIssueMap } from "./linear";
import { HARNESS, harnessLogo, linearLogo, toolLogo } from "./logos";
import type { Agent, Project, Source, Status } from "./types";
import { FILTER_KEY, FILTER_NAMES, filterAgents, flatten, groupByStatus, HOURS_KEY, isOpenAgent, selectedHours, selectedFilter, type Filter } from "./status";
import { Reviews } from "./Reviews";
import { UpdateBanner, UpdateButton, WhatsNew } from "./Updater";
import { redact } from "./privacy";
import { BoardView, CrewView, FleetView, LanesView, OverlapView, contextLimit, findOverlaps, plain, shortModel } from "./views";

import { findSession, savedView, viewLabels, type SessionRef, type View } from "./workspace";
import { Navigation, Workspace } from "./WorkList";

const extraViews = {board:"Work map", crew:"Team graph", fleet:"Session costs"};
const STATUS: Record<Status, { tone: BadgeTone; label: string; live?: boolean }> = {
  active: { tone: "info", label: "Working", live: true },
  waiting: { tone: "warning", label: "Needs you" },
  idle: { tone: "neutral", label: "Idle" },
  done: { tone: "success", label: "Done" },
  failed: { tone: "danger", label: "Failed" },
};

const openLink = (url: string) => void openUrl(url).catch(() => window.open(url, "_blank"));

function fmtTokens(n: number) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${Math.round(n / 1000)}k`;
  return String(n);
}

function ago(ms: number) {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

const VIEW_KEY = "agentCrew.view";

export default function App() {
  const [{ page, requestedRoom }, navigate] = useState<{ page: Page; requestedRoom?: RoomRequest }>(() => ({
    page: "rooms",
  }));
  const [home, setHome] = useState<Page>("rooms");
  const setPage = (page: Page) => {
    if (page === null || page === "rooms") setHome(page);
    navigate({page});
  };
  const showRoom = (id:string|null) => {
    setSelected(null);
    setHome("rooms");
    navigate({page:"rooms",requestedRoom:{id}});
  };
  const [diagram, setDiagram] = useState(false);
  const prefs = usePreferences();
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [scannedAt, setScannedAt] = useState(0);
  const [sources, setSources] = useState<Source[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [hours, setHours] = useState(selectedHours);
  const [filter, setFilter] = useState<Filter>(selectedFilter);
  const [view, setView] = useState<View>(() => savedView(localStorage.getItem(VIEW_KEY)));
  const [selected, setSelected] = useState<string | SessionRef | null>(null);
  const [crewLead, setCrewLead] = useState<string | null>(null);
  const [linear, setLinear] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [linearError, setLinearError] = useState<string | null>(null);
  const [, tick] = useState(0);

  const load = useCallback(async (current: () => boolean) => {
    try {
      const result = await readCrew(hours, current);
      if (!result) return;
      setProjects(result);
      setScannedAt(Date.now());
      setError(null);
    } catch (e) {
      setError(redact(String(e)));
    }
  }, [hours]);

  useEffect(() => {
    if (!isLive) return;
    return pollCrew(load);
  }, [load]);

  useEffect(() => {
    if (!isLive) return;
    call<boolean>("linear_connected").then(setLinear);
    const src = () => call<Source[]>("get_sources").then((s) => s && setSources(s));
    src();
    const t = setInterval(() => {
      tick((n) => n + 1);
      src();
    }, 15_000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => localStorage.setItem(FILTER_KEY, filter), [filter]);
  useEffect(() => localStorage.setItem(VIEW_KEY, view), [view]);

  // The side panel can open an agent, a specific room or the overlaps view.
  useEffect(() => {
    if (!isLive || isMock) return;
    const off = listen<string>("select-agent", (e) => { setPage(null); setSelected(e.payload); });
    const offRoom = listenForRoomRequests(requestedRoom => {
      setSelected(null);
      setHome("rooms");
      navigate({ page: "rooms", requestedRoom });
    });
    const offOverlaps = listen("show-overlaps", () => {
      setSelected(null);
      setPage(null);
      setView("overlaps");
    });
    return () => {
      void off.then((f) => f());
      void offRoom.then((f) => f());
      void offOverlaps.then((f) => f());
    };
  }, []);

  const connectLinear = async () => {
    setConnecting(true);
    setLinearError(null);
    try {
      await call("linear_connect");
      clearIssueCache();
      setLinear(true);
    } catch (e) {
      setLinearError(redact(String(e)));
    } finally {
      setConnecting(false);
    }
  };

  const all = useMemo(() => withNames(projects?.flatMap((p) => p.agents) ?? [], prefs), [projects, prefs]);
  usePromptActivity(all);
  const visible = useMemo(() => filterAgents(all, filter), [all, filter]);
  const issues = useIssueMap(visible, linear);
  const report = useMemo(() => findOverlaps(all), [all]);
  const overlaps = report.live;
  const groups = useMemo(() => groupByStatus(all), [all]);
  const sel = useMemo(() => selected ? findSession(all,selected) : undefined, [all, selected]);

  if (!isLive) {
    return <EmptyState tall bare title="Open Agent Crew from the app" text="This page only works inside the Agent Crew Mac app." />;
  }

  const overview = view === "board" || view === "crew" || view === "fleet" ? view : null;
  const viewProps = { agents: visible, issues, onSelect: setSelected };

  return (
    <div className="app">
      <div className="main">
        <header className="topbar" data-tauri-drag-region>
          <div className="brand" data-tauri-drag-region>
            <span className="crew-mark" data-active={groups.active.length > 0}>
              <img src={appIcon} alt="" width="30" height="30"/>
            </span>
            <span>Agent Crew</span>
          </div>
          <Navigation current={page === "rooms" ? "rooms" : page ? null : view} conflicts={overlaps.length} change={v=>{
            setSelected(null);
            if (v === "rooms") {setPage("rooms");return;}
            setPage(null);
            setDiagram(false);
            setView(v);
            void usage?.({ event:"mac_view_selected", surface:"dashboard", view:v });
          }}/>
          <div className="ac-utilities">
            <UpdateButton onOpen={() => { setSelected(null); setPage("updates"); }} />
            <PageButtons page={page} onPage={next => { setSelected(null); setPage(next ?? home); }} />
          </div>
        </header>
        <UpdateBanner />

        {!page && <div className="ac-filters">
          {overview && <button type="button" className="ac-switch" aria-pressed={diagram}
            onClick={()=>setDiagram(!diagram)}>{diagram ? "Back to " + viewLabels[overview] : extraViews[overview]}</button>}
          <Sources sources={sources} agents={flatten(all)} />
          <div className="tools">
            {view !== "overlaps" && <SegmentedControl<Filter>
              size="sm"
              aria-label="Show"
              value={filter}
              onChange={setFilter}
              options={[
                { value: "open", label: FILTER_NAMES.open },
                { value: "working", label: FILTER_NAMES.working, count: groups.active.length || undefined },
                { value: "needs", label: FILTER_NAMES.needs, count: groups.waiting.length || undefined },
                { value: "failed", label: FILTER_NAMES.failed, count: groups.failed.length || undefined },
                { value: "all", label: FILTER_NAMES.all },
              ]}
            />}
            <div style={{ width: 132 }}>
              <Select
                size="sm"
                aria-label="Time window"
                value={hours}
                onChange={(value) => {
                  localStorage.setItem(HOURS_KEY, value);
                  if (hours !== value) setProjects(null);
                  setHours(value);
                }}
                options={[
                  { value: "6", label: "Last 6 hours" },
                  { value: "24", label: "Last 24 hours" },
                  { value: "72", label: "Last 3 days" },
                  { value: "168", label: "Last 7 days" },
                ]}
              />
            </div>
            {linear ? (
              <Tooltip content="Linear is connected. Click to sign out.">
                <Button
                  size="sm"
                  variant="secondary"
                  icon={linearLogo(14)}
                  onClick={async () => {
                    await call("linear_disconnect");
                    clearIssueCache();
                    setLinear(false);
                  }}
                >
                  Linear
                </Button>
              </Tooltip>
            ) : (
              <Button size="sm" variant="primary" icon={linearLogo(14)} loading={connecting} onClick={connectLinear}>
                {connecting ? "Approve in your browser…" : "Connect Linear"}
              </Button>
            )}
          </div>
        </div>}

        {page !== "rooms" && <Reviews agents={all} />}
        {!page && <BreakNotice />}
        {linearError && <div className="banner">Linear: {linearError}</div>}
        {error && <div className="banner">{error}</div>}

        {page ? <main className="crew personal-page" key={page}>
          {page === "rooms" ? <Rooms agents={all} scannedAt={error ? 0 : scannedAt} requestedRoom={requestedRoom} close={() => setPage(null)} onUpdates={()=>setPage("updates")} onLinear={()=>setLinear(true)} dashboard /> :
          page === "settings" ? <Settings onLinear={()=>setLinear(true)} onClose={() => setPage(home)} onUpdates={() => setPage("updates")} /> :
            page === "updates" ? <WhatsNew onClose={() => setPage(home)} /> : <DailyReport onClose={() => setPage(home)} />}
        </main> : <main key={view} className="crew" data-view={view}>
          {!projects && !error && <LoadingGrid />}
          {(projects || error) && overview && !diagram &&
            <Workspace view={overview} filter={filter} agents={all} scannedAt={error ? 0 : scannedAt}
              onSelect={setSelected} onRoom={showRoom} reset={()=>setFilter("all")}/>}
          {projects && (!overview || diagram) && view !== "overlaps" && visible.length === 0 && (
            <EmptyState
              tall
              title="Nothing here right now"
              text={`No agents match this filter in the last ${hours} hours.`}
              action={
                <Button size="sm" variant="secondary" onClick={() => setFilter("all")}>
                  Show all
                </Button>
              }
            />
          )}
          {projects && view === "overlaps" && <OverlapView report={report} onSelect={setSelected} />}
          {projects && (!overview || diagram) && visible.length > 0 && (
            <>
              {view === "board" && <BoardView {...viewProps} />}
              {view === "crew" && <CrewView {...viewProps} current={crewLead} onCurrent={setCrewLead} />}
              {view === "fleet" && <FleetView {...viewProps} />}
              {view === "lanes" && <LanesView {...viewProps} />}
            </>
          )}
        </main>}
      </div>

      {sel && <Details a={sel} linear={linear} onClose={() => setSelected(null)} />}
    </div>
  );
}

// ---------------------------------------------------------------------------

function Sources({ sources, agents }: { sources: Source[]; agents: Agent[] }) {
  const shown = sources.filter((s) => s.found);
  if (!shown.length) return null;
  return (
    <div className="sources" aria-label="Connected AI tools">
      {shown.map((s) => {
        const n = agents.filter((a) => a.source === s.id && isOpenAgent(a)).length;
        const live = agents.some((a) => a.source === s.id && a.status === "active");
        return (
          <Tooltip key={s.id} content={`${s.name}: ${s.running ? "running" : "not running"} · ${n} open`}>
            <span className="source" data-live={live || undefined} data-off={!s.running || undefined} tabIndex={0}>
              {harnessLogo(s.id, 18)}
              {n > 0 && <span className="source__n">{n}</span>}
            </span>
          </Tooltip>
        );
      })}
    </div>
  );
}

function StatusBadge({ s }: { s: Status }) {
  const st = STATUS[s];
  return (
    <Badge tone={st.tone} dot live={st.live}>
      {st.label}
    </Badge>
  );
}

function ContextMeter({ a }: { a: Agent }) {
  const limit = contextLimit(a);
  const pct = Math.min(100, (a.contextTokens / limit) * 100);
  return (
    <div className="meter" data-hot={pct > 85 || undefined}>
      <div className="meter__row">
        <span>Context</span>
        <span>
          {fmtTokens(a.contextTokens)} / {fmtTokens(limit)}
        </span>
      </div>
      <div className="meter__track">
        <div style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

function Row({ k, v }: { k: string; v: ReactNode }) {
  if (v === null || v === undefined || v === "") return null;
  return (
    <div className="row">
      <span>{k}</span>
      <span>{v}</span>
    </div>
  );
}

function Details({ a, linear, onClose }: { a: Agent; linear: boolean; onClose: () => void }) {
  const match = useIssue(a, linear);
  const issue = match?.issue;
  const issueText = issue && `${issue.identifier} · ${issue.title}${issue.state ? ` (${issue.state})` : ""}`;
  const t = a.tokens;
  const events = [...a.events].reverse();
  return (
    <aside className="details">
      <div className="details__head">
        <span className="details__logo">{harnessLogo(a.source, 36)}</span>
        <div>
          <StatusBadge s={a.status} />
          <h3>{a.title}</h3>
          <Rename key={a.source + a.id} agent={a} />
        </div>
        <IconButton label="Close" variant="ghost" size="sm" onClick={onClose} icon={<CloseGlyph />} />
      </div>

      <div className="details__body">
        {a.status === "active" && <ThinkingLoader phases={[plain(a.lastActivity) ?? "Working…"]} size="sm" />}

        <div className="facts">
          <Row k="Original name" v={a.originalTitle !== a.title ? a.originalTitle : null} />
          <Row k="Status" v={a.statusReason} />
          <Row k="Tool" v={`${HARNESS[a.source].name} · ${a.kind}`} />
          <Row k="Model" v={a.model} />
          <Row k="Repo" v={a.repoName} />
          <Row k="Folder" v={a.cwd && <code>{a.cwd}</code>} />
          <Row k="Branch" v={a.branch && <code>{a.branch}</code>} />
          <Row k="PR" v={a.prUrl && <a onClick={() => openLink(a.prUrl!)}>#{a.prNumber}</a>} />
          <Row
            k="Linear"
            v={
              issue?.url ? (
                <a onClick={() => openLink(issue.url)}>{issueText}</a>
              ) : !linear ? (
                <span className="muted">Not connected</span>
              ) : match?.error ? (
                <span>
                  {match.error === "not-connected" ? "Sign in to Linear again." : "Linear lookup failed."}{" "}
                  <button type="button" onClick={clearIssueCache}>Retry</button>
                </span>
              ) : issueText ?? (match ? "No matching issue" : "Checking Linear…")
            }
          />
          <Row k="Started" v={a.startedAt ? new Date(a.startedAt).toLocaleString() : null} />
          <Row k="Updated" v={ago(a.updatedAt)} />
          <Row k="Cost" v={a.costUsd != null ? `$${a.costUsd.toFixed(2)}` : null} />
          <Row k="Tokens" v={`${fmtTokens(t.input + t.cacheRead + t.cacheWrite)} in · ${fmtTokens(t.output)} out`} />
        </div>

        <ContextMeter a={a} />

        {a.error && <p className="error">{a.error}</p>}

        {a.lastPrompt && (
          <section>
            <h4>Last request</h4>
            <p className="quote">{redact(a.lastPrompt)}</p>
          </section>
        )}

        {a.files.length > 0 && (
          <section>
            <h4>Files edited ({a.files.length})</h4>
            <ul className="files">
              {[...a.files].reverse().slice(0, 30).map((f) => (
                <li key={f}>
                  <code>{f}</code>
                </li>
              ))}
            </ul>
          </section>
        )}

        {events.length > 0 && (
          <section>
            <h4>Tool calls</h4>
            <ToolCallGroup defaultOpen>
              {events.map((e, i) => (
                <ToolCallCard
                  key={`${e.ts}-${i}`}
                  name={e.name}
                  icon={toolLogo(e.name)}
                  summary={e.summary}
                  status={i === 0 && a.status === "active" ? "running" : "success"}
                  startedAt={e.ts || undefined}
                  duration={i === 0 && a.status === "active" ? undefined : i > 0 && e.ts && events[i - 1]?.ts ? Math.max(0, events[i - 1].ts - e.ts) : undefined}
                  args={e.summary ? { summary: e.summary } : undefined}
                />
              ))}
            </ToolCallGroup>
          </section>
        )}

        {a.children.length > 0 && (
          <section>
            <h4>Subagents</h4>
            <div className="sublist">
              {a.children.map((c) => (
                <div key={c.id} className="sub sub--static">
                  <Badge size="sm" tone={STATUS[c.status].tone} dot live={STATUS[c.status].live} />
                  <span className="sub__kind">{c.kind}</span>
                  <span className="sub__title">{c.title}</span>
                  <span className="muted">{shortModel(c.model)}</span>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
    </aside>
  );
}

function LoadingGrid() {
  return (
    <div className="loading">
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <div key={i} className="loading__card">
          <Skeleton width={160} height={14} />
          <div style={{ height: 10 }} />
          <Skeleton height={10} />
          <div style={{ height: 6 }} />
          <Skeleton width="70%" height={10} />
        </div>
      ))}
    </div>
  );
}

function CloseGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  );
}
