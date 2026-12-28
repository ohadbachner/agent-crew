import { lastLinkedTask, linkedStatus, workLabel } from "./linkedWork";
import { chatState, linkState } from "./RoomLinks";
import { agentName, audience, coordinator, draftKey, isApp, recipientSessions, seat, type AgentId, type Recipient } from "./roomTeam";
import { localChat, nowLine } from "./roomWork";
import type { Room } from "./Rooms";
import type { Request } from "./Reviews";
import type { Agent } from "./types";

export function panelLayout(width: number, height: number) {
  const top = width > 400 && height <= 160;
  return { top, folded: top ? height < 80 : width < 150 };
}

type Tone = "working" | "review" | "done" | "quiet" | "warn";
export type Row = { id: AgentId; name: string; label: string; tone: Tone; lead: boolean };
const short: Record<string, string> = {
  "Finished": "Done", "Turn finished": "Done",
  "Inspecting files": "Reading", "Editing files": "Editing", "Using the terminal": "In terminal",
  "Running a step": "Working", "Inspecting an image": "Viewing image", "Checking a source": "Researching",
  "Checking the crew": "Checking in", "Activity unavailable": "No activity data", "Waiting to reconnect": "Reconnect",
};

export function activityRows(room: Room, agents: Agent[], requests: Request[]): Row[] {
  const lead = coordinator(room);
  const rows: Row[] = [];
  function add(id: AgentId, label: string, tone: Tone) {
    const mission = room.mission;
    if (mission?.state === "active" && tone !== "review" && tone !== "warn") {
      const task = mission.tasks.find((t) => t.owner === id && t.state !== "accepted");
      const participant = isApp(id) ? undefined : mission.people[id];
      if (room.team?.state === "stopped" || room.team?.state === "limit") {
        if (participant || task) {
          label = "Paused";
          tone = "quiet";
        }
      } else if (task) {
        label = {
          owner: "Needs you",
          pending: "Pending",
          received: "Received",
          review: "In review",
          blocked: "Blocked",
          accepted: "Accepted",
        }[task.state];
        tone =
          task.state === "blocked" || task.state === "owner"
            ? "warn"
            : task.state === "review"
              ? "review"
              : "quiet";
      } else if (participant && tone !== "working") {
        label = !participant.received
          ? "Awaiting start"
          : !participant.checkpoint
            ? "Reconciling"
            : id === mission.manager
              ? "Coordinating"
              : "Ready";
        tone = "quiet";
      }
    }
    rows.push({id, name: room.aliases?.[id] || agentName(room,id), lead: id === lead,
      label: room.paused ? "Paused" : short[label] ?? label, tone: room.paused ? "quiet" : tone});
  }
  for (const member of room.members) {
    const id = seat(member);
    const current = nowLine(room,member,agents);
    const review = member.connected !== false && room.members.length >= 2 && requests.some(r =>
      r.provider === member.provider && r.session === member.id && r.cwd === member.cwd);
    const label = current.label.split(" · ")[0];
    const active = current.tone === "ok" && localChat(member,agents)?.status === "active";
    add(id, review ? "Review" : label, review ? "review" : active ? "working" :
      current.tone === "warn" ? "warn" : label === "Turn finished" ? "done" : "quiet");
  }
  for (const link of room.links ?? []) {
    const status = linkState(link);
    if (status !== "Linked") { add(link.app, status, status === "Offline" ? "warn" : "quiet"); continue; }
    const work = linkedStatus(link);
    const last = lastLinkedTask(room,link);
    const review = !!(link.automatic && link.work?.current?.picked && link.work.permission);
    const label = work || (last && workLabel(last.delivery)) || (link.chatSince != null ? chatState(link) : status);
    add(link.app, review ? "Review" : label, review ? "review" : work === "Working" ? "working" :
      label === "Finished" ? "done" : label === "Failed" || label === "Chat offline" ? "warn" : "quiet");
  }
  return rows.sort((a,b) => Number(b.lead) - Number(a.lead));
}

// Even public drafts belong to the audience the user saw when typing.
export function panelAudience(room: Room) {
  return JSON.stringify([room.id,audience(room),recipientSessions(room)]);
}
export function chatLabel(room: Room, target: Recipient) {
  if (target === "both") return "Everyone";
  return (isApp(target) ? "Shared · " : "Private · ") + agentName(room,target);
}
// Match the room's visibility rules. Agent-to-agent exchanges are public
// even when addressed to a single peer. User DMs and their answers are not.
export function panelThread(room: Room, target: Recipient) {
  const member = room.members.find(m=>seat(m)===target);
  const since = target === "both" ? 0 : isApp(target)
    ? room.links?.find(l=>l.app===target)?.chatSince : member && (member.since ?? 0);
  if (since == null) return [];
  return room.entries.filter(e => {
    if (e.id < since) return false;
    if (target === "both") {
      if (e.to === "you" || (e.from === "you" && e.to !== "both" && !["task","work"].includes(e.kind))) return false;
      return ["message","say","ask","review","assign","reply","linked_reply","update","linked_update","task","work","linked_work","handoff"].includes(e.kind);
    }
    if (isApp(target)) return e.to === "both" && e.app === target && ["message","linked_reply"].includes(e.kind);
    return (e.from === "you" && e.to === target && e.kind === "message") ||
      (e.from === target && e.to === "you" && e.kind === "reply");
  });
}
export const chatKey = (room:Room,target:Recipient) => target === "both" ? panelAudience(room) : draftKey(room,target);
