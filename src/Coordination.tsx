import { useState } from "react";
import { appProvider, type App } from "./appNames";
import { call } from "./api";
import { SessionFinder, type Recipient } from "./Messages";
import {
  agentName,
  coordinator,
  seat,
  type Seat,
  type AgentId,
  type Provider,
} from "./roomTeam";
import type { Room } from "./Rooms";
import type { Post } from "./WorkspaceDock";
import { deliveryTiming, linkedTargets, type LinkedTarget } from "./linkedWork";

import { BotPrompt, botCheck } from "./BotPrompt";
import { type Branch } from "./crewWorkspaceModel";
import { missionWork } from "./missionSummary";
import "./coordination.css";

type Session = { provider: Provider; id: string; cwd: string };
type Correction = { delivery: number; feedback: string; previous: string };
type Task = {
  id: number;
  owner: AgentId;
  revision: number;
  stage?: string;
  interface?: string;
  write: boolean;
  goal: string;
  state: "pending" | "received" | "blocked" | "owner" | "review" | "accepted";
  dependencies: number[];
  acceptance: string;
  report: string;
  next: string;
  evidence: string;
  review: string;
  version: string;
  artifact: string;
  group?: number;
  linked: boolean;
  correction?: Correction;
  earlier_corrections?: Correction[];
};
export type Mission = {
  schema: 1;
  onDemand?: { chats: Seat[]; reviews: App[] };
  allow_corrections?: boolean;
  repeat_corrections?: boolean;
  allow_writes: boolean;
  manager_checks?: string;
  id: number;
  manager: Seat;
  revision: number;
  state: "active" | "cancelled" | "done";
  goal: string;
  constraints: string;
  acceptance: string;
  result: string;
  tasks: Task[];
  people: Partial<
    Record<
      Seat,
      {
        start: number;
        received: boolean;
        checkpoint: string;
        workspace: number;
        repo: string;
        branch: string;
        base: string;
        dirty: boolean;
      }
    >
  >;
};
export type CoordinationAction =
  | {
      action: "bind_session";
      target: Provider;
      file: string;
      text: string;
      code: string;
    }
  | {
      action: "begin_mission";
      target: Seat;
      chat_targets: Seat[];
      standby: [Seat, number][];
      repeat_reviews: App[];
      linked_targets: LinkedTarget[];
      allow_writes: boolean;
      manager_checks: string;
      allow_corrections: boolean;
      repeat_corrections: boolean;
      text: string;
      tests: string;
      next: string;
    }
  | { action: "mission_note"; reply_to: number; text: string }
  | {
      action: "extend_mission" | "retry_mission";
      target: Seat;
      reply_to: number;
    }
  | { action: "end_mission"; reply_to: number };

