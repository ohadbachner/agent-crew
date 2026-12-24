import type { Room } from "./Rooms";

export type Provider = "claude" | "codex";
export type Seat = Provider | "claude-2" | "claude-3" | "claude-4";
export type Target = Seat | "both";
export const names = {
  claude: "Claude Code", codex: "Codex", "claude-2": "Claude 2", "claude-3": "Claude 3", "claude-4": "Claude 4",
  both: "Everyone", you: "You", crew: "Agent Crew",
};

// Older saved rooms have one member per provider and no seat name.
export function seat(m: { provider: Provider; name?: Seat }) {
  return m.name ?? m.provider;
}

export function providerOf(name: Seat): Provider {
  return name === "codex" ? "codex" : "claude";
}

export function requestIds(room: Room) {
  return room.requests ?? (room.pending == null ? [] : [room.pending]);
}

export function openRequests(room: Room) {
  const ids = requestIds(room);
  return room.entries.filter(e => ids.includes(e.id));
}

// Sent only across the local window boundary, never to another chat.
export function recipientSessions(room: Room) {
  return room.members.map(m => [seat(m), m.id]);
}

// Reopen confirmations when the membership changes. Drafts have a separate
// key per recipient, so an unrelated join does not erase someone else's text.
export function audience(room: Room) {
  return [room.id, ...room.members.slice(2).map(m => draftKey(room, seat(m))).sort()].join("|");
}

export function draftKey(room: Room, target: Target) {
  if (target === "both") return target;
  const member = room.members.find(m => seat(m) === target);
  return target + "=" + encodeURIComponent(member?.id ?? "") + "." + (member?.since ?? 0);
}

export function draftKeys(room: Room) {
  return new Set(["both", ...room.members.map(m => draftKey(room, seat(m)))]);
}
