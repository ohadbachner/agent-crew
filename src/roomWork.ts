import {agentName} from "./roomTeam";
import type { Room } from "./Rooms";
import { names, openRequests, seat, type Seat } from "./roomTeam";
import type { Agent } from "./types";

type Member = Room["members"][number];
type Entry = Room["entries"][number];

// Activity stays in this window. A session title, prompt, tool argument or
// error can contain private chat text, even after credential masking.
export function localChat(member: Member, agents: Agent[]) {
  if (member.connected === false) return;
  const matches = agents.filter(a => a.source === member.provider && a.id === member.id && a.cwd === member.cwd);
  return matches.length === 1 && matches[0].statusReason !== "Outside the selected window" ? matches[0] : undefined;
}

export function workStatus(member: Pick<Member, "connected">, agent?: Agent, now = Date.now()) {
  if (member.connected === false) return { label: "Waiting to reconnect", tone: "warn" };
  switch (agent?.status) {
    case "waiting": return { label: agent.statusReason === "Waiting for permission" ? "Needs permission" : "Needs your answer", tone: "warn" };
    case "failed": return { label: "Turn failed", tone: "warn" };
    case "done": return { label: agent.statusReason === "Turn cancelled" ? "Turn cancelled" : "Turn finished", tone: "muted" };
    case "idle": return { label: "Idle", tone: "muted" };
    case "active": {
      const last = agent.events?.at(-1);
      // Describe a recent observed action, never infer the outcome of a command.
      if (last && last.ts >= (agent.lastInputAt ?? 0) && last.ts <= now && now - last.ts < 30_000) {
        const action = observedAction(last.name);
        if (action) return { label: action, tone: "ok" };
      }
      return { label: "Working", tone: "ok" };
    }
    default: return { label: "Activity unavailable", tone: "muted" };
  }
}

export function observedAction(name: string) {
  switch (name) {
    case "Edit": case "MultiEdit": case "Write": case "NotebookEdit": case "apply_patch":
      return "Editing files";
    case "Read": case "Grep": case "Glob": case "read_file":
      return "Inspecting files";
    case "Bash": case "exec_command": case "shell_command": case "write_stdin":
      return "Using the terminal";
    case "exec": case "functions.exec": case "js":
      return "Running a step";
    case "view_image":
      return "Inspecting an image";
    case "web__run": case "WebSearch": case "WebFetch":
      return "Checking a source";
    case "mcp__agent_crew__mission":
      return "Checking the crew";
  }
}

export function assignment(room: Room, member: Member) {
  for (let i = room.entries.length - 1; i >= 0; i--) {
    const e = room.entries[i];
    if (e.id < (member.since ?? 0)) break;
    if (e.to === seat(member) && (e.kind === "task" || e.kind === "assign")) return e;
    if (e.kind === "work" && e.fetched_by?.includes(seat(member))) return e;
  }
}

// A shared start is still the team's goal after a helper joins or the
// manager splits the work. Only count actual pickups by current sessions.
export function sharedAssignment(room: Room) {
  for (let i = room.entries.length - 1; i >= 0; i--) {
    const task = room.entries[i];
    if (task.kind !== "work" || task.from !== "you" || task.to !== "both") continue;
    const participants = room.members.filter(m => (m.since ?? 0) <= task.id &&
      task.fetched_by?.includes(seat(m)) && (room.team
        ? room.team.parts.some(p => p.name === seat(m) && p.entry === task.id)
        : assignment(room, m) === task && m.task === task.text));
    if (participants.length >= 2) return task;
  }
}

function activityWindow(room: Room, member: Member, now: number) {
  const task = assignment(room, member);
  const joinId = member.since;
  const joined = joinId ? room.entries.find(e => e.id >= joinId)?.at : undefined;
  return {
    since: Math.max(task?.at ?? 0, joined ?? 0, now - 60 * 60_000),
    after: task?.id ?? (joinId ?? 1) - 1,
  };
}

// The local timeline is deliberately a small vocabulary of observations.
// Never display command arguments, prompts, tool output, or inferred success.
export function recentSteps(room: Room, agents: Agent[], now = Date.now()) {
  if (room.paused) return [];
  return room.members.flatMap(member => {
    if (member.connected === false) return [];
    const agent = localChat(member, agents);
    const { since, after } = activityWindow(room, member, now);
    const provider = seat(member);
    const observations: { provider: Seat; label: string; at: number }[] = [];
    for (const event of agent?.events ?? []) {
      const label = observedAction(event.name);
      if (label && event.ts >= since && event.ts <= now) observations.push({ provider, label, at:event.ts });
    }
    // Use shared events even when a tool isn't recognized or this Mac
    // has no local logs for that chat. Never surface direct messages.
    for (const entry of room.entries) {
      if (entry.from !== provider || entry.to !== "both" || entry.kind !== "update" ||
          entry.id <= after || !(entry.at >= since && entry.at <= now)) continue;
      observations.push({ provider, at:entry.at, label:"Reported progress" });
    }
    const rows: typeof observations = [];
    for (const row of observations.sort((a,b) => a.at - b.at)) {
      if (rows.at(-1)?.label === row.label) rows.pop();
      rows.push(row);
    }
    // Limit each chat independently. A busy teammate cannot push out
    // someone else's most recent step.
    return rows.slice(-6);
  }).sort((a,b) => b.at - a.at);
}

