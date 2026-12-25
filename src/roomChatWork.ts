import { redact } from "./privacy";
import { apps } from "./appNames";
import { linkedTargets, linkedProblem, type LinkedTarget } from "./linkedWork";
import { isApp, memberSessions, seat, type Recipient, type Target } from "./roomTeam";
import type { Room } from "./Rooms";

export function invalidTask(text: string) {
  return new TextEncoder().encode(text).length > 1000 || redact(text) !== text
    || /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(text);
}

// Only the local, shared composer can prepare a start. Keep the preview with
// this draft, so a refresh, a second window or a new seat can't retarget it.
type StartDraft = {
  roster: string;
  target: Target | "";
  linked?: LinkedTarget[];
  text: string;
  source?: { id: number; text: string };
  problem?: string;
};
export type ChatIntent = StartDraft | "chat";

const start = /^(?:so[, ]+)?(?:please +)?start +(?:to +work|work(?:ing)?)(?: +now)?(?:[.!]*|(?: +on(?: +|$)| *: *)(.*))$/i;
const question = /[?？؟]/u;
const roster = (room: Room) => JSON.stringify([memberSessions(room),room.aliases]);

// Reuse only the user's own shared request. Never turn an agent's proposal,
// a private conversation or a screenshot into task instructions.
function lastRequest(room: Room) {
  for (let i = room.entries.length - 1; i >= 0; i--) {
    const e = room.entries[i];
    if (e.from !== "you") continue;
    if (e.kind !== "message" || e.to !== "both" || e.image || e.app) return;
    const earlier = start.exec(e.text.trim());
    if (earlier && earlier[1] === undefined) continue;
    if (room.members.some(m => (m.since ?? 0) > e.id)) return;
    return e;
  }
}

export function chatIntent(room: Room, recipient: Recipient | undefined, draft: string): StartDraft | undefined {
  if (!recipient || (recipient !== "both" && !isApp(recipient))) return;
  const available=linkedTargets(room);
  const direct=available.find(([app])=>app===recipient);
  if ((isApp(recipient) && !direct) || (room.chat_only && !available.length)) return;
  const line = draft.trim();
  const slash = /^\/work(?: +(.+))?$/i.exec(line);
  // "With Claude" is unambiguous only in a paired room. Never include
  // additional helpers in a request that explicitly named one partner.
  const sentence = !direct && room.members.length === 2
    ? line.replace(/^(start work) with (?:claude(?: code)?|codex) on /i, "$1 on ") : line;
  const withApps = available.length && !question.test(line)
    ? /^(?:please +)?start +work(?:ing)? +with +(.+?) +on +(.+)$/i.exec(line) : null;
  if (withApps && sentence===line) {
    const linked:LinkedTarget[]=[];
    for(const name of withApps[1].toLowerCase().split(/ *, *| +and +/)) {
      const item=available.find(([id])=>id===name || apps[id].toLowerCase()===name || room.aliases?.[id]?.toLowerCase()===name);
      if(!item || (direct && item!==direct) || linked.includes(item)) return;
      linked.push(item);
    }
    return {roster:roster(room),target:"",linked,text:withApps[2]};
  }
  const spoken = !question.test(line) && start.exec(sentence);
  if (!slash && !spoken) return;

  const plan: StartDraft = { roster: roster(room), target: "both", text: "" };
  if (direct || room.chat_only) {
    plan.target="";
    plan.linked=direct ? [direct] : available;
  }
  if (slash) {
    const task = slash[1] ?? "";
    const tag = /^@(?:"([^"]+)"|(\S*))(?: +(.+))?$/.exec(task);
    if (tag) {
      const name=(tag[1]??tag[2]).toLowerCase();
      const linked=available.find(([app])=>app===name || room.aliases?.[app]?.toLowerCase()===name);
      const member=!room.chat_only && room.members.map(seat).find(m => m===name || room.aliases?.[m]?.toLowerCase()===name);
      if(direct && linked!==direct) return {...plan,problem:"Choose Everyone before changing the task recipient."};
      if(linked) {
        plan.target="";
        plan.linked=[linked];
      } else if(member) plan.target=member;
      else return { ...plan, problem: "That chat isn’t in this crew. Check the @name and connection." };
      plan.text = tag[3] ?? "";
    } else plan.text = task;
  } else if (spoken) {
    const subject = spoken[1];
    if (subject !== undefined && !/^(?:this|it|that)[.!]*$/i.test(subject)) {
      if (subject.trim()) plan.text = line;
    } else {
      const request = !plan.linked && lastRequest(room);
      if (request) {
        plan.source = { id: request.id, text: request.text };
        plan.text = "Start work on my request #" + request.id + " using our discussion for context. My message was “" + request.text + "”";
      }
    }
  }
  if (!plan.text) plan.problem = "Add the task, e.g. “Start work on the dashboard”.";
  return plan;
}

export function startProblem(room: Room, plan: StartDraft, attached: boolean) {
  if (plan.problem) return plan.problem;
  if (room.paused || (plan.target && (room.members.length < 2 || room.members.some(m => m.connected === false))))
    return "Reconnect all chats and resume sharing first.";
  if (plan.linked) {
    const problem=linkedProblem(room,plan.linked);
    if(problem) return problem;
  }
  if (plan.roster !== roster(room)) return "The team changed. Edit the task to review who will start.";
  if (plan.source) {
    const request = lastRequest(room);
    if (request?.id !== plan.source.id || request.text !== plan.source.text)
      return "The discussion changed. Type the task after “start work on”.";
  }
  if (attached) return "Send the screenshot as chat first, or remove it to start work.";
  if (invalidTask(plan.text)) return "Use one line of up to 1,000 bytes without credentials.";
  if (room.pendingStarts?.some(s => plan.target === "both" || seat(s) === plan.target))
    return "Waiting for pickup. Cancel the pending start or wait for the team.";
}
