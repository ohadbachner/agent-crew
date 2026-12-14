import type { Agent, Status } from "./types";

export type Filter = "open" | "working" | "needs" | "failed" | "all";

export const FILTER_KEY = "agentCrew.boardFilter";
export const FILTER_NAMES: Record<Filter, string> = {
  open: "Open", working: "Working", needs: "Needs you", failed: "Failed", all: "All",
};

export function selectedFilter(saved = localStorage.getItem(FILTER_KEY)): Filter {
  return saved && Object.hasOwn(FILTER_NAMES, saved) ? saved as Filter : "open";
}

export const HOURS_KEY = "agentCrew.hours";

export function selectedHours() {
  const hours = localStorage.getItem(HOURS_KEY);
  return hours && ["6", "24", "72", "168"].includes(hours) ? hours : "24";
}

// Count each agent once, including a child that outlives its parent.
export function flatten(agents: Agent[]): Agent[] {
  return agents.flatMap((a) => [a, ...flatten(a.children)]);
}

export function groupByStatus(agents: Agent[]) {
  const groups: Record<Status, Agent[]> = { active: [], waiting: [], failed: [], idle: [], done: [] };
  for (const agent of flatten(agents)) groups[agent.status].push(agent);
  for (const list of Object.values(groups)) list.sort((a, b) => b.updatedAt - a.updatedAt);
  return groups;
}

export function trayCounts(groups: ReturnType<typeof groupByStatus>) {
  return { working: groups.active.length, waiting: groups.waiting.length, failed: groups.failed.length };
}

// An open Claude Code session can have a completed turn. Keep it on the
// Board without bringing old file conflicts back into the live alerts.
export function isOpenAgent(a: Agent) {
  return a.status !== "done" || (a.source === "claude" && a.running);
}

export function hasUnfinishedWork(a: Agent) {
  return a.status !== "done" || flatten(a.children).some(isBusy);
}

// Preserve the crew in Open. In a specific filter, promote matching children
// of a filtered-out lead so their requests are still reachable.
export function filterAgents(agents: Agent[], filter: Filter): Agent[] {
  if (filter === "all") return agents;
  if (filter === "open") {
    return agents.filter((a) => isOpenAgent(a) || flatten(a.children).some(isBusy));
  }
  const status = filter === "needs" ? "waiting" : filter === "working" ? "active" : "failed";
  return agents.flatMap((a) => {
    const children = filterAgents(a.children, filter);
    return a.status === status ? [{ ...a, children }] : children;
  });
}

export function isBusy(a: Agent) {
  return a.status === "active" || a.status === "waiting" || a.status === "failed";
}

export function activityText(a: Agent) {
  if (a.status === "waiting") return a.statusReason ?? "Waiting for your answer";
  if (a.status === "failed") return a.error ?? a.statusReason ?? "Agent reported an error";
  return a.lastActivity ?? a.statusReason;
}
