import type { Room } from "./Rooms";
import { apps, appSeats, type App } from "./appNames";

export type Provider = "claude" | "codex";
export type Seat = Provider | `${Provider}-${2|3|4}`;
export type Target = Seat | "both";
// Linked apps share public chat. Work requests use a separate connection revision.
export type Recipient = Target | App;
export const isApp = (target: Recipient): target is App => appSeats.includes(target as App);
export const recipientName = (target: Recipient) => isApp(target) ? apps[target] : names[target];
export const names = {
  claude: "Claude Code", codex: "Codex", "claude-2": "Claude 2", "claude-3": "Claude 3", "claude-4": "Claude 4",
  "codex-2":"Codex 2", "codex-3":"Codex 3", "codex-4":"Codex 4",
  both: "Everyone", you: "You", crew: "Agent Crew",
};

export type AgentId = Seat | App;
export type Aliases = Partial<Record<AgentId,string>>;
export type Lead = AgentId | "none" | "auto";
const defaults = {...names,...apps};
export function agentName(room: {aliases?:Aliases} | undefined, key:keyof typeof defaults) {
  const alias = room?.aliases?.[key as AgentId];
  return alias ? alias + " · " + defaults[key] : defaults[key];
}
export function entryName(room:Room, key:keyof typeof defaults, id:number) {
  const member = room.members.find(m=>seat(m)===key);
  const since = member ? (member.since ?? 0) : room.links?.find(l=>l.app===key)?.sinceEntry;
  return since != null && id >= since ? agentName(room,key) : defaults[key];
}
export function managerChoice(room:Room):Lead {
  return room.lead ?? (room.chat_only || room.manager==="you" ? "none" : room.manager);
}
export function coordinator(room:Room) {
  if (room.coordinator!==undefined) return room.coordinator;
  const key=managerChoice(room);
  return key==="none" || key==="auto" ? null : key;
}

// The user turns chat on per app. Until then it isn't a recipient.
export const chatLinks = (room: Room) => (room.links ?? []).filter(l => l.chatSince != null && l.lastSeen > 0);

// Older saved rooms have one member per provider and no seat name.
export function seat(m: { provider: Provider; name?: Seat }) {
  return m.name ?? m.provider;
}

export function providerOf(name: Seat): Provider {
  return name.startsWith("codex") ? "codex" : "claude";
}

export function reviewStatus(room: Room, entry: Room["entries"][number]) {
  if (entry.kind !== "review" || entry.to === "both" || entry.to === "you") return null;
  if (room.entries.some(e => e.kind === "reply" && e.reply_to === entry.id && e.from === entry.to)) return "Answered";
  if (!requestIds(room).includes(entry.id)) return "Closed";
  if (entry.fetched_by?.includes(entry.to)) return "Picked up";
  const state = entry.delivery?.split(" · ").pop();
  if (state === "queued" || state === "inbox") return "Queued";
  return state === "sending" ? "Sending…" : "Delivery unconfirmed";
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
  return JSON.stringify([room.id, [...draftKeys(room)].sort(), room.aliases]);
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
