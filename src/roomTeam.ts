import type { Room } from "./Rooms";
import { apps, appIds, type App } from "./appNames";

export type Provider = "claude" | "codex";
export type Seat = Provider | "claude-2" | "claude-3" | "claude-4";
export type Target = Seat | "both";
// Linked apps share public chat. Work requests use a separate connection revision.
export type Recipient = Target | App;
export const isApp = (target: Recipient): target is App => appIds.includes(target as App);
export const recipientName = (target: Recipient) => isApp(target) ? apps[target] : names[target];
export const names = {
  claude: "Claude Code", codex: "Codex", "claude-2": "Claude 2", "claude-3": "Claude 3", "claude-4": "Claude 4",
  both: "Everyone", you: "You", crew: "Agent Crew",
};

// The user turns chat on per app. Until then it isn't a recipient.
export const chatLinks = (room: Room) => (room.links ?? []).filter(l => l.chatSince != null && l.lastSeen > 0);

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
export function memberSessions(room: Room) {
  return room.members.map(m => [seat(m), m.id]);
}

// Also names the linked apps that read chat, so another window's change
// stops a message before it reaches someone the user didn't see.
export function recipientSessions(room: Room) {
  return [...memberSessions(room), ...room.chatAudience ?? []];
}

// Reopen confirmations when the membership changes. Drafts have a separate
// key per recipient, so an unrelated join does not erase someone else's text.
export function audience(room: Room) {
  return [room.id, ...room.members.slice(2).map(m => draftKey(room, seat(m))).sort()].join("|");
}

export function draftKey(room: Room, target: Recipient) {
  if (target === "both") return target;
  if (isApp(target)) return target + "=chat." + (room.links?.find(l => l.app === target)?.chatSince ?? 0);
  const member = room.members.find(m => seat(m) === target);
  return target + "=" + encodeURIComponent(member?.id ?? "") + "." + (member?.since ?? 0);
}

export function draftKeys(room: Room) {
  return new Set(["both", ...room.members.map(m => draftKey(room, seat(m))), ...chatLinks(room).map(l => draftKey(room, l.app))]);
}
