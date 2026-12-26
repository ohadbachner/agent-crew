import { useState } from "react";
import type { Job, Layout } from "./crewWorkspaceModel";

function day(d: Date) {
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join(
    "-",
  );
}
function monday(week: number) {
  const date = new Date();
  date.setHours(12, 0, 0, 0);
  date.setDate(date.getDate() - ((date.getDay() + 6) % 7) + week * 7);
  return date;
}

export function WorkspaceDates({
  items,
  layout,
  save,
  visit,
}: {
  items: Job[];
  layout: Layout;
  save: (next: Layout) => void;
  visit: (job: Job) => void;
}) {
  const [offset, move] = useState(0);
  const weeks = Array.from({ length: 6 }, (_, i) => monday(offset + i));
  const label = (d: Date) => d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const schedule = (key: string, date: string) => save({ ...layout, dates: { ...layout.dates, [key]: date } });
  return (
    <>
      <div className="spread">
        <h3>Six-week plan</h3>
        <div className="seg">
          <button aria-label="Previous six weeks" onClick={() => move(offset - 6)}>
            ←
          </button>
          <button onClick={() => move(0)}>Today</button>
          <button aria-label="Next six weeks" onClick={() => move(offset + 6)}>
            →
          </button>
        </div>
      </div>
      <small>
        Pick a week to set a Monday target, or choose an exact date. Dates and dependencies stay on this Mac.
      </small>
      <div className="date-scroll">
        <div className="date-grid">
          <strong>Mission</strong>
          {weeks.map((w) => (
            <small key={day(w)}>{label(w)}</small>
          ))}
          <small>Target</small>
        </div>
        {[...items]
          .sort((a, b) => (layout.dates[a.key] || "z").localeCompare(layout.dates[b.key] || "z"))
          .map((j) => {
            const date = layout.dates[j.key] ?? "";
            const prior = layout.prerequisites[j.key];
            const prev = items.find((it) => it.key === prior);
            const conflict = prior && date && layout.dates[prior] > date && prev?.state !== "Done";
            return (
              <div key={j.key} className="date-grid">
                <button className="date-title" onClick={() => visit(j)}>
                  {j.title}
                  <small>
                    {j.branch.group && j.branch.room.goal + " › "}
                    {j.branch.name} · {j.state}
                  </small>
                  {prior && <small>After {prev?.title ?? "a mission outside this view"}</small>}
                  {conflict && <small className="warning">Prerequisite scheduled later</small>}
                </button>
                {weeks.map((w, i) => (
                  <button
                    key={day(w)}
                    aria-label={j.title + " · week of " + label(w)}
                    className="week-cell"
                    aria-pressed={date >= day(w) && date < day(monday(offset + i + 1))}
                    onClick={() => schedule(j.key, day(w))}
                  >
                    <span
                      style={{
                        background:
                          j.state === "Done" ? "var(--green)" : conflict ? "var(--amber)" : "var(--blue)",
                      }}
                    />
                  </button>
                ))}
                <input
                  type="date"
                  aria-label={"Target date for " + j.title}
                  value={date}
                  onChange={(e) => schedule(j.key, e.target.value)}
                />
              </div>
            );
          })}
      </div>
    </>
  );
}
