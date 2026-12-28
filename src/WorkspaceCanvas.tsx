import { useEffect, useRef, useState } from "react";
import { missionGoal } from "./missionSummary";
import { call } from "./api";
import { useLocal, writeLocal } from "./personal";
import { validDependency, type Branch, type Job, type Layout } from "./crewWorkspaceModel";
import { CrewIcon as Icon } from "./CrewIcon";
import { Face } from "./WorkspaceDock";
import { agentName, isApp, providerOf } from "./roomTeam";
import { apps } from "./appNames";

export function PanelControls({ branch }: { branch?: Branch }) {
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
      {branch && (
        <div className="mc-panel" data-edge={state?.[0]}>
          <div>
            <small>Selected crew</small>
            <h3>{missionGoal(branch.room, branch.group)}</h3>
          </div>
          <div>
            {branch.people.map((p) => (
              <span key={p.id} title={p.name + " · " + p.label}>
                <Face id={p.id} size={20} />
                <strong className="cut">{p.name}</strong>
                <small className="cut">{p.label}</small>
              </span>
            ))}
          </div>
        </div>
      )}
      <div className="seg">
        {["right", "top"].map((edge) => (
          <button
            key={edge}
            disabled={!state}
            aria-pressed={state?.[0] === edge}
            onClick={() => void move(edge)}
          >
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
      <small>Matches Codex and Claude chats using macOS Accessibility.</small>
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
  assign,
  layout,
  save,
}: {
  nodes: Branch[];
  jobs: Job[];
  visit: (b: Branch) => void;
  assign: (b: Branch, person: NonNullable<Node["face"]>, destination?: number) => void;
  layout: Layout;
  save: (next: Layout) => void;
}) {
  const [mode, change] = useState<(typeof modes)[number]>("Organization");
  const [before, choose] = useState("");
  const [drag, setDrag] = useState<{ key: string; x: number; y: number; dx: number; dy: number }>();
  const origin = useRef(false);
  const canvas = useRef<HTMLDivElement>(null);
  const [available, measure] = useState(600);
  useEffect(() => {
    const box = canvas.current;
    if (!box) return;
    const resize = new ResizeObserver(() => {
      if (box.clientWidth) measure(box.clientWidth);
    });
    resize.observe(box);
    return () => resize.disconnect();
  }, []);
  const [over, highlight] = useState("");
  function dropTarget(n: Node, x: number, y: number) {
    if (!n.face || mode !== "Organization" || n.branch.room.paused || n.branch.group?.done) return;
    const element = document.elementsFromPoint(x, y).find((el) => el.hasAttribute("data-plan"));
    return nodes.find(
      (b) =>
        b.key === element?.getAttribute("data-plan") &&
        b.room.id === n.branch.room.id &&
        b.group &&
        !b.group.done &&
        b.key !== n.branch.key &&
        (!n.branch.group || !b.group.parts.some((p) => p.name === n.face)),
    );
  }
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
    if (mode !== "Workflow")
      for (const p of b.people) {
        if (
          mode === "Organization" &&
          !b.group &&
          nodes.some(
            (g) => g.room === b.room && g.group && !g.group.done && g.people.some((m) => m.id === p.id),
          )
        )
          continue;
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
              : mode === "Organization"
                ? b.group?.parts.find((v) => v.name === p.id)?.task || p.label
                : p.label,
        });
      }
  }
  // Wrap each level to the width between the two rails. Positions stay in
  // native pixels so dragging and sub-crew hit testing use the same scale.
  const columns = Math.max(1, Math.floor((available - 8) / 166));
  const layers: Node[][] = [];
  let rest = graph;
  while (rest.length) {
    const next = rest.filter((n) => !rest.some((r) => r.id === n.parent));
    if (!next.length) break;
    for (let start = 0; start < next.length; start += columns) layers.push(next.slice(start, start + columns));
    rest = rest.filter((n) => !next.includes(n));
  }
  const width = available;
  const card = Math.min(182, Math.floor(width / Math.max(1, ...layers.map((layer) => layer.length))) - 16);
  const pad = card / 2 + 6;
  const height = layers.length * 126 + 16;
  const points = new Map<string, { x: number; y: number; key: string }>();
  layers.forEach((layer, i) =>
    layer.forEach((n, j) => {
      const key = n.id + "/" + mode;
      const [dx, dy] = layout.positions[key] ?? [0, 0];
      const x = Math.min(
        width - pad,
        Math.max(pad, ((j + 0.5) * width) / layer.length + dx + (drag?.key === key ? drag.dx : 0)),
      );
      const y = Math.min(height - 54, Math.max(54, 68 + 126 * i + dy + (drag?.key === key ? drag.dy : 0)));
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
                Object.entries(layout.positions).filter(
                  ([k]) => ![...points.values()].some((p) => p.key === k),
                ),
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
                  {jobs.find((t) => t.key === layout.prerequisites[j.key])?.title ??
                    "a mission outside this view"}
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
      <div className="graphscroll paper" ref={canvas}>
        {!graph.length && <div className="empty">No missions to connect yet.</div>}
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
                data-plan={!n.face && n.branch.group && mode === "Organization" ? n.branch.key : undefined}
                data-over={over === n.id}
                data-dragging={drag?.key === key}
                key={key}
                title={n.name + " · " + n.detail}
                style={{ left: x, top: y, width: card }}
                onClick={(e) => {
                  if (!origin.current || e.detail === 0) {
                    if (mode === "Organization" && n.face) assign(n.branch, n.face);
                    else visit(n.branch);
                  }
                  origin.current = false;
                }}
                onDragStart={(e) => e.preventDefault()}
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
                    highlight(dropTarget(n, e.clientX, e.clientY)?.key ?? "");
                    setDrag({ ...drag, dx, dy });
                  }
                }}
                onPointerCancel={() => {
                  setDrag(undefined);
                  highlight("");
                }}
                onPointerUp={(e) => {
                  highlight("");
                  if (drag?.key === key && origin.current) {
                    const dest = dropTarget(n, e.clientX, e.clientY);
                    if (dest?.group && n.face) {
                      setDrag(undefined);
                      assign(n.branch, n.face, dest.group.id);
                      return;
                    }
                    const [dx, dy] = layout.positions[key] ?? [0, 0];
                    save({
                      ...layout,
                      positions: { ...layout.positions, [key]: [dx + drag.dx, dy + drag.dy] },
                    });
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
      {mode === "Organization" && nodes.some((b) => b.group && !b.room.paused && !b.group.done) && (
        <small>Drag an agent to a sub-crew to review the move.</small>
      )}
    </>
  );
}
