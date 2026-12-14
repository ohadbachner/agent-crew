import { useMemo } from "react";
import { activityText, flatten, groupByStatus } from "./status";
import { AgentBoard, type BoardAgent, type BoardOutput, type BoardProject, type BoardUpdate } from "./affect/agent-board";
import { AgentCrew, type CrewAgent, type CrewHandoff, type CrewProject } from "./affect/agent-crew";
import { AgentFleet, type FleetAgent, type FleetAgentStatus } from "./affect/agent-fleet";
import { AgentLanes, type LaneAgent, type LaneTask } from "./affect/agent-lanes";
import { AgentOverlapMap, type OverlapConflict, type OverlapHarness, type OverlapPerson } from "./affect/agent-overlap-map";
import { HARNESS, gitLogo, githubLogo, harnessLogo, linearLogo, toolLogo, type Harness } from "./logos";
import type { Agent, Issue } from "./types";

// --- shared helpers ---------------------------------------------------------

export function redact(s: string) {
  return s
    .replace(/\b(aui|sk|pk|rk|lin_api|lin_oauth|ghp|gho|ghs|xox[abp]|shpat|shpca|shpss|AIza)[_-][A-Za-z0-9_\-]{8,}/g, "$1_••••")
    .replace(/(Bearer\s+)[A-Za-z0-9._\-]{12,}/gi, "$1••••")
    .replace(/\b[A-Fa-f0-9]{40,}\b/g, "••••");
}

export function plain(s?: string | null) {
  if (!s) return s;
  return redact(s)
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\*\*|`/g, "")
    .replace(/^#+\s*/gm, "")
    .replace(/^\s*[-*]\s+/gm, "")
    .trim();
}

export function contextLimit(a: Agent) {
  if (a.source === "codex") return 272_000;
  if (a.source === "cursor") return 200_000;
  if (a.model?.includes("haiku") && a.contextTokens <= 200_000) return 200_000;
  return 1_000_000;
}

export function shortModel(m?: string | null) {
  return m ? m.replace(/^claude-/, "").replace(/-\d{8}$/, "") : null;
}

const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const repoOf = (a: Agent) => a.repoName ?? a.project ?? "Other";
const open = (s: Agent["status"]) => s !== "done";
const uniqueTools = (a: Agent, n: number) => [...new Set([...a.events].reverse().map((e) => e.name))].slice(0, n);

type ViewProps = {
  agents: Agent[];
  issues: Map<string, Issue>;
  onSelect: (id: string) => void;
};

// --- Board: who works where, and what comes out of it ------------------------

export function BoardView({ agents, issues, onSelect }: ViewProps) {
  const data = useMemo(() => {
    const all = flatten(agents);
    const harnesses = [...new Set(all.map((a) => a.source))];
    const boardAgents: BoardAgent[] = harnesses.map((h) => ({
      id: h,
      name: HARNESS[h].name,
      logo: harnessLogo(h, 20),
      tone: HARNESS[h].tone,
      status: all.some((a) => a.source === h && a.status === "active")
        ? "working"
        : all.some((a) => a.source === h && a.status === "failed")
          ? "failed"
          : "idle",
    }));

    // Middle row: repos when there are several, else the code areas the agents work in
    const repoNames = new Set(agents.map(repoOf));
    const byArea = new Map<string, Agent[]>();
    const add = (k: string, a: Agent) => {
      const l = byArea.get(k) ?? [];
      if (!l.includes(a)) l.push(a);
      byArea.set(k, l);
    };
    const multiRepo = repoNames.size >= 3;
    for (const a of agents) {
      if (multiRepo || !a.files.length) {
        add(multiRepo ? repoOf(a) : `${repoOf(a)} · chat & planning`, a);
        continue;
      }
      for (const f of a.files) {
        if (f.startsWith("/")) continue;
        const parts = f.split("/");
        const area = parts.length >= 3 ? parts.slice(0, 2).join("/") : parts.length === 2 ? parts[0] : "root files";
        add(repoNames.size > 1 ? `${repoOf(a)}/${area}` : area, a);
      }
    }
    const repos = [...byArea.entries()]
      .sort((x, y) => y[1].length - x[1].length || Math.max(...y[1].map((a) => a.updatedAt)) - Math.max(...x[1].map((a) => a.updatedAt)))
      .slice(0, 5);
    const projects: BoardProject[] = repos.map(([name, list]) => {
      const needs = groupByStatus(list).waiting[0];
      return {
        id: name,
        name,
        source: multiRepo ? { name: "GitHub", logo: githubLogo(14) } : { name: `${list.length} agent${list.length > 1 ? "s" : ""} · ${[...repoNames][0] ?? ""}`, logo: gitLogo(14) },
        needs: needs ? { agent: needs.source, text: short(`${needs.statusReason ?? "Input requested"} · ${needs.title}`, 70) } : undefined,
      };
    });

    const outputs: BoardOutput[] = [
      { id: "prs", name: "Pull requests", icon: githubLogo(16) },
      { id: "issues", name: "Linear issues", icon: linearLogo(16) },
      { id: "code", name: "Code changes", icon: gitLogo(16) },
    ];
    const updates: BoardUpdate[] = repos
      .flatMap(([area, list]) =>
        list.map((a) => {
          const issue = issues.get(a.id);
          const base = { id: `${a.id}:${area}:${a.updatedAt}`, agent: a.source, project: area, text: short(a.title, 80), at: a.updatedAt };
          if (a.prNumber) return { ...base, output: "prs", ref: `#${a.prNumber}` };
          if (issue) return { ...base, output: "issues", ref: issue.identifier };
          if (a.files.length) return { ...base, output: "code", ref: `${a.files.length} file${a.files.length > 1 ? "s" : ""}` };
          return base;
        }),
      )
      .sort((x, y) => x.at - y.at)
      .slice(-60)
      .map(({ at: _at, ...u }) => u);
    return { boardAgents, projects, outputs, updates, repos };
  }, [agents, issues]);

  return (
    <AgentBoard
      agents={data.boardAgents}
      projects={data.projects}
      outputs={data.outputs}
      updates={data.updates}
      onReview={(p) => {
        const a = groupByStatus(data.repos.find((r) => r[0] === p.id)?.[1] ?? []).waiting[0];
        if (a) onSelect(a.id);
      }}
    />
  );
}

