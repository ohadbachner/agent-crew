import { useEffect, useRef, useState } from "react";
import { chatKey, chatLabel, panelThread, type Row } from "./activityModel";
import { agentName, entryName, isApp, providerOf, seat, type AgentId, type Recipient } from "./roomTeam";
import type { Room, Send } from "./Rooms";
import { harnessLogo } from "./logos";
import { AppName } from "./LinkedApps";
import { recipients, sharedFeed, scopes, type Branch, type tickets } from "./crewWorkspaceModel";
import { CrewIcon as Icon } from "./CrewIcon";

export const shelf = ["Crew", "Activity", "Chat", "Decisions", "Files"] as const;
export type Side = (typeof shelf)[number];
export type Post = (room: Room, action: Parameters<Send>[0]) => Promise<boolean>;
export function Face({ id, size = 22 }: { id: AgentId; size?: number }) {
  return isApp(id) ? <AppName target={id} iconOnly size={size} /> : harnessLogo(providerOf(id), size);
}
export function color(row: Row) {
  return { working: "blue", review: "amber", quiet: "sub", warn: "amber", done: "green" }[row.tone];
}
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
            </div>
          </div>
        );
      })}
    </div>
  );
}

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
}: Props) {
  const [targets, choose] = useState<Record<string, { id?: Recipient; session?: string }>>({});
  const [drafts, edit] = useState<Record<string, string>>({});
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
  const draftKey = focus && to ? JSON.stringify([scope, chatKey(focus.room, to)]) : "";
  const changed = !!target?.id && !to;
  const text = drafts[draftKey] ?? "";
  const feed =
    side === "Chat" && focus && to
      ? panelThread(focus.room, to).map((entry) => ({ branch: focus, entry }))
      : sharedFeed(nodes);
  const files = list.flatMap((b) =>
    b.room.members.flatMap((m) =>
      b.people.some((p) => p.id === seat(m)) ? m.files.map((path) => ({ b, path, id: seat(m) })) : [],
    ),
  );
  useEffect(() => {
    if (side === "Chat" && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [side, scope, to, feed.at(-1)?.entry.id, feed.length]);
  const enabled = focus && !focus.room.paused && options.length > 0 && (focus.group || options.length > 1);
  return (
    <aside id="orb-dock" aria-label="Crew sidebar">
      <div className="shelf">
        {shelf.map((s) => (
          <button key={s} aria-pressed={s === side} onClick={() => change(s)}>
            <Icon name={s} />
            {s}
          </button>
        ))}
      </div>
      <div className="panelbody">
        <div className="spread">
          <h2>{side}</h2>
          <small className="cut">{focus?.name ?? "All crews"}</small>
        </div>
        {side === "Chat" && focus && (
          <select
            aria-label="Chat audience"
            value={to ?? ""}
            onChange={(e) => {
              const id = e.target.value as Recipient;
              choose({ ...targets, [scope]: id ? { id, session: chatKey(focus.room, id) } : {} });
            }}
          >
            {(focus.group || !to) && <option value="">Shared activity · read only</option>}
            {options.map((t) => (
              <option key={t} value={t}>
                {chatLabel(focus.room, t)}
              </option>
            ))}
          </select>
        )}
        {side === "Chat" && !focus && (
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
        <div className="dockscroll stack" ref={scroll}>
          {side === "Crew" &&
            list.map((b) => (
              <div className="stack s" key={b.key}>
                <button className="textlink" onClick={() => select(b)}>
                  {b.room.goal}
                </button>
                {b.people.map((p) => (
                  <button className="listitem" key={p.id} onClick={() => inspect(b.room)}>
                    <Face id={p.id} />
                    <span className="grow">
                      <strong>{p.name}</strong>
                      <small>
                        {p.lead ? "Manager · " : ""}
                        {p.label}
                      </small>
                    </span>
                    <span className="signal" style={{ color: "var(--" + color(p) + ")" }} />
                  </button>
                ))}
                <button className="act" onClick={() => inspect(b.room)}>
                  Manage crew <Icon name="next" size={13} />
                </button>
              </div>
            ))}
          {side === "Decisions" &&
            (!decisions.length ? (
              <small>You’re all caught up.</small>
            ) : (
              decisions.map(({ branch, type, title }, i) => (
                <button className="listitem" key={i} onClick={() => inspect(branch.room)}>
                  <Icon name="lock" />
                  <span className="grow">
                    {title}
                    <small>
                      {type} · {branch.room.goal}
                    </small>
                  </span>
                  <Icon name="next" />
                </button>
              ))
            ))}
          {side === "Files" && (
            <>
              {list.map(
                (b) =>
                  b.room.brief && (
                    <button className="listitem" key={b.key} onClick={() => brief(b)}>
                      <Icon name="Files" />
                      <span>
                        MISSION.md<small>{b.room.goal}</small>
                      </span>
                    </button>
                  ),
              )}
              <small>Paths reported by agents</small>
              {!files.length && <small>No files reported yet.</small>}
              {files.map(({ b, path, id }, i) => (
                <button className="listitem" key={i} onClick={() => inspect(b.room)}>
                  <span>
                    {path}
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
              <div key={b.key} className="stack s">
                <button className="textlink" onClick={() => select(b)}>
                  {b.room.goal}
                </button>
                {b.people.map((p) => (
                  <div className="orbrow" key={p.id}>
                    <Face id={p.id} size={17} />
                    {p.name}
                    <small className="ml">{p.label}</small>
                  </div>
                ))}
              </div>
            ))}
          {(side === "Chat" || side === "Activity") && (
            <Feed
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
        {side === "Chat" &&
          focus &&
          (!enabled ? (
            <small>{focus.room.paused ? "Sharing paused" : "No connected chat recipients"}</small>
          ) : !to ? (
            <small>
              {changed
                ? "Recipients changed. Choose who should receive your message."
                : "Sub-crews share the parent’s chat. Choose a member to write privately."}
            </small>
          ) : (
            <form
              className="compose"
              onSubmit={async (e) => {
                e.preventDefault();
                if (!busy && text.trim() && (await post(focus.room, { action: "message", target: to, text })))
                  edit((d) => ({ ...d, [draftKey]: "" }));
              }}
            >
              <textarea
                key={draftKey}
                aria-label="Message"
                placeholder={"Message " + chatLabel(focus.room, to) + "…"}
                disabled={busy}
                value={text}
                onChange={(e) => {
                  if (!target) choose({ ...targets, [scope]: { id: to, session: chatKey(focus.room, to) } });
                  edit({ ...drafts, [draftKey]: e.target.value });
                }}
              />
              <div className="spread">
                <small>{to === "both" || isApp(to) ? "Shared with crew" : "Private message"}</small>
                <button
                  type="submit"
                  aria-label="Send message"
                  className="act primary"
                  disabled={busy || !text.trim()}
                >
                  <Icon name="up" />
                </button>
              </div>
            </form>
          ))}
      </div>
    </aside>
  );
}
