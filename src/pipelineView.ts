import { names, seat, type Seat } from "./roomTeam";
import type { Room } from "./Rooms";

export const stages = ["plan", "build", "test", "review", "preview", "merge", "install"] as const;
type Stage = typeof stages[number];
type State = "waiting" | "active" | "passed" | "failed" | "stale";
export type Step = {
  step: Stage; state: State; by: Seat | null; version: string | null; note: string; at: number | null;
};
export type Pipeline = { task: number; version: string | null; steps: Step[] };
export const stageName = { plan:"Plan", build:"Build", test:"Test", review:"Review", preview:"Preview", merge:"Merge", install:"Install" };
export const stateName = { waiting:"No report", active:"In progress", passed:"Passed", failed:"Failed", stale:"Out of date" };

// Reports describe one task and one revision. A missing report, an active
// session or a permission decision can never stand in for a successful step.
export function pipelineView(room: Room) {
  const report = room.pipeline;
  const steps = stages.map((step): Step => {
    const data = report?.steps.find(s => s.step === step);
    return data ?? { step, state:"waiting", by:null, version:null, note:"", at:null };
  });
  const current = steps.find(s => s.state === "failed")
    ?? steps.find(s => s.state === "active")
    ?? steps.find(s => s.state === "stale");
  const latest = steps.filter(s => s.state === "passed").sort((a,b) => (b.at ?? 0) - (a.at ?? 0))[0];
  const focus = current ?? latest ?? steps[0];
  const label = stageName[focus.step];
  let summary = report ? "Waiting for the first report" : "No task reports yet";
  let reconnect = "";
  if (report && !room.paused && room.team?.state === "active") {
    const participants = room.team.parts.filter(p=>p.entry===report.task && !p.done);
    const outdated = room.members.filter(m=>m.outdated && m.connected !== false &&
      participants.some(p=>p.name === seat(m)));
    if (outdated.length) {
      const who = new Intl.ListFormat("en").format(outdated.map(m=>names[seat(m)]));
      reconnect = who + (outdated.length === 1 ? " needs" : " need") + " to reconnect to report steps";
    }
  }
  if (report && focus.state === "waiting") {
    const picked = room.team?.parts?.filter(p=>p.entry===report.task) ?? [];
    if (reconnect) summary = reconnect;
    else if (picked.length) {
      const who = picked.map(p=>names[p.name]).join(" and ");
      summary = (picked.every(p=>p.done) ? "Work reported done" : who + " picked up the task") + " · No stage reports";
    }
  }
  if (focus.state === "failed") summary = label + " failed";
  if (focus.state === "stale") summary = label + " needs a new report";
  if (focus.state === "active") summary = label + " in progress";
  if (focus.state === "passed") summary = label + " reported complete";
  if (focus.by) summary += " · " + names[focus.by];
  if (steps.every(s => s.state === "passed")) summary = "All steps reported complete";
  if (room.pendingStarts?.some(p => !report || p.entry > report.task)) summary = "Waiting for pickup";
  if (room.team?.state === "limit") summary = "Team message limit reached";
  if (room.team?.state === "stopped") summary = "Work stopped";
  if (room.paused) summary = "Sharing paused";
  return { steps, summary, focus, reconnect: summary === reconnect ? "" : reconnect };
}