// --- Overlaps: agents touching the same code ----------------------------------

export type Overlap = { id: string; agents: Agent[]; files: string[]; branch?: string; repo: string; kind: "files" | "branch" };

/** Agents that edited the same files, or work on the same branch, in the same repo. */
export function findOverlaps(agents: Agent[]): Overlap[] {
  const out: Overlap[] = [];
  const pairs = new Map<string, Overlap>();
  const byRepo = new Map<string, Agent[]>();
  agents.filter((a) => a.repo).forEach((a) => byRepo.set(a.repo!, [...(byRepo.get(a.repo!) ?? []), a]));
  for (const [repo, list] of byRepo) {
    const name = list[0].repoName ?? repo;
    // Same files
    const owners = new Map<string, Agent[]>();
    const noise = (f: string) => /^(\.claude|\.codex|\.cursor|\.vscode|\.idea)\/|(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock)$/.test(f) || f.startsWith("/");
    list.forEach((a) => new Set(a.files.filter((f) => !noise(f))).forEach((f) => owners.set(f, [...(owners.get(f) ?? []), a])));
    for (const [file, who] of owners) {
      if (who.length < 2) continue;
      for (let i = 0; i < who.length; i++)
        for (let j = i + 1; j < who.length; j++) {
          const key = [who[i].id, who[j].id].sort().join("|");
          const o = pairs.get(key) ?? { id: `f:${key}`, agents: [who[i], who[j]], files: [], repo: name, kind: "files" as const };
          o.files.push(file);
          pairs.set(key, o);
        }
    }
    // Same branch, both still open
    const byBranch = new Map<string, Agent[]>();
    list
      .filter((a) => a.branch && !["main", "master"].includes(a.branch) && open(a.status))
      .forEach((a) => byBranch.set(a.branch!, [...(byBranch.get(a.branch!) ?? []), a]));
    for (const [branch, who] of byBranch) {
      if (who.length > 1) out.push({ id: `b:${repo}:${branch}`, agents: who, files: [], branch, repo: name, kind: "branch" });
    }
  }
  return [...pairs.values(), ...out];
}

