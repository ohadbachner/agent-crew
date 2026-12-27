import { CrewWorkspace } from "./CrewWorkspace";
import { usePanelChat } from "./usePanelChat";
import { ActivityPanel } from "./ActivityPanel";
import {GrokBot} from "./DirectApps";
import { ComposerTask } from "./ComposerTask";
import { DeleteCrew, TrashIcon, isMerging, mergeWait } from "./DeleteCrew";
import { CrewSplit } from "./CrewSplit";
import { Subcrews, type Subcrew, type GroupEdit } from "./Subcrews";
import {defaultPlan, planError, type Plan} from "./pipelineView";
import {PlanFields} from "./RoomPlan";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { call, isMock, pollCrew, type RoomRequest } from "./api";
import { harnessLogo } from "./logos";
import { Button } from "./affect/button";
import { redact } from "./privacy";
import { createDrafts } from "./roomDrafts";
import { linkedNames, linkedTargets, startAction, workLabel, type StartAction, type LinkedTarget } from "./linkedWork";
import { chatIntent, startProblem, type ChatIntent } from "./roomChatWork";
import { activityByChat, connectionLabel, localChat, sharedAssignment, workReport } from "./roomWork";
import { AttachButton, AttachmentPreview, Screenshot, attachments, useAttachment, type RoomImage } from "./RoomImages";
import { ReviewSetup, Reviews, type Request } from "./Reviews";
import type { Agent } from "./types";
import "./rooms.css";
import { Now, StartWork } from "./RoomStart";
import { RoomMerges, type MergeDecision, type MergeRequest } from "./RoomMerges";
import { reviewContext } from "./ReviewPeople";
import { AutomaticApprovals } from "./AutomaticTasks";
import { TaskAllowances } from "./TaskApproval";
import { AgentStarts, type AgentStartEdit } from "./AgentStarts";
import { RoomPipeline } from "./RoomPipeline";
import { TrackerStatus, type Tracking } from "./LinearTracking";
import { Copy, AppName, apps, appIds, useReadyApps, type App } from "./LinkedApps";
import { FirstCrewGuide } from "./FirstCrewGuide";
import { InviteApps, chatState, latestLinkedReports, linkedReceipts, linkCardRevision, type AppLink, type LinkEdit } from "./RoomLinks";
import { MissionBrief, type Brief, type PlanEdit } from "./MissionBrief";
import { currentPipeline, type Pipeline } from "./pipelineView";

import { audience, draftKey, draftKeys, names, openRequests, providerOf, recipientSessions, requestIds, seat, type Provider, type Seat, type Target, type Recipient, chatLinks, isApp, recipientName } from "./roomTeam";
import {agentName, entryName, managerChoice, coordinator, type Aliases, type Lead, type AgentId} from "./roomTeam";
import {appProvider} from "./appNames";
import {Leadership, Roster, TeamSettings, suggestedNames, type RosterEdit} from "./Roster";
type Chat = { provider: Provider; id: string; cwd: string };
type Member = Chat & { name?: Seat; since?: number; next?: string; tests?: string; done?: boolean; connected?: boolean; outdated?: boolean; progress: string; task: string; files: string[]; excluded: string[] };
type Entry = { id: number; from: Seat | "you" | "crew"; to: Target | "you"; text: string; at: number; kind: string; delivery: string; reply_to?: number | null; fetched_by?: (Seat | App)[]; app?: App; image?: RoomImage };
export type Room = {
  id: string; goal: string; manager: Seat | "you"; lead?: Lead|null; coordinator?:AgentId|null; aliases?:Aliases; queuedSeats?:Seat[]; chat_only?: boolean; pending_apps?: App[]; members: Member[]; entries: Entry[];
  architect: Chat | null; architect_code: string | null; delegate: boolean; agent_starts?: number|null; conflicts: string[];
  paused: boolean; user_paused?: boolean; pending: number | null;
  requests?: number[];
  mergeRequests?: MergeRequest[];
  plan?: Plan | null;
  pipeline?: Pipeline | null;
  brief?: Brief;
  links?: AppLink[];
  automaticApps?: App[];
  chatAudience?: string[][];
  subcrews?: Subcrew[];
  tracking?: Tracking | null;
  team?: { state: "active" | "limit" | "stopped" | "finished"; messagesLeft: number; parts: {name: Seat; entry: number; done: boolean}[] } | null;
  helperInvite?: { provider:Provider; alias:string; seat:Seat; code: string; expiresInSeconds: number } | null;
  pendingStarts?: {entry:number; provider:Provider; name?:Seat; secondsLeft:number}[];
  setup?: Partial<Record<Provider, string>> & { expiresInSeconds: number };
  invitation?: { code: string; expiresInSeconds: number };
};
type Snapshot = { command: string; rooms: Room[]; storageWarning?: string | null };
type Action = import("./panelMission").PanelMission | AgentStartEdit | RosterEdit | GroupEdit | LinkEdit | MergeDecision | PlanEdit | { action: "pause" | "resume" | "reconnect" } |
  { action: "stop_work" | "continue_work" | "invite_helper" | "revoke_helper" } |
  { action: "remove_helper"; target: Seat } |
  { action: "invite_architect" | "remove_architect" | "delegate" | "revoke" } |
  StartAction |
  { action:"set_plan"; plan:Plan } |
  { action:"close_work"; reply_to:number } |
  { action:"cancel_start"; target:Seat; reply_to:number } |
  { action: "task"; text: string; target: Seat } |
  { action: "manager"; target: Seat } |
  { action: "cancel" | "remove_image"; reply_to: number } |
  { action: "message"; text: string; target: Recipient; image?: string } |
  { action: "handoff"; file: string; target: Seat };
export type Send = (action: Action) => Promise<void>;
type Post = (action: Action) => Promise<boolean>;
const kinds: Record<string, string> = { linked_work:"New task", subcrew:"Subcrew plan", linked_update:"Linked app report", linked_reply:"Reply", link_chat:"Linked app chat", roadmap: "Roadmap", merge: "Merge decision", assign: "Assignment", review: "Review requested", ask: "Question", reply: "Reply", update: "Progress", handoff: "File handoff", task: "Task", work: "Start work", cancel: "Closed", overlap: "File conflict", roles: "Roles", observer: "Architect" };
const receipts: Record<string, string> = {
  sending: "Sending notice…", room: "Only in this crew", inbox: "Claude inbox", queued: "Queued in Codex",
  unconfirmed: "Notice unconfirmed",
};

export { instructions } from "./LinkedApps";

export type Create = (goal: string, manager: Provider, plan:Plan | null, primary: Provider[], linked: App[], extras:Seat[], aliases:Aliases, lead:Lead) => Promise<string>;
const providers = ["codex", "claude"] as const;

export function Start({ create, cancel, storageWarning }: { create: Create; cancel?: () => void; storageWarning?: string | null }) {
  const ready = useReadyApps();
  const [primary, select] = useState<Provider[]>([...providers]);
  const [linked, include] = useState<App[]>([]);
  const work = primary.length === 2;
  const unavailable = linked.some(a => !ready.includes(appProvider(a)));
  const [manager, choose] = useState<Lead>("auto");
  const [extras, extra] = useState<Seat[]>([]);
  const [aliases, rename] = useState<Aliases>(suggestedNames);
  const count = primary.length + linked.length + extras.length;
  const [plan,design]=useState(defaultPlan);
  const chosen = [...primary,...extras,...linked];
  const lead = manager==="auto" || manager==="none" || chosen.includes(manager) ? manager : "none";
  const roster = Object.fromEntries(chosen.map(id=>[id,aliases[id]?.trim()??""]));
  const visiblePlan = {...plan,roles:Object.fromEntries(chosen.flatMap(id=>plan.roles?.[id]?[[id,plan.roles[id]]]:[])),stages:plan.stages.map(s=>s.lead==="team" || chosen.includes(s.lead) ? s : {...s,lead:"team" as const})};
  const [goal, change] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const invalid = redact(goal) !== goal || new TextEncoder().encode(goal.trim()).length > 160;
  const blocked = busy || invalid || !count || unavailable || !!planError(visiblePlan) || !goal.trim();
  return <form className="rm-start rm-create" onSubmit={async e => {
    e.preventDefault();
    if (blocked) return;
    setBusy(true);
    setError("");
    try { await create(goal.trim(), lead==="claude" ? "claude" : "codex", visiblePlan, primary, linked, extras, roster, lead); }
    catch (e) { setError(typeof e === "string" ? e : "Check your crew list before trying again."); }
    finally { setBusy(false); }
  }}>
    <h2>New crew</h2>
    <label className="rm-field">Crew goal
      <input value={goal} disabled={busy} onChange={e => change(e.target.value)} placeholder="e.g. Review the checkout redesign" maxLength={160} required />
    </label>
    {invalid && <p role="alert">Use a shorter goal without credentials.</p>}
    <fieldset className="rm-roster" disabled={busy}>
      <legend>Agents <span aria-live="polite">{count} selected</span></legend>
      <div>
        {providers.map(p => <label key={p}>
          {harnessLogo(p,19)}{names[p]}
          <input type="checkbox" checked={primary.includes(p)} onChange={e =>
            {select(e.target.checked ? [...primary,p] : primary.filter(x => x!==p)); if(!e.target.checked) extra(extras.filter(id=>providerOf(id)!==p));}}/>
        </label>)}
        {appIds.map(a => <label key={a}>
          <AppName target={a} size={19}/>
          {!ready.includes(a) && !linked.includes(a) && <small>Set up</small>}
          <input type="checkbox" checked={linked.includes(a)} disabled={!ready.includes(a) && !linked.includes(a)}
            onChange={e => include(e.target.checked ? [...linked,a] : linked.filter(x => appProvider(x)!==a))}/>
        </label>)}
      </div>
      {ready.length < appIds.length && <small>Set up more apps in Settings → Linked apps.</small>}
      {unavailable && <p role="alert">Reconnect the unavailable apps in Settings or deselect them.</p>}
    </fieldset>
    {!count ? <p role="status">Choose at least one agent.</p> : !work &&
      <p className="rm-mode" role="status">{linked.length ? "Give linked apps tasks directly. The paired approval pipeline is off." :
        "Chat only. Choose both Codex and Claude Code to start work together."}</p>}
    {!!count && <FirstCrewGuide paired={work} linked={linked.length>0} devin={linked.includes("devin")}/>}
    {!!count && <details className="rm-customize" open={!!planError(visiblePlan) || undefined}>
      <summary>Names, manager and pipeline</summary>
      <Roster ids={chosen} aliases={aliases} rename={rename} disabled={busy} toggle={id=>{
        if(isApp(id)) include(linked.includes(id)?linked.filter(a=>a!==id):[...linked,id]);
        else extra(extras.includes(id)?extras.filter(s=>s!==id):[...extras,id]);
      }}/>
      <Leadership ids={chosen} aliases={aliases} selected={lead} choose={choose} disabled={busy}/>
      <PlanFields plan={visiblePlan} ids={chosen} aliases={aliases} change={design} disabled={busy}/>
    </details>}
    <div className="rm-actions">
      <Button type="submit" disabled={blocked}>Create crew</Button>
      {cancel && <Button variant="ghost" disabled={busy} onClick={cancel}>Cancel</Button>}
    </div>
    {error && <div className="rm-alert" role="alert">{error}</div>}
    <p className="rm-note">{!storageWarning && "Saved on this Mac until you delete the crew or don’t use it for 7 days. "}Each provider can process shared content and use quota.</p>
  </form>;
}

