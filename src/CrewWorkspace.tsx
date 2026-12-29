import { MissionRecord } from "./Coordination";
import { Manage } from "./Manage";
import { missionGoal } from "./missionSummary";
import { MissionHome } from "./MissionHome";
import { AddAgent } from "./AddAgent";
import { DailyReport } from "./DailyReport";
import { PlanEditor } from "./RoomPlan";
import { participants } from "./Subcrews";
import { CrewTimeline } from "./CrewTimeline";
import { CanvasAssignment } from "./CanvasAssignment";
import { WorkspaceDates } from "./WorkspaceDates";
import { RoomPipeline } from "./RoomPipeline";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Room, Send } from "./Rooms";
import type { Agent } from "./types";
import { CrewIcon as Icon } from "./CrewIcon";
import { Face, Feed, WorkspaceDock, color, type Post, type Side } from "./WorkspaceDock";
import { WorkspaceCanvas, PanelControls } from "./WorkspaceCanvas";
import {
  branchId,
  canNest,
  jobs,
  layoutFrom,
  layoutKey,
  lineage,
  scopes,
  sharedFeed,
  subtree,
  tickets,
  tree,
  type Branch,
  type Job,
  type Layout,
} from "./crewWorkspaceModel";
import { useLocal, writeLocal } from "./personal";
import { agentName, isApp, type AgentId } from "./roomTeam";
import { panelAudience } from "./activityModel";
import { Subcrews } from "./Subcrews";
import { LinkedApps } from "./LinkedApps";
import { Settings } from "./Settings";
import { MissionBrief } from "./MissionBrief";
import { StartWork } from "./RoomStart";
import { linkedTargets } from "./linkedWork";
import { Reviews, usePendingApprovals } from "./Reviews";
import mark from "../website/assets/mark.svg";
import "./crewWorkspace.css";
import "./missionControl.css";

const globalPages = ["Home", "Crews"] as const;
const views = ["Canvas", "Missions", "Roadmap", "Inbox", "Runs", "Insights"] as const;
const crewPages = ["Overview", ...views, "Manage"] as const;
const utilities = ["Apps", "Panel", "Settings"] as const;
const tabs = [...globalPages, ...views, ...utilities] as const;
const more = ["Manage", "Agents", "Projects", "Timeline", "Conflicts", "Daily report"] as const;
type Page = "Overview" | (typeof tabs)[number] | (typeof more)[number];
type Props = {
  created?: string;
  selectedId?: string;
  selectRoom?: (id: string) => void;
  suspended?: boolean;
  rooms: Room[];
  agents: Agent[];
  warning?: string | null;
  send: (room: Room, action: Parameters<Send>[0]) => Promise<void>;
  deleteCrew?: (r: Room) => void;
  inspect: (r: Room) => void;
  newRoom: () => void;
  dashboard: () => void;
  onLinear?: () => void;
  onUpdates?: () => void;
};
type Dialog = {
  draft?: string;
  destination?: number;
  type: "add" | "plan" | "assign" | "start" | "groups" | "brief" | "pick";
  key: string;
  stamp: string;
  person?: AgentId;
};
function stamp(b: Branch) {
  return JSON.stringify([panelAudience(b.room), b.group?.revision, linkedTargets(b.room)]);
}
function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="v2-modal"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <header>
        <strong>{title}</strong>
        <button aria-label="Close" onClick={close}>
          <Icon name="x" />
        </button>
      </header>
      {children}
    </dialog>
  );
}
const count = (n: number, label: string) => n + " " + label + (n === 1 ? "" : "s");
const tone = (state: Job["state"]) =>
  ({ Running: "blue", Done: "green", Planned: "violet", Paused: "amber", Failed: "red", Waiting: "sub" })[
    state
  ];
function Meter({ items }: { items: Job[] }) {
  const done = items.filter((j) => j.state === "Done").length;
  return (
    <span className="progression">
      <small>{items.length ? done + " / " + items.length + " done" : "No missions"}</small>
      <span className="meter">
        <i style={{ width: (100 * done) / (items.length || 1) + "%" }} />
      </span>
    </span>
  );
}

