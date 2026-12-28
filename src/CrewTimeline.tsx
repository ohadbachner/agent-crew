import { useState } from "react";
import { activityRows } from "./activityModel";
import { Face } from "./WorkspaceDock";
import { localChat, observedAction } from "./roomWork";
import { isApp, seat, type AgentId } from "./roomTeam";
import { apps } from "./appNames";
import type { Branch } from "./crewWorkspaceModel";
import type { Agent } from "./types";
import type { Room } from "./Rooms";
import "./crew-timeline.css";

type Point = { at: number; label: string; mark: string };
const minute = 60000;
const marks: Record<string, string> = {
  "Inspecting files": "≡",
  "Editing files": "✎",
  "Using the terminal": "›_",
  "Checking a source": "◎",
  "Checking the crew": "↔",
  "Inspecting an image": "▧",
};

// Sparse observations, never inferred run durations or private message content.
export function laneEvents(room: Room, agents: Agent[], id: AgentId, from: number, now: number) {
  const events: Point[] = [];
  if (room.paused) return events;
  const add = (at: number, label: string, mark: string) => {
    if (at >= from && at <= now) events.push({ at, label, mark });
  };
  if (isApp(id)) {
    const link = room.links?.find((l) => l.app === id);
    if (!link?.lastSeen || link.status === "invited") return events;
    for (const e of room.entries) {
      if (e.id < link.sinceEntry || e.to !== "both") continue;
      if (
        e.kind === "linked_update" &&
        e.from === "crew" &&
        (e.app ? e.app === id : e.text.startsWith(apps[id] + " · "))
      )
        add(e.at, "Progress report", "↗");
      if (e.kind === "linked_reply" && e.app === id) add(e.at, "Crew reply", "↩");
    }
  } else {
    const member = room.members.find((m) => seat(m) === id);
    if (!member || member.connected === false) return events;
    const since = member.since ?? 0;
    const joined = since ? room.entries.find((e) => e.id >= since)?.at : 0;
    if (joined != null)
      for (const action of localChat(member, agents)?.events ?? []) {
        const label = observedAction(action.name);
        if (label && action.ts >= joined) add(action.ts, label, marks[label] ?? "•");
      }
    for (const e of room.entries) {
      if (e.id < since || e.to !== "both" || e.from !== id) continue;
      if (e.kind === "update") add(e.at, "Progress report", "↗");
      if (e.kind === "review") add(e.at, "Review", "◇");
      if (e.kind === "reply") add(e.at, "Crew reply", "↩");
    }
  }
  return events.sort((a, b) => a.at - b.at);
}

const offset = (mins: number) => (mins === 90 ? "1h 30m" : mins === 60 ? "1h" : mins + "m");
const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
export function CrewTimeline({ room, agents, scope }: { room: Room; agents: Agent[]; scope?: Branch }) {
  const [range, change] = useState(120);
  const [active, show] = useState("");
  const now = Date.now(),
    span = range * minute,
    start = now - span;
  const rows = scope?.people ?? activityRows(room, agents, []);
  const busy = rows.filter((r) => r.tone === "working").length;
  if (!rows.length || room.paused) return scope
    ? <div className="empty">{room.paused ? "Timeline paused" : "No agents in this view"}</div>
    : null;
  return (
    <section className="crew-time" aria-label="Activity timeline">
      <header>
        <strong>{scope?.name ?? "Timeline"}</strong>
        {busy > 0 && <small>{busy} running</small>}
        <select
          aria-label="Timeline range"
          value={range}
          onChange={(e) => {
            change(Number(e.target.value));
            show("");
          }}
        >
          {[30, 60, 120].map((m) => (
            <option key={m} value={m}>
              Last {m === 30 ? "30m" : m / 60 + "h"}
            </option>
          ))}
        </select>
      </header>
      <div className="ct-scale" aria-hidden="true">
        <span />
        <div>
          {[3, 2, 1].map((n) => (
            <span key={n}>−{offset((range * n) / 4)}</span>
          ))}
          <span>Now</span>
        </div>
      </div>
      {rows.map((row) => {
        const points = laneEvents(room, agents, row.id, start, now);
        const groups = new Map<number, Point[]>();
        for (const point of points) {
          const i = Math.min(19, Math.floor(((point.at - start) / span) * 20));
          const slot = groups.get(i) ?? [];
          slot.push(point);
          groups.set(i, slot);
        }
        const key = room.id + "/" + row.id;
        const open = active === key;
        return (
          <div key={key}>
            <button className="ct-row" type="button" aria-expanded={open} onClick={() => show(open ? "" : key)}>
              <span className="ct-name">
                <Face id={row.id} size={18} />
                <span>
                  <b title={row.name}>{row.name}</b>
                  <small data-tone={row.tone} title={row.label}>
                    {row.label}
                  </small>
                </span>
              </span>
              <span className="ct-track">
                {Array.from(groups, ([i, slot]) => {
                  const p = slot[slot.length - 1];
                  return (
                    <span
                      className="ct-mark"
                      key={i}
                      title={
                        time(p.at) + " · " + p.label + (slot.length > 1 ? " · " + slot.length + " events" : "")
                      }
                      style={{ left: (i + 0.5) * 5 + "%" }}
                    >
                      {p.mark}
                    </span>
                  );
                })}
              </span>
            </button>
            {open && (
              <div className="ct-log">
                {!points.length
                  ? "No recorded activity"
                  : points
                      .slice()
                      .reverse()
                      .map((p, i) => (
                        <div key={i}>
                          <time>{time(p.at)}</time>
                          {p.label}
                        </div>
                      ))}
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}