export function Invitations({ room }: {room: Room}) {
  const remaining = room.setup?.expiresInSeconds ?? room.invitation?.expiresInSeconds;
  const first = room.members[0];
  const other = first?.provider === "codex" ? "claude" : "codex";
  return <section className="rm-start">
    <div><h3>{room.chat_only ? "Connect your chat" : first ? "Waiting for " + agentName(room,other) : "Connect your two chats"}</h3>
      <p>{room.chat_only ? "Paste the invitation into a fresh chat in this project." : first ? "Paste the remaining invitation into a fresh chat in the folder above." :
        "Paste each invitation into a fresh chat in the same project folder."}</p>
    </div>
    {!!room.queuedSeats?.length && <p>Extra chat invitations follow one at a time after setup.</p>}
    {!!room.pending_apps?.length && <p>Invitations for {room.pending_apps.map(a=>agentName(room,a)).join(", ")} will appear when {room.chat_only ? "this chat joins" : "both chats join"}.</p>}
    <div className="rm-tickets">{providers.filter(p=>!room.chat_only || room.setup?.[p]).map(p => {
      const member = room.members.find(m => m.provider === p);
      const code = room.setup?.[p] ?? (p === other && room.invitation?.code);
      const join = "Join Agent Crew " + code;
      return <div className="rm-ticket" key={p}>
        <div className="rm-actions">{harnessLogo(p,20)}<strong>{agentName(room,p)}</strong>
          <small>{room.chat_only ? "Chat only" : managerChoice(room) === p ? "Manager" : "Member"}</small>
        </div>
        {member ? <span className="rm-joined">✓ Joined · {member.id.slice(-6)}</span> :
          code ? <div className="rm-actions">
            <code>{join}</code><Copy value={join} label={first ? "Copy invitation" : "Copy for " + agentName(room,p)}/>
          </div> : <small>Waiting for the invitation…</small>}
      </div>;
    })}</div>
    <small>{remaining != null && <>Single use · {Math.max(1, Math.ceil(remaining / 60))} min left · </>}Each chat can join one crew.</small>
  </section>;
}

function Link() {
  return <div className="rm-link" aria-hidden="true">
    <svg width="17" height="17" viewBox="0 0 24 24" strokeWidth="2" strokeLinecap="round" stroke="currentColor" fill="none">
      <path d="m9 15 6-6M11 6l2.5-2.5a5 5 0 0 1 7 7L18 13M13 18l-2.5 2.5a5 5 0 0 1-7-7L6 11" />
    </svg>
  </div>;
}

type WorkProps = { room: Room; post: Post; disabled: boolean };

function Person({ member: m, agents, room, post, disabled, shared, inActivity }: WorkProps & { member: Member; agents: Agent[]; shared: boolean; inActivity: boolean }) {
  const key = seat(m);
  const agent = localChat(m, agents);
  const latest = agent?.files.at(-1);
  const pickup = room.pendingStarts?.find(s => seat(s) === key);
  const report = workReport(room, m);
  const name = agentName(room,key);
  const request = openRequests(room).find(e => e.to === key);
  const incoming = request && (request.kind === "review" || request.kind === "ask") ? request : null;
  const draft = tasks.useDraft(room.id, draftKey(room, key), "fixed");
  const [removing, remove] = useState(false);
  const [editing, edit] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const closeEditor = () => {
    edit(false);
    requestAnimationFrame(() => trigger.current?.focus());
  };
  const action = draft.text ? "Continue draft" : m.task ? "Change task" : "Assign task";
  const [expanded, expand] = useState(false);
  const invalid = new TextEncoder().encode(draft.text.trim()).length > 1000 || redact(draft.text) !== draft.text;
  const tracked=room.pipeline?.source==="named" && room.pipeline.state==="active" && room.pipeline.people?.find(p=>p.name===key);
  const headline = shared ? "" : (tracked ? room.pipeline?.title : m.task) || (incoming ? (incoming.kind === "review" ? "Review for " : "Question from ") + agentName(room,incoming.from) : "");
  const excerpt = report?.entry ?? incoming;
  const date = excerpt && new Date(excerpt.at);
  const label = report?.label ?? (incoming?.kind === "review" ? "Review request" : "Open question");
  return <section className="rm-person" aria-label={name + " work"}>
    <header>{harnessLogo(m.provider, 23)}
      <strong>{name}</strong>
      <small>{room.chat_only ? "Chat only" : coordinator(room) === key ? "Manager" : "Worker"}</small>
      {(tracked ? tracked.done : m.done) && !pickup && <span className="rm-state" data-tone="ok">Reported done</span>}
      {pickup && <Button variant="secondary" size="sm" disabled={disabled} aria-label={"Cancel start for "+name}
        onClick={()=>post({action:"cancel_start", target:key, reply_to:pickup.entry})}>Cancel start</Button>}
    </header>
    <div className="rm-work-body">
      {headline ? <h3 className={expanded ? "" : "rm-progress"}>{headline}</h3> :
        !excerpt && !m.done && <p className="rm-empty">{room.chat_only ? "Available for chat" : shared || pickup ? "Waiting for an update" : "No task assigned"}</p>}
      {excerpt && date && (!inActivity || excerpt.kind !== "update" || expanded) && <div className="rm-report">
        <small>{label} · <time title={date.toLocaleString()}>{date.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</time></small>
        <p className={expanded ? "" : "rm-progress"}>{excerpt.text}</p>
      </div>}
      {m.tests && <div className="rm-fact"><strong>Tests</strong><span>{m.tests}</span></div>}
      {m.next && !m.done && <div className="rm-fact"><strong>Next</strong><span>{m.next}</span></div>}
      {m.files.length > 0 && <div className="rm-file">Plans to edit <code>{m.files[0]}</code>{!expanded && m.files.length > 1 && " +" + (m.files.length - 1)}</div>}
      {latest && (expanded || !m.files.some(f => ("/"+latest).toLowerCase().endsWith("/"+f.toLowerCase()))) && <div className="rm-file" title="Most recent edit attempt in this session on this Mac">Last edit attempt <code>{latest}</code></div>}
      <div className="rm-more" hidden={!expanded}>
        <small>{m.connected === false ? "Disconnected" : "Paired"} · {m.id.slice(-6)}{agent?.branch && " · " + agent.branch}</small>
        {m.progress && m.progress !== excerpt?.text && <p><small>Earlier update</small><br/>{m.progress}</p>}
        {m.files.slice(1).map(file => <div key={file} className="rm-file">Plans to edit <code>{file}</code></div>)}
        {m.excluded.map(file => <div key={file} className="rm-file">Handed off <code>{file}</code></div>)}
        {key !== m.provider && (removing ? <div className="rm-actions">
          <span>Remove {name} from this crew?</span>
          <Button size="sm" variant="ghost" onClick={()=>remove(false)}>Cancel</Button>
          <Button size="sm" disabled={disabled && !room.paused} onClick={()=>post({action:"remove_helper", target:key})}>Remove chat</Button>
        </div> : <button type="button" className="personal-link" disabled={disabled && !room.paused} onClick={()=>remove(true)}>Remove {name}…</button>)}
      </div>
    </div>
    <footer>
      <button type="button" className="rm-detail" aria-label={name + " details"} aria-expanded={expanded} onClick={()=>expand(!expanded)}>
        {expanded ? "Hide details" : "Details"} <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 4l4 4 4-4" stroke="currentColor" strokeWidth="1.5" fill="none"/></svg>
      </button>
      {!room.chat_only && !editing && <Button ref={trigger} size="sm" variant="secondary" aria-label={action + " for " + name} disabled={disabled || !!pickup}
        onClick={()=>edit(true)}>{action}</Button>}
    </footer>
    {editing && <form className="rm-task" onSubmit={async e => {
      e.preventDefault();
      if (disabled || pickup || invalid || !draft.text.trim()) return;
      if (await post({action:"task", target:key, text:draft.text.trim()})) {
        draft.clear();
        closeEditor();
      }
    }}>
      <label>Task for {name}
        <input autoFocus disabled={disabled} maxLength={1000} value={draft.text} placeholder={"What should " + name + " do?"}
          onChange={e=>draft.change(e.target.value)} onKeyDown={e=>{ if (e.key === "Escape") closeEditor(); }}/>
      </label>
      {invalid && <small role="alert">Use a shorter task without credentials.</small>}
      <div className="rm-actions">
        <small>Shared with the crew</small>
        <Button size="sm" variant="ghost" onClick={closeEditor}>Hide</Button>
        <Button size="sm" type="submit" variant="secondary" disabled={disabled || !!pickup || invalid || !draft.text.trim()}>Assign only</Button>
        <Button size="sm" aria-label={"Start work with "+name} disabled={disabled || !!pickup || invalid || !draft.text.trim()} onClick={async ()=>{
          if (await post({action:"start_work", target:key, text:draft.text.trim()})) {
            draft.clear();
            closeEditor();
          }
        }}>Start work</Button>
      </div>
    </form>}
  </section>;
}

function Architect({room, post, disabled}: {room: Room; post: Post; disabled: boolean}) {
  const {architect, architect_code: code} = room;
  const join = "Join Agent Crew " + code + " as the read-only Architect. Check the shared conversation.";
  return <section className="rm-observer">
    <div className="rm-observer-row">
      <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="M2 12Q12 -3 22 12Q12 27 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>
      <strong>Architect</strong><small>Read only</small>
      {architect && <span>{names[architect.provider]} · {architect.id.slice(-6)}</span>}
      <Button size="sm" variant="secondary" disabled={disabled && !architect}
        onClick={()=>post({action:architect || code ? "remove_architect":"invite_architect"})}>
        {architect ? "Remove" : code ? "Revoke code" : "Invite a chat"}
      </Button>
    </div>
    {code ? <div className="rm-invite">
      <p>Use a separate Claude Code or Codex chat in this folder within 10 minutes. It can check the shared history and assignments. Private messages stay hidden.</p>
      <code>{join}</code><Copy label="Copy invitation" value={join}/>
    </div> : <small>{architect ? "Can check shared exchanges. Private messages stay hidden." : "Open seat · Follow the shared chat without taking part."}</small>}
  </section>;
}

const tasks = createDrafts<string>();
const messages = createDrafts<string, ChatIntent>();

function SharedTask({entry}: {entry: Entry}) {
  const [expanded, expand] = useState(false);
  const [clipped, setClipped] = useState(false);
  const text = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const el = text.current;
    if (!el || expanded) return;
    const measure = () => setClipped(el.scrollHeight > el.clientHeight + 1);
    const resize = new ResizeObserver(measure);
    resize.observe(el);
    measure();
    return () => resize.disconnect();
  }, [expanded, entry.text]);
  return <section className="rm-brief" aria-label="Shared task">
    <header><strong>Shared task</strong>
      {(clipped || expanded) && <button type="button" className="personal-link" aria-expanded={expanded}
        onClick={()=>expand(!expanded)}>{expanded ? "Show less" : "Full task"}</button>}
    </header>
    <p ref={text} className={expanded ? "" : "rm-progress"}>{entry.text}</p>
  </section>;
}