// A progress note is a deliberate, shared report. Keep its time distinct
// from the latest local action, which may be several minutes newer.
export function recentReport(room: Room, member: Member, now: number) {
  if (room.paused || member.connected === false) return;
  const report = workReport(room, member, "updates")?.entry;
  if (report?.kind === "update" && report.at <= now && report.at >= now - 60 * 60_000) return report;
}

export function activityByChat(room: Room, agents: Agent[], now = Date.now()) {
  const steps = recentSteps(room, agents, now);
  return room.members.map(member => {
    const provider = seat(member);
    const history = steps.filter(s => s.provider === provider);
    const current = nowLine(room, member, agents, now);
    const fallback = member.connected === false ? "Disconnected" : current.label.split(" · ", 1)[0];
    const latest = member.connected === false || room.paused ? undefined : history[0];
    return {
      provider, at: latest?.at, report: recentReport(room, member, now),
      label: latest?.label ?? (fallback === "Activity unavailable" || fallback === "Last update" ? "No recent steps recorded" : fallback),
      earlier: latest ? history.slice(1) : [],
    };
  });
}

// Prefer a recent work report to an old one. Only a verified peer exchange
// can supply a reply here. Never promote a direct message or a private answer.
export function workReport(room: Room, member: Member, scope: "all" | "updates" = "all"): { label: string; entry: Entry } | undefined {
  const assigned = assignment(room, member)?.id ?? (member.since ?? 1) - 1;
  for (let i = room.entries.length - 1; i >= 0; i--) {
    const entry = room.entries[i];
    if (entry.id <= assigned) break;
    if (entry.from !== seat(member)) continue;
    if (entry.kind === "update" && entry.to === "both") return { label: "Last update", entry };
    if (scope === "updates") continue;
    if (entry.kind !== "reply" || !room.members.some(m => seat(m) === entry.to && seat(m) !== seat(member))) continue;
    const request = room.entries.find(e => e.id === entry.reply_to && e.id >= assigned && e.from === entry.to && e.to === seat(member));
    if (request?.kind === "review") return { label: "Last review reply", entry };
    if (request?.kind === "assign") return { label: "Last task reply", entry };
  }
}

export function connectionLabel(room: Room) {
  if (room.members.some(m => m.connected === false)) return "Reconnect required";
  if (room.paused) return "Sharing paused";
  if (room.conflicts.length) return "Choose who edits the shared files";
  const pending = openRequests(room)[0];
  if (pending) {
    const from = agentName(room,pending.from), to = agentName(room,pending.to);
    if (pending.kind === "review") return from + " requested a review from " + to;
    if (pending.kind === "assign") return from + " is waiting for a task reply from " + to;
    return from + " asked " + to + " a question";
  }
  return room.members.length > 2 ? room.members.length + " chats connected" : "Chats paired";
}

// Local activity stays on this Mac. The only prose used for Now comes from
// an assignment or a shared progress report, never from a prompt or chat.
export function nowLine(room: Room, member: Member, agents: Agent[], now = Date.now()) {
  const chat = localChat(member, agents);
  // A new task or a replacement chat must not inherit an active tool
  // label from a previous session step, even during its 30-second window.
  const since = activityWindow(room, member, now).since;
  const status = workStatus(member, chat?.status === "active"
    ? { ...chat, lastInputAt: Math.max(chat.lastInputAt ?? 0, since) } : chat, now);
  const waiting = room.pendingStarts?.find(s => seat(s) === seat(member));
  const request = openRequests(room).find(e => e.from === seat(member));
  const report = workReport(room, member)?.entry;
  const fresh = report?.kind === "update" && report.at <= now && now - report.at < 10 * 60_000;
  const age = (stamp?: number) => {
    if (!stamp || stamp > now) return "";
    const minutes = Math.floor((now - stamp) / 60_000);
    if (!minutes) return "just now";
    if (minutes < 60) return minutes + "m ago";
    if (minutes < 1440) return Math.floor(minutes / 60) + "h ago";
    return Math.floor(minutes / 1440) + "d ago";
  };
  if (member.connected === false) return { ...status, time: "" };
  if (room.paused) return { label:"Sharing paused", tone:"muted", time:"" };
  if (waiting) return { label:"Awaiting pickup", tone:"info", time:age(room.entries.find(e => e.id === waiting.entry)?.at) };
  if (chat?.status === "waiting" || chat?.status === "failed") return { ...status, time:age(chat.updatedAt) };
  if (request?.from === seat(member)) {
    const other = agentName(room,request.to);
    return { label:"Waiting for " + other + (request.kind === "review" ? " to review" : " to reply"), tone:"info", time:age(request.at) };
  }
  if (chat?.status === "active") {
    const context = fresh ? report.text : member.task;
    return { ...status, label:status.label + (context ? " · " + context : ""), time:age(fresh ? report.at : chat.updatedAt) };
  }
  if (!chat && report?.kind === "update") return { label:"Last update · " + report.text, tone:"muted", time:age(report.at) };
  return { ...status, time:age(chat?.updatedAt) };
}
