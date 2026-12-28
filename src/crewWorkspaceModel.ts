import type { Room } from "./Rooms";
import type { Subcrew } from "./Subcrews";
import type { Request } from "./Reviews";
import type { Agent } from "./types";
import { activityRows, panelThread, type Row } from "./activityModel";
import { agentName, chatLinks, isApp, seat, type AgentId } from "./roomTeam";
import { assignment } from "./roomWork";
import { lastLinkedTask } from "./linkedWork";

export const layoutKey = "agentCrew.workspace.v2";
export type Layout = {
  parents: Record<string, string>;
  prerequisites: Record<string, string>;
  dates: Record<string, string>;
  positions: Record<string, [number, number]>;
};
export function layoutFrom(raw: string | null): Layout {
  const result: Layout = { parents: {}, prerequisites: {}, dates: {}, positions: {} };
  try {
    const saved = JSON.parse(raw || "{}");
    for (const [k, v] of Object.entries(saved.parents ?? {}))
      if (k.startsWith("r/") && typeof v === "string" && v.startsWith("r/")) result.parents[k] = v;
    for (const [k, v] of Object.entries(saved.prerequisites ?? {}))
      if (k.startsWith("r/") && typeof v === "string" && v.startsWith("r/") && validDependency(result, k, v))
        result.prerequisites[k] = v;
    for (const [k, v] of Object.entries(saved.dates ?? {}))
      if (k.startsWith("r/") && typeof v === "string" && /^\d{4}-\d\d-\d\d$/.test(v)) result.dates[k] = v;
    for (const [k, v] of Object.entries(saved.positions ?? {}))
      if (
        k.startsWith("r/") &&
        Array.isArray(v) &&
        v.length === 2 &&
        v.every((n) => Number.isFinite(n) && Math.abs(n) < 5000)
      )
        result.positions[k] = [v[0], v[1]];
  } catch {
    /* An unreadable local layout must never hide the saved rooms. */
  }
  return result;
}
export type Branch = {
  key: string;
  parent: string;
  room: Room;
  group?: Subcrew;
  name: string;
  people: Row[];
};
export function branchId(room: Room, group?: Subcrew) {
  return "r/" + encodeURIComponent(room.id) + (group ? "/g/" + group.id : "");
}
export function lineage(branches: Branch[], key: string) {
  const path: Branch[] = [];
  let current = branches.find((b) => b.key === key);
  while (current && !path.includes(current)) {
    path.unshift(current);
    current = branches.find((b) => b.key === current!.parent);
  }
  return path;
}
export function subtree(branches: Branch[], key: string) {
  if (!key) return branches;
  const root = branches.find((b) => b.key === key);
  return root ? [root, ...branches.filter((b) => b !== root && lineage(branches, b.key).includes(root))] : [];
}
// Layout edges only change local navigation. Subcrew plans can never be
// reparented into a different room or give access to another chat.
export function canNest(child: Branch, parent: Branch) {
  return child !== parent && (child.group ? child.room.id === parent.room.id : !parent.group);
}
export function tree(rooms: Room[], agents: Agent[], requests: Request[], layout: Layout) {
  const nodes: Branch[] = [];
  for (const room of rooms) {
    const people = activityRows(room, agents, requests);
    const key = branchId(room);
    nodes.push({ key, parent: "", room, name: room.goal, people });
    for (const group of room.subcrews ?? []) {
      const valid = people.filter((p) =>
        group.parts.some(
          (part) =>
            part.name === p.id &&
            part.since ===
              (isApp(p.id)
                ? room.links?.find((l) => l.app === p.id)?.sinceEntry
                : (room.members.find((m) => seat(m) === p.id)?.since ?? 0)),
        ),
      );
      nodes.push({ key: branchId(room, group), parent: key, room, group, name: group.name, people: valid });
    }
  }
  for (const node of nodes) {
    const parent = nodes.find((p) => p.key === layout.parents[node.key]);
    if (parent && canNest(node, parent) && !lineage(nodes, parent.key).includes(node)) node.parent = parent.key;
  }
  return nodes;
}
export type Job = {
  key: string;
  branch: Branch;
  title: string;
  owner?: AgentId;
  state: "Planned" | "Running" | "Waiting" | "Done" | "Paused" | "Failed";
};
export function jobs(nodes: Branch[]) {
  const items: Job[] = [];
  for (const branch of nodes) {
    const { room, group, key } = branch;
    const mission = room.mission;
    if (mission) {
      const paused = room.paused || room.team?.state === "stopped" || room.team?.state === "limit";
      for (const task of mission.tasks) {
        // Render a grouped task once even when both parent and child are visible.
        const childVisible = task.group != null && nodes.some(n => n.room === room && n.group?.id === task.group);
        if (group ? task.group !== group.id : childVisible) continue;
        let state: Job["state"] = "Waiting";
        if (task.state === "accepted") state = "Done";
        else if (mission.state === "cancelled") state = "Failed";
        else if (paused) state = "Paused";
        else if (task.state === "received") state = "Running";
        items.push({ branch, key: key + "/task/" + task.id, owner: task.owner, title: task.goal, state });
      }
    }
    if (group) {
      items.push({
        branch,
        key,
        title: group.goal,
        state: group.done ? "Done" : room.paused ? "Paused" : "Planned",
      });
      continue;
    }
    for (const m of room.members) {
      const owner = seat(m);
      if (mission?.state === "active" && mission.people[owner]) continue;
      const queued = room.pendingStarts?.find((s) => seat(s) === owner);
      const event = queued ? room.entries.find((e) => e.id === queued.entry) : assignment(room, m);
      if (event && event.id === mission?.people[owner]?.start) continue;
      if (!m.task && !queued && !event) continue;
      items.push({
        branch,
        key: key + "/" + owner + "/" + (event?.id ?? m.since ?? 0),
        owner,
        title: queued ? event?.text || room.goal : m.task || event!.text,
        state: room.paused
          ? "Paused"
          : queued
            ? "Waiting"
            : m.done
              ? "Done"
              : branch.people.some((p) => p.id === owner && p.tone === "working")
                ? "Running"
                : "Waiting",
      });
    }
    for (const link of room.links ?? []) {
      const current = link.work?.current;
      const last = lastLinkedTask(room, link);
      if (mission?.tasks.some((t) => t.linked && (t.correction?.delivery ?? t.id) === (current?.id ?? last?.id))) continue;
      const title = current?.text || link.task || last?.text;
      if (!title) continue;
      items.push({
        branch,
        key: key + "/" + link.app + "/" + (current?.id ?? last?.id ?? link.sinceEntry),
        owner: link.app,
        title,
        state: room.paused
          ? "Paused"
          : current?.picked
            ? "Running"
            : current || link.task
              ? "Waiting"
              : last?.delivery === "finished"
                ? "Done"
                : last?.delivery === "failed"
                  ? "Failed"
                  : "Waiting",
      });
    }
  }
  return items;
}
// Count a seat once when it participates in several plans. Never collapse
// distinct provider sessions, even if they share an alias or project folder.
export function scopes(nodes: Branch[]) {
  const unique = new Map<string, Branch>();
  for (const node of nodes) {
    const seen = unique.get(node.room.id);
    if (!seen) unique.set(node.room.id, { ...node });
    else seen.people = [...seen.people, ...node.people.filter((p) => !seen.people.some((r) => p.id === r.id))];
  }
  return [...unique.values()];
}
export function tickets(nodes: Branch[], requests: Request[]) {
  const items: { branch: Branch; title: string; type: string; request?: string }[] = [];
  for (const branch of scopes(nodes)) {
    const { room, people, group } = branch;
    const includes = (id: AgentId) => people.some((p) => p.id === id);
    const add = (type: string, title: string) => items.push({ branch, title, type });
    if (room.mission?.state === "active")
      for (const task of room.mission.tasks)
        if (
          task.state === "owner" &&
          nodes.some((n) => n.room === room && (!n.group || n.group.id === task.group))
        )
          add("Mission question", task.review);
    for (const merge of room.mergeRequests ?? [])
      if (includes(merge.by)) add("Merge", merge.details?.title || agentName(room, merge.by));
    for (const link of room.links ?? [])
      if (link.work?.permission && includes(link.app)) add("Permission", agentName(room, link.app));
    for (const r of requests)
      if (
        room.members.some(
          (m) =>
            m.connected !== false &&
            includes(seat(m)) &&
            m.id === r.session &&
            m.provider === r.provider &&
            m.cwd === r.cwd,
        )
      )
        items.push({ branch, title: r.summary || r.kind || "Command review", type: "Permission", request: r.id });
    if (!group) for (const file of room.conflicts) add("File conflict", file);
  }
  return items;
}
export function sharedFeed(nodes: Branch[]) {
  return scopes(nodes)
    .flatMap((branch) =>
      panelThread(branch.room, "both")
        .filter(
          (e) =>
            !branch.group ||
            branch.people.some(
              (p) =>
                (p.id === (e.app ?? e.from) ||
                  e.to === p.id ||
                  (e.from === "you" && e.to === "both" && e.kind === "message")) &&
                e.id >=
                  (isApp(p.id)
                    ? (branch.room.links?.find((l) => l.app === p.id)?.sinceEntry ?? Infinity)
                    : (branch.room.members.find((m) => seat(m) === p.id)?.since ?? 0)),
            ),
        )
        .map((entry) => ({ branch, entry })),
    )
    .sort((a, b) => a.entry.at - b.entry.at || a.entry.id - b.entry.id);
}
export function recipients(b: Branch) {
  const allowed = [...b.room.members.map(seat), ...chatLinks(b.room).map((l) => l.app)];
  // Linked app chat is visible to the entire parent crew.
  return b.group
    ? allowed.filter((id) => !isApp(id) && b.people.some((p) => p.id === id))
    : ["both" as const, ...allowed];
}

// A dependency is a private planning aid, never an agent start or permission.
export function validDependency(layout: Layout, child: string, prerequisite: string) {
  const seen = new Set([child]);
  for (let next = prerequisite; next; next = layout.prerequisites[next]) {
    if (seen.has(next)) return false;
    seen.add(next);
  }
  return !!child && !!prerequisite;
}