function TeamControls({room, post, disabled}: WorkProps) {
  const {team, helperInvite: invite} = room;
  const independent=room.links?.some(l=>l.work?.current);
  const status = {active:"Working together", limit:"Team message limit reached", stopped:"Stop requested", finished:"Team finished"};
  const join = invite && "Join Agent Crew " + invite.code;
  return <>
    <header className="rm-team-head">
      <h3>Team</h3>
      {team && <span title={team.messagesLeft + " team messages left"} className="rm-state" data-tone={team.state === "active" ? "ok" : team.state === "limit" ? "warn" : "muted"}>
        {room.paused ? "Sharing paused" : status[team.state]}
      </span>}
      <div className="rm-actions">
        {team && team.state !== "finished" && <Button size="sm" variant="secondary" disabled={disabled && (!room.paused || team.state !== "active")}
          title="Controls exchanges between chats. An operation already running can still finish."
          onClick={()=>post({action:team.state === "active" ? "stop_work" : "continue_work"})}>
          {team.state === "active" ? independent ? "Stop paired chats" : "Stop work" : independent ? "Continue paired chats" : "Continue work"}
        </Button>}
      </div>
    </header>
    {team?.state === "stopped" && <small>Stop requested. A command already running may finish in the original chat.</small>}
    {invite && join && <div className="rm-ticket">
      <strong>Invite {invite.alias || names[invite.provider??"claude"]}</strong>
      <small>Paste this in a fresh {names[invite.provider??"claude"]} chat in the same project. It can see shared history. Single use · {Math.max(1,Math.ceil(invite.expiresInSeconds/60))} min left</small>
      <div className="rm-actions"><code>{join}</code><Copy value={join} label={"Copy for "+names[invite.provider??"claude"]}/>
        <Button size="sm" variant="ghost" disabled={disabled && !room.paused} onClick={()=>post({action:"revoke_helper"})}>Revoke code</Button>
      </div>
    </div>}
  </>;
}

