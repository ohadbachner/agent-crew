import type { Branch } from "./crewWorkspaceModel";
import type { Row } from "./activityModel";
import type { Room } from "./Rooms";
import { seat } from "./roomTeam";
import { stageName } from "./pipelineView";

export function missionGoal(room: Room, group?: Branch["group"]) {
  if (group) return group.goal;
  if (room.mission?.state === "active") return room.mission.goal;
  const run = room.pipeline;
  if (run?.state === "active" && run.title?.trim()) return run.title.trim();
  return room.plan?.outcome?.trim() || room.goal;
}

// Keep assignments separate from connection status. A finished turn isn't a completed task.
export function responsibility({ room, group }: Branch, row: Row) {
  const mission = room.mission;
  if (mission?.state === "active") {
    if (row.id === mission.manager) return "Coordinate and review";
    const task = mission.tasks.find(
      (t) => t.owner === row.id && (!group || group.id === t.group) && t.state !== "accepted",
    );
    if (task) return task.goal;
    if (!group && row.id in mission.people) return "Waiting for assignment";
  }
  if (group) return group.parts.find((part) => part.name === row.id)?.task || "";
  const run = room.pipeline;
  const member = room.members.find((m) => seat(m) === row.id);
  const link = room.links?.find((l) => l.app === row.id);
  const assigned = room.pendingStarts?.find((s) => seat(s) === row.id);
  if (assigned) return room.entries.find((e) => e.id === assigned.entry)?.text || "Waiting for pickup";
  if (link?.work?.current) return link.work.current.text;
  const participant = run?.state === "active" && run.people?.find((p) => p.name === row.id);
  if (participant) {
    const step = run?.steps.find((s) => s.by === row.id && s.state === "active");
    return step ? stageName[step.step] : participant.note || run?.title || "";
  }
  const team = room.team;
  const current = team?.parts.find((p) => p.name === row.id);
  if (member?.task && !member.done && (!team || (team.state === "active" && current && !current.done)))
    return member.task;
  if (link?.task) return link.task;
  const role = room.plan?.roles?.[row.id]?.role;
  return role || (row.lead ? "Coordinate the crew" : "");
}

export function flowPositions(count: number) {
  if (count === 5)
    return [
      [50, 50],
      [18, 25],
      [82, 25],
      [18, 75],
      [82, 75],
    ];
  if (count < 4) return Array.from({ length: count }, (_, i) => [((i + 0.5) * 100) / count, 50]);
  const middle = count - 2;
  return [[15, 50], [85, 50], ...Array.from({ length: middle }, (_, i) => [50, ((i + 0.5) * 100) / middle])];
}