export function OverlapView({ agents, onSelect }: ViewProps) {
  const data = useMemo(() => {
    const overlaps = findOverlaps(agents);
    const involved = new Map<string, Agent>();
    overlaps.forEach((o) => o.agents.forEach((a) => involved.set(a.id, a)));
    // Everyone open is on the map; the ones in no conflict show as in sync
    agents.filter((a) => open(a.status)).slice(0, 14).forEach((a) => involved.set(a.id, a));
    const people: OverlapPerson[] = [...involved.values()].map((a) => ({
      id: a.id,
      // The map shows a person's first word as their name – keep the first few words together
      name: a.title.split(/\s+/).slice(0, 3).join("\u00a0"),
      note: [repoOf(a), a.branch, plain(a.lastActivity)].filter(Boolean).join(" · "),
    }));
    const conflicts: OverlapConflict[] = overlaps.map((o) => {
      const openCount = o.agents.filter((a) => open(a.status)).length;
      const severity: OverlapConflict["severity"] =
        o.kind === "files" ? (openCount >= 2 ? "high" : openCount === 1 ? "medium" : "low") : "medium";
      const title =
        o.kind === "files"
          ? `Both edited ${o.files[0]}${o.files.length > 1 ? ` and ${o.files.length - 1} more file${o.files.length > 2 ? "s" : ""}` : ""} in ${o.repo}`
          : `${o.agents.length} agents work on branch ${o.branch} in ${o.repo} at the same time`;
      return {
        id: o.id,
        label: o.kind === "files" ? "Same files" : "Same branch",
        title,
        severity,
        sides: o.agents.map((a) => ({ personId: a.id, agentName: HARNESS[a.source].name, harness: a.source })),
      };
    });
    const harnesses: Record<string, OverlapHarness> = Object.fromEntries(
      (Object.keys(HARNESS) as Harness[]).map((h) => [h, { name: HARNESS[h].name, logo: harnessLogo(h, 16) }]),
    );
    return { people, conflicts, harnesses };
  }, [agents]);

  return (
    <AgentOverlapMap
      title="Agents touching the same code"
      people={data.people}
      conflicts={data.conflicts}
      harnesses={data.harnesses}
      onSelectPerson={(id) => id && onSelect(id)}
    />
  );
}

// --- Crew: one session and its sub-agents --------------------------------------

export function toCrew(a: Agent, issues: Map<string, Issue>): CrewAgent {
  const issue = issues.get(a.id);
  const bits = [shortModel(a.model), a.branch, a.prNumber ? `PR #${a.prNumber}` : null, issue?.identifier].filter(Boolean);
  const task = [issue ? `${issue.identifier} · ${issue.title}${issue.state ? ` (${issue.state})` : ""}` : null, plain(a.lastPrompt)]
    .filter(Boolean)
    .join("\n\n");
  return {
    id: a.id,
    name: a.title,
    status: a.status,
    model: bits.join(" · ") || undefined,
    activity: plain(activityText(a)) ?? undefined,
    context: Math.min(1, a.contextTokens / contextLimit(a)),
    contextLimit: contextLimit(a),
    tools: uniqueTools(a, 5).map((n) => ({ name: n, logo: toolLogo(n) })),
    last: a.lastPrompt ? { from: "You", text: plain(a.lastPrompt)!.slice(0, 140) } : undefined,
    task: task || undefined,
    started: a.startedAt || undefined,
    ended: a.status === "done" || a.status === "failed" ? a.updatedAt || undefined : undefined,
    cost: a.costUsd ?? undefined,
    modelLogo: harnessLogo(a.source, 14),
    logo: a.kind === "session" || a.kind === "local model" || a.source === "cursor" ? harnessLogo(a.source, 22) : undefined,
    children: a.children.map((c) => toCrew(c, issues)),
  };
}

export function CrewView({
  agents,
  issues,
  onSelect,
  current,
  onCurrent,
}: ViewProps & { current: string | null; onCurrent: (id: string) => void }) {
  // Sessions with sub-agents first – that is where a crew is
  const sessions = [...agents].sort((x, y) => Number(y.children.length > 0) - Number(x.children.length > 0) || y.updatedAt - x.updatedAt);
  const lead = sessions.find((a) => a.id === current) ?? sessions[0];
  if (!lead) return null;
  const switcher: CrewProject[] = sessions.slice(0, 30).map((a) => {
    const groups = groupByStatus([a]);
    return {
      id: a.id,
      name: short(a.title, 40),
      working: groups.active.length || undefined,
      needsYou: groups.waiting.length || undefined,
    };
  });
  const handoffs: CrewHandoff[] = lead.children.map((c) => ({ id: c.id, from: lead.id, to: c.id, label: c.kind }));
  return (
    <AgentCrew
      root={toCrew(lead, issues)}
      handoffs={handoffs}
      projects={switcher}
      project={lead.id}
      onProjectChange={onCurrent}
      onSelect={(ag) => onSelect(ag.id)}
    />
  );
}

// --- Fleet: every session side by side ----------------------------------------

const FLEET: Record<Agent["status"], FleetAgentStatus> = {
  active: "running",
  waiting: "waiting",
  idle: "queued",
  done: "done",
  failed: "failed",
};

