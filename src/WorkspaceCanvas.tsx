import { useEffect, useRef, useState } from "react";
import { call } from "./api";
import { useLocal, writeLocal } from "./personal";
import { validDependency, type Branch, type Job, type Layout } from "./crewWorkspaceModel";
import { CrewIcon as Icon } from "./CrewIcon";
import { Face } from "./WorkspaceDock";
import { agentName, isApp, providerOf } from "./roomTeam";
import { apps } from "./appNames";

export function PanelControls() {
  const follow = useLocal("agentCrew.followChat") === "true";
  const [state, set] = useState<[string, boolean]>();
  const [error, fail] = useState("");
  useEffect(() => {
    let live = true;
    const poll = async () => {
      try {
        const next = await call<[string, boolean]>("panel_state");
        if (live) set(next);
      } catch {
        if (live) set(undefined);
      }
    };
    void poll();
    const id = setInterval(poll, 1200);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, []);
  async function move(edge?: string) {
    fail("");
    try {
      if (edge) {
        await call("set_panel_edge", { edge });
        if (!writeLocal("agentCrew.panelEdge", edge)) fail("Position changed for this session only.");
      } else await call("toggle_mini");
      set(await call("panel_state"));
    } catch {
      fail("Couldn’t change the Mac panel.");
    }
  }
  return (
    <div className="blk">
      <div className="spread">
        <h2>Codex & Claude</h2>
        <button className="act" disabled={!state} onClick={() => void move()}>
          {!state ? "Mac panel unavailable" : state[1] ? "Hide panel" : "Show panel"}
        </button>
      </div>
      <p>Attach Activity and Chat to the active window.</p>
      <div className="seg">
        {["right", "top"].map((edge) => (
          <button key={edge} disabled={!state} aria-pressed={state?.[0] === edge} onClick={() => void move(edge)}>
            <Icon name="Panel" />
            {edge === "right" ? "Right side" : "Top"}
          </button>
        ))}
      </div>
      <label className="orbrow">
        <input
          type="checkbox"
          disabled={!state}
          checked={follow}
          onChange={(e) => {
            if (!writeLocal("agentCrew.followChat", e.target.checked)) fail("Couldn’t save this choice.");
          }}
        />
        Follow active chat
      </label>
      <small>
        Uses macOS Accessibility to match a Codex or Claude conversation to its crew. An unknown chat has no
        selected crew.
      </small>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

const modes = ["Organization", "Workflow", "Live", "Tools"] as const;
type Node = {
  id: string;
  name: string;
  detail: string;
  parent: string;
  branch: Branch;
  face?: Branch["people"][number]["id"];
};
export function WorkspaceCanvas({
  nodes,
  jobs,
  visit,
  layout,
  save,
}: {
  nodes: Branch[];
  jobs: Job[];
  visit: (b: Branch) => void;
  layout: Layout;
  save: (next: Layout) => void;
}) {
  const [mode, change] = useState<(typeof modes)[number]>("Organization");
  const [before, choose] = useState("");
  const [drag, setDrag] = useState<{ key: string; x: number; y: number; dx: number; dy: number }>();
  const origin = useRef(false);
  const graph: Node[] = [];
  for (const b of nodes) {
    if (mode !== "Workflow")
      graph.push({
        branch: b,
        id: b.key,
        name: b.name,
        parent: b.parent,
        detail:
          b.people.length + (b.people.length === 1 ? " agent" : " agents") + (b.group ? " · Plan" : " · Crew"),
      });
    if (mode === "Workflow")
      for (const j of jobs.filter((j) => j.branch === b))
        graph.push({
          branch: b,
          id: j.key + "/job",
          name: j.title,
          detail: b.name + " · " + j.state,
          parent: (layout.prerequisites[j.key] ?? "") + "/job",
          face: j.owner,
        });
    if (mode === "Live" || mode === "Tools" || (mode === "Organization" && !nodes.some((n) => n.parent === b.key)))
      for (const p of b.people)
        graph.push({
          branch: b,
          id: b.key + "/seat/" + p.id,
          name: p.name,
          face: p.id,
          parent: b.key,
          detail:
            mode === "Tools"
              ? (isApp(p.id) ? apps[p.id] : providerOf(p.id)) +
                " · " +
                (b.room.members.find((m) => (m.name ?? m.provider) === p.id)?.files.length ?? 0) +
                " files"
              : p.label,
        });
  }
  const layers: Node[][] = [];
  let rest = graph;
  while (rest.length) {
    const next = rest.filter((n) => !rest.some((r) => r.id === n.parent));
    if (!next.length) break;
    layers.push(next);
    rest = rest.filter((n) => !next.includes(n));
  }
  const width = Math.max(420, ...layers.map((l) => l.length * 194 + 20));
  const height = layers.length * 147 + 40;
  const points = new Map<string, { x: number; y: number; key: string }>();
  layers.forEach((layer, i) =>
    layer.forEach((n, j) => {
      const key = n.id + "/" + mode;
      const [dx, dy] = layout.positions[key] ?? [0, 0];
      const x = Math.min(
        width - 102,
        Math.max(102, ((j + 0.5) * width) / layer.length + dx + (drag?.key === key ? drag.dx : 0)),
      );
      const y = Math.min(height - 54, Math.max(54, 68 + 147 * i + dy + (drag?.key === key ? drag.dy : 0)));
      points.set(n.id, { x, y, key });
    }),
  );
  return (
    <>
      <div className="spread">
        <div className="seg">
          {modes.map((m) => (
            <button key={m} aria-pressed={mode === m} onClick={() => change(m)}>
              {m}
            </button>
          ))}
        </div>
        <button
          className="link"
          onClick={() =>
            save({
              ...layout,
              positions: Object.fromEntries(
                Object.entries(layout.positions).filter(([k]) => ![...points.values()].some((p) => p.key === k)),
              ),
            })
          }
        >
          Reset positions
        </button>
      </div>
      {mode === "Workflow" && (
        <div className="stack s">
          <small>Plan dependencies on this Mac. Starting work still requires a separate decision.</small>
          <div className="orbrow">
            <select aria-label="Prerequisite" value={before} onChange={(e) => choose(e.target.value)}>
              <option value="">First mission…</option>
              {jobs.map((j) => (
                <option key={j.key} value={j.key}>
                  {j.branch.name} · {j.title}
                </option>
              ))}
            </select>
            <Icon name="arrow" />
            <select
              aria-label="Dependent mission"
              value=""
              disabled={!before}
              onChange={(e) => {
                if (validDependency(layout, e.target.value, before))
                  save({ ...layout, prerequisites: { ...layout.prerequisites, [e.target.value]: before } });
                choose("");
              }}
            >
              <option value="" disabled>
                Then…
              </option>
              {jobs
                .filter((j) => validDependency(layout, j.key, before) && !layout.prerequisites[j.key])
                .map((j) => (
                  <option key={j.key} value={j.key}>
                    {j.branch.name} · {j.title}
                  </option>
                ))}
            </select>
          </div>
          {jobs
            .filter((j) => layout.prerequisites[j.key])
            .map((j) => (
              <div className="spread" key={j.key}>
                <small>
                  {j.title} follows{" "}
                  {jobs.find((t) => t.key === layout.prerequisites[j.key])?.title ?? "a mission outside this view"}
                </small>
                <button
                  className="textlink"
                  onClick={() => {
                    const prerequisites = { ...layout.prerequisites };
                    delete prerequisites[j.key];
                    save({ ...layout, prerequisites });
                  }}
                >
                  Unlink
                </button>
              </div>
            ))}
        </div>
      )}
      <div className="graphscroll paper">
        <div style={{ width, height, position: "relative", margin: "auto" }}>
          <svg className="graphwires" width={width} height={height} aria-hidden="true">
            {graph.map((n) => {
              const a = points.get(n.parent),
                b = points.get(n.id)!;
              if (!a) return null;
              const mid = (a.y + b.y) / 2;
              return <path key={n.id} d={`M${a.x} ${a.y} C ${a.x} ${mid} ${b.x} ${mid} ${b.x} ${b.y}`} />;
            })}
          </svg>
          {graph.map((n) => {
            const { x, y, key } = points.get(n.id)!;
            return (
              <button
                className="node"
                key={key}
                title={n.name}
                style={{ left: x, top: y }}
                onClick={() => {
                  if (!origin.current) visit(n.branch);
                  origin.current = false;
                }}
                onPointerDown={(e) => {
                  origin.current = false;
                  e.currentTarget.setPointerCapture(e.pointerId);
                  setDrag({ key, x: e.clientX, y: e.clientY, dx: 0, dy: 0 });
                }}
                onPointerMove={(e) => {
                  if (drag?.key === key) {
                    const dx = e.clientX - drag.x,
                      dy = e.clientY - drag.y;
                    if (Math.abs(dx) + Math.abs(dy) > 4) origin.current = true;
                    setDrag({ ...drag, dx, dy });
                  }
                }}
                onPointerCancel={() => setDrag(undefined)}
                onPointerUp={() => {
                  if (drag?.key === key && origin.current) {
                    const [dx, dy] = layout.positions[key] ?? [0, 0];
                    save({ ...layout, positions: { ...layout.positions, [key]: [dx + drag.dx, dy + drag.dy] } });
                  }
                  setDrag(undefined);
                }}
              >
                <span className="orbrow">
                  {n.face ? <Face id={n.face} /> : <Icon name="Crew" />}
                  <strong className="cut">{n.name}</strong>
                  <Icon name="grip" />
                </span>
                <small className="cut">
                  {n.detail}
                  {n.face && mode === "Workflow" ? " · " + agentName(n.branch.room, n.face) : ""}
                </small>
              </button>
            );
          })}
        </div>
      </div>
      <small>Drag cards to arrange this view on your Mac. Select a card to focus its crew.</small>
    </>
  );
}