type Props = { room: Room; post: Post; disabled: boolean };
export function MapSession({ room, post, disabled }: Props) {
  const [search, setSearch] = useState(false);
  const [chosen, choose] = useState<{
    session: Session;
    code: string;
    route: string;
  }>();
  const [problem, warn] = useState("");
  const [checking, check] = useState(false);
  const invite = (provider: Provider) =>
    room.helperInvite?.provider === provider
      ? room.helperInvite.code
      : (room.setup?.[provider] ??
        (room.members[0]?.provider !== provider
          ? room.invitation?.code
          : undefined));
  async function pick(row: Recipient) {
    if (!row.cwd || (row.source !== "codex" && row.source !== "claude")) return;
    const code = invite(row.source);
    if (!code) {
      warn("Choose a session for the open invitation.");
      return;
    }
    const session = { id: row.id, provider: row.source, cwd: row.cwd };
    check(true);
    warn("");
    setSearch(false);
    const route = await call<string>("message_target", { session }).catch(
      () => "unknown",
    );
    choose({ session, code, route });
    check(false);
  }
  return (
    <div className="co-map native">
      {room.mappedSessions?.map((s) => (
        <small key={s.id}>
          {agentName(room, s.provider)} · …{s.id.slice(-8)} · {s.cwd} · Awaiting
          join
        </small>
      ))}
      {!search && !chosen && (
        <button
          className="act"
          disabled={disabled || checking}
          onClick={() => setSearch(true)}
        >
          {checking ? "Checking…" : "Use an existing chat"}
        </button>
      )}
      {search && (
        <SessionFinder onClose={() => setSearch(false)} onSelect={pick} />
      )}
      {chosen && (
        <>
          <strong>
            {agentName(room, chosen.session.provider)} · …
            {chosen.session.id.slice(-8)}
          </strong>
          <code>{chosen.session.cwd}</code>
          <small>
            {["inbox", "queue"].includes(chosen.route)
              ? "Local delivery route found."
              : "Live attachment unavailable. Reopen this chat in its app."}{" "}
            At a safe checkpoint, paste the invitation in this chat. Its folder
            won’t change.
          </small>
          <div className="orbrow">
            <button className="act" onClick={() => choose(undefined)}>
              Back
            </button>
            <button
              className="act"
              disabled={
                disabled || chosen.code !== invite(chosen.session.provider)
              }
              onClick={async () => {
                if (
                  await post(room, {
                    action: "bind_session",
                    target: chosen.session.provider,
                    file: chosen.session.id,
                    text: chosen.session.cwd,
                    code: chosen.code,
                  })
                )
                  choose(undefined);
              }}
            >
              Bind invitation
            </button>
          </div>
        </>
      )}
      {problem && <small role="alert">{problem}</small>}
    </div>
  );
}
export function WorkspaceChat({ member }: { member: Room["members"][number] }) {
  const [turns, show] = useState<[string, string][]>();
  const [problem, warn] = useState("");
  const [busy, wait] = useState(false);
  const { provider, id, cwd } = member;
  return (
    <div className="co-map">
      <code>
        {cwd} · …{id.slice(-8)}
      </code>
      <div className="orbrow">
        <button
          className="act"
          onClick={async () => {
            warn("");
            try {
              await call("mission_open_agent", { target: provider, draft: "" });
            } catch {
              warn("Open the original app and choose this chat.");
            }
          }}
        >
          Open {agentName(undefined, provider)}
        </button>
        <button
          className="act"
          disabled={busy}
          onClick={async () => {
            if (turns) {
              show(undefined);
              return;
            }
            wait(true);
            warn("");
            try {
              show(
                await call<[string, string][]>("message_conversation", {
                  session: { provider, id, cwd },
                }),
              );
            } catch {
              warn("Conversation unavailable here. Open the original chat.");
            } finally {
              wait(false);
            }
          }}
        >
          {turns ? "Hide conversation" : "View conversation"}
        </button>
      </div>
      {turns && (
        <div className="co-turns">
          <small>
            Local preview ·{" "}
            {turns.length ? "Recent messages" : "No recent messages"}
          </small>
          {turns.map(([role, text], i) => (
            <p key={i}>
              <strong>
                {role === "user" ? "You" : agentName(undefined, provider)}
              </strong>{" "}
              {text}
            </p>
          ))}
        </div>
      )}
      {problem && <small role="alert">{problem}</small>}
    </div>
  );
}
const states = {
  pending: "Awaiting receipt",
  received: "Received",
  blocked: "Blocked",
  owner: "Needs you",
  review: "Needs review",
  accepted: "Accepted",
};

function correctionCount(t: Task): number {
  return t.correction ? (t.earlier_corrections?.length ?? 0) + 1 : 0;
}

function correctionLabel(n: number): string {
  return `${n} ${n === 1 ? "correction" : "corrections"}`;
}

function taskStatus(t: Task): string {
  const label = states[t.state];
  const n = correctionCount(t);
  if (!n) return label;
  if (t.state === "pending" || t.state === "received")
    return `Correction ${n} requested`;
  return `${label} · ${correctionLabel(n)}`;
}

