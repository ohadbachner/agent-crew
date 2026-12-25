import {agentName} from "./roomTeam";
import type { Room } from "./Rooms";
import type { Agent } from "./types";
import { lastLinkedTask, linkedStatus } from "./linkedWork";
import { apps } from "./appNames";
import { names, seat } from "./roomTeam";
import { activityByChat, assignment, localChat, nowLine, workStatus } from "./roomWork";
import { pipelineView, stageName, stateName } from "./pipelineView";
import { flatten, isOpenAgent, type Filter } from "./status";
import { redact } from "./privacy";

export const viewLabels = {
  board: "Tasks", crew: "Agents", fleet: "Projects", lanes: "Timeline", overlaps: "Conflicts",
};
export type View = keyof typeof viewLabels;
export function savedView(value: string | null): View {
  return value && Object.hasOwn(viewLabels, value) ? value as View : "board";
}

export type State = "waiting" | "failed" | "active" | "idle" | "done";
export const states: State[] = ["waiting", "failed", "active", "idle", "done"];
export const labels = { waiting:"Needs you", failed:"Failed", active:"In progress", idle:"Waiting", done:"Finished" };
export type SessionRef = Pick<Agent, "id" | "source" | "cwd">;
export function findSession(agents: Agent[], selected: string | SessionRef) {
  const matches = flatten(agents).filter(a=>typeof selected === "string" ? a.id===selected :
    a.id===selected.id && a.source===selected.source && a.cwd===selected.cwd);
  return matches.length===1 ? matches[0] : undefined;
}
function identity({id,source,cwd}: Agent): SessionRef { return {id,source,cwd}; }

export type Work = {
  key: string; taskKey: string; project: string; folder: string;
  title: string; context: string; state: State; status: string; at: number;
  room?: string; agent?: SessionRef; source?: Agent["source"]; name?: string;
  step?: string; stepState?: string; progress?: string; next?: string;
};

function projectName(folder: string) {
  return folder.split("/").filter(Boolean).at(-1) || folder || "No project folder";
}

function matches(state: State, filter: Filter, open: boolean) {
  return filter === "all" || (filter === "open" ? open :
    state === (filter === "working" ? "active" : filter === "needs" ? "waiting" : "failed"));
}

type Member = Room["members"][number];
function roomState(r: Room, m: Member, agent: Agent | undefined, now: number): [State, string] {
  if (m.done && (m.connected === false || r.paused) && !r.pendingStarts?.some(p=>seat(p)===seat(m))) {
    return ["done", "Reported done"];
  }
  if (m.connected === false) return ["waiting", "Reconnect"];
  if (r.paused) return ["idle", "Sharing paused"];
  if (r.chat_only) return ["idle","Chat only"];
  if (r.members.length < 2) return ["waiting", "Invite a chat"];
  if (r.conflicts.length) return ["waiting", "File conflict"];
  if (agent?.status === "waiting") return ["waiting", workStatus(m,agent,now).label];
  if (r.pendingStarts?.some(p => seat(p) === seat(m))) return ["idle", "Awaiting pickup"];
  if (r.team?.state === "stopped") return ["idle","Work stopped"];
  if (agent?.status === "failed") return ["failed", "Turn failed"];
  if (m.done) return ["done", "Reported done"];
  if (agent?.status === "active") return ["active",nowLine(r,m,[agent],now).label.split(" · ",1)[0]];
  if (!m.task) return ["idle","Available"];
  return ["idle",agent?.status === "done" ? "Turn finished" : "Assigned"];
}

