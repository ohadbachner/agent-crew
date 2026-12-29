import { useState } from "react";
import type { Agent } from "./types";
import type { Branch, tickets } from "./crewWorkspaceModel";
import type { Row } from "./activityModel";
import { SegmentedControl } from "./affect/segmented-control";
import { Face, color } from "./WorkspaceDock";
import { CrewTimeline } from "./CrewTimeline";
import { CrewIcon as Icon } from "./CrewIcon";
import { flowPositions, missionGoal, responsibility } from "./missionSummary";

type Props = {
  branch: Branch;
  agents: Agent[];
  decision?: ReturnType<typeof tickets>[number];
  canvas: () => void;
  review: () => void;
  add: () => void;
  edit: () => void;
  assign: (row: Row) => void;
  manage: () => void;
  toggle: () => void;
  busy: boolean;
};

function Flow({ branch, assign }: Pick<Props, "branch" | "assign">) {
  const people = branch.people;
  const points = flowPositions(people.length);
  const lead = people.findIndex((p) => p.lead);
  const many = people.length > 5;
  // Draw coordinator relationships only. No inferred sequence, dependencies or live messages.
  return (
    <div
      className="mc-map"
      data-many={many}
      style={{ height: many ? undefined : people.length === 5 ? 248 : people.length === 4 ? 244 : 188 }}
    >
      {!many && lead >= 0 && (
        <svg viewBox="0 0 500 250" preserveAspectRatio="none" aria-hidden="true">
          {points.map(([x, y], i) => {
            if (i === lead) return null;
            const [a, b] = points[lead],
              mid = (x + a) * 2.5;
            const bend = people.length === 3 && i === 2 ? 0 : people.length === 4 && i === 1 ? 125 : b * 2.5;
            const d =
              "M" +
              a * 5 +
              " " +
              b * 2.5 +
              " C" +
              mid +
              " " +
              bend +
              " " +
              mid +
              " " +
              (bend === b * 2.5 ? y * 2.5 : bend) +
              " " +
              x * 5 +
              " " +
              y * 2.5;
            const person = people[i];
            return (
              <g key={person.id} stroke={"var(--" + (person.tone === "quiet" ? "blue" : color(person)) + ")"}>
                <path
                  d={d}
                  strokeOpacity=".46"
                  fill="none"
                  vectorEffect="non-scaling-stroke"
                  strokeWidth="1.5"
                  strokeDasharray={person.tone === "warn" ? "4 4" : undefined}
                />
                {person.tone === "working" && (
                  <circle r="3" fill="var(--paper)" strokeWidth="2">
                    <animateMotion dur="3s" repeatCount="indefinite" path={d} />
                  </circle>
                )}
              </g>
            );
          })}
        </svg>
      )}
      {people.map((p, i) => (
        <button
          key={p.id}
          className="mc-node"
          onClick={() => assign(p)}
          title={[p.name, responsibility(branch, p), p.label].filter(Boolean).join(" · ")}
          style={{ left: points[i][0] + "%", top: points[i][1] + "%", color: "var(--" + color(p) + ")" }}
        >
          <span className="mc-face">
            <Face id={p.id} size={30} />
            <b>
              {p.tone === "done" ? (
                <Icon name="ok" size={11} />
              ) : p.tone === "working" ? (
                <Icon name="Runs" size={11} />
              ) : (
                <span>{p.tone === "quiet" ? "·" : "!"}</span>
              )}
            </b>
          </span>
          <strong className="cut">{p.name}</strong>
          <small className="cut">
            {branch.room.plan?.roles?.[p.id]?.role || (p.lead ? "Manager" : p.label)}
          </small>
        </button>
      ))}
    </div>
  );
}

export function MissionHome({
  branch,
  agents,
  decision,
  canvas,
  review,
  add,
  edit,
  assign,
  manage,
  toggle,
  busy,
}: Props) {
  const [view, switchTo] = useState<"Flow" | "Timeline">("Flow");
  const { room, group, people } = branch;
  const waiting = !!(room.invitation || room.setup);
  const reconnect = room.members.some((m) => m.connected === false);
  const running = room.pipeline?.state === "active";
  const label = waiting
    ? "Connecting"
    : room.paused
      ? "Paused"
      : group
        ? group.done
          ? "Completed plan"
          : "Sub-crew"
        : running
          ? "Active mission"
          : "Crew goal";
  return (
    <>
      <div className="mc-goal">
        <div className="orbrow">
          <span
            className="signal"
            style={{ color: room.paused || waiting ? "var(--amber)" : "var(--green)" }}
          />
          <strong>{label}</strong>
          {!group && running && <span>#{room.pipeline?.task}</span>}
          <button className="textlink ml" onClick={manage}>
            Manage
          </button>
          {!waiting && !group && (
            <button
              className="ico"
              disabled={busy}
              onClick={toggle}
              aria-label={reconnect ? "Reconnect original chats" : room.paused ? "Resume crew" : "Pause crew"}
            >
              <Icon name={room.paused ? "play" : "pause"} />
            </button>
          )}
          {!waiting && (
            <button className="ico" disabled={busy || room.paused} aria-label="Edit plan" onClick={edit}>
              <Icon name="edit" />
            </button>
          )}
        </div>
        <h1>{missionGoal(room, group)}</h1>
      </div>
      {(waiting || reconnect) && (
        <button className="act" disabled={busy} onClick={waiting ? manage : toggle}>
          {waiting ? "Finish connecting" : "Reconnect agents"} <Icon name="next" />
        </button>
      )}
      {people.length > 0 && (
        <div className="mc-flow paper">
          <div className="spread">
            <div className="native">
              <SegmentedControl<"Flow" | "Timeline">
                size="sm"
                aria-label="Mission view"
                options={[{ value: "Flow" }, { value: "Timeline" }]}
                value={view}
                onChange={switchTo}
              />
            </div>
            <button className="textlink" onClick={canvas}>
              <Icon name="Canvas" size={14} /> Canvas
            </button>
          </div>
          {view === "Flow" ? (
            <Flow branch={branch} assign={assign} />
          ) : (
            <div className="native">
              <CrewTimeline room={room} agents={agents} scope={branch} />
            </div>
          )}
        </div>
      )}
      {decision && (
        <div className="mc-review orbrow">
          <Icon name="Decisions" />
          <strong className="grow">
            {decision.type} · {decision.title}
          </strong>
          <button className="act" onClick={review}>
            Review
          </button>
        </div>
      )}
      <section className="mc-team">
        <div className="spread">
          <h3>Who’s doing what</h3>
          <button className="textlink" disabled={busy || waiting || room.paused} onClick={add}>
            <Icon name="plus" size={14} /> Add agent
          </button>
        </div>
        {people.map((p) => {
          const task = responsibility(branch, p);
          return (
            <button
              className="mc-person"
              key={p.id}
              onClick={() => assign(p)}
              title={[p.name, task, p.label].filter(Boolean).join(" · ")}
            >
              <Face id={p.id} size={18} />
              <strong className="cut">{p.name}</strong>
              <span className="cut">{task || "No assignment"}</span>
              <b style={{ color: "var(--" + color(p) + ")" }}>{p.label}</b>
              <Icon name="next" size={13} />
            </button>
          );
        })}
        {!people.length && <small>No agents yet.</small>}
      </section>
    </>
  );
}
