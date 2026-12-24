import type { Room } from "./Rooms";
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
        switch (last.name) {
          case "Edit": case "MultiEdit": case "Write": case "NotebookEdit": case "apply_patch":
            return { label: "Editing files", tone: "ok" };
          case "Read": case "Grep": case "Glob": case "read_file":
            return { label: "Inspecting files", tone: "ok" };
          case "Bash": case "exec_command": case "shell_command":
            return { label: "Using the terminal", tone: "ok" };
          case "mcp__agent_crew__mission":
            return { label: "Checking the room", tone: "ok" };
        }
      }
      return { label: "Working", tone: "ok" };
    }
    default: return { label: "Activity unavailable", tone: "muted" };
  }
}

// Prefer a recent work report to an old one. Only a verified peer exchange
// can supply a reply here. Never promote a direct message or a private answer.
export function workReport(room: Room, member: Member): { label: string; entry: Entry } | undefined {
  const peer = room.members.find(m => m.provider !== member.provider)?.provider;
  let assigned = 0;
  for (const e of room.entries) {
    if (e.to === member.provider && (e.kind === "task" || e.kind === "assign")) assigned = e.id;
    if (e.kind === "work" && e.fetched_by?.includes(member.provider)) assigned = e.id;
  }
  for (let i = room.entries.length - 1; i >= 0; i--) {
    const entry = room.entries[i];
    if (entry.id <= assigned) break;
    if (entry.from !== member.provider) continue;
    if (entry.kind === "update" && entry.to === "both") return { label: "Last update", entry };
    if (entry.kind !== "reply" || entry.to !== peer) continue;
    const request = room.entries.find(e => e.id === entry.reply_to && e.id >= assigned && e.from === peer && e.to === member.provider);
    if (request?.kind === "review") return { label: "Last review reply", entry };
    if (request?.kind === "assign") return { label: "Last task reply", entry };
  }
}

export function connectionLabel(room: Room) {
  if (room.members.some(m => m.connected === false)) return "Reconnect required";
  if (room.paused) return "Sharing paused";
  if (room.conflicts.length) return "Choose who edits the shared files";
  const pending = room.entries.find(e => e.id === room.pending);
  const name = (provider: Entry["to"] | Entry["from"]) => provider === "claude" ? "Claude Code" : "Codex";
  if (pending) {
    const from = name(pending.from), to = name(pending.to);
    if (pending.kind === "review") return from + " requested a review from " + to;
    if (pending.kind === "assign") return from + " is waiting for a task reply from " + to;
    return from + " asked " + to + " a question";
  }
  return "Chats paired";
}

// Local activity stays on this Mac. The only prose used for Now comes from
// an assignment or a shared progress report, never from a prompt or chat.
export function nowLine(room: Room, member: Member, agents: Agent[], now = Date.now()) {
  const chat = localChat(member, agents);
  const status = workStatus(member, chat, now);
  const waiting = room.pendingStarts?.find(s => s.provider === member.provider);
  const request = room.entries.find(e => e.id === room.pending);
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
  if (request?.from === member.provider) {
    const other = request.to === "claude" ? "Claude Code" : "Codex";
    return { label:"Waiting for " + other + (request.kind === "review" ? " to review" : " to reply"), tone:"info", time:age(request.at) };
  }
  if (chat?.status === "active") {
    const context = fresh ? report.text : member.task;
    return { ...status, label:status.label + (context ? " · " + context : ""), time:age(fresh ? report.at : chat.updatedAt) };
  }
  if (!chat && report?.kind === "update") return { label:"Last update · " + report.text, tone:"muted", time:age(report.at) };
  return { ...status, time:age(chat?.updatedAt) };
}
