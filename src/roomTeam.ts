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

// Binding drafts and confirmation dialogs to the actual audience keeps an
// invitation, removal or replacement from silently redirecting unsent data.
export function audience(room: Room) {
  return [room.id, ...room.members.slice(2).map(m => seat(m) + "=" + encodeURIComponent(m.id)).sort()].join("|");
}
