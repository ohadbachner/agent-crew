import { mention } from "./mention";
import { useEffect, useRef, useState } from "react";
import { chatKey, chatLabel, panelThread, type Row } from "./activityModel";
import { reviewStatus, agentName, entryName, isApp, providerOf, seat, type AgentId, type Recipient } from "./roomTeam";
import type { Room, Send } from "./Rooms";
import { harnessLogo } from "./logos";
import { AppName } from "./LinkedApps";
import { recipients, sharedFeed, scopes, type Branch, type tickets } from "./crewWorkspaceModel";
import { invalidTask } from "./roomChatWork";
import { responsibility } from "./missionSummary";
import { CrewIcon as Icon } from "./CrewIcon";
import "./missionDock.css";

export const shelf = ["Crew", "Activity", "Chat", "Decisions", "Files"] as const;
export type Side = (typeof shelf)[number];
export type Post = (room: Room, action: Parameters<Send>[0]) => Promise<boolean>;
export function Face({ id, size = 22 }: { id: AgentId; size?: number }) {
  return isApp(id) ? <AppName target={id} iconOnly size={size} /> : harnessLogo(providerOf(id), size);
}
export function color(row: Row) {
  return { working: "blue", review: "amber", quiet: "sub", warn: "amber", done: "green" }[row.tone];
}
// Shared with the Runs page. The dock renders its own compact variant below.
export function Feed({ events, visit }: { events: ReturnType<typeof sharedFeed>; visit: (b: Branch) => void }) {
  return (
    <div className="messages">
      {!events.length && <small>No messages in this view yet.</small>}
      {events.map(({ entry: e, branch: b }) => {
        const id = e.app ?? e.from;
        return (
          <div className={"log" + (id === "you" ? " mine" : "")} key={b.room.id + ":" + e.id}>
            {id !== "crew" && id !== "you" && <Face id={id} size={19} />}
            <div className="grow">
              <button className="stamp" onClick={() => visit(b)}>
                {b.room.goal} · {new Date(e.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
              </button>
              <strong>{entryName(b.room, id, e.id)}</strong>
              {e.to !== "both" && e.to !== "you" && e.from !== "you" && (
                <small> → {entryName(b.room, e.to, e.id)}</small>
              )}
              <p dir="auto">
                {e.text}
                {e.image && " · Image in crew"}
              </p>
              {e.kind === "review" && <small>Review · {reviewStatus(b.room, e)}</small>}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function Lines({
  events,
  visit,
  crews,
}: {
  events: ReturnType<typeof sharedFeed>;
  visit: (b: Branch) => void;
  crews: boolean;
}) {
  return (
    <div className="md-feed">
      {!events.length && <small>No messages in this view yet.</small>}
      {events.map(({ entry: e, branch: b }) => {
        const id = e.app ?? e.from;
        return (
          <div className={"md-msg" + (id === "you" ? " mine" : "")} key={b.room.id + ":" + e.id}>
            {id !== "crew" && id !== "you" && <Face id={id} size={20} />}
            <div className="md-msgbody">
              <div className="md-msghead">
                <strong className="cut">{entryName(b.room, id, e.id)}</strong>
                {e.to !== "both" && e.to !== "you" && e.from !== "you" && (
                  <small className="cut">→ {entryName(b.room, e.to, e.id)}</small>
                )}
                <time dateTime={new Date(e.at).toISOString()}>
                  {new Date(e.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                </time>
              </div>
              {crews && (
                <button className="md-crewlink" onClick={() => visit(b)}>
                  {b.name}
                </button>
              )}
              <p dir="auto">
                {e.text}
                {e.image && " · Image in crew"}
              </p>
              {e.kind === "review" && <small>Review · {reviewStatus(b.room, e)}</small>}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// Unsent drafts and the audience chosen for each crew live for the app
// session, so they survive crew switches, tab switches and dock remounts.
// A draft is keyed by crew scope plus the exact audience/session it was
// written for; it is never shown for a different audience unless the user
// explicitly re-chooses one after a recipient change.
type Target = { id?: Recipient; session?: string };
const memory: { targets: Record<string, Target>; drafts: Record<string, string> } = { targets: {}, drafts: {} };
export function resetDockMemory() {
  memory.targets = {};
  memory.drafts = {};
}
const slot = (scope: string, session: string) => JSON.stringify([scope, session]);

type Props = {
  nodes: Branch[];
  focus?: Branch;
  side: Side;
  change: (s: Side) => void;
  select: (b: Branch) => void;
  decisions: ReturnType<typeof tickets>;
  inspect: (r: Room) => void;
  brief: (b: Branch) => void;
  post: Post;
  busy: boolean;
  manage?: (b: Branch, id?:AgentId) => void;
  addAgent?: (b: Branch) => void;
};
export function WorkspaceDock({
  nodes,
  focus,
  side,
  change,
  select,
  decisions,
  inspect,
  brief,
  post,
  busy,
  manage,
  addAgent,
}: Props) {
  const [targets, setTargets] = useState(memory.targets);
  const [drafts, setDrafts] = useState(memory.drafts);
  const choose = (next: Record<string, Target>) => {
    memory.targets = next;
    setTargets(next);
  };
  const edit = (next: Record<string, string>) => {
    memory.drafts = next;
    setDrafts(next);
  };
  const scroll = useRef<HTMLDivElement>(null);
  const list = scopes(nodes);
  const options = focus ? recipients(focus) : [];
  const scope = focus?.key ?? "";
  const target = targets[scope];
  const to =
    focus && target
      ? target.id && options.includes(target.id) && target.session === chatKey(focus.room, target.id)
        ? target.id
        : undefined
      : !focus?.group
        ? "both"
        : undefined;
  const draftKey = focus && to ? slot(scope, chatKey(focus.room, to)) : "";
  const changed = !!target?.id && !to;
  // Never transfer text into a different audience when a session changes.
  const heldKey = changed && target?.session ? slot(scope, target.session) : "";
  const held = heldKey ? (drafts[heldKey] ?? "") : "";
  const text = drafts[draftKey] ?? "";
  const bytes = new TextEncoder().encode(text.trim()).length;
  const route = focus && to ? mention(focus.room, options, to, text) : undefined;
  const issue = route?.error || (
    bytes > 1000
      ? (bytes - 1000).toLocaleString() + " bytes over the 1,000-byte limit"
      : /[\r\n]/.test(text.trim())
        ? "Use one line."
        : invalidTask(text.trim())
          ? "Check for credentials or hidden characters."
          : "");
  const feed =
    side === "Chat" && focus && to
      ? panelThread(focus.room, to).map((entry) => ({ branch: focus, entry }))
      : sharedFeed(nodes);
  const files = list.flatMap((b) => [
    ...(b.room.mission?.tasks ?? [])
      .filter((t) => t.artifact && nodes.some((n) => n.room === b.room && (!n.group || n.group.id === t.group)))
      .map((t) => ({ b, path: t.artifact + " @ " + t.version, id: t.owner })),
    ...b.room.members.flatMap((m) =>
      b.people.some((p) => p.id === seat(m)) ? m.files.map((path) => ({ b, path, id: seat(m) })) : [],
    ),
  ]);
  useEffect(() => {
    if (side === "Chat" && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [side, scope, to, feed.at(-1)?.entry.id, feed.length]);
  const enabled = focus && !focus.room.paused && options.length > 0 && (focus.group || options.length > 1);
  const writing = !!(focus && enabled && to);
  const faces = (focus ? focus.people : list.flatMap((b) => b.people)).slice(0, 5);
  const extra = (focus ? focus.people.length : list.reduce((n, b) => n + b.people.length, 0)) - faces.length;
  const note = !focus
    ? ""
    : !enabled
      ? focus.room.paused
        ? "Sharing paused"
        : "No connected chat recipients"
      : changed
        ? "Recipients changed. Choose who should receive your message." +
          (held.trim() ? " Draft kept with its original recipients." : "")
        : "Sub-crews share the parent’s chat. Choose a member to write privately.";
  return (
    <aside id="orb-dock" aria-label="Crew sidebar">
      <div className="md-tabs">
        {shelf.map((s) => (
          <button
            key={s}
            aria-pressed={s === side}
            title={s === "Decisions" && decisions.length ? decisions.length + " waiting" : undefined}
            onClick={() => change(s)}
          >
            <span className="md-tabicon">
              <Icon name={s} size={16} />
              {s === "Decisions" && decisions.length > 0 && <i className="md-dot" aria-hidden="true" />}
            </span>
            {s}
          </button>
        ))}
      </div>
      <div className="md-body">
        <div className="md-head">
          <div className="md-title">
            <h2>{side === "Chat" ? "Crew chat" : side}</h2>
            {(side !== "Chat" || !focus || focus.group) && (
              <small className="cut">{focus?.name ?? "All crews"}</small>
            )}
          </div>
          {faces.length > 0 && (
            <span className="md-faces" title={focus?.name ?? "All crews"}>
              {faces.map((p, i) => (
                <Face id={p.id} size={16} key={p.id + i} />
              ))}
              {extra > 0 && <small>+{extra}</small>}
            </span>
          )}
        </div>
        <div className="md-scroll" ref={scroll}>
          {!list.length && (side === "Crew" || side === "Activity") && (
            <small>Choose a crew to see its agents.</small>
          )}
          {side === "Crew" &&
            list.map((b) => (
              <section className="md-group" key={b.key}>
                <button className="md-crewlink" onClick={() => select(b)}>
                  {b.name}
                </button>
                {b.people.map((p) => (
                  <button
                    className="md-row"
                    key={p.id}
                    onClick={() => (manage ? manage(b, p.id) : inspect(b.room))}
                  >
                    <Face id={p.id} size={22} />
                    <span className="md-grow">
                      <strong className="cut">{p.name}</strong>
                      <small className="cut" title={responsibility(b, p)}>
                        {responsibility(b, p) || (p.lead ? "Manager" : "")}
                      </small>
                    </span>
                    <span className="md-state" style={{ color: "var(--" + color(p) + ")" }}>
                      <i />
                      {p.label}
                    </span>
                  </button>
                ))}
                <div className="md-actions">
                  {addAgent && (
                    <button className="md-link" onClick={() => addAgent(b)}>
                      <Icon name="plus" size={13} /> Add agent
                    </button>
                  )}
                  <button className="md-link quiet" onClick={() => (manage ? manage(b) : inspect(b.room))}>
                    Manage crew <Icon name="next" size={12} />
                  </button>
                </div>
              </section>
            ))}
          {side === "Decisions" &&
            (!decisions.length ? (
              <small>You’re all caught up.</small>
            ) : (
              decisions.map(({ branch, type, title }, i) => (
                <button
                  className="md-decision"
                  key={i}
                  onClick={() =>
                    type === "Mission question" && manage
                      ? manage(
                          nodes.find((n) => n.room === branch.room && !n.group) ?? { ...branch, group: undefined },
                        )
                      : inspect(branch.room)
                  }
                >
                  <Icon name="Decisions" size={16} />
                  <span className="md-grow">
                    <strong>{title}</strong>
                    <small>
                      {type} · {branch.room.goal}
                    </small>
                  </span>
                  <span className="md-review">Review</span>
                </button>
              ))
            ))}
          {side === "Files" && (
            <>
              {list.map(
                (b) =>
                  b.room.brief && (
                    <button className="md-row" key={b.key} onClick={() => brief(b)}>
                      <Icon name="Files" size={16} />
                      <span className="md-grow">
                        <strong>MISSION.md</strong>
                        <small>{b.room.goal}</small>
                      </span>
                    </button>
                  ),
              )}
              <small className="md-label">Paths reported by agents</small>
              {!files.length && <small>No files reported yet.</small>}
              {files.map(({ b, path, id }, i) => (
                <button className="md-row" key={i} onClick={() => inspect(b.room)}>
                  <Face id={id} size={18} />
                  <span className="md-grow">
                    <span className="md-path">{path}</span>
                    <small>
                      {b.room.goal} · {agentName(b.room, id)}
                    </small>
                  </span>
                </button>
              ))}
            </>
          )}
          {side === "Activity" &&
            list.map((b) => (
              <section key={b.key} className="md-group">
                <button className="md-crewlink" onClick={() => select(b)}>
                  {b.name}
                </button>
                {b.people.map((p) => (
                  <div className="md-row static" key={p.id}>
                    <Face id={p.id} size={18} />
                    <strong className="cut md-grow">{p.name}</strong>
                    <span className="md-state" style={{ color: "var(--" + color(p) + ")" }}>
                      <i />
                      {p.label}
                    </span>
                  </div>
                ))}
              </section>
            ))}
          {(side === "Chat" || side === "Activity") && (
            <Lines
              crews={list.length > 1}
              events={
                side === "Chat"
                  ? feed
                  : feed
                      .filter(({ entry }) => !["message", "say", "reply", "linked_reply"].includes(entry.kind))
                      .reverse()
              }
              visit={select}
            />
          )}
        </div>
        {side === "Chat" && (
          <form
            className="md-compose"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!writing || !focus || !to || !route || busy || issue || !text.trim()) return;
              const sent = text;
              if (
                (await post(focus.room, { action: "message", target: route.to, text: sent })) &&
                memory.drafts[draftKey] === sent
              ) {
                edit({ ...memory.drafts, [draftKey]: "" });
                if (route.to !== to && memory.targets[scope] === target)
                  choose({ ...memory.targets, [scope]: { id: route.to, session: chatKey(focus.room, route.to) } });
              }
            }}
          >
            {writing && focus && to ? (
              <textarea
                key={draftKey}
                aria-label="Message"
                placeholder={to === "both" ? "Message or @agent…" : "Message " + agentName(focus.room, to) + "…"}
                disabled={busy}
                value={text}
                onChange={(e) => {
                  if (!target) choose({ ...targets, [scope]: { id: to, session: chatKey(focus.room, to) } });
                  edit({ ...drafts, [draftKey]: e.target.value });
                }}
              />
            ) : (
              focus && (
                <small className="md-note" role="status">
                  {note}
                  {focus.room.paused && !focus.room.setup && !focus.room.invitation && (
                    <button type="button" className="textlink" disabled={busy} onClick={() => void post(focus.room, {action: focus.room.members.some(m => m.connected === false) ? "reconnect" : "resume"})}>
                      {focus.room.members.some(m => m.connected === false) ? "Reconnect agents" : "Resume crew"}
                    </button>
                  )}
                </small>
              )
            )}
            {writing && !issue && route?.hint && <small role="status">{route.hint}</small>}
            {writing && issue && (
              <small role="alert" style={{ color: "var(--amber)" }}>
                {issue}
              </small>
            )}
            <div className="md-composefoot">
              {focus ? (
                <select
                  aria-label="Chat audience"
                  value={to ?? ""}
                  onChange={(e) => {
                    const id = e.target.value as Recipient;
                    const session = id ? chatKey(focus.room, id) : "";
                    choose({ ...targets, [scope]: id ? { id, session } : {} });
                  }}
                >
                  {(focus.group || !to) && <option value="">Shared activity · read only</option>}
                  {options.map((t) => (
                    <option key={t} value={t}>
                      {chatLabel(focus.room, t)}
                    </option>
                  ))}
                </select>
              ) : (
                <select
                  aria-label="Choose chat"
                  value=""
                  onChange={(e) => select(nodes.find((n) => n.key === e.target.value)!)}
                >
                  <option value="" disabled>
                    Choose a crew to write…
                  </option>
                  {list.map((b) => (
                    <option key={b.key} value={b.key}>
                      {b.name}
                    </option>
                  ))}
                </select>
              )}
              {writing && to && (
                <>
                  <small className="md-privacy">
                    {!route?.hint && (to === "both" || isApp(to) ? "Shared with crew" : "Private message")}
                  </small>
                  <button
                    type="submit"
                    aria-label="Send message"
                    className="md-send"
                    disabled={busy || !!issue || !text.trim()}
                  >
                    <Icon name="up" size={15} />
                  </button>
                </>
              )}
            </div>
          </form>
        )}
      </div>
    </aside>
  );
}