export function MissionRecord({ branch }: { branch: Branch }) {
  const m = branch.room.mission;
  if (!m) return null;
  return <MissionBreakdown key={branch.key + "/" + m.id} branch={branch} m={m} />;
}

function MissionBreakdown({ branch: { room, group }, m }: { branch: Branch; m: Mission }) {
  const [selected, select] = useState<AgentId>();
  const { tasks: rows, agents } = missionWork(m, group);
  const focus = agents.find(a => a.id === selected && a.owned.length);
  const linked = agents.filter(a => a.linked).length;
  const writers = agents.filter(a => a.edits).length;
  if (group && !rows.length) return null;
  function timing(delivery: number) {
    const label = deliveryTiming(room.entries?.find(e => e.id === delivery));
    return label && <small>{label}</small>;
  }
  const corrections = rows.reduce((total, t) => total + correctionCount(t), 0);
  return (
    <section className="co-record" aria-label="Mission handoff">
      <div className="spread">
        <strong>{m.goal}</strong>
        <small>
          {m.state === "active" &&
          (room.paused ||
            room.team?.state === "stopped" ||
            room.team?.state === "limit")
            ? "Paused"
            : m.state}
        </small>
      </div>
      <small>
        {agentName(room, m.manager)} coordinates ·{" "}
        {rows.filter((t) => t.state === "accepted").length}/{rows.length}{" "}
        accepted{corrections > 0 && ` · ${correctionLabel(corrections)}`}
      </small>
      <div className="co-split" aria-label="Mission assignments">
        <div className="spread">
          <strong>Mission #{m.id} · {agents.length} agents</strong>
          <small>{linked} linked · {rows.length} tasks</small>
        </div>
        {agents.map(({ id, role, active, owned }) => {
          const task = active[0] ?? owned[0];
          const status = m.state === "active" && (room.paused || room.team?.state === "limit" || room.team?.state === "stopped") && (id === m.manager || active.length)
            ? "Paused" : id === m.manager
            ? m.state === "done" ? "Review complete" : m.state === "cancelled" ? "Cancelled" : "Coordinate and review"
            : !task ? (m.state === "active" ? "Awaiting assignment" : "No assignment")
            : active.length ? (m.state === "cancelled" ? "Cancelled" : states[task.state])
            : "Accepted";
          return (
            <button key={id} type="button" className="co-owner" aria-pressed={focus?.id === id}
              disabled={!owned.length} onClick={() => select(focus?.id === id ? undefined : id)}>
              <span><strong>{agentName(room, id)}</strong><small>{role} · {status}{active.length > 1 ? " · " + active.length + " open" : ""}</small></span>
              <span className="co-goal" title={owned.map(t => t.goal).join(" · ")}>
                {task ? task.goal : id === m.manager ? "Plan and verify" : "—"}
              </span>
              {owned.length > 0 && <span className="co-share">
                <span>{owned.length}/{rows.length} tasks</span>
                <meter min={0} max={rows.length} value={owned.length} aria-label="Assigned tasks" />
              </span>}
            </button>
          );
        })}
        <small>{!writers ? "No edit assignments" : writers === 1 ? "One assigned editor" : writers + " assigned editors"} · Each task counts once. Effort isn’t tracked.</small>
        {focus && <button className="link" onClick={() => select(undefined)}>Show all tasks</button>}
      </div>
      <details>
        <summary>Acceptance and workspaces</summary>
        <p>{m.acceptance}</p>
        <p>{m.constraints}</p>
        {m.manager_checks && <p>Manager checks · {m.manager_checks}</p>}
        <small>
          {m.allow_writes ? "Scoped edits" : "Read only"}
          {m.allow_corrections &&
            (m.repeat_corrections
              ? " · Corrections until goal met"
              : " · One correction per reviewer")}
        </small>
        {Object.entries(m.people).map(
          ([name, p]) =>
            p &&
            (!group || rows.some((t) => t.owner === name)) && (
              <p key={name}>
                <strong>{agentName(room, name as Seat)}</strong> · Workspace{" "}
                {p.workspace} ·{" "}
                {p.checkpoint ||
                  (p.received ? "Reconciling" : "Awaiting start")}
                {p.repo && (
                  <small>
                    {p.repo} / {p.branch} · {p.base}
                  </small>
                )}
                {p.dirty && p.checkpoint && <small>Local changes</small>}
              </p>
            ),
        )}
      </details>
      {(focus?.owned ?? rows).map((t) => (
        <details key={t.id}>
          <summary>
            <span>
              {agentName(room, t.owner)} · {t.goal}
            </span>
            <small>{m.state === "cancelled" && t.state !== "accepted" ? "Cancelled" : taskStatus(t)}</small>
          </summary>
          <small>
            #{t.id} · {t.stage || (t.write ? "Edit" : "Read only")} · Revision{" "}
            {t.revision}
            {t.group
              ? " · " +
                (room.subcrews?.find((g) => g.id === t.group)?.name ??
                  "Sub-crew #" + t.group)
              : ""}
          </small>
          {t.linked && timing(t.id)}
          {!!t.dependencies.length && (
            <p>After {t.dependencies.map((x) => "#" + x).join(", ")}</p>
          )}
          <p>{t.acceptance}</p>
          {t.correction &&
            [...(t.earlier_corrections ?? []), t.correction].map((round, i) => (
              <div key={round.delivery}>
                <p>
                  <strong>
                    {i ? "Evidence after correction " + i : "Original evidence"}
                  </strong>{" "}
                  {round.previous}
                </p>
                <p>
                  <strong>Correction {i + 1}</strong> {round.feedback}
                </p>
                {t.linked && timing(round.delivery)}
              </div>
            ))}
          {t.interface && <p>Interface · {t.interface}</p>}
          {[
            ["Report", t.report],
            ["Evidence", t.evidence],
            ["Review", t.review],
            ["Next", t.next],
          ].map(
            ([key, value]) =>
              value && (
                <p key={key}>
                  <strong>{key}</strong> {value}
                </p>
              ),
          )}
          {t.artifact && (
            <code>
              {t.artifact} @ {t.version}
            </code>
          )}
        </details>
      ))}
      {!group && m.result && <strong>{m.result}</strong>}
    </section>
  );
}
export function Coordination({
  branch,
  post,
  disabled,
}: Omit<Props, "room"> & { branch: Branch }) {
  const { room } = branch,
    m = room.mission;
  const [goal, setGoal] = useState(""),
    [criteria, setCriteria] = useState(""),
    [limits, setLimits] = useState("");
  const [workers, select] = useState<Seat[]>([]),
    [standby, defer] = useState<[Seat, number][]>([]),
    [helpers, allow] = useState<LinkedTarget[]>([]),
    [repeat, setRepeat] = useState<App[]>([]);
  const [corrections, setCorrections] = useState<
    "Off" | "Once" | "Until goal met"
  >("Off");
  const [checks, setChecks] = useState("");
  const [writes, enableWrites] = useState(false);
  const lead = room.members.find((p) => seat(p) === coordinator(room));
  const manager = lead && seat(lead);
  const remaining = room.members.filter((p) => seat(p) !== manager);
  const linked = linkedTargets(room).filter(
    ([id]) => !room.links?.find((l) => l.app === id)?.work?.current,
  );
  if (m?.state === "active")
    return (
      <div className="co-map">
        <MissionRecord branch={branch} />
        {(room.team?.state === "limit" || room.team?.state === "stopped") && (
          <button
            disabled={disabled}
            className="act"
            onClick={() => post(room, { action: "continue_work" })}
          >
            Continue mission
          </button>
        )}
        {room.team?.state === "active" && (
          <button
            className="act"
            disabled={disabled}
            onClick={() => post(room, { action: "stop_work" })}
          >
            Stop work
          </button>
        )}
        {m.tasks
          .filter((t) => t.state === "owner")
          .map((t) => (
            <form
              className="co-form"
              key={t.revision}
              onSubmit={async (e) => {
                e.preventDefault();
                const text = String(
                  new FormData(e.currentTarget).get("note") || "",
                ).trim();
                if (text && !disabled)
                  await post(room, {
                    action: "mission_note",
                    reply_to: t.revision,
                    text,
                  });
              }}
            >
              <label>
                {t.review}
                <input
                  required
                  maxLength={240}
                  placeholder="Reply to the manager"
                  name="note"
                />
              </label>
              <small>Tool approvals stay in the original app.</small>
              <button className="act" disabled={disabled}>
                Send clarification
              </button>
            </form>
          ))}
        {!!m.onDemand?.reviews.length && (
          <small>
            Fresh reviews ·{" "}
            {m.onDemand.reviews.map((k) => agentName(room, k)).join(", ")}
          </small>
        )}
        {remaining
          .filter((p) => !m.people[seat(p)])
          .map((p) => (
            <button
              className="act"
              key={seat(p)}
              disabled={
                disabled || !p.connected || (m.allow_writes && p.outdated)
              }
              onClick={() =>
                post(room, {
                  action: "extend_mission",
                  target: seat(p),
                  reply_to: m.id,
                })
              }
            >
              {m.onDemand?.chats.includes(seat(p))
                ? "On standby · Start "
                : "Start "}
              {agentName(room, seat(p))} now
            </button>
          ))}
        {Object.entries(m.people).map(
          ([name, p]) =>
            p &&
            !p.received &&
            !room.pendingStarts?.some((s) => seat(s) === name) && (
              <button
                key={name}
                disabled={disabled}
                className="act"
                onClick={() =>
                  post(room, {
                    action: "retry_mission",
                    reply_to: m.id,
                    target: name as Seat,
                  })
                }
              >
                Retry start · {agentName(room, name as Seat)}
              </button>
            ),
        )}
        {room.links?.map(
          (l) =>
            l.botHandle &&
            l.work?.current &&
            m.tasks.some(
              (t) =>
                t.linked &&
                (t.correction?.delivery ?? t.id) === l.work?.current?.id,
            ) &&
            (l.work.current.picked ? (
              <div key={l.app}>
                <small>
                  Grok Bot picked up
                  {l.work.current.pickupSeconds != null
                    ? " in " + l.work.current.pickupSeconds + "s"
                    : ""}{" "}
                  · Waiting for report
                </small>
                {(l.work.current.workingSeconds ?? 0) >= 60 && (
                  <details>
                    <summary>Report delayed · Follow up</summary>
                    <BotPrompt
                      disabled={disabled}
                      prompt={`Check only your existing Agent Crew task ${l.work.current.id}. If still pending, finish the review now using the original connection. Report one short line or a blocker. No new task, files, edits or approval changes.`}
                    />
                  </details>
                )}
              </div>
            ) : (
              <div key={l.app}>
                {l.botAutomatic && (
                  <small>
                    {l.work.current.wake === false
                      ? "Grok Bot delivery unconfirmed"
                      : l.work.current.wake
                        ? "Grok Bot notified · awaiting pickup"
                        : "Notifying Grok Bot…"}
                  </small>
                )}
                {l.botAutomatic ? (
                  <details>
                    <summary>Manual fallback</summary>
                    <BotPrompt
                      disabled={disabled}
                      prompt={botCheck(l.botHandle)}
                    />
                  </details>
                ) : (
                  <BotPrompt
                    disabled={disabled}
                    prompt={botCheck(l.botHandle)}
                  />
                )}
              </div>
            )),
        )}
        <details>
          <summary>End mission</summary>
          <button
            className="act"
            disabled={disabled}
            onClick={() =>
              post(room, { action: "end_mission", reply_to: m.id })
            }
          >
            Cancel remaining work
          </button>
        </details>
      </div>
    );
  const problem = !manager
    ? "Choose a paired chat as manager."
    : room.team && room.team.state !== "finished"
      ? "Finish the current task first."
      : room.delegate || room.agent_starts != null
        ? "Turn off separate agent starts and delegation first."
        : "";
  const ready =
    !!lead?.connected &&
    (!writes || !lead.outdated) &&
    workers.length > 0 &&
    workers.every((k) =>
      remaining.some(
        (p) => seat(p) === k && p.connected && (!writes || !p.outdated),
      ),
    ) &&
    standby.every(([k, since]) =>
      remaining.some(
        (p) =>
          seat(p) === k &&
          p.since === since &&
          p.connected &&
          (!writes || !p.outdated),
      ),
    ) &&
    repeat.every(
      (key) =>
        helpers.some(([k]) => k === key) &&
        room.links?.some((l) => l.app === key && l.automatic),
    ) &&
    helpers.every(([key, rev]) =>
      linked.some(([k, r]) => key === k && rev === r),
    );
  return (
    <details className="co-record">
      <summary>Coordinated mission</summary>
      {problem ? (
        <p>{problem}</p>
      ) : (
        manager && (
          <form
            className="co-form"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!ready || disabled) return;
              await post(room, {
                action: "begin_mission",
                target: manager,
                chat_targets: [manager, ...workers],
                linked_targets: helpers,
                standby,
                repeat_reviews: repeat,
                allow_writes: writes,
                manager_checks: checks.trim(),
                allow_corrections: corrections !== "Off" && helpers.length > 0,
                repeat_corrections:
                  corrections === "Until goal met" && helpers.length > 0,
                text: goal.trim(),
                tests: criteria.trim(),
                next: limits.trim(),
              });
            }}
          >
            <small>
              {agentName(room, manager)} coordinates and reviews. You keep
              approvals.
            </small>
            <label>
              Goal
              <input
                required
                maxLength={480}
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
              />
            </label>
            <label>
              Done when
              <input
                required
                maxLength={240}
                value={criteria}
                onChange={(e) => setCriteria(e.target.value)}
              />
            </label>
            <label>
              Constraints
              <input
                required
                maxLength={160}
                placeholder="Read only, no deployment…"
                value={limits}
                onChange={(e) => setLimits(e.target.value)}
              />
            </label>
            <label>
              Manager checks (optional)
              <input
                maxLength={220}
                placeholder="Folder, files and tests to run"
                value={checks}
                onChange={(e) => setChecks(e.target.value)}
              />
              {checks.trim() && (
                <small>
                  Uses existing approvals. File and test evidence required.
                </small>
              )}
            </label>
            <label>
              <input
                type="checkbox"
                checked={writes}
                onChange={(e) => enableWrites(e.target.checked)}
              />
              Allow edit assignments
            </label>
            <fieldset>
              <legend>Paired chats · start at least one worker now</legend>
              {remaining.map((p) => {
                const k = seat(p);
                const selected = workers.includes(k)
                  ? "now"
                  : standby.some(([id]) => id === k)
                    ? "later"
                    : "off";
                return (
                  <label className="co-choice" key={k}>
                    <span>
                      {agentName(room, k)}
                      <small>
                        {p.connected ? p.cwd : "Disconnected"}
                        {p.outdated && " · Read only"}
                      </small>
                    </span>
                    <select
                      aria-label={agentName(room, k) + " start"}
                      value={selected}
                      onChange={(e) => {
                        const mode = e.target.value;
                        select([
                          ...workers.filter((id) => id !== k),
                          ...(mode === "now" ? [k] : []),
                        ]);
                        const later = standby.filter(([id]) => id !== k);
                        if (mode === "later" && p.since != null)
                          later.push([k, p.since]);
                        defer(later);
                      }}
                    >
                      <option value="off">Off</option>
                      <option value="now" disabled={!p.connected}>
                        Start now
                      </option>
                      <option
                        value="later"
                        disabled={!p.connected || p.since == null}
                      >
                        When needed
                      </option>
                    </select>
                  </label>
                );
              })}
              {!!standby.length && (
                <small>
                  {agentName(room, manager)} can start these chats after kickoff.
                </small>
              )}
            </fieldset>
            {!!linked.length && (
              <fieldset>
                <legend>Read-only reviews</legend>
                {linked.map(([key, rev]) => {
                  const l = room.links!.find((l) => l.app === key)!;
                  const fresh =
                    l.automatic &&
                    ["devin", "antigravity"].includes(appProvider(key));
                  const selected = helpers.some(
                    ([k, r]) => k === key && r === rev,
                  );
                  return (
                    <label className="co-choice" key={key}>
                      <span>
                        {agentName(room, key)}
                        <small>
                          {fresh
                            ? "New local session"
                            : l.botAutomatic
                              ? "Automatic pickup"
                              : l.botHandle
                                ? "You send the draft"
                                : "Manual pickup"}
                        </small>
                      </span>
                      <select
                        aria-label={agentName(room, key) + " reviews"}
                        value={
                          !selected
                            ? "off"
                            : repeat.includes(key)
                              ? "repeat"
                              : "once"
                        }
                        onChange={(e) => {
                          const mode = e.target.value;
                          const chosen = helpers.filter(([k]) => k !== key);
                          if (mode !== "off") chosen.push([key, rev]);
                          allow(chosen);
                          setRepeat([
                            ...repeat.filter((k) => k !== key),
                            ...(mode === "repeat" && fresh ? [key] : []),
                          ]);
                          setCorrections("Off");
                        }}
                      >
                        <option value="off">Off</option>
                        <option value="once">One review</option>
                        {fresh && <option value="repeat">As needed</option>}
                      </select>
                    </label>
                  );
                })}
                {!!repeat.length && (
                  <small>
                    After accepting a review, {agentName(room, manager)} can
                    open a fresh session for a different task. Up to 12 tasks
                    across this mission.
                  </small>
                )}
                {helpers.length > 0 && (
                  <fieldset className="co-policy">
                    <legend>Read-only corrections</legend>
                    {(["Off", "Once", "Until goal met"] as const).map(
                      (mode) => (
                        <label key={mode}>
                          <input
                            type="radio"
                            name="corrections"
                            checked={corrections === mode}
                            onChange={() => setCorrections(mode)}
                          />
                          {mode}
                        </label>
                      ),
                    )}
                  </fieldset>
                )}
              </fieldset>
            )}
            {(!!repeat.length || !!standby.length) && (
              <small>Pausing, stopping or restarting clears on-demand starts.</small>
            )}
            {helpers.some(
              ([key, rev]) => !linked.some(([k, r]) => key === k && rev === r),
            ) && (
              <button
                type="button"
                className="act"
                onClick={() => {
                  allow([]);
                  setRepeat([]);
                  setCorrections("Off");
                }}
              >
                Connection changed · clear reviews
              </button>
            )}
            {writes &&
              (lead?.outdated ||
                remaining.some(
                  (p) =>
                    (workers.includes(seat(p)) ||
                      standby.some(([k]) => k === seat(p))) &&
                    p.outdated,
                )) && (
                <small>
                  Reload MCP for edit assignments or turn edits off.
                </small>
              )}
            <button
              className="act"
              type="submit"
              disabled={
                disabled ||
                !ready ||
                !goal.trim() ||
                !criteria.trim() ||
                !limits.trim()
              }
            >
              Start with {1 + workers.length} chats
            </button>
          </form>
        )
      )}
    </details>
  );
}