// Keep only the fields that belong in the local dashboard. Room traffic,
// including private replies, tool inputs and invitation codes, stays in Rooms.
export function workRows(rooms: Room[], agents: Agent[], filter: Filter, now = Date.now()) {
  const all = flatten(agents);
  const paired = new Set<Agent>();
  const result: Work[] = [];
  for (const room of rooms) {
    const base = { room:room.id, context:room.goal };
    const project = room.members[0]?.cwd ?? "";
    if (!room.members.length && !room.links?.length && matches("waiting",filter,true)) {
      result.push({...base,key:room.id,taskKey:room.id,folder:room.id,project:"No project folder",
        title:room.goal,state:"waiting",status:room.chat_only ? room.setup ? "Invite " + agentName(room,room.manager) : "Connect chat" : "Invite both chats",at:0});
    }
    for (const link of room.links ?? []) {
      const current=link.work?.current;
      const last=lastLinkedTask(room,link);
      const done=last?.delivery==="finished" && !link.task && !current;
      const failed=last?.delivery==="failed" && !link.task && !current;
      const title=current?.text || link.task || ((done || failed) && last.text) || room.goal;
      const folder=link.automatic || project;
      const state = room.paused ? "idle" : link.status!=="linked" || link.work?.permission ? "waiting" : failed ? "failed" :
        current?.picked ? "active" : done ? "done" : "idle";
      if (!matches(state,filter,true)) continue;
      const status = room.paused ? "Sharing paused" : link.status==="invited" ? "Invitation ready" :
        link.status==="offline" ? "Reconnect" : failed ? "Failed" : done ? "Finished" :
          linkedStatus(link) || (link.chatSince ? "Chat on" : link.work?.revision ? "Ready for tasks" : "Mission updates only");
      result.push({...base,key:JSON.stringify([room.id,link.app]),taskKey:JSON.stringify([room.id,title]),
        folder:folder || room.id,project:folder ? projectName(folder) : "No project folder",name:agentName(room,link.app),
        title,state,status,at:link.lastSeen});
    }
    const activity = activityByChat(room,all,now);
    const { focus, report } = pipelineView(room);
    for (const [i,m] of room.members.entries()) {
      const member = seat(m);
      // Suppress duplicates even if a paired chat is disconnected or its
      // session is outside the selected log window.
      for (const a of all) if (a.id===m.id && a.source===m.provider && a.cwd===m.cwd) paired.add(a);
      const agent = localChat(m,all);
      const person=report?.source==="named" && report.people?.find(p=>p.name===member);
      const live=person ? {...m,task:report?.title||room.goal,done:person.done} : m;
      const [state,status] = roomState(room,live,agent,now);
      if (!matches(state,filter,true)) continue;
      const active = !room.paused && m.connected !== false;
      const pending = room.pendingStarts?.find(p=>seat(p)===member);
      const assigned = assignment(room,m);
      const entry = pending?.entry ?? (person ? report?.task : assigned?.id) ?? room.team?.parts.find(p=>p.name===member)?.entry;
      const task = pending && room.entries.find(e=>e.id===pending.entry && e.kind==="work" && e.from==="you");
      const title = task?.text || live.task || room.goal;
      const tracked = active && entry != null && report?.task === entry && focus.state!=="waiting";
      const row = activity[i];
      result.push({...base, key:JSON.stringify([room.id,member]),
        taskKey:JSON.stringify([room.id,entry,title]), project:projectName(project),folder:project || room.id,
        source:m.provider, name:agentName(room,member), agent:agent && identity(agent), title,state,status,
        step:tracked ? stageName[focus.step] + " · " + stateName[focus.state] : undefined,
        stepState:tracked ? focus.state : undefined,
        progress:active && !pending ? row.report?.text : undefined,
        next:active && !pending && !live.done ? m.next : undefined,
        at:Math.max((pending ? task : assigned)?.at ?? 0, row.at ?? 0, tracked ? focus.at ?? 0 : 0),
      });
    }
  }
  for (const a of all) {
    if (paired.has(a) || !matches(a.status,filter,isOpenAgent(a))) continue;
    const key = JSON.stringify([a.source,a.id,a.cwd]);
    const project = a.repoName || a.project || projectName(a.cwd ?? "");
    const folder = a.cwd || a.repo || project;
    result.push({key, taskKey:key, agent:identity(a), source:a.source, title:redact(a.title) || a.kind,
      project,folder,context:a.branch || (a.prNumber ? "PR #" + a.prNumber : "Local session"),
      state:a.status, status:workStatus({connected:true},a,now).label, at:a.updatedAt,
      progress:a.files.length ? "Latest file · " + redact(a.files.at(-1)!.split("/").at(-1)!) :
        a.prNumber ? "Pull request #" + a.prNumber : undefined});
  }
  return result.sort((a,b)=>states.indexOf(a.state)-states.indexOf(b.state) || b.at-a.at);
}

export function groupWork(rows: Work[], by: "folder" | "taskKey") {
  const groups = new Map<string,Work[]>();
  for (const row of rows) {
    const list = groups.get(row[by]);
    if (list) list.push(row);
    else groups.set(row[by],[row]);
  }
  return Array.from(groups.values());
}