function toFleet(a: Agent): FleetAgent {
  return {
    id: a.id,
    name: short(a.title, 60),
    task: plain(activityText(a)) ?? a.kind,
    model: [shortModel(a.model), a.branch].filter(Boolean).join(" · ") || undefined,
    avatar: harnessLogo(a.source, 18),
    tools: uniqueTools(a, 4).map((n) => toolLogo(n)),
    status: FLEET[a.status],
    error: a.error ?? undefined,
    cost: a.costUsd ?? undefined,
    started: a.startedAt || undefined,
    ended: a.status === "done" || a.status === "failed" ? a.updatedAt : undefined,
    steps: a.events.length
      ? [...a.events].reverse().slice(0, 12).map((e) => ({ title: `${e.name}${e.summary ? ` · ${e.summary}` : ""}`, tool: toolLogo(e.name) }))
      : undefined,
    children: a.children.map(toFleet),
  };
}

export function FleetView({ agents, onSelect }: ViewProps) {
  const fleet = useMemo(() => agents.slice(0, 16).map(toFleet), [agents]);
  const first = fleet.find((f) => f.children?.length)?.id ?? fleet[0]?.id ?? null;
  return <AgentFleet title="Sessions" agents={fleet} defaultOpen={first} onSelect={(a) => onSelect(a.id)} />;
}

// --- Lanes: a live timeline per agent -------------------------------------------

const GAP = 5 * 60_000;

function segments(a: Agent, since: number): LaneTask[] {
  const ev = a.events.filter((e) => e.ts && e.ts >= since).sort((x, y) => x.ts - y.ts);
  const out: LaneTask[] = [];
  let cur: typeof ev = [];
  const flush = (last: boolean) => {
    // The open request has its own row. Keep earlier completed segments visible.
    if (!cur.length || (last && a.status === "waiting")) return;
    const first = cur[0];
    const live = last && a.status === "active";
    out.push({
      id: `${a.id}:${first.ts}`,
      agentId: a.id,
      title: short(first.summary ? `${first.name} · ${first.summary}` : first.name, 70),
      status: live ? "running" : last && a.status === "failed" ? "failed" : "done",
      start: first.ts,
      end: live ? undefined : Math.max(cur[cur.length - 1].ts, first.ts + 20_000),
      summary: cur.slice(-6).map((e) => short(`${e.name}${e.summary ? ` · ${e.summary}` : ""}`, 60)),
      tools: [...new Set(cur.map((e) => e.name))].slice(0, 3).map((n) => toolLogo(n, 12)),
    });
    cur = [];
  };
  ev.forEach((e, i) => {
    if (cur.length && e.ts - cur[cur.length - 1].ts > GAP) flush(false);
    cur.push(e);
    if (i === ev.length - 1) flush(true);
  });
  return out;
}

export function LanesView({ agents, onSelect }: ViewProps) {
  const span = 2 * 60 * 60_000;
  const data = useMemo(() => {
    const since = Date.now() - span;
    const lanes: LaneAgent[] = [];
    const tasks: LaneTask[] = [];
    // Pro lanes always offer Approve/Reject for "waiting", even without handlers.
    // Keep live requests in a read-only list, including those without tool events.
    const groups = groupByStatus(agents);
    const attention = [...groups.waiting, ...groups.failed];
    function addLane(a: Agent, parent?: LaneTask[]) {
      if (lanes.length >= 14) return;
      const own = segments(a, since);
      if (own.length) {
        lanes.push({
          id: a.id,
          name: parent ? `↳ ${short(a.title, 26)}` : short(a.title, 30),
          model: parent ? a.kind : [HARNESS[a.source].name, shortModel(a.model)].filter(Boolean).join(" · "),
          avatar: parent ? toolLogo("agent", 14) : harnessLogo(a.source, 16),
        });
        tasks.push(...own);
        const from = parent?.slice().reverse().find((t) => Number(t.start) <= Number(own[0].start));
        if (from && !from.handoffTo) from.handoffTo = own[0].id;
      }
      for (const child of a.children) addLane(child, own);
    }
    for (const a of agents) addLane(a);
    return { lanes, tasks, attention };
  }, [agents, span]);

  return (
    <>
      {data.attention.length > 0 && (
        <section className="timeline-attention" aria-label="Current requests and failures">
          {data.attention.map((a) => (
            <button key={a.id} type="button" onClick={() => onSelect(a.id)}>
              <strong data-status={a.status}>{a.status === "waiting" ? "Needs you" : "Failed"}</strong>
              <span>{a.title} · {plain(activityText(a))}</span>
              View details
            </button>
          ))}
        </section>
      )}
      {data.lanes.length > 0 ? (
        <AgentLanes title="Last 2 hours" span={span} agents={data.lanes} tasks={data.tasks}
          onOpen={(t) => onSelect(t.agentId)} />
      ) : !data.attention.length && <p className="muted">No tool activity in the last 2 hours.</p>}
    </>
  );
}