export function CrewWorkspace({
  created,
  selectedId,
  selectRoom,
  suspended,
  rooms,
  agents,
  send,
  inspect,
  deleteCrew,
  newRoom,
  dashboard,
  warning,
  onLinear,
  onUpdates,
}: Props) {
  const [page, setPage] = useState<Page>(selectedId ? "Overview" : "Home");
  const [prior, remember] = useState<Page>("Home");
  const [expanded, expand] = useState<{key:string; id:AgentId}>();
  const [side, show] = useState<Side>("Chat");
  const [left, l] = useState(() => typeof window === "undefined" || window.innerWidth > 820),
    [right, r] = useState(() => typeof window === "undefined" || window.innerWidth > 660);
  const [closed, fold] = useState<string[]>([]);
  const [key, select] = useState(() => {
    const initial = rooms.find((room) => room.id === selectedId);
    return initial ? branchId(initial) : "";
  });
  const previousId = useRef(selectedId);
  useEffect(() => {
    if (previousId.current === selectedId) return;
    previousId.current = selectedId;
    const next = rooms.find((room) => room.id === selectedId);
    if (next) {
      select(branchId(next));
      search("");
      setPage("Overview");
    } else if (!selectedId) {
      select("");
      setPage("Home");
    }
  }, [selectedId, rooms]);
  useEffect(() => {
    if (!created) return;
    remember("Overview");
    setPage("Manage");
    open(undefined);
  }, [created]);
  const [board, boardMode] = useState(false);
  const [query, search] = useState("");
  const [dialog, open] = useState<Dialog>();
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState("");
  const lock = useRef(false);
  const requests = usePendingApprovals();
  const layout = layoutFrom(useLocal(layoutKey));
  const branches = tree(rooms, agents, requests, layout);
  const focus = branches.find((b) => b.key === key);
  const nodes = subtree(branches, key);
  const list = scopes(nodes);
  const items = jobs(nodes);
  const decisions = tickets(nodes, requests);
  const extraRequests = key ? 0 : requests.filter((req) => !decisions.some((d) => d.request === req.id)).length;
  const inboxCount = decisions.length + extraRequests;
  const feed = sharedFeed(nodes);
  const runs = feed
    .filter(({ entry: e }) =>
      ["work", "linked_work", "task", "assign", "update", "linked_update", "handoff", "review"].includes(
        e.kind,
      ),
    )
    .reverse();
  const active = items.filter((j) => j.state === "Running");
  const people = list.flatMap((b) => b.people.map((person) => ({ b, person })));
  const kids = (id: string) => branches.filter((b) => b.parent === id);
  const pick = (b?: Branch) => {
    previousId.current = b?.room.id ?? "";
    selectRoom?.(previousId.current);
    setPage((current) => {
      if (!b) return current === "Overview" || current === "Manage" ? "Home" : current;
      return crewPages.some((p) => p === current) ? current : "Overview";
    });
    if (window.innerWidth <= 820) l(false);
    select(b?.key ?? "");
    search("");
    fold((c) => c.filter((id) => !lineage(branches, b?.key ?? "").some((n) => n.key === id)));
  };
  function tab(next: Page) {
    if (next === "Home" || next === "Crews") pick();
    if (next === "Manage" && focus) return manage(focus);
    setPage(next);
  }
  const manage = (b: Branch, id?: AgentId) => {
    if (page !== "Manage") remember(page);
    expand(id ? {key:b.key,id} : undefined);
    pick(b);
    setPage("Manage");
  };
  const visit = (b: Branch) => {
    pick(b);
    show("Crew");
    r(true);
  };
  const save = (next: Layout) => {
    if (!writeLocal(layoutKey, next)) fail("Couldn’t save the layout on this Mac.");
  };
  const post: Post = async (room, action) => {
    if (suspended || lock.current || (room.paused && action.action !== "resume" && action.action !== "reconnect") || !rooms.includes(room))
      return false;
    lock.current = true;
    setBusy(true);
    fail("");
    try {
      await send(room, action);
      return true;
    } catch (e) {
      fail(typeof e === "string" ? e : "Check the crew before trying again.");
      return false;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  useEffect(() => {
    if (suspended) open(undefined);
  }, [suspended]);
  const modal = branches.find((b) => b.key === dialog?.key);
  const close = () => {
    if (!lock.current) {
      open(undefined);
      fail("");
    }
  };
  const launch = (b?: Branch, person?: AgentId, draft?: string) => {
    if (!b) {
      if (!rooms.length) newRoom();
      else open({ type: "pick", key: "", stamp: "" });
      return;
    }
    if (b.room.mission?.state === "active") {
      close();
      manage(nodes.find((n) => n.room === b.room && !n.group) ?? b, person);
      return;
    }
    if (
      b.room.paused ||
      (person && !isApp(person) && b.room.chat_only) ||
      ((b.room.chat_only || b.room.members.length < 2) && !linkedTargets(b.room).length)
    ) {
      close();
      manage(b);
      return;
    }
    if (b.group && (b.group.done || !b.group.parts.length)) {
      pick(b);
      tab("Missions");
      close();
      return;
    }
    open({ type: "start", key: b.key, stamp: stamp(b), person, draft });
  };
  function edit(b: Branch, type: "groups" | "brief" | "add" | "plan") {
    fail("");
    open({ type, key: b.key, stamp: stamp(b) });
  }
  const addAgent = (b: Branch) => {
    if (b.room.paused || b.room.setup || b.room.invitation) manage(b);
    else edit(b, "add");
  };
  const assign = (b: Branch, person: AgentId, destination?: number) => {
    if (b.room.mission?.state === "active") {
      manage(nodes.find((n) => n.room === b.room && !n.group) ?? b, person);
      return;
    }
    if (b.room.paused || b.group?.done || !participants(b.room).some((p) => p.name === person)) {
      inspect(b.room);
      return;
    }
    fail("");
    open({ type: "assign", key: b.key, stamp: stamp(b), person, destination });
  };
  const subtitle = focus?.group
    ? focus.room.goal + " · " + count(people.length, "agent")
    : count(nodes.filter((b) => !b.group).length, "crew") +
      " · " +
      count(nodes.filter((b) => b.group).length, "sub-crew") +
      " · " +
      count(people.length, "agent");
  const menu = (pages: readonly Page[]) => (
    <div className="menu">
      {pages.map((p) => (
        <button
          key={p}
          onClick={() => {
            tab(p);
            if (window.innerWidth <= 820) l(false);
          }}
          aria-pressed={page === p}
        >
          <Icon name={p === "Overview" ? "Home" : p === "Manage" ? "Settings" : p} />
          {p}
          {p === "Inbox" && !!inboxCount && <span className="counter">{inboxCount}</span>}
        </button>
      ))}
    </div>
  );
  function leaf(b: Branch): ReactNode {
    const children = kids(b.key),
      hidden = closed.includes(b.key);
    return (
      <div key={b.key}>
        <div className="stem">
          {!!children.length && (
            <button
              className="ico"
              aria-label={(hidden ? "Expand " : "Collapse ") + b.name}
              aria-expanded={!hidden}
              onClick={() => fold(hidden ? closed.filter((k) => k !== b.key) : [...closed, b.key])}
            >
              <Icon name={hidden ? "next" : "down"} size={13} />
            </button>
          )}
          <button className="scope" title={b.name} aria-pressed={b === focus} onClick={() => pick(b)}>
            <span
              className="signal"
              style={{ color: b.room.paused ? "var(--amber)" : b.group ? "var(--violet)" : "var(--blue)" }}
            />
            <span className="cut">{b.name}</span>
          </button>
        </div>
        {b === focus && (
          <div className="crew-pages" role="group" aria-label={b.name + " tabs"}>
            {menu(crewPages)}
          </div>
        )}
        {!!children.length && !hidden && <div className="branch">{children.map(leaf)}</div>}
      </div>
    );
  }
  function row(b: Branch) {
    const all = subtree(branches, b.key);
    const goal = missionGoal(b.room, b.group);
    return (
      <button key={b.key} className="crewrow" onClick={() => visit(b)}>
        <span className="orbrow">
          <span className="tag">
            <Icon name={b.group ? "Graph" : "Crew"} />
          </span>
          <span className="grow">
            <strong>{b.name}</strong>
            <small className="cut">
              {b.room.paused ? "Paused · " : ""}
              {page === "Home" && goal !== b.name
                ? <span title={goal}>{goal}</span>
                : count(b.people.length, "agent") + " · " + count(all.length - 1, "sub-crew")}
            </small>
          </span>
          <span className="avatars">
            {b.people.slice(0, 5).map((p) => (
              <span key={p.id} className="logo">
                <Face id={p.id} size={19} />
              </span>
            ))}
          </span>
        </span>
        <Meter items={jobs(all)} />
      </button>
    );
  }
  function job(j: Job) {
    return (
      <button
        key={j.key}
        className="listitem"
        title={j.title}
        onClick={() => {
          if (page === "Home" || j.branch.group) {
            visit(j.branch);
            tab("Missions");
          } else inspect(j.branch.room);
        }}
      >
        {j.owner ? (
          <Face id={j.owner} />
        ) : (
          <span className="tag">
            <Icon name="Graph" />
          </span>
        )}
        <span className="grow">
          <strong>{j.title}</strong>
          <small>
            {j.branch.group && j.branch.room.goal + " › "}
            {!focus && j.branch.name + " · "}
            {j.owner ? agentName(j.branch.room, j.owner) : "Sub-crew plan"}
            {layout.dates[j.key] && " · " + layout.dates[j.key]}
          </small>
          {layout.prerequisites[j.key] && (
            <small>
              Follows{" "}
              {items.find((t) => t.key === layout.prerequisites[j.key])?.title ?? "a mission outside this view"}
            </small>
          )}
        </span>
        <span className="chip" style={{ color: "var(--" + tone(j.state) + ")" }}>
          {j.state}
        </span>
      </button>
    );
  }
  const empty = (message: string) => <div className="empty">{message}</div>;
  function body() {
    switch (page) {
      case "Manage":
        if (!focus) return <div className="stack"><h1>Choose a crew</h1>{nodes.map(row)}</div>;
        return <Manage key={focus.key} branch={focus} busy={busy} post={post}
          expanded={expanded?.key === focus.key ? expanded.id : undefined}
          expand={id=>expand(id ? {key:focus.key,id} : undefined)}
          back={()=>tab(prior)} add={()=>addAgent(focus)}
          edit={()=>edit(focus,focus.group ? "groups" : "plan")}
          groups={()=>edit(focus,"groups")} childrenOfCrew={kids(key)}
          select={b=>manage(b)} inbox={()=>tab("Inbox")}
          remove={deleteCrew ? ()=>deleteCrew(focus.room) : undefined}
          advanced={()=>inspect(focus.room)}/>;
      case "Overview":
        if (!focus) return empty("Choose a crew.");
        return (
          <>
            {focus.room.mission?.state === "active" && <MissionRecord branch={focus} />}
            <MissionHome
              branch={focus}
              agents={agents}
              busy={busy}
              canvas={() => tab("Canvas")}
              decision={decisions.find((d) => d.branch.room === focus.room)}
              review={() => tab("Inbox")}
              add={() => addAgent(focus)}
              edit={() => edit(focus, focus.group ? "groups" : "plan")}
              manage={() => manage(focus)}
              assign={(row) => assign(focus, row.id)}
              toggle={() => void post(focus.room, { action: focus.room.members.some(m => m.connected === false) ? "reconnect" : focus.room.paused ? "resume" : "pause" })}
            />
            {!!kids(key).length && (
              <section>
                <h3>Sub-crews</h3>
                {kids(key).map(row)}
              </section>
            )}
          </>
        );
      case "Home":
        return (
          <>
            <div className="stats" role="group" aria-label="All crew statistics">
              {(
                [
                  ["Crews", list.length, "Crews", "ink"],
                  ["Agents", people.length, "Agents", "ink"],
                  ["Work items", items.length, "Missions", "ink"],
                  ["Running", active.length, "Runs", "blue"],
                  ["Done", items.filter((j) => j.state === "Done").length, "Insights", "green"],
                  ["Needs you", inboxCount, "Inbox", "amber"],
                ] as const
              ).map(([label, n, p, tint]) => (
                <button key={label} onClick={() => tab(p)}>
                  <b style={{ color: `var(--${tint})` }}>{n}</b>
                  <small>{label}</small>
                </button>
              ))}
            </div>
            <section>
              <div className="spread">
                <h3>Crews</h3>
                <button className="textlink" onClick={() => tab("Crews")}>
                  Manage crews <Icon name="Crew" />
                </button>
              </div>
              {kids("").map(row)}
              {!nodes.length && (
                <button className="act primary" onClick={newRoom}>
                  Create a crew
                </button>
              )}
            </section>
            <section>
              <div className="spread">
                <h3>Across crews</h3>
                <button className="textlink" onClick={() => tab("Missions")}>
                  All missions <Icon name="arrow" />
                </button>
              </div>
              {[...items].sort((a, b) => Number(a.state === "Done") - Number(b.state === "Done")).slice(0, 5).map(job)}
              {!items.length && empty("No missions yet.")}
            </section>
          </>
        );
      case "Crews":
        return (
          <>
            <div className="spread">
              <small>Local hierarchy</small>
              <button className="act" onClick={newRoom}>
                + New crew
              </button>
            </div>
            {nodes.map((b) => (
              <div key={b.key} className="blk">
                {row(b)}
                <div className="orbrow">
                  <label className="grow">
                    Parent
                    <select
                      aria-label={"Parent of " + b.name}
                      value={b.parent}
                      onChange={(e) =>
                        save({ ...layout, parents: { ...layout.parents, [b.key]: e.target.value } })
                      }
                    >
                      {!b.group && <option value="">All crews</option>}
                      {branches
                        .filter((n) => canNest(b, n) && !lineage(branches, n.key).includes(b))
                        .map((p) => (
                          <option key={p.key} value={p.key}>
                            {p.name}
                          </option>
                        ))}
                    </select>
                  </label>
                  <button
                    className="act"
                    disabled={b.room.paused || !!b.room.setup || !!b.room.invitation}
                    onClick={() => edit(b, "groups")}
                  >
                    {b.group ? "Edit plans" : "Sub-crews"}
                  </button>
                  <button className="act" onClick={() => addAgent(b)}>+ Add agent</button>
                  <button className="act" onClick={() => manage(b)}>
                    Manage
                  </button>
                </div>
              </div>
            ))}
          </>
        );
      case "Canvas":
        return nodes.length ? (
          <WorkspaceCanvas
            nodes={nodes}
            jobs={items}
            layout={layout}
            save={save}
            visit={visit}
            assign={assign}
          />
        ) : (
          empty("Add a crew to map its work.")
        );
      case "Missions": {
        const filtered = items.filter((j) =>
          (j.title + " " + j.branch.name).toLowerCase().includes(query.trim().toLowerCase()),
        );
        return (
          <>
            {scopes(list)
              .filter(
                (b) => b.room.mission && b.room.mission.goal.toLowerCase().includes(query.trim().toLowerCase()),
              )
              .map((b) => (
                <MissionRecord key={b.key} branch={b} />
              ))}
            <div className="orbrow filterbar">
              <input
                type="search"
                placeholder="Find missions"
                aria-label="Find missions"
                value={query}
                onChange={(e) => search(e.target.value)}
              />
              <div className="seg">
                {["List", "Board"].map((t, i) => (
                  <button key={t} aria-pressed={board === !!i} onClick={() => boardMode(!!i)}>
                    {t}
                  </button>
                ))}
              </div>
            </div>
            {focus?.group && (
              <section className="blk">
                <div className="spread">
                  <h3>{focus.group.goal}</h3>
                  <button className="act" onClick={() => edit(focus, "groups")}>
                    Edit plans
                  </button>
                </div>
                <small>Tasks are visible in {focus.room.goal}.</small>
                {focus.group.parts.map((p) => (
                  <div className="orbrow" key={p.name}>
                    <Face id={p.name} />
                    <span className="grow">
                      {p.task}
                      <small> · {agentName(focus.room, p.name)}</small>
                    </span>
                    <button
                      className="act"
                      disabled={
                        busy ||
                        focus.room.paused ||
                        focus.group!.done ||
                        !focus.people.some((v) => v.id === p.name)
                      }
                      onClick={() => launch(focus, p.name)}
                    >
                      Review task
                    </button>
                  </div>
                ))}
                <button
                  className="act"
                  disabled={busy || focus.room.paused}
                  onClick={() =>
                    void post(focus.room, {
                      action: "save_subcrew",
                      subcrew: { ...focus.group!, done: !focus.group!.done },
                    })
                  }
                >
                  {focus.group.done ? "Reopen plan" : "Mark plan done"}
                </button>
              </section>
            )}
            {!filtered.length ? (
              empty("No matching missions.")
            ) : !board ? (
              <div>{filtered.map(job)}</div>
            ) : (
              <div className="boardcols">
                {["Planned", "In progress", "Done"].map((label, i) => (
                  <div className="blk" key={label}>
                    <h3>{label}</h3>
                    {filtered
                      .filter((j) => (j.state === "Done" ? 2 : j.state === "Planned" ? 0 : 1) === i)
                      .map(job)}
                  </div>
                ))}
              </div>
            )}
          </>
        );
      }
      case "Roadmap":
        return (
          <>
            {!!items.length && (
              <WorkspaceDates
                items={items}
                layout={layout}
                save={save}
                visit={(j) => {
                  visit(j.branch);
                  tab("Missions");
                }}
              />
            )}
            {focus && !focus.group && (
              <div className="native">
                <RoomPipeline
                  room={focus.room}
                  disabled={busy || focus.room.paused}
                  openEntry={() => inspect(focus.room)}
                  post={(action) => post(focus.room, action)}
                />
              </div>
            )}
            <h3>Shared milestones</h3>
            {list.map((b) => (
              <div key={b.key} className="blk">
                <div className="spread">
                  <h3>{b.name}</h3>
                  {b.room.brief && (
                    <button className="act" onClick={() => edit(b, "brief")}>
                      Shared roadmap
                    </button>
                  )}
                </div>
                {b.room.brief?.roadmap.map((step, i) => (
                  <div className="orbrow" key={i}>
                    <span className="tag">{i + 1}</span>
                    {step}
                  </div>
                ))}
                {!b.room.brief?.roadmap.length && <small>No shared milestones.</small>}
              </div>
            ))}
          </>
        );
      case "Inbox":
        return (
          <>
            <div className="native">
              <Reviews
                agents={agents}
                only={(req) =>
                  !key ||
                  list.some((b) =>
                    b.room.members.some(
                      (m) =>
                        m.provider === req.provider &&
                        m.id === req.session &&
                        m.cwd === req.cwd &&
                        b.people.some((p) => p.id === (m.name ?? m.provider)),
                    ),
                  )
                }
              />
            </div>
            {decisions
              .filter((d) => !d.request)
              .map(({ branch, type, title }, i) => (
                <button
                  className="listitem"
                  key={i}
                  onClick={() =>
                    type === "Mission question"
                      ? manage(nodes.find((n) => n.room === branch.room && !n.group) ?? branch)
                      : inspect(branch.room)
                  }
                >
                  <Icon name="Decisions" />
                  <span className="grow">
                    {title}
                    <small>
                      {branch.room.goal} · {type}
                    </small>
                  </span>
                  Review <Icon name="next" />
                </button>
              ))}
            {!inboxCount && empty("No pending crew decisions.")}
          </>
        );
      case "Runs":
        return (
          <>
            {list.map((b) => (
              <div className="native" key={b.key}>
                <CrewTimeline room={b.room} agents={agents} scope={b} />
              </div>
            ))}
            {active.map(job)}
            {list
              .filter((b) => !b.group && (b.room.pipeline || b.room.plan))
              .map((b) => (
                <div key={b.key} className="native">
                  <h3>{b.name}</h3>
                  <RoomPipeline
                    room={b.room}
                    openEntry={() => inspect(b.room)}
                    disabled={busy || b.room.paused}
                    post={(a) => post(b.room, a)}
                  />
                </div>
              ))}
            <h3>Work history</h3>
            {runs.length ? <Feed events={runs} visit={visit} /> : empty("No shared runs for this selection.")}
          </>
        );
      case "Insights":
        return (
          <>
            <h3>Mission progress</h3>
            {list.map((b) => (
              <div className="blk" key={b.key}>
                <div className="spread">
                  <button className="textlink" onClick={() => visit(b)}>
                    {b.room.goal}
                  </button>
                  <small>{count(feed.filter((e) => e.branch.room === b.room).length, "shared event")}</small>
                </div>
                <Meter items={items.filter((j) => j.branch.room === b.room)} />
              </div>
            ))}
            <h3>Agent workload</h3>
            {people.map(({ b, person: p }) => (
              <button className="listitem" key={b.key + p.id} onClick={() => visit(b)}>
                <Face id={p.id} />
                <span className="grow">
                  {p.name}
                  <small>
                    {b.room.goal} · {p.label}
                  </small>
                </span>
                {count(
                  items.filter(
                    (j) =>
                      j.branch.room === b.room &&
                      (j.owner === p.id || j.branch.group?.parts.some((part) => part.name === p.id)),
                  ).length,
                  "mission",
                )}
              </button>
            ))}
          </>
        );
      case "Agents":
        return people.length ? (
          <div>
            {people.map(({ b, person: p }) => (
              <button key={b.key + p.id} className="listitem" onClick={() => assign(b, p.id)}>
                <Face id={p.id} />
                <span className="grow">
                  <strong>{p.name}</strong>
                  <small>{b.name}</small>
                </span>
                <span style={{ color: "var(--" + color(p) + ")" }}>{p.label}</span>
              </button>
            ))}
          </div>
        ) : (
          empty("No agents in this view.")
        );
      case "Projects":
        return !list.length
          ? empty("No projects yet.")
          : list.map((b) => (
              <button key={b.key} className="listitem" onClick={() => inspect(b.room)}>
                <Icon name="Files" />
                <span className="grow">
                  <strong>{b.name}</strong>
                  <small>
                    {b.room.project ||
                      b.room.members[0]?.cwd ||
                      b.room.links?.find((l) => l.automatic)?.automatic ||
                      "No folder selected"}
                  </small>
                </span>
                <Icon name="next" />
              </button>
            ));
      case "Timeline":
        return !list.length
          ? empty("No crews yet.")
          : list.map((b) => (
              <div className="native" key={b.key}>
                {!focus && <h3>{b.name}</h3>}
                <CrewTimeline room={b.room} agents={agents} scope={b} />
              </div>
            ));
      case "Conflicts": {
        const conflicts = decisions.filter((d) => d.type === "File conflict");
        return conflicts.length
          ? conflicts.map((d) => (
              <button key={d.branch.key + d.title} className="listitem" onClick={() => inspect(d.branch.room)}>
                <Icon name="warn" />
                <span className="grow">
                  <strong>{d.title}</strong>
                  <small>{d.branch.name}</small>
                </span>
                Review
              </button>
            ))
          : empty("No file conflicts in this view.");
      }
      case "Daily report":
        return (
          <div className="native">
            <DailyReport onClose={() => tab("Home")} />
          </div>
        );
      case "Apps":
        return (
          <div className="native personal settings">
            <LinkedApps />
          </div>
        );
      case "Panel":
        return <PanelControls branch={focus} />;
      case "Settings":
        return (
          <div className="native">
            <div className="mc-shortcuts">
              {more.map((name) => (
                <button key={name} onClick={() => tab(name)}>
                  {name}
                  <Icon name="next" />
                </button>
              ))}
            </div>
            <Settings onClose={() => tab("Home")} onUpdates={onUpdates ?? dashboard} onLinear={onLinear} />
          </div>
        );
    }
  }
  return (
    <>
      <div id="ac-orbit">
        {(warning || error) && (
          <div role="alert" className="soft">
            {warning} {error} {error && <button onClick={() => fail("")}>Dismiss</button>}
          </div>
        )}
        <div className={"layout" + (!left ? " lhide" : "") + (!right ? " rhide" : "")}>
          <div id="orb-top" data-tauri-drag-region>
            <button
              className="ico"
              aria-label="Toggle navigation"
              aria-pressed={left}
              onClick={() => {
                l(!left);
                if (window.innerWidth <= 660) r(false);
              }}
            >
              <Icon name="left" />
            </button>
            <div className="mc-select mc-page">
              <select
                style={{ width: page.length + 5 + "ch" }}
                aria-label="Page"
                value={page}
                onChange={(e) => tab(e.target.value as Page)}
              >
                {focus && <option>Overview</option>}
                {tabs.map((p) => (
                  <option key={p}>{p}</option>
                ))}
                <optgroup label="More">
                  {more.map((p) => (
                    <option key={p}>{p}</option>
                  ))}
                </optgroup>
              </select>
              <Icon name="down" size={12} />
            </div>
            <span className="muted">/</span>
            <div className="mc-select mc-crew">
              <select
                aria-label="Crew scope"
                value={key}
                title={focus?.name ?? "All crews"}
                onChange={(e) => pick(branches.find((b) => b.key === e.target.value))}
              >
                <option value="">All crews</option>
                {branches.map((b) => (
                  <option key={b.key} value={b.key}>
                    {lineage(branches, b.key)
                      .map((c) => c.name)
                      .join(" › ")}
                  </option>
                ))}
              </select>
              <Icon name="down" size={13} />
            </div>
            {focus && <button className="act cm-add" aria-label="Add agent" onClick={()=>addAgent(focus)}>
              <Icon name="plus" size={14}/><span>Add agent</span>
            </button>}
            <button
              className="act primary"
              aria-label={
                focus?.group && (focus.group.done || !focus.group.parts.length)
                  ? "View responsibilities"
                  : "New mission"
              }
              onClick={() => launch(focus)}
            >
              <Icon name="plus" size={14} />
              <span>{focus?.group && (focus.group.done || !focus.group.parts.length) ? "Plan" : "Mission"}</span>
            </button>
            <button
              className="ico"
              aria-label="Toggle crew sidebar"
              aria-pressed={right}
              onClick={() => {
                r(!right);
                if (window.innerWidth <= 820) l(false);
              }}
            >
              <Icon name="Panel" />
            </button>
          </div>
          {left && <button className="mc-scrim" aria-label="Close navigation" onClick={() => l(false)} />}
          <nav id="orb-nav" aria-label="Workspace">
            <div className="brand" data-tauri-drag-region>
              <img src={mark} width={27} alt="" />
              Agent Crew
            </div>
            {menu(globalPages)}
            <div className="hr" />
            <div className="labelrow spread">
              <span className="lbl">My crews</span>
              <button className="ico" aria-label="Create crew" onClick={newRoom}>
                <Icon name="plus" />
              </button>
            </div>
            <div className="branches">
              {kids("").map(leaf)}
            </div>
            <div className="navfoot">
              <div className="hr" />
              {menu(utilities)}
              <button className="textlink" onClick={dashboard}>
                Session dashboard ↗
              </button>
            </div>
          </nav>
          <section id="orb-work" key={page + key}>
            {page !== "Manage" && page !== "Overview" && (
              <div className="pagehead">
                <div className="spread">
                  <div className="grow">
                    <h1>{page === "Home" ? "Workspace overview" : page}</h1>
                    {page !== "Home" && (
                      <small>
                        {["Apps", "Settings", "Panel", "Daily report"].includes(page) ? "This Mac" : subtitle}
                      </small>
                    )}
                  </div>
                  {focus && (
                    <button className="act" onClick={() => tab("Overview")}>
                      {"Open crew"} <Icon name="next" size={14} />
                    </button>
                  )}
                </div>
              </div>
            )}
            <div className="content">
              {key && !focus ? (
                <div role="alert">
                  This selection is no longer available.{" "}
                  <button className="act" onClick={() => pick()}>
                    All crews
                  </button>
                </div>
              ) : (
                body()
              )}
            </div>
          </section>
          <WorkspaceDock
            manage={manage}
            addAgent={addAgent}
            nodes={nodes}
            focus={focus}
            side={side}
            change={show}
            select={pick}
            decisions={decisions}
            post={post}
            inspect={inspect}
            brief={(b) => edit(b, "brief")}
            busy={busy}
          />
        </div>
      </div>
      {!suspended && dialog?.type === "pick" && (
        <Modal title="Choose a crew" close={close}>
          {rooms.map((room) => (
            <button key={room.id} onClick={() => launch(branches.find((b) => b.key === branchId(room)))}>
              {room.goal}
              {room.paused ? " · Paused" : ""}
            </button>
          ))}
          <button
            onClick={() => {
              close();
              newRoom();
            }}
          >
            + New crew
          </button>
        </Modal>
      )}
      {!suspended &&
        dialog &&
        dialog.type !== "pick" &&
        (!modal || (["assign", "plan"].includes(dialog.type) && dialog.stamp !== stamp(modal)) ? (
          <Modal title="Crew changed" close={close}>
            Reopen this crew to check members and tasks.
          </Modal>
        ) : dialog.type === "add" ? (
          <Modal title="Add agent" close={close}>
            <div className="mc-add">
              <AddAgent
                expanded
                overview
                room={modal.room}
                group={modal.group}
                disabled={busy || modal.room.paused || !!modal.room.setup || !!modal.room.invitation}
                send={(action) => send(modal.room, action)}
              />
            </div>
          </Modal>
        ) : dialog.type === "plan" ? (
          <Modal title="Edit plan" close={close}>
            {error && <p role="alert">{error}</p>}
            <PlanEditor
              ids={participants(modal.room).map((p) => p.name)}
              aliases={modal.room.aliases}
              saved={modal.room.plan ?? undefined}
              disabled={busy || modal.room.paused}
              close={close}
              save={(plan) => post(modal.room, { action: "set_plan", plan })}
            />
          </Modal>
        ) : dialog.type === "assign" && dialog.person ? (
          <Modal title="Assignment" close={close}>
            {error && <p role="alert">{error}</p>}
            <CanvasAssignment
              branch={modal}
              person={dialog.person}
              destination={dialog.destination}
              post={post}
              busy={busy}
              close={close}
              launch={(text) => launch(modal, dialog.person, text)}
            />
          </Modal>
        ) : dialog.type === "start" ? (
          <StartWork
            room={modal.room}
            send={(action) => send(modal.room, action)}
            busy={busy}
            close={close}
            error={error}
            group={modal.group}
            initial={{
              target: dialog.person ? (isApp(dialog.person) ? "" : dialog.person) : "",
              linked: linkedTargets(modal.room).filter(([id]) => id === dialog.person),
              text: dialog.draft ?? modal.group?.parts.find((p) => p.name === dialog.person)?.task ?? "",
            }}
            start={async (action) => {
              if (await post(modal.room, action)) {
                pick(modal);
                tab("Runs");
                close();
              }
            }}
          />
        ) : (
          <Modal title={modal.room.goal} close={close}>
            {error && <p role="alert">{error}</p>}
            {dialog.type === "groups" ? (
              <Subcrews room={modal.room} disabled={busy} post={(a) => post(modal.room, a)} />
            ) : (
              modal.room.brief && (
                <MissionBrief
                  initiallyOpen
                  brief={modal.room.brief}
                  disabled={busy || modal.room.paused}
                  post={(a) => post(modal.room, a)}
                />
              )
            )}
          </Modal>
        ))}
    </>
  );
}
