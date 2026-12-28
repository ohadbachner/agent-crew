import {agentName} from "./roomTeam";
import type { Room } from "./Rooms";
import type { AppLink } from "./RoomLinks";
import { apps, type App } from "./appNames";
import type { Subcrew } from "./Subcrews";
import { seat, type Seat, type Target } from "./roomTeam";

// The revision identifies the connection the owner saw, never its secret.
export type LinkedTarget = [App, string];
export type StartAction = { text:string; subcrew?:Subcrew } & (
  | { action:"start_work"; target:Target }
  | { action:"start_work"; target:""; chat_targets:Seat[] }
  | { action:"start_link_work"; target:Target | ""; chat_targets?:Seat[]; linked_targets:LinkedTarget[] }
);

// Keep the original single and whole-crew receipts. A subset must never
// expand to every chat, even if the roster changes during review.
export function selectedStart(room:Room, chats:Seat[], links:LinkedTarget[], text:string, group?:Subcrew): StartAction {
  const all = chats.length > 1 && chats.length === room.members.length && room.members.every(m=>chats.includes(seat(m)));
  const request: StartAction = chats.length < 2 || all
    ? startAction(all ? "both" : chats[0] ?? "", links, text)
    : links.length
      ? {action:"start_link_work", target:"", chat_targets:chats, linked_targets:links, text}
      : {action:"start_work", target:"", chat_targets:chats, text};
  return group ? {...request, subcrew:group} : request;
}

export const linkedTargets = (room:Room):LinkedTarget[] =>
  (room.links ?? []).flatMap(l => l.work?.revision && l.status==="linked"
    ? [[l.app, l.work.revision] as LinkedTarget] : []);

export const linkedNames = (targets:LinkedTarget[], room?:Room) => targets.map(([app])=>agentName(room,app)).join(", ");

export function linkedProblem(room:Room, targets:LinkedTarget[]) {
  for(const [app, revision] of targets) {
    const link=room.links?.find(l=>l.app===app);
    if(!link || link.status!=="linked" || link.work?.revision!==revision)
      return agentName(room,app)+" changed or disconnected. Review your selection.";
    if(link.work?.current) return agentName(room,app)+" already has a task. Finish or close it first.";
  }
}

export function startAction(target:Target | "", linked_targets:LinkedTarget[], text:string): StartAction {
  if(linked_targets.length) return {action:"start_link_work",target,linked_targets,text};
  if(!target) throw new Error("Choose an agent first.");
  return {action:"start_work",target,text};
}

export const workLabel = (status:string) => ({
  pending:"Awaiting pickup", picked:"Picked up", closed:"Closed", expired:"Expired",
  finished:"Finished", failed:"Failed", interrupted:"Interrupted",
}[status] ?? "Check task");

export function deliveryTiming(entry?: Room["entries"][number]) {
  if (entry?.kind !== "linked_work" || entry.pickup_ms == null) return "";
  const duration = (ms: number) => ms < 1000 ? "<1s" : Math.round(ms / 1000) + "s";
  return "Pickup " + duration(entry.pickup_ms) +
    (entry.work_ms == null ? "" : " · Work " + duration(entry.work_ms));
}

export function linkedStatus(link?:AppLink) {
  const task=link?.work?.current;
  if(task && link?.work?.permission) return "Approval needed";
  if(task && link?.app==="grokbot" && !task.picked && task.wake===false) return "Check delivery";
  if(task && link?.botAutomatic) return task.picked ? "Working" : task.wake ? "Awaiting pickup" : "Contacting Grok Bot";
  if(task && link?.automatic) return task.picked ? "Working" : "Starting";
  if(task) return task.picked ? "Picked up" : "Awaiting pickup";
  return !link?.automatic && link?.work?.listening ? "Listening" : "";
}

export function lastLinkedTask(room:Room, link:AppLink) {
  return [...room.entries].reverse().find(e=>e.id>=link.sinceEntry && e.kind==="linked_work" && e.app===link.app);
}