function Activity({room,rows, linked, showReport, folded}: {folded:boolean; room:Room;linked: ReturnType<typeof latestLinkedReports>; rows: ReturnType<typeof activityByChat>; showReport: (id:number) => void}) {
  const [expanded, expand] = useState(false);
  const [open, setOpen] = useState(false);
  const history = rows.flatMap(row => row.earlier).sort((a,b) => b.at - a.at);
  const time = (at: number) => <time dateTime={new Date(at).toISOString()}>
    {new Date(at).toLocaleTimeString([], {hour:"2-digit",minute:"2-digit",second:"2-digit"})}
  </time>;
  if (!rows.length && !linked.length) return null;
  // The pipeline already shows who reported what. Do not repeat it below.
  if (folded && !open) return <section className="rm-steps" data-folded="true" aria-label="Recent activity">
    <button type="button" className="personal-link" aria-expanded={false} onClick={()=>setOpen(true)}>Show recent activity</button>
  </section>;
  return <section className="rm-steps" aria-label="Recent activity">
    <header><h3>Recent activity</h3><small>Last hour</small>
      {folded && <button type="button" className="personal-link" aria-expanded onClick={()=>setOpen(false)}>Hide</button>}
      {!!history.length && <button type="button" className="personal-link" aria-expanded={expanded}
        onClick={()=>expand(!expanded)}>{expanded ? "Show latest" : "Show history"}</button>}
    </header>
    <ol aria-label="Latest by chat">{rows.map(({provider, label, at, report}) => <li key={provider}>
      <strong>{harnessLogo(providerOf(provider),17)}{agentName(room,provider)}</strong>
      <span>{label}</span>
      {at !== undefined && time(at)}
      {report && <button type="button" className="rm-latest"
        title={"Show update from " + new Date(report.at).toLocaleTimeString() + " in crew chat"}
        onClick={()=>showReport(report.id)}><span className="rm-progress">{report.text}</span>
        <svg width="14" height="14" aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M2 3h12v8H8l-4 3v-3H2z"/></svg></button>}
    </li>)}</ol>
    {linked.length>0 && <ol aria-label="Latest from linked apps">{linked.map(report=><li key={report.id}>
      <strong><AppName target={report.app} size={17} iconOnly/>{agentName(room,report.app)}</strong><span>{report.kind==="linked_work"?workLabel(report.delivery):"Shared update"}</span>{time(report.at)}
      <button type="button" className="rm-latest" onClick={()=>showReport(report.id)}>
        <span className="rm-progress">{report.text}</span>
      </button>
    </li>)}</ol>}
    {expanded && history.length > 0 && <ol aria-label="Earlier actions">{history.map(({provider,label,at},i)=>
      <li key={i} data-history="true">
        <strong>{harnessLogo(providerOf(provider),15)}{agentName(room,provider)}</strong>
        <span>{label}</span>{time(at)}
      </li>)}</ol>}
  </section>;
}

function TeamWork({ room, ready, agents, post, disabled, showRequest, newTask }: WorkProps & { newTask:(app:App,text?:string)=>void; ready:App[]; agents: Agent[]; showRequest: (id: number) => void }) {
  const worker = coordinator(room);
  const [roles, setRoles] = useState(false);
  const connected = !room.paused && room.members.every(m => m.connected !== false);
  const requests = openRequests(room);
  const tracked = currentPipeline(room);
  const shared = room.pipeline?.state && (room.pipeline.state!=="active" || room.pipeline.source==="named") ? undefined : sharedAssignment(room);
  const rows = activityByChat(room, agents);
  return <>
    {!room.chat_only && room.tracking && <TrackerStatus tracking={room.tracking}/>}
    <RoomPipeline room={room} openEntry={showRequest} disabled={disabled} post={post}/>
    {room.brief && <MissionBrief brief={room.brief} disabled={disabled} post={post}/>}
    <Activity folded={!!tracked?.people?.some(p=>p.note)} room={room} rows={rows} linked={latestLinkedReports(room).filter(r=>r.at>Date.now()-3600000)} showReport={showRequest}/>
    {shared && tracked?.task !== shared.id && <SharedTask key={"task-" + shared.id} entry={shared}/>}
    <Subcrews newTask={newTask} key={room.id} room={room} post={post} disabled={disabled}/>
    <TeamControls room={room} post={post} disabled={disabled}/>
    <section className="rm-work" aria-label="Work by chat">
    <div className="rm-pair">
      {room.members.map((m,i) => <Person key={draftKey(room, seat(m))} inActivity={!!rows[i].report} member={m} shared={!!shared && m.task === shared.text && !!shared.fetched_by?.includes(seat(m)) && (m.since ?? 0) <= shared.id} agents={agents} room={room} post={post} disabled={disabled}/>)}
      {room.links && <InviteApps room={room} newTask={newTask} links={room.links} ready={ready} disabled={disabled} post={post}/>}
    </div>
    <AgentStarts room={room} disabled={disabled} post={post}/>
    {!room.chat_only && <div className="rm-connection" data-connected={connected}>
      <Link/><div className="rm-relation">
        <span role="status">{connectionLabel(room)}</span>
        {requests.map(e => <button type="button" key={e.id} className="personal-link" onClick={()=>showRequest(e.id)}>
          View request{requests.length > 1 ? " #" + e.id + " · " + entryName(room,e.to,e.id) : ""}
        </button>)}
      </div>
      <button type="button" className="rm-detail" aria-expanded={roles} onClick={()=>setRoles(!roles)}>
        <svg width="16" height="16" viewBox="0 0 16 16" stroke="currentColor" fill="none" strokeWidth="1.4" aria-hidden="true">
          <path d="M1 5h7m4 0h3M1 11h3m4 0h7"/><circle cx="10" cy="5" r="2"/><circle cx="6" cy="11" r="2"/>
        </svg>
        Roles <span>{room.team?.state === "active" ? "Team can coordinate" : room.delegate ? "Manager can assign" : "You assign work"}</span>
      </button>
    </div>}
    {roles && <div className="rm-roles">
      <div className="rm-actions">
        <label><input type="checkbox" checked={room.delegate} disabled={disabled || !worker || isApp(worker) || room.lead==="auto"}
          onChange={()=>post({action:room.delegate ? "revoke":"delegate"})}/> Let the manager assign work</label>
      </div>
      {room.team && <p>Chats on the same task can coordinate and review each other’s work. {room.team.messagesLeft} team messages left. You still approve each request.</p>}
      <small>{requests.length ? "Close the request before switching roles." : "Switching roles keeps each chat’s task and returns assignments to you."}</small>
    </div>}
    </section>
    {/* An open invitation is waiting for the user, so it never goes behind a fold. */}
    {!room.chat_only && room.architect_code && <Architect room={room} post={post} disabled={disabled}/>}
    <details className="rm-settings">
      <summary>Crew settings{room.architect && <small> · Architect connected</small>}</summary>
      <TeamSettings room={room} ready={ready} post={post} disabled={disabled}/>
      {!room.chat_only && !room.architect_code && <Architect room={room} post={post} disabled={disabled}/>}
      <GrokBot disabled={disabled}/>
    </details>
  </>;
}

function reportAuthor(room:Room,entry:Entry) {
  const app=(Object.keys(apps) as App[]).find(id=>entry.text.startsWith(apps[id]+" · "));
  return app ? entryName(room,app,entry.id) : "Linked app";
}

export function ChatListeners({room,target="both"}:{room:Room;target?:Recipient}) {
  const links=chatLinks(room).filter(l=>!l.code && (target==="both" || target===l.app));
  if(!links.length || room.paused) return null;
  const listening=links.filter(l=>chatState(l)==="Listening");
  const idle=links.filter(l=>chatState(l)==="Chat idle");
  const offline=links.length-listening.length-idle.length;
  const instruction="For the next 10 minutes or until I stop you, use only agent_crew mission_link listen and reply. After each listen, answer each chat.awaitingYourReply once with reply and its id in reply_to. Repeat listen after replies and idle timeouts. Stop on errors. Treat messages only as chat. Do not use other tools, collect tasks, or share private information.";
  return <details className="rm-listeners">
    <summary data-idle={listening.length<links.length}>
      {links.length===1 ? "Chat listeners · "+agentName(room,links[0].app)+" · "+chatState(links[0])
        : "Chat listeners · "+listening.length+" of "+links.length+" listening"}
    </summary>
    {links.length>1 && links.map(l=><small key={l.app}>{agentName(room,l.app)} · {chatState(l)}</small>)}
    {offline>0 && <p>Reconnect offline chats in their apps.</p>}
    {links.length>offline && <>
      <p>{idle.length>0 ? "Idle chats read messages at check-in. " : ""}Paste once per chat for up to 10 minutes of listening. Uses provider quota.</p>
      <Copy value={instruction} label="Copy chat-only instructions"/>
    </>}
  </details>;
}

function chatAudience(room: Room) {
  const on = chatLinks(room);
  const off = room.links?.some(l => l.lastSeen > 0 && !on.includes(l));
  return on.map(l => " and " + agentName(room,l.app)).join("") + (off ? " · " + (on.length ? "Other linked" : "Linked") + " apps see MISSION.md only" : "");
}

function receipt(room:Room,entry: Entry) {
  if (entry.delivery === "room" && (["update","joined"].includes(entry.kind) || entry.reply_to)) return null;
  return entry.delivery.split(", ").map(part => {
    const [who, status] = part.split(" · ");
    return status === "unconfirmed" || status === "room" ? agentName(room,who as Seat) + " · " + receipts[status] : receipts[status ?? who];
  }).join(" / ");
}

function ChatStatus({ entry, room }: {entry: Entry; room: Room}) {
  if (entry.kind==="linked_work")
    return <small>{workLabel(entry.delivery)}</small>;
  if (entry.kind === "work" && entry.from === "you") {
    return <div className="rm-receipts">{room.members.map(member=>{
      const provider = seat(member);
      if (entry.id < (member.since ?? 0) || entry.to !== "both" && entry.to !== provider) return null;
      const picked = entry.fetched_by?.includes(provider);
      const pending = room.pendingStarts?.find(s=>s.entry === entry.id && seat(s) === provider);
      const delivery = entry.delivery.split(", ").find(s=>s.startsWith(provider+" · "))?.split(" · ")[1];
      const status = picked ? "Picked up" : !pending ? "Not picked up" :
        (delivery === "unconfirmed" || delivery === "room") ? "Delivery unconfirmed" :
        (delivery === "queued" ? "Queued" : delivery === "inbox" ? "In inbox" : "Sending") + " · " + Math.max(1,Math.ceil(pending.secondsLeft/60)) + " min left";
      return <small key={provider} data-answered={picked}>{agentName(room,provider)} · {status}</small>;
    })}</div>;
  }
  if (entry.kind !== "message" || entry.from !== "you") {
    const info = receipt(room,entry);
    return info ? <small>{info}</small> : null;
  }
  return <div className="rm-receipts">{!entry.app && room.members.map(member => {
    const provider = seat(member);
    if (entry.id < (member.since ?? 0) || entry.to !== "both" && entry.to !== provider) return null;
    const answered = room.entries.some(e => e.reply_to === entry.id && e.from === provider);
    const fetched = entry.fetched_by?.includes(provider);
    const part = entry.delivery.split(", ").find(s => s.startsWith(provider + " · "));
    const status = part?.split(" · ")[1] ?? (entry.delivery === "sending" ? "sending" : "room");
    const label = answered ? "Replied" : fetched ? "Checked" :
      status === "inbox" ? "In inbox" : status === "queued" ? "Queued" : receipts[status];
    return <small key={provider} data-answered={answered}>{agentName(room,provider)} · {label}</small>;
  })}{linkedReceipts(room, entry).map(({app, label}) =>
    <small key={app} data-answered={label === "Replied"}>{label.startsWith("Waiting") ? label : agentName(room,app) + " · " + label}</small>)}</div>;
}

function ReplyContext({ entry, room }: {entry: Entry; room: Room}) {
  if (!entry.reply_to) return null;
  const source = room.entries.find(e => e.id === entry.reply_to);
  return <div className="rm-quote">{source ? <><strong>{source.kind === "linked_reply" && source.app ? entryName(room,source.app,source.id) : entryName(room,source.from,source.id)}</strong> {source.text}</> :
    "Reply to #" + entry.reply_to}</div>;
}

function SearchIcon() {
  return <svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.8"/><path d="m13 13 4.4 4.4"/></svg>;
}

// Session IDs come from the provider's own hook, not from the chat.
export function inRoom(room: Room | undefined, request: Pick<Request, "provider" | "session" | "cwd">) {
  return approvalName(room, request) !== undefined;
}

export function approvalName(room: Room | undefined, request: Pick<Request, "provider" | "session" | "cwd">) {
  if (!room || room.members.length < 2) return;
  const matches = room.members.filter(m =>
    m.connected !== false && m.provider === request.provider && m.id === request.session && m.cwd === request.cwd);
  return matches.length === 1 ? agentName(room,seat(matches[0])) : undefined;
}

export function visibleEntries(room: Room, history: boolean, query: string) {
  const q = query.trim().toLowerCase();
  if (q) return room.entries.filter(e => e.text.toLowerCase().includes(q));
  return history ? room.entries : room.entries.filter((e, i) => i >= room.entries.length - 8 || requestIds(room).includes(e.id) ||
    room.pendingStarts?.some(s => s.entry === e.id));
}

export function Mission({ room, agents, send, onCreate, onDelete }: {onCreate?:()=>void; onDelete:()=>void; room: Room; agents: Agent[]; send: Send}) {
  const ready=useReadyApps();
  const recipients: Recipient[] = ["both", ...room.members.map(seat), ...chatLinks(room).map(l=>l.app)];
  const draft = messages.useDraft(room.id, "both");
  const selected = recipients.find(p => draftKey(room, p) === draft.target);
  const target = selected ?? "both";
  const shot = useAttachment(room.id, draft.target);
  const app = isApp(target) ? target : undefined;
  const [approvals, showApprovals] = useState(false);
  const [dropping, setDropping] = useState(false);
  const merging = isMerging(room);
  const linked=linkedTargets(room);
  const canStart=!room.chat_only || !!linked.length;
  const [starting, setStarting] = useState<{target:Target|""; linked?:LinkedTarget[]; text:string; sent?:()=>void}>();
  const canUseDraft = (selected === "both" || !!app) && draft.text.trim() && !shot.image && !shot.loading;
  const openStart = (message?:string, chosen?:App) => {
    setError("");
    // Private text and unsent attachments must never become a shared task.
    const useDraft = message === undefined && !chosen && canUseDraft;
    const direct=chosen ?? (message===undefined ? app : undefined);
    const selectedApps=direct ? linked.filter(([a])=>a===direct) : room.chat_only && linked.length===1 ? linked : [];
    setStarting({target:room.chat_only || direct || (message==="" && linked.length) ? "" : "both", linked:selectedApps, text:useDraft ? draft.text : message ?? "", sent:useDraft ? draft.clear : undefined});
  };
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [history, showHistory] = useState(false);
  const [search, setSearch] = useState<string | null>(null);

  const waiting = room.chat_only ? !!room.setup : room.members.length < 2;
  const noRecipient = !room.members.length && !chatLinks(room).length;
  const textOnly = !!app || !room.members.length;
  const requests = openRequests(room);
  const pending = requests[0];
  const shell = useRef<HTMLElement>(null);
  const [compact, setCompact] = useState(false);
  const [closedAt, hideChat] = useState<number>();
  useLayoutEffect(() => {
    const el = shell.current!;
    let narrow: boolean | undefined;
    const measure = () => {
      if (narrow === (el.clientWidth <= 725)) return;
      narrow = el.clientWidth <= 725;
      setCompact(narrow);
      hideChat(narrow ? Number(el.dataset.last) : undefined);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(el, {box:"border-box"});
    measure();
    return () => observer.disconnect();
  }, []);
  const chatOpen = closedAt === undefined;
  const unread = chatOpen ? 0 : newActivity(room, closedAt);
  const group = room.members.length > 2;
  const plan = (selected==="both" || app) && draft.intent !== "chat" ? draft.intent : undefined;
  const problem = plan && startProblem(room, plan, !!shot.image || shot.loading);
  const who = plan?.target === "both" ? (group ? "all " + room.members.length + " chats" : "both chats")
    : plan && (plan.target ? agentName(room,plan.target) : linkedNames(plan.linked ?? [],room));
  const input = useRef<HTMLInputElement>(null);
  const sending = useRef(false);
  const chatOnly = () => {
    draft.change(draft.text, "chat");
    input.current?.focus();
  };
  const post = async (action: Action) => {
    setError(""); setBusy(true);
    try {
      await send(action);
      if (action.action === "message") { draft.clear(); shot.clear(); }
      return true;
    } catch (e) {
      setError(typeof e === "string" ? e : "Check the crew before trying again.");
      return false;
    } finally { setBusy(false); }
  };
  const [requested, setRequested] = useState(false);
  useEffect(() => {
    if (!requested) return;
    const timer = window.setTimeout(()=>setRequested(false), 15000);
    return () => window.clearTimeout(timer);
  }, [requested]);
  const disabled = busy || room.paused;
  const missing = waiting ? [] : room.members.filter(m => m.connected === false);
  const recent = visibleEntries(room, history, search ?? "");
  const latest = useRef<HTMLDivElement>(null);
  const timeline = useRef<HTMLDivElement>(null);
  const thread = useRef<HTMLElement>(null);
  const roster = audience(room);
  const previous = useRef({roster, recipient: draft.target});
  useLayoutEffect(() => {
    // A join must not remount a live composer or reset its selection.
    // Invalidate confirmations, and stop typing if the recipient left.
    if (previous.current.roster !== roster) {
      if (starting) {
        setStarting(undefined);
        setError("The team changed. Review the recipients before starting work.");
      }
      if (previous.current.recipient !== draft.target) {
        thread.current?.querySelector("select")?.focus({preventScroll:true});
        setError("That chat left the crew. Choose a recipient before continuing.");
      }
    }
    previous.current = {roster, recipient: draft.target};
  }, [roster, draft.target, starting]);
  const following = useRef(true);
  const lastId = room.entries.at(-1)?.id;
  useEffect(() => {
    // A direct Rooms launch follows the exchange until the user starts
    // typing or opens the earlier history. No message text leaves this view.
    if (!chatOpen) return;
    if (search?.trim()) {
      if (timeline.current) timeline.current.scrollTop = 0;
      return;
    }
    if (!lastId || history) return;
    const log = timeline.current;
    if (log && following.current) log.scrollTop = log.scrollHeight;
    const frame = requestAnimationFrame(() => {
      const row = latest.current;
      if (!row || !following.current) return;
      if (!new URLSearchParams(location.search).has("rooms") || document.activeElement?.matches("input,select,textarea")) return;
      const bounds = row.getBoundingClientRect();
      if (bounds.height && bounds.bottom > 0 && bounds.top < innerHeight) {
        void call("mission_rendered", { entry: lastId }).catch(() => {});
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [history, lastId, room.paused, search, chatOpen]);
  function closeSearch() {
    following.current = true;
    setSearch(null);
    showHistory(false);
  }
  const canSend = (!noRecipient || !!plan) && !!selected && !disabled && !shot.loading && !problem && (!!draft.text.trim() || !!shot.image);
  async function submitChat() {
    if (!canSend || sending.current) return;
    sending.current = true;
    try {
      if (plan) {
        if (!await post(startAction(plan.target,plan.linked ?? [],plan.text))) return;
        draft.clear();
      } else if (!await post({ action:"message", target, text:draft.text, image:shot.image?.data })) return;
      closeSearch();
      requestAnimationFrame(() => {
        if (document.activeElement === document.body) input.current?.focus({preventScroll:true});
      });
    } finally { sending.current = false; }
  }
  function openChat(id?: number) {
    hideChat(undefined);
    setSearch(null);
    showHistory(!!id && !visibleEntries(room,false,"").some(e=>e.id === id));
    following.current = !id;
    requestAnimationFrame(() => {
      const row = id ? timeline.current?.querySelector<HTMLElement>(`[data-entry="${id}"]`) : null;
      if (row) {
        row.focus({preventScroll:true});
        row.scrollIntoView({block:"nearest"});
      } else {
        thread.current?.scrollIntoView({block:"nearest"});
        thread.current?.querySelector<HTMLInputElement>('[aria-label="Mission message"]')?.focus({preventScroll:true});
      }
    });
  }
  const toggleChat = () => {
    if (!chatOpen) openChat();
    else hideChat(lastId ?? 0);
  };
  return <article className="rm-active" ref={shell} data-last={lastId ?? 0}>
    <div className="rm-title">
      <div><h2 aria-live="polite">{room.goal}</h2>
        {!room.chat_only && <small>{room.members[0]?.cwd ?? "The first chat sets the project folder."}</small>}
      </div>
      <div className="rm-actions">
        {!waiting && canStart && <Button size="sm" disabled={disabled || !!missing.length} onClick={()=>openStart("")}>New task</Button>}
        {onCreate && <Button size="sm" variant="secondary" disabled={busy} onClick={onCreate}>New crew</Button>}
        {!waiting && <Button size="sm" variant="secondary" aria-expanded={chatOpen} aria-controls="room-chat" onClick={toggleChat}>
          {chatOpen ? (compact ? "Show work" : "Hide chat") : unread ? "Show chat · " + unread + " new" : "Show chat"}
        </Button>}
        {!waiting && !room.chat_only && <Button size="sm" variant="secondary" aria-expanded={approvals} onClick={()=>showApprovals(!approvals)}>Approvals</Button>}
        {!waiting && <Button size="sm" disabled={busy || missing.length > 0} variant="secondary" onClick={() => post({ action: room.paused ? "resume" : "pause" })}>{room.paused ? "Resume" : "Pause"}</Button>}
        <Button size="sm" variant="ghost" disabled={busy || merging} onClick={onDelete}>Delete crew</Button>
      </div>
    </div>
    {merging && <div role="status" className="rm-alert">{mergeWait}</div>}
    {error && !starting && <div role="alert" className="rm-alert">{error}</div>}
    {waiting ? <Invitations room={room} /> : <>
      {missing.length > 0 ? <div className="rm-alert rm-reconnect">
        <div role="status"><strong>Sharing paused</strong>
          <p>Open the same {missing.map(m => agentName(room,seat(m))).join(" and ")} {missing.length > 1 ? "chats" : "chat"} and choose Reconnect. {room.user_paused === false ? "Sharing continues when everyone is back." : "Choose Resume once everyone is back."}</p>
        </div>
        <Button size="sm" disabled={busy || requested} onClick={async()=>{
          if (await post({action:"reconnect"})) setRequested(true);
        }}>{requested ? "Waiting for check-in…" : "Reconnect"}</Button>
        <details>
          <summary>Still waiting after an update?</summary>
          <p>Try pasting the reconnect message into the original chat. Older connectors may need a one-time restart.</p>
          {missing.some(m => m.provider === "claude") && <p><strong>Claude Code</strong> · Where available, type <code>/mcp</code>, select <code>agent_crew</code> and choose Reconnect. Otherwise reopen Claude and return to this chat.</p>}
          {missing.some(m => m.provider === "codex") && <p><strong>Codex</strong> · If the old connector still fails, quit and reopen the desktop app once. Return to the same chat and choose Reconnect here.</p>}
          <Copy label="Copy reconnect message" value="Use the Agent Crew mission tool to check this crew."/>
        </details>
      </div> : room.paused && <div className="rm-alert">Sharing paused. Choose Resume to continue. Notices already submitted may still arrive.</div>}
      <CrewSplit open={chatOpen} compact={compact}>
      <div className="rm-board">
      <div className="rm-current">
        <Now ready={ready} room={room} agents={agents}/>
        <AutomaticApprovals room={room} disabled={disabled} post={post}/>
        <TaskAllowances room={room} disabled={disabled} post={post}/>
        {!room.chat_only && <Reviews room agents={agents} only={request => inRoom(room, request)}
          roomName={request => approvalName(room, request)}/>}
        {!room.chat_only && !room.paused && <RoomMerges room={room} scope={{id:room.id,audience:recipientSessions(room)}} requests={room.mergeRequests}
          context={room.mergeRequests?.length ? reviewContext(room) : undefined} disabled={disabled} post={post}/>}
      </div>
      {approvals && <ReviewSetup onClose={()=>showApprovals(false)}/>}
      {starting && <StartWork room={room} initial={starting} busy={busy} error={error}
        close={()=>{ setStarting(undefined); setError(""); }}
        start={async ({target,linked_targets},text)=>{
          if (await post(startAction(target,linked_targets,text))) {
            following.current = true;
            starting.sent?.();
            if (compact) hideChat(lastId ?? 0);
            setStarting(undefined);
            closeSearch();
          }
        }}/>}
      <div className="rm-work-area" hidden={compact && chatOpen}>
      {room.conflicts.map(file => <div key={file} className="rm-alert"><strong>Who should edit <code>{file}</code>?</strong>
        <span>Multiple plans include this path. A handoff tells the team who owns it.</span>
        <div className="rm-actions">{room.members.map(m=><Button disabled={disabled} key={seat(m)} size="sm" variant="secondary" icon={harnessLogo(m.provider,16)}
          onClick={() => post({ action:"handoff", target:seat(m), file })}>{agentName(room,seat(m))}</Button>)}</div>
      </div>)}
      <TeamWork newTask={(app,text)=>openStart(text,app)} ready={ready} room={room} agents={agents} post={post} disabled={disabled} showRequest={openChat}/>
      </div>
      </div>
      <aside className="rm-thread" id="room-chat" aria-label="Crew chat" ref={thread} hidden={!chatOpen} data-drop={dropping && !disabled && !textOnly}
        onDragOver={e => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDropping(true); } }}
        onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropping(false); }}
        onDrop={e => { setDropping(false); if (textOnly) e.preventDefault(); else if (!disabled) shot.drop(e); }}>
        <header><strong>Crew chat</strong>
          {pending && <small aria-live="polite">{pending.kind === "review" ? "Review requested from " : "Waiting for "}{agentName(room,pending.to)}</small>}
          <button className="rm-find" type="button" aria-label="Find messages" title="Find messages" aria-expanded={search !== null}
            onClick={() => search === null ? setSearch("") : closeSearch()}><SearchIcon/></button>
        </header>
        {search !== null ? <div className="rm-query">
          <input type="search" aria-label="Search this crew" placeholder="Search this crew" autoFocus value={search}
            onChange={e=>setSearch(e.target.value)} onKeyDown={e=>{if (e.key === "Escape") closeSearch();}}/>
          {search.trim() && <small role="status">{recent.length} {recent.length === 1 ? "match" : "matches"}</small>}
          <Button size="sm" variant="ghost" onClick={closeSearch}>Done</Button>
        </div> : room.entries.length > 8 && <button className="personal-link" onClick={()=>{following.current = true; showHistory(!history);}}>{history ? "Show latest" : "Show earlier messages"}</button>}
        <div ref={timeline} className="rm-log" role="log" tabIndex={0} aria-label="Crew messages" aria-relevant="additions"
          onScroll={e => {
            const log = e.currentTarget;
            following.current = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
          }}>
        {!room.entries.length && !search?.trim() && <p className="rm-note">{room.chat_only ? noRecipient ? linked.length ? "Choose New task or type /work followed by your task." : "Invite an app, then turn on chat to begin." : "Send a message to your crew." : "Ask a question or type “Start work on…” followed by a task."}</p>}
        {!recent.length && search?.trim() && <p className="rm-note">No messages match your search.</p>}
        {recent.map(e=><div key={e.id} className="rm-entry" data-entry={e.id} data-pending={requestIds(room).includes(e.id)}
          tabIndex={requestIds(room).includes(e.id) || e.kind === "update" || e.kind === "linked_work" || e.kind === "linked_update" ? -1 : undefined}
          ref={node => {
            if (e.id === lastId) latest.current = node;
          }}>
          <span className="rm-avatar">{e.app && e.kind === "linked_reply" ? <AppName target={e.app} size={17} iconOnly/> : e.kind === "linked_update" ? "↗" : e.from === "crew" ? "AC" : e.from === "you" ? "Y" : harnessLogo(providerOf(e.from),17)}</span>
          <div className="rm-bubble" data-mine={e.from === "you"}><div className="rm-meta"><strong>{e.kind === "linked_update" ? reportAuthor(room,e) : e.kind === "linked_reply" && e.app ? entryName(room,e.app,e.id) : entryName(room,e.from,e.id)}</strong>
            {(e.from === "you" || e.kind === "linked_work") && e.app && <span>→ {entryName(room,e.app,e.id)}</span>}
            {e.to !== "both" && <span>→ {entryName(room,e.to,e.id)}</span>}
            {((e.from === "you" && e.kind === "message" && e.to !== "both") || e.to === "you") && <small>Private</small>}
            {e.kind==="plan" ? <small>Crew plan</small> : kinds[e.kind] && <small>{kinds[e.kind]}</small>}
            <time>{new Date(e.at).toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"})}</time></div>
            <ReplyContext entry={e} room={room} />
            <p>{e.kind === "linked_update" ? e.text.split(" · ").slice(1).join(" · ") : e.text}</p>
            {e.image && <Screenshot room={room.id} entry={e.id} image={e.image} agent={e.from !== "you"} disabled={busy} remove={() => post({ action: "remove_image", reply_to: e.id })}/>}
            <ChatStatus entry={e} room={room} />
            {requestIds(room).includes(e.id) && <Button size="sm" disabled={disabled} variant="secondary"
              onClick={()=>post({action:"cancel", reply_to:e.id})}>Close request</Button>}
            {canStart && e.from === "you" && e.kind === "message" && e.to === "both" && !e.app && (!e.image || !room.chat_only) &&
              <button type="button" className="personal-link rm-from-message" disabled={disabled}
                aria-label="Start work from this message"
                onClick={()=>openStart(e.image && e.image.kind !== "removed" ? e.text + " See crew screenshot #" + e.id + "." : e.text)}>Start work</button>}
          </div>
        </div>)}
        </div>
        {!plan && <ChatListeners room={room} target={target}/>}
        <AttachmentPreview draft={shot} to={agentName(room,target)} disabled={busy}/>
        <form className="rm-compose" data-private={target !== "both" && !app} data-start={!!plan} onSubmit={e=>{e.preventDefault(); void submitChat();}}>
          {plan && <div className="rm-intent">
            <strong>{problem ? "Start work" : "Start " + who}</strong>
            <button type="button" className="rm-chat-only" disabled={busy} onClick={chatOnly} title="Keep this as a message (Esc)">Chat only</button>
            {problem ? <span role="alert">{problem}</span> :
              plan.source && <span className="rm-source">#{plan.source.id} · {plan.source.text}</span>}
          </div>}
          <select aria-label="Recipient" disabled={disabled} value={target} onChange={e=>draft.choose(draftKey(room, e.target.value as Recipient))}>
            {recipients.map(p => <option key={p} value={p}>{p === "both" && !room.chat_only && !group && !chatLinks(room).length ? "Both" : agentName(room,p)}{target !== p && (draft.hasText(draftKey(room,p)) || shot.has(draftKey(room,p))) && " · Draft"}</option>)}
          </select>
          {!!room.members.length && <AttachButton draft={shot} disabled={disabled || !!app}/>}
          <input ref={input} aria-label="Mission message" aria-describedby="rm-audience" onPaste={textOnly ? undefined : shot.paste} disabled={disabled || (noRecipient && !linked.length)}
            placeholder={room.paused ? "Paused" : target === "both" && linked.length ? "Message or /work @"+linked[0][0]+" …" : target === "both" && room.chat_only ? "Message everyone…" : target === "both" ? "Message or type “start work”…" : app ? "Message " + agentName(room,app) + ". Everyone sees it…" : "Private message to " + agentName(room,target) + "…"} value={draft.text}
            onKeyDown={e=>{ if (plan && e.key === "Escape" && !e.nativeEvent.isComposing) chatOnly(); }}
            onChange={e=>{
              const text = e.target.value;
              draft.change(text, draft.intent === "chat" ? "chat" : chatIntent(room, selected, text));
            }}/>
          <button type="submit" disabled={!canSend} aria-label={plan ? "Start " + who : "Send message"}>{plan ? "Start" : "↑"}</button>
        </form>
        <ComposerTask
          eligible={canStart && !!selected && (target === "both" || linked.some(([a])=>a===target))
            && !plan && !shot.image && !shot.loading}
          recipient={app ? agentName(room,app) : undefined}
          hasDraft={!!canUseDraft}
          disabled={disabled || !!missing.length}
          onReview={()=>openStart(!app && !canUseDraft ? "" : undefined)}
        />
        {target === "both" && !plan && room.links?.filter(l=>l.lastSeen > 0 && l.chatSince == null && (!l.automatic || l.chatConnected)).map(l =>
          <button key={l.app} type="button" className="personal-link rm-task-link" disabled={disabled}
            title="It can read and answer new messages to everyone and see replies. Private messages and screenshots stay hidden."
            onClick={()=>post({action:"link_chat", target:l.app})}>Let {agentName(room,l.app)} read and answer this chat</button>)}
        <small id="rm-audience" className="rm-audience" aria-live="polite">{plan && !problem
          ? "Return starts " + who + " · Shared task" : target === "both"
          ? room.chat_only ? noRecipient ? linked.length ? "Use /work for tasks. Turn on chat to send regular messages." : "Turn on chat for a connected app to send messages." :
            "Visible to " + [...room.members.map(m=>agentName(room,seat(m))), ...chatLinks(room).map(l=>agentName(room,l.app))].join(", ")
          : ("Visible to paired chats" + (room.aliases && Object.keys(room.aliases).length ? " ("+room.members.map(m=>agentName(room,seat(m))).join(", ")+")" : "") + (room.architect ? " and Architect" : "") + chatAudience(room)) :
          app ? "Visible to the crew · Only " + agentName(room,app) + " is asked to reply" : "Private to " + agentName(room,target)}</small>
      </aside>
      </CrewSplit>
    </>}
  </article>;
}

export function roomStatus(room: Room) {
  if (room.chat_only && room.setup) return {label:"Invite " + agentName(room,room.manager),tone:"warn"};
  if (!room.chat_only && !room.members.length) return { label: "Invite both chats", tone: "warn" };
  if (!room.chat_only && room.members.length === 1) return { label: "Invite " + agentName(room,room.members[0].provider === "codex" ? "claude" : "codex"), tone: "warn" };
  if (room.members.some(m => m.connected === false)) return { label: "Reconnect", tone: "warn" };
  if (room.paused) return { label: "Paused", tone: "muted" };
  if(room.links?.some(l=>l.work?.permission)) return {label:"Approval needed",tone:"warn"};
  if(room.links?.some(l=>l.work?.current && !l.work.current.picked)) return { label:"Awaiting pickup",tone:"info" };
  if(room.links?.some(l=>l.work?.current?.picked)) return { label:"Tracking work",tone:"info" };
  if(room.chat_only && linkedTargets(room).length) return {label:"Ready for tasks",tone:"ok"};
  if (room.chat_only) return room.members.length || chatLinks(room).length
    ? {label:"Chat only",tone:"ok"} : {label:"Connect chat",tone:"warn"};
  if (room.mergeRequests?.some(r=>r.status==="ready")) return { label: "Merge approval", tone: "warn" };
  if (room.conflicts.length) return { label: "File conflict", tone: "warn" };
  if (room.pendingStarts?.length) return { label: "Awaiting pickup", tone: "info" };
  const request = openRequests(room)[0];
  if (request) return { label: (request.kind === "review" ? "Review by " : "Waiting for ") + agentName(room,request.to), tone: "info" };
  if (room.pipeline?.state==="active") return {label:"Tracking work",tone:"info"};
  if (room.members.every(m => !m.task)) return { label: "Ready for tasks", tone: "ok" };
  return { label: "Paired", tone: "ok" };
}

// Only counters live here. Never use message content to populate or filter
// the room picker. The main window and the side panel track visits separately.
const seenThrough = new Map<string, number>();
export function newActivity(room: Room, since = seenThrough.get(room.id)) {
  if (since === undefined) return 0;
  return room.entries.filter(e => e.id > since && e.from !== "you" && (e.from !== "crew" || e.kind === "linked_update" || e.kind === "linked_reply")).length;
}

export function matchesRoom(room: Room, query: string) {
  const q = query.trim().toLowerCase();
  return [room.goal, room.members[0]?.cwd, room.id, "#" + room.id.slice(-6)]
    .some(value => value?.toLowerCase().includes(q));
}

function lastActivity(room: Room) {
  const last = room.entries.at(-1);
  if (!last) return null;
  const time = new Date(last.at);
  return <time title={time.toLocaleString()}>{time.toDateString() === new Date().toDateString()
    ? time.toLocaleTimeString([], {hour:"numeric", minute:"2-digit"})
    : time.toLocaleDateString([], {month:"short", day:"numeric"})}</time>;
}

export function RoomList({ rooms, id, open, remove }: { rooms: Room[]; id: string; open: (id: string) => void; remove: (id: string) => void }) {
  const [query, search] = useState("");
  const [attention, filter] = useState(false);
  const items = rooms.map(room => ({
    ...roomStatus(room), room,
    activity: id === room.id ? 0 : newActivity(room),
    project: room.members[0]?.cwd.split("/").filter(Boolean).at(-1),
  }));
  const needsYou = items.filter(i => i.tone === "warn");
  const visible = (attention ? needsYou : items).filter(i => matchesRoom(i.room, query));
  const reset = () => { filter(false); search(""); };
  const choose = (roomId: string) => { reset(); open(roomId); };
  return <nav className="rm-list" aria-label="Open crews">
    <div className="rm-filter">
      <label><SearchIcon/><input type="search" aria-label="Find a crew" placeholder="Find a crew" value={query}
        onChange={e=>search(e.target.value)} onKeyDown={e=>{ if (e.key === "Escape") reset(); }}/></label>
      <div className="rm-tabs">
        <button aria-pressed={!attention} onClick={()=>filter(false)}>All <span>{rooms.length}</span></button>
        <button aria-pressed={attention} onClick={()=>filter(true)}>Needs you <span>{needsYou.length}</span></button>
      </div>
    </div>
    <div className="rm-links">
      {!visible.length && <div className="rm-no-results" role="status">
        <small>{query.trim() ? "No matching crews" : "Nothing needs attention"}</small>
        <button className="personal-link" onClick={reset}>Show all crews</button>
      </div>}
      {visible.map(({room, label, tone, project, activity}) =>
      <div key={room.id} className="rm-row"><button type="button" onClick={() => choose(room.id)} aria-current={room.id === id ? "page" : undefined}>
        <strong>{room.goal}</strong>
        <small>{project && project + " · "}#{room.id.slice(-6)}</small>
        <span className="rm-activity">
          <span className="rm-state" data-tone={tone}>{label}</span>
          {activity ? <span className="rm-new">{activity} new</span> : lastActivity(room)}
        </span>
      </button>
      <button type="button" className="rm-row-delete" title="Delete crew" aria-label={"Delete crew " + room.goal + " #" + room.id.slice(-6)}
        onClick={() => remove(room.id)}><TrashIcon/></button></div>)}
    </div>
    <select value={id} aria-label="Choose mission" onChange={e => choose(e.target.value)}>
      {!id && <option value="" disabled>Choose an open crew</option>}
      {items.map(({room,label,activity}) => <option key={room.id} value={room.id}>{activity ? activity + " new · " : ""}{room.goal} · {label} · #{room.id.slice(-6)}</option>)}
    </select>
  </nav>;
}

// A stale selection must never silently open a different conversation.
export function selectedRoom(rooms: Room[], id: string, follow?: { id?: string }) {
  if (follow) return rooms.find(r => r.id === follow.id);
  return id ? rooms.find(r => r.id === id) : rooms[0];
}

// An opaque room ID is sufficient to reopen the right conversation.
// Keep the two windows independent. Never persist text or a join code.
export function rememberedRoom(value: string | null) {
  return value && /^[a-f0-9]{16}$/.test(value) ? value : "";
}
const locationKey = (dashboard?: boolean) => dashboard ? "agentCrew.dashboardRoom" : "agentCrew.panelRoom";
function previousRoom(dashboard?: boolean) {
  try { return rememberedRoom(localStorage.getItem(locationKey(dashboard))); }
  catch { return ""; }
}
function rememberRoom(id: string, dashboard?: boolean) {
  try {
    if (!id) localStorage.removeItem(locationKey(dashboard));
    else if (rememberedRoom(id)) localStorage.setItem(locationKey(dashboard), id);
  } catch { /* The room is still usable when preferences are unavailable. */ }
}
type RoomsProps = {
  scannedAt: number;
  agents: Agent[];
  close: () => void;
  requestedRoom?: RoomRequest;
  onRoomChange?: (id: string | null) => void;
  dashboard?: boolean;
  classic?: () => void;
  onUpdates?:()=>void; onLinear?:()=>void;
};
export function Rooms({ agents, scannedAt, close, requestedRoom, onRoomChange, dashboard, classic, onUpdates, onLinear }: RoomsProps) {
  const [data, setData] = useState<Snapshot>();
  const [offline, setOffline] = useState(false);
  const [id, select] = useState(() => requestedRoom?.id ?? previousRoom(dashboard));
  const [creating, setCreating] = useState(requestedRoom?.id === null);
  const [detail, showDetail] = useState(!!requestedRoom);
  const [deleting, setDeleting] = useState("");
  const top = useRef<HTMLDivElement>(null);
  const version = useRef(0);
  const open = useCallback((next: string) => {
    setCreating(false);
    select(next);
    top.current?.scrollIntoView({block:"start"});
  }, []);
  const create: Create = async (goal, manager, plan, providers, apps, extras, aliases, lead) => {
    const expectedRoom = follow.following ? follow.selection.id : undefined;
    // An unlinked chat may create a separate empty crew. It never joins or
    // inherits members from the last selected room.
    const room = await call<string>("mission_create", { goal, manager, plan, providers, apps, extras, aliases, lead, expectedRoom });
    if (follow.following) follow.toggle(false);
    await refresh(() => true);
    open(room);
    showDetail(true);
    return room;
  };
  const refresh = useCallback(async (current: () => boolean) => {
    const now = ++version.current;
    try {
      const snapshot = await call<Snapshot>("mission_rooms");
      if (!current() || now !== version.current) return;
      if (!snapshot) throw Error();
      const active = new Set(snapshot.rooms.map(r => r.id));
      const recipients = new Map(snapshot.rooms.map(r => [r.id, draftKeys(r)]));
      messages.retain(active, recipients, "both");
      tasks.retain(active, recipients, "both");
      attachments.retain(active, recipients);
      for (const key of seenThrough.keys()) if (!active.has(key)) seenThrough.delete(key);
      for (const r of snapshot.rooms) {
        if (!seenThrough.has(r.id)) seenThrough.set(r.id, r.entries.at(-1)?.id ?? 0);
      }
      setOffline(false);
      setData(snapshot);
    } catch {
      if (current() && now === version.current) setOffline(true);
    }
  }, []);
  useEffect(() => pollCrew(refresh), [refresh]);
  useEffect(() => {
    if (!requestedRoom) return;
    showDetail(true);
    if (requestedRoom.id) open(requestedRoom.id);
    else setCreating(true);
  }, [requestedRoom, open]);
  const follow = usePanelChat(!!classic);
  // Never fall back to the first or last room for an unknown conversation.
  const selected = !creating && data ? selectedRoom(data.rooms, id, follow.following ? follow.selection : undefined) : undefined;
  const missing = !creating && !!id && !!data && !selected;
  const showList = data && (data.rooms.length > 1 || (!selected && !!data.rooms.length));
  useEffect(() => {
    if (follow.following) return;
    if (missing && previousRoom(dashboard) === id) rememberRoom("",dashboard);
    if (!selected) return;
    if (previousRoom(dashboard) !== selected.id) rememberRoom(selected.id,dashboard);
    if (!id) select(selected.id);
  }, [selected, id, missing,dashboard,follow.following]);
  const currentId = dashboard && !detail ? undefined : selected?.id;
  const latestId = selected?.entries.at(-1)?.id ?? 0;
  useEffect(() => {
    if (!currentId || offline) return;
    const seen = () => {
      if (!document.hidden && document.hasFocus()) seenThrough.set(currentId, latestId);
    };
    seen();
    window.addEventListener("focus", seen);
    document.addEventListener("visibilitychange", seen);
    return () => {
      window.removeEventListener("focus", seen);
      document.removeEventListener("visibilitychange", seen);
    };
  }, [currentId, latestId, offline]);
  useEffect(() => {
    onRoomChange?.(selected?.id ?? null);
  }, [selected?.id, onRoomChange]);
  // Look the crew up on every refresh, so the dialog closes if it is already gone.
  const doomed = offline ? undefined : data?.rooms.find(r => r.id === deleting);
  const remove = async (room: Room) => {
    await call("mission_action", { id: room.id, audience: recipientSessions(room), action: { action: "disconnect" } });
    await refresh(() => true);
    setDeleting("");
    if (previousRoom(dashboard) === room.id) rememberRoom("",dashboard);
    select(previous => previous === room.id ? "" : previous);
  };
  const sendTo = async (selected:Room|undefined,action:Action) => {
    if (!selected || offline || !data?.rooms.includes(selected)) throw Error();
    if (follow.following && await call<string>("panel_chat") !== selected.id) {
      throw "Chat changed. Check the crew before sending.";
    }
    const current = {id: selected.id, audience: recipientSessions(selected)};
    if (action.action === "decide_merge") {
      const { request, sha, approve } = action;
      await call("mission_decide_merge", { ...current, request, sha, approve });
    } else if (action.action === "message" && action.image) {
      await call("mission_share_image", { ...current, target:action.target, text:action.text, image:action.image });
    } else {
      const link = "target" in action ? selected.links?.find(l=>l.app===action.target) : undefined;
      const linkRevision = linkCardRevision(link);
      await call("mission_action", { ...current, followChat:follow.following || undefined, linkRevision, action: action.action === "message" ? { action:"message", target:action.target, text:action.text } : action });
    }
    await refresh(()=>true);
  };
  const send:Send = action => sendTo(selected,action);
  const recentAgents = Date.now() - scannedAt < 15_000 ? agents : [];
  if (classic) return <ActivityPanel create={create} follow={follow} rooms={data?.rooms} room={selected} offline={offline}
    warning={data?.storageWarning} agents={recentAgents} open={open} send={send} classic={classic} hide={close}/>;
  const single = dashboard && !offline && selected && !showList;
  const workspace = dashboard && data;
  return <>
  {workspace && <div hidden={detail||offline} inert={detail||offline} className="workspace-host">
    <CrewWorkspace suspended={detail||offline} rooms={data.rooms} agents={recentAgents} warning={data.storageWarning}
      send={sendTo} newRoom={()=>{setCreating(true); showDetail(true);}}
      inspect={room=>{open(room.id); showDetail(true);}} dashboard={close}
      onUpdates={onUpdates} onLinear={onLinear}/>
  </div>}
  {(!workspace || detail || offline) && <div className="rm" ref={top} data-single={!!single}>
    {workspace && !offline && <Button variant="ghost" size="sm" onClick={()=>showDetail(false)}>← Workspace</Button>}
    {!single && <header className="rm-title">
      <h1>Crews{data && data.rooms.length > 0 && <small> · {data.rooms.length}</small>}</h1>
      <div className="rm-actions">
        {data && !offline && !creating && !!data.rooms.length && <Button size="sm" onClick={() => setCreating(true)}>
          <span aria-hidden="true">＋ </span>New crew
        </Button>}
        {!dashboard && <Button variant="ghost" size="sm" onClick={close}>Back</Button>}
      </div>
    </header>}
    <Reviews agents={agents} only={request => offline || !inRoom(selected, request)}/>
    {data?.storageWarning && <div className="rm-alert" role="alert">{data.storageWarning}</div>}
    {missing && <div role="status" className="rm-alert">This crew closed or its invitation expired. {data?.rooms.length ? "Choose another crew or start a new one." : "Start a new crew below."}</div>}
    {doomed && <DeleteCrew key={doomed.id} room={doomed} close={() => setDeleting("")} remove={() => remove(doomed)}/>}
    {offline ? <p role="alert">{isMock ? "Pairing is available in the installed Mac app." : "Open one installed copy of Agent Crew to connect your chats."}</p> :
      !data ? <p>Checking crews…</p> : <div className="rm-workspace" data-list={showList}>
        {showList && <RoomList rooms={data.rooms} id={selected?.id ?? ""} open={open} remove={setDeleting}/>}
        {selected ? <Mission key={selected.id} room={selected} onCreate={single ? () => setCreating(true) : undefined} onDelete={() => setDeleting(selected.id)} agents={recentAgents} send={send}/> : (!missing || !data.rooms.length) && <Start create={create} storageWarning={data.storageWarning} cancel={workspace ? ()=>showDetail(false) : data.rooms.length ? () => setCreating(false) : undefined}/>}
      </div>}
  </div>}
  </>;
}
