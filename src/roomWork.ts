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

export function workStatus(member: Member, agent?: Agent, now = Date.now()) {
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

function observedAction(name: string) {
  switch (name) {
    case "Edit": case "MultiEdit": case "Write": case "NotebookEdit": case "apply_patch":
      return "Editing files";
    case "Read": case "Grep": case "Glob": case "read_file":
      return "Inspecting files";
    case "Bash": case "exec_command": case "shell_command":
      return "Using the terminal";
    case "mcp__agent_crew__mission":
      return "Checking the room";
  }
}

function assignment(room: Room, member: Member) {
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

// The local timeline is deliberately a small vocabulary of observations.
// Never display command arguments, prompts, tool output, or inferred success.
export function recentSteps(room: Room, agents: Agent[], now = Date.now()) {
  if (room.paused) return [];
  return room.members.flatMap(member => {
    const agent = localChat(member, agents);
    const since = Math.max(assignment(room, member)?.at ?? 0, now - 60 * 60_000);
    const rows: { provider: Seat; label: string; at: number }[] = [];
    for (const event of agent?.events ?? []) {
      const label = observedAction(event.name);
      if (!label || !(event.ts >= since && event.ts <= now)) continue;
      const last = rows.at(-1);
      if (last?.label === label && event.ts - last.at < 60_000) last.at = event.ts;
      else rows.push({ provider: seat(member), label, at: event.ts });
    }
    return rows;
  }).sort((a,b) => b.at - a.at).slice(0, 6);
}

// Prefer a recent work report to an old one. Only a verified peer exchange
// can supply a reply here. Never promote a direct message or a private answer.
export function workReport(room: Room, member: Member): { label: string; entry: Entry } | undefined {
  const assigned = assignment(room, member)?.id ?? (member.since ?? 1) - 1;
  for (let i = room.entries.length - 1; i >= 0; i--) {
    const entry = room.entries[i];
    if (entry.id <= assigned) break;
    if (entry.from !== seat(member)) continue;
    if (entry.kind === "update" && entry.to === "both") return { label: "Last update", entry };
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
    const from = names[pending.from], to = names[pending.to];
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
  const status = workStatus(member, chat, now);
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
    const other = names[request.to];
    return { label:"Waiting for " + other + (request.kind === "review" ? " to review" : " to reply"), tone:"info", time:age(request.at) };
  }
  if (chat?.status === "active") {
    const context = fresh ? report.text : member.task;
    return { ...status, label:status.label + (context ? " · " + context : ""), time:age(fresh ? report.at : chat.updatedAt) };
  }
  if (!chat && report?.kind === "update") return { label:"Last update · " + report.text, tone:"muted", time:age(report.at) };
  return { ...status, time:age(chat?.updatedAt) };
}
