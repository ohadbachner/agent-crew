import {agentName} from "./roomTeam";
import { names, seat, type Seat, type AgentId } from "./roomTeam";
import type { Room } from "./Rooms";
import { redact } from "./privacy";

export const stages = ["plan", "build", "test", "review", "preview", "merge", "install"] as const;
export type Stage = typeof stages[number];
type State = "waiting" | "active" | "passed" | "failed" | "stale";
export type Step = {
  step: Stage; state: State; by: Seat | null; version: string | null; note: string; at: number | null; verified?: boolean;
};
export type Plan = {roles?:Partial<Record<AgentId,{role:string;skills:string}>>;revision:number; outcome:string; stages:{step:Stage; lead:AgentId|"team"}[]};
export type Pipeline = {
  task: number; version: string | null; steps: Step[]; title?:string|null; state?:"active"|"finished"|"unfinished";
  startedAt?:number|null; endedAt?:number|null; source?:"started"|"named"; by?:Seat|null;
  people?: {name:Seat;done:boolean;note:string;at:number|null}[];
  checks?: {repo:string;number:number;sha:string;passed:number;failed:number;running:number;skipped:number;at:number;stale:boolean}|null;
  previous?:Pipeline|null;
};
export const stageName = { plan:"Plan", build:"Build", test:"Test", review:"Review", preview:"Preview", merge:"Merge", install:"Install" };
export const stateName = { waiting:"No report", active:"In progress", passed:"Passed", failed:"Failed", stale:"Out of date" };
export const defaultPlan:Plan={revision:0,outcome:"",stages:stages.map(step=>({step,lead:"team"}))};

export function planError(plan:Plan) {
  for(const part of Object.values(plan.roles??{})) {
    if(part && [part.role,part.skills].some((text,i)=>new TextEncoder().encode(text).length>(i?240:96) || redact(text)!==text))
      return "Use short roles and skills without credentials.";
  }
  const value=plan.outcome.trim();
  if (new TextEncoder().encode(value).length>240 || redact(value)!==value || /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(value))
    return "Use a short outcome without credentials.";
  if (!plan.stages.length) return "Choose at least one stage.";
  const build=plan.stages.find(x=>x.step==="build");
  if (!build && plan.stages.some(x=>x.step!=="plan")) return "Include Build to track the exact commit.";
  if (build && build.lead!=="team" && plan.stages.some(x=>x.step==="review" && x.lead===build.lead))
    return "Choose a different reviewer from the builder.";
  return "";
}

// Keep a closed item in history, even if the last report was still active.
export function currentPipeline(room:Room) {
  const p=room.pipeline;
  if(!p || p.state==="finished" || p.state==="unfinished") return;
  return p;
}

export function pipelineView(room: Room) {
  const report=currentPipeline(room);
  const plan=room.plan??defaultPlan;
  const steps=plan.stages.map(({step}):Step=>report?.steps.find(s=>s.step===step)
    ?? {step,state:"waiting",by:null,version:null,note:"",at:null});
  const current = steps.find(s => s.state === "failed")
    ?? steps.find(s => s.state === "active")
    ?? steps.find(s => s.state === "stale");
  const latest = steps.filter(s => s.state === "passed").sort((a,b) => (b.at ?? 0) - (a.at ?? 0))[0];
  const focus = current ?? latest ?? steps[0];
  const label = stageName[focus.step];
  let summary = report ? "Waiting for the first report" : "No task reports yet";
  let reconnect = "";
  // Old snapshots without per-chat tracking needed a reconnect. Newer hosts
  // accept stage reports even from helpers with a cached tool definition.
  if (report && !report.people && !room.paused && room.team?.state === "active") {
    const participants = room.team.parts.filter(p=>p.entry===report.task && !p.done);
    const outdated = room.members.filter(m=>m.outdated && m.connected !== false &&
      participants.some(p=>p.name === seat(m)));
    if (outdated.length) {
      const who = new Intl.ListFormat("en").format(outdated.map(m=>agentName(room,seat(m))));
      reconnect = who + (outdated.length === 1 ? " needs" : " need") + " to reconnect to report steps";
    }
  }
  if (report && focus.state === "waiting") {
    const picked = report.people ?? room.team?.parts?.filter(p=>p.entry===report.task) ?? [];
    if (reconnect) summary = reconnect;
    else if (picked.length) {
      const who = new Intl.ListFormat("en").format(picked.map(p=>agentName(room,p.name)));
      summary = (picked.every(p=>p.done) ? "Work reported done" : who + (report.source==="named"?" tracking work":" picked up the task")) + " · No stage reports";
    }
  }
  if (focus.state === "failed") summary = label + " failed";
  if (focus.state === "stale") summary = label + " needs a new report";
  if (focus.state === "active") summary = label + " in progress";
  if (focus.state === "passed") summary = focus.verified ? "Merge confirmed by Agent Crew" : label + " reported complete";
  if (focus.by) summary += " · " + agentName(room,focus.by);
  if (steps.every(s => s.state === "passed") && !focus.verified) summary = "All steps reported complete";
  const other = report?.steps.filter(s=>s.state!=="waiting" && !steps.some(t=>t.step===s.step))??[];
  if(other.some(s=>s.state==="failed")) summary="Failed report outside this plan";
  if(report?.checks && !report.checks.stale && report.checks.failed) summary="GitHub checks failed";
  if (!report && room.pipeline?.state) summary="Ready for the next task";
  const pending=room.pendingStarts?.find(p=>!room.pipeline || p.entry>room.pipeline.task);
  // The last team can remain in the room while a different task is tracked.
  const sameTeam=report?.source!=="named" && (!room.team?.parts || room.team.parts.some(p=>p.entry===report?.task));
  if (sameTeam && room.team?.state === "limit") summary = "Team message limit reached";
  if (sameTeam && room.team?.state === "stopped") summary = "Work stopped";
  if (pending) summary = "Waiting for pickup";
  if (room.paused) summary = "Sharing paused";
  const previous=report?.previous ?? (!report?room.pipeline:null);
  return { steps, summary, focus, report, previous, other, pending, plan, reconnect: summary === reconnect ? "" : reconnect };
}
