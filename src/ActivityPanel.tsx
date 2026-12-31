import { mention } from "./mention";
import {AddAgent} from "./AddAgent";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { missionGoal, responsibility } from "./missionSummary";
import { ThinkingLoader } from "./affect/thinking-loader";
import { call, openRoomInDashboard } from "./api";
import { chatKey, chatLabel, panelAudience, panelLayout, panelThread, type Row } from "./activityModel";
import { linkedTargets } from "./linkedWork";
import { AppName, apps, type App } from "./LinkedApps";
import { harnessLogo } from "./logos";
import { readLocal, useLocal, writeLocal } from "./personal";
import { usePendingApprovals } from "./Reviews";
import { StartWork } from "./RoomStart";
import { reviewStatus, agentName, chatLinks, entryName, isApp, providerOf, seat, type Recipient } from "./roomTeam";
import { recentSteps } from "./roomWork";
import { CreateCrew, CreatePlan, CrewWelcome } from "./PanelCreate";
import { jobs, layoutFrom, layoutKey, tree, lineage } from "./crewWorkspaceModel";
import type { Create, Room, Send } from "./Rooms";
import type { Agent } from "./types";
import { ACTIVITY_DRAFTS, UpdateBanner } from "./Updater";
import mark from "../website/assets/mark.svg";
import "./activity.css";
import "./panel-create.css";

const EDGE = "agentCrew.panelEdge";
type Props = {
  create: Create;
  follow: ReturnType<typeof import("./usePanelChat").usePanelChat>;
  rooms?: Room[]; room?: Room; agents: Agent[]; offline: boolean; warning?: string | null;
  open: (id: string) => void; send: Send; classic: () => void; hide: () => void;
};
type View = "activity" | "chat" | "menu" | "missions";
type Sheet = { mode:"add"|"crew"|"group"|"mission"|"welcome"; room?:string; restoreTop:boolean };
type Draft = { room: string; key: string; text: string };
const targets = (room: Room): Recipient[] => ["both", ...room.members.map(seat), ...chatLinks(room).map(l=>l.app)];
const measure = () => panelLayout(window.innerWidth,window.innerHeight);

function Person({ row, click, task }: {row: Row; click: () => void; task?: string}) {
  const { name, id, tone, label } = row;
  return <button className="ap-person" data-tone={tone} data-lead={row.lead}
    title={[name,task,label].filter(Boolean).join(" · ")} aria-label={name + ", " + label} onClick={click}>
    <span className="ap-avatar" aria-hidden="true">
      {isApp(id) ? <AppName target={id} size={40} iconOnly/> : harnessLogo(providerOf(id),40)}
      <i>{tone==="done" ? "✓" : tone==="review" || tone==="warn" ? "!" : ""}</i>
    </span>
    <span className="ap-info">
      <span className="ap-name"><b>{name}</b>{row.lead && <small>Lead</small>}</span>
      {task && <span className="ap-assignment">{task}</span>}
      {tone==="working" ? <ThinkingLoader key={label} variant="plain" size="sm" phase={0} phases={[label]}/> :
        <span className="ap-status">{label}</span>}
    </span>
  </button>;
}

function Conversation({room,recipient,back}: {room: Room; recipient: Recipient; back: () => void}) {
  const thread = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const [unread, notify] = useState(false);
  const entries = panelThread(room,recipient);
  const last = entries.at(-1)?.id;
  // The oldest message goes when a new one arrives, and WebKit has no scroll
  // anchoring. Remember what is on screen and put it back in the same place.
  const reading = useRef<[string,number][]>([]);
  const remember = (log: HTMLElement) => {
    reading.current = [...log.querySelectorAll<HTMLElement>("article")]
      .filter(a=>a.offsetTop+a.offsetHeight > log.scrollTop)
      .map(a=>[a.dataset.id!,a.offsetTop-log.scrollTop]);
  };
  useLayoutEffect(()=>{
    const log = thread.current;
    if (!log) return;
    if (follow.current) log.scrollTop = log.scrollHeight;
    else for (const [id,top] of reading.current) {
      const kept = log.querySelector<HTMLElement>(`article[data-id="${id}"]`);
      if (!kept) continue;
      log.scrollTop = kept.offsetTop-top;
      break;
    }
    remember(log);
  });
  useLayoutEffect(()=>{ if (!follow.current) notify(true); },[last]);
  const kinds: Record<string,string> = {ask:"Question",review:"Review",assign:"Assignment",work:"Task",linked_work:"Task",task:"Task",handoff:"Handoff"};
  return <section className="ap-conversation">
    {recipient !== "both" && <button onClick={back} className="ap-context">‹ Crew chat · {chatLabel(room,recipient)}</button>}
    <div className="ap-thread" ref={thread} role="log" tabIndex={0} aria-label="Recent messages" style={{overflowAnchor:"none"}}
      onScroll={e=>{
        const log=e.currentTarget;
        follow.current=log.scrollHeight-log.scrollTop-log.clientHeight<32;
        if (follow.current) notify(false);
        remember(log);
      }}>
      {entries.length ? entries.map(e=>{
        const linked = e.kind==="linked_update" ? (Object.keys(apps) as App[]).find(a=>e.text.startsWith(apps[a]+" · ")) :
          e.kind==="linked_reply" ? e.app : undefined;
        const from = linked ?? e.from;
        const to = e.to !== "both" ? e.to : e.from==="you" ? e.app : undefined;
        const text = linked && e.kind==="linked_update" ? e.text.slice(apps[linked].length+3) : e.text;
        return <article key={e.id} data-id={e.id} data-mine={from==="you"}>
          <header>
            {from!=="you" && from!=="crew" && (isApp(from) ? <AppName target={from} size={17} iconOnly/> : harnessLogo(providerOf(from),17))}
            <b>{entryName(room,from,e.id)}</b>
            {to && <span>→ {entryName(room,to,e.id)}</span>}
            {e.at && <time>{new Date(e.at).toLocaleTimeString([],{hour:"2-digit",minute:"2-digit"})}</time>}
          </header>
          <p dir="auto">{kinds[e.kind] && <small>{kinds[e.kind]}{e.kind === "review" && " · " + reviewStatus(room,e)} · </small>}{text || "Open attachment in dashboard"}</p>
        </article>;
      }) : <p>No recent messages</p>}
    </div>
    {unread && <button className="ap-latest" onClick={()=>{if(thread.current) thread.current.scrollTop=thread.current.scrollHeight;}}>New messages ↓</button>}
  </section>;
}

// Only the panel can attach a display shortcut. No pairing or message action.
function CodexShortcut({rooms}: {rooms: Room[]}) {
  const [token, setToken] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setToken("");
    setError("");
    call<string>("panel_codex_link").then(t => { if(active) setToken(t); })
      .catch(() => { if(active) setError("Open the Codex chat again."); });
    return () => { active = false; };
  }, [retry]);
  async function remember(room: Room, name: string) {
    setSaving(true);
    try {
      await call("panel_codex_link", { token, room:room.id, seat:name });
    } catch {
      setError("Chat changed. Check the selected chat.");
      setSaving(false);
    }
  }
  const choices = rooms.flatMap(room => room.members.filter(m=>m.provider==="codex")
    .map(m=>({room,name:seat(m)})));
  return <section className="ap-menu" aria-label="Codex sidebar shortcuts">
    <strong>Follow this Codex chat</strong>
    <small>Choose its crew for this session. This only changes the sidebar.</small>
    {error ? <><small role="alert">{error}</small><button onClick={()=>setRetry(n=>n+1)}>Try again</button></> :
      choices.map(({room,name})=><button key={room.id+name} disabled={!token||saving}
        onClick={()=>void remember(room,name)}>
        {room.goal} · {agentName(room,name)}
      </button>)}
    {!choices.length && <small>Join a crew in Codex first.</small>}
  </section>;
}

export function ActivityPanel({ create, follow, rooms, room, agents, offline, warning, open, send, classic, hide }: Props) {
  const [{top,folded}, resize] = useState(measure);
  const [view, show] = useState<View>("activity");
  const [detail, inspect] = useState<Row["id"]>();
  const [recipient, choose] = useState<Recipient>("both");
  const [drafts, edit] = useState<Draft[]>([]);
  const [start, review] = useState<string>();
  const [error, fail] = useState("");
  const [busy, pending] = useState(false);
  const lock = useRef(false);
  const approvals = usePendingApprovals();
  const input = useRef<HTMLTextAreaElement>(null);
  const [branch, selectBranch] = useState("");
  const [sheet, present] = useState<Sheet>();
  const branches = tree(rooms??[], agents, approvals, layoutFrom(useLocal(layoutKey)));
  const root = branches.find(b=>b.room===room && !b.group);
  const scope = branches.find(b=>b.room===room && b.key===branch) ?? root;
  const group = scope?.group;
  const roster = room && JSON.stringify([panelAudience(room),group?.id,group?.revision]);
  const missions = jobs(branches.filter(b=>b.room===room)).filter(j=>!group ||
    (j.branch===scope || (j.owner && scope?.people.some(p=>p.id===j.owner) && j.title.startsWith("["+group.name+"] "))));
  const taskScope=room && JSON.stringify([room.id,group?.id]);
  const previous = useRef(roster);
  const previousRoom = useRef(room?.id);
  const rows = room && !offline ? scope?.people??[] : [];
  const selected = rows.find(r=>r.id===detail);
  const recipients = room ? targets(room) : [];
  const targetKey = room && chatKey(room,recipient);
  const draft = drafts.find(d=>d.room===room?.id && d.key===targetKey);
  const text = draft?.text ?? "";
  const route = room && mention(room,recipients,recipient,text);
  const available = room && !offline && !room.paused;
  const canChat = !group && available && recipients.length > 1 && recipients.includes(recipient);
  const canStart = available && (!room.chat_only || linkedTargets(room).length > 0);

  const dirty = !!(sheet || drafts.length || start || busy);
  const screen = (next: View) => { show(next); inspect(undefined); fail(""); };
  const dashboard = () => void openRoomInDashboard(room?.id ?? null).catch(()=>fail("Couldn’t open the dashboard."));
  const fold = () => void call("fold_panel",{folded:!folded}).catch(()=>fail("Couldn’t resize the panel."));
  async function begin(mode: Sheet["mode"]) {
    fail("");
    if (top) {
      try { await call("set_panel_edge",{edge:"right"}); }
      catch { fail("Couldn’t expand the form."); return; }
    }

    present({mode,room:room?.id,restoreTop:sheet?.restoreTop??top});
  }
  function finish() {
    if (sheet?.restoreTop) void call("set_panel_edge",{edge:"top"}).catch(()=>fail("Choose Top in the panel menu."));
    present(undefined);
    screen("activity");
  }
  const createHere:Create=async (...args)=>{
    if(lock.current) throw "Already creating a crew.";
    lock.current=true;
    pending(true);
    try{
      const id=await create(...args);
      selectBranch("");
      present({mode:"welcome",room:id,restoreTop:!!sheet?.restoreTop});
      return id;
    }finally{pending(false);lock.current=false;}
  };
  const submit:Send=async action=>{
    if (lock.current || !available || folded || sheet?.room!==room?.id) throw "Check the selected crew.";
    lock.current=true;
    pending(true);
    try{await send(action)}finally{pending(false);lock.current=false;}
  };
  async function position(edge:"top"|"right") {
    try {
      await call("set_panel_edge",{edge});
      writeLocal(EDGE,edge);
      screen("activity");
    } catch { fail("Couldn’t move the panel."); }
  }
  useEffect(()=>{
    const sync = () => resize(measure());
    window.addEventListener("resize",sync);
    if (readLocal(EDGE) === '"top"') void position("top");
    return () => window.removeEventListener("resize",sync);
  },[]);
  useEffect(()=>{ writeLocal(ACTIVITY_DRAFTS,dirty); },[dirty]);
  useLayoutEffect(()=>{
    if (!rooms) return;
    edit(all=> {
      const valid = all.filter(d=> {
        const r = rooms.find(r=>r.id===d.room);
        return r && targets(r).some(t=>chatKey(r,t)===d.key);
      });
      return valid.length===all.length ? all : valid;
    });
    if (previousRoom.current !== room?.id && !scope?.group) selectBranch("");
    if (previous.current !== roster) {
      if (previous.current) {
        input.current?.blur();
        // Only shared chat can follow the active conversation across roster changes.
        if (view !== "menu" && !(view === "chat" && recipient === "both" && (follow.following || previousRoom.current === room?.id))) screen("activity");
        if ((start && start!==taskScope) || (room && !recipients.includes(recipient))) fail("Crew changed. Check recipients.");
      }
      if(start!==taskScope) review(undefined);
      choose("both");
      previous.current = roster;
      previousRoom.current = room?.id;
    }
  },[rooms,roster]);
  function change(value:string) {
    if (!room || !targetKey) return;
    fail("");
    edit(all=> {
      const rest = all.filter(d=>d.room!==room.id || d.key!==targetKey);
      return value ? [...rest,{room:room.id,key:targetKey,text:value}] : rest;
    });
  }
  async function post(action: Parameters<Send>[0]) {
    const recovery = room?.paused && !offline && (action.action==="reconnect" || action.action==="resume");
    if (lock.current || (!available && !recovery) || folded) return;
    lock.current = true;
    pending(true);
    fail("");
    try {
      await send(action);
      if (action.action === "message") {
        edit(all=>all.filter(d=>d!==draft));
        choose(action.target);
        screen("chat");
      } else {
        review(undefined);
        screen("activity");
      }
    } catch(e) { fail(typeof e === "string" ? e : "Check the crew before trying again."); }
    finally { pending(false); lock.current=false; }
  }
  function message() {
    if (canChat && text.trim() && route && !route.error) void post({action:"message",target:route.to,text});
  }
  const empty = offline ? "Can’t reach crews" : !rooms ? "Checking crews…" : !room ?
    follow.following ? follow.selection.hint ?? "No crew for this chat" : rooms.length ? "Choose a crew" : "New crew" : !rows.length ? "Invite agents" : "";
  const menu = view==="menu" && !folded;
  const chat = view==="chat" && !folded;
  const bound=rooms?.find(r=>r.id===sheet?.room);
  const changed=sheet && sheet.room!==room?.id && (sheet.mode!=="crew" || follow.following);
  const chooser=!!rooms?.length && <div className="ap-crew">
    <select disabled={busy} aria-label="Crew" title={scope?.name} value={scope?.key??""}
      onChange={e=>{
        const b=branches.find(b=>b.key===e.target.value);
        if(!b)return;
        if (follow.following && b.room.id!==room?.id) follow.toggle(false);
        screen("activity"); selectBranch(b.key); open(b.room.id);
      }}>
      {!room && <option value="" disabled>Choose a crew</option>}
      {branches.map(b=><option key={b.key} value={b.key}>{lineage(branches,b.key).map(n=>n.name).join(" / ")}</option>)}
    </select>
    <button onClick={dashboard} aria-label="Open crew in dashboard" title="Open crew in dashboard">↗</button>
  </div>;
  return <main className="activity-panel" aria-label="Crew activity" data-top={top} data-fold={folded}>
    <header className="ap-bar">
      <button className="ap-title" disabled={!!sheet&&!folded} aria-label="Panel menu" aria-expanded={menu} title="Choose crew or panel position"
        onClick={()=>folded ? fold() : screen(menu ? "activity" : "menu")}>
        <img src={mark} width="22" alt=""/><span>Agent Crew</span><small>⌄</small>
      </button>
      {!folded && !sheet && <button className="ap-new" aria-label="New crew" title="New crew" disabled={busy||offline||!rooms} onClick={()=>void begin("crew")}>＋</button>}
      {(!sheet || folded) && <button className="ap-fold" aria-label={folded?"Expand panel":"Collapse panel"} title={folded?"Expand":"Collapse"} onClick={fold}>
        <svg width="17" height="17" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5">
          <rect x="1.8" y="2.8" width="14.4" height="12.4" rx="2.5"/><path d={top?"M2 7h14":"M11 3v12"}/>
        </svg>
      </button>}
    </header>
    <UpdateBanner expand={folded ? fold : undefined} />
    {sheet ? <>
      {changed && !folded && <section className="pc"><p>Active chat changed. Return to the original chat to continue or close this form.</p><button disabled={busy} onClick={finish}>Close</button></section>}
      <div className="ap-sheet" hidden={!!changed||folded} inert={!!changed||folded}>
        {sheet.mode==="crew" ? <CreateCrew rooms={rooms??[]} close={finish} create={createHere} following={follow.following} busy={busy||offline||!!changed||folded}/> :
          bound && (sheet.mode==="add" ? <section className="pc">
            <div className="ap-secondary"><strong>Add agent</strong><button disabled={busy} onClick={finish}>Done</button></div>
            <small>{group?.name??bound.goal}</small>
            <AddAgent expanded overview room={bound} group={group} send={submit} disabled={busy||offline||!!changed||folded||bound.paused||!!bound.setup||!!bound.invitation}/>
          </section> : sheet.mode==="welcome" ? <CrewWelcome room={bound} close={finish} dashboard={dashboard}
            mission={()=>void begin("mission")} group={()=>void begin("group")}/> :
            <CreatePlan room={bound} scope={group} group={sheet.mode==="group"} close={finish} busy={busy||offline||!!changed||folded} submit={submit}/>)}
      </div>
    </> : <>
    {!folded && !top && <div className="ap-context-bar">
      {chooser}
      <button disabled={busy} className="ap-mode" aria-pressed={follow.following} title="Uses macOS Accessibility to match this chat" onClick={()=>{
        if(follow.following && room)open(room.id);
        follow.toggle(!follow.following);
      }}>{follow.following?"◎ Following active chat":"◎ Follow active chat"}</button>
    </div>}
    {!folded && !!room && !menu && <nav className="ap-tabs" aria-label="Panel view">
      <button aria-pressed={view==="activity"} onClick={()=>screen("activity")}>Activity</button>
      <button aria-pressed={view==="missions"} onClick={()=>screen("missions")}>Missions</button>
      <button aria-pressed={chat} onClick={()=>screen("chat")}>Chat</button>
    </nav>}
    {menu ? <section className="ap-menu" aria-label="Panel settings">
      <label>Position<select aria-label="Panel position" value={top?"top":"right"} onChange={e=>void position(e.target.value==="top"?"top":"right")}>
        <option value="right">Right</option><option value="top">Top</option>
      </select></label>
      <label>Follow active chat<input type="checkbox" checked={follow.following} disabled={busy}
        onChange={e=>{if(!e.target.checked&&room)open(room.id);follow.toggle(e.target.checked)}}/></label>
      <small>Uses macOS Accessibility to match the open chat to its crew on this Mac.</small>
      {follow.following && <button disabled={busy} onClick={()=>void call("panel_codex_link",{clear:true})
        .then(()=>screen("activity")).catch(()=>fail("Couldn’t clear shortcuts."))}>Forget Codex sidebar shortcuts</button>}
      {room && <button onClick={()=>void begin("welcome")}>Crew overview</button>}
      {available && <button onClick={()=>void begin("group")}>＋ New sub-crew</button>}
      {canStart && (!group || (!group.done && group.parts.length>0)) && <button onClick={()=>{fail("");review(taskScope);}}>Quick task</button>}
      <button onClick={dashboard}>Open dashboard ↗</button>
      <button disabled={dirty} title={dirty?"Finish drafts first":undefined} onClick={classic}>Classic panel</button>
      <button onClick={hide}>Hide panel</button>
    </section> : view==="missions" && room && !folded ? <section className="pc ap-missions">
      {!missions.length && <p>No missions yet. Choose agents and review their assignments before starting.</p>}
      {missions.map(j=><div className="pc-ticket" key={j.key}>
        <small>{j.owner?agentName(room,j.owner):j.branch.name} · {j.state}</small><p dir="auto">{j.title}</p>
        {j.branch.group && !group && <button onClick={()=>selectBranch(j.branch.key)}>View sub-crew →</button>}
      </div>)}
    </section> : chat && room ? <Conversation key={room.id+(recipient==="both" ? "" : targetKey)} room={room} recipient={recipient} back={()=>choose("both")}/> : selected && room && !folded ? <section className="ap-detail">
      <button onClick={()=>screen("activity")}>‹ Activity</button>
      <Person row={selected} click={()=>screen("activity")}/>
      {recentSteps(room,agents).filter(s=>s.provider===selected.id).slice(0,3).map((s,i)=><p key={i}>{s.label}</p>)}
      {canChat && recipients.includes(selected.id) && <button disabled={busy} onClick={()=>{choose(selected.id); screen("chat"); input.current?.focus();}}>Message</button>}
      <button onClick={dashboard}>Open crew ↗</button>
    </section> : !folded && !offline && !room && rooms && follow.following && follow.selection.hint==="Link this Codex chat" ?
      <CodexShortcut rooms={rooms}/> : empty ? <button className="ap-empty" disabled={!rooms} onClick={folded?fold:follow.following ? ()=>screen("menu") : room?.setup||room?.invitation ? ()=>void begin("welcome") : !rooms?.length?()=>void begin("crew"):dashboard}>{folded?"…":empty}</button> :
    <div className="ap-tree" data-led={rows[0]?.lead}>
      {!folded&&!top&&<div className="ap-summary">
        <small>{group?"Sub-crew":"Crew"} · {rows.length} {rows.length===1?"agent":"agents"}</small>
        <p title={room && missionGoal(room,group)}>{room && missionGoal(room,group)}</p>
      </div>}
      {rows.map(row=><Person key={row.id} row={row} task={!top&&!folded&&scope?responsibility(scope,row):undefined} click={()=>{
        if (row.tone==="review") return dashboard();
        if (folded) fold();
        screen("activity"); inspect(row.id);
      }}/>)}
      {!top&&!folded&&room&&!!room.subcrews?.length&&<div className="ap-branches">
        <small>{group?"Parent crew":"Sub-crews"}</small>
        {group?<button onClick={()=>selectBranch("")}>‹ {room.goal}</button>:
          branches.filter(b=>b.room===room&&b.group).map(b=><button key={b.key} onClick={()=>selectBranch(b.key)}>
            <span>{b.name}</span><small>{b.group?.done?"Done":b.people.length+" "+(b.people.length===1?"agent":"agents")} ›</small>
          </button>)}
      </div>}
    </div>}
    {!folded && <footer className="ap-controls">
      {(error || warning) && <div className="ap-alert" role="alert">{error || warning}</div>}
      {top && chooser}
      {!room && !menu && <button disabled={!rooms||offline||busy} onClick={()=>void begin("crew")}>＋ New crew</button>}
      {room && !menu && !top && <div className="ap-secondary">
        <button onClick={()=>void begin("welcome")}>{room.setup||room.invitation?"Invitations":"Overview"}</button>
        {available && !room.setup && !room.invitation && <button onClick={()=>void begin("group")}>＋ Sub-crew</button>}
      </div>}
      {room && !menu && (available ? <>
        <div className="ap-actions">
          {!room.setup && !room.invitation && <button className="pc-primary" disabled={busy||!!group?.done} onClick={()=>void begin("mission")}>＋ New mission</button>}
          {!room.setup && !room.invitation && <button aria-label="Add agent" disabled={busy} onClick={()=>void begin("add")}>＋ Agent</button>}
          {!!room.mergeRequests?.some(m=>m.status==="ready") && <button title="Review merge" aria-label="Review merge" onClick={dashboard}>{top?"!":"Review merge"}</button>}
        </div>
        {group && chat && <button onClick={()=>selectBranch("")}>Shared parent chat · Open crew to reply</button>}
        {canChat && <div className="ap-write">
          <select aria-label="Message recipient" value={recipient} title={chatLabel(room,recipient)} disabled={busy}
            onChange={e=>{choose(e.target.value as Recipient); screen("chat");}}>
            {recipients.map(t=><option key={t} value={t}>{chatLabel(room,t)}{drafts.some(d=>d.room===room.id && d.key===chatKey(room,t)) && t!==recipient ? " · Draft" : ""}</option>)}
          </select>
          {(route?.error || route?.hint) && <small role="status" style={{gridColumn:"1/-1"}}>{route.error || route.hint}</small>}
          <textarea ref={input} aria-label="Message" rows={1} disabled={busy}
            placeholder={recipient==="both"?"Message or @agent…":isApp(recipient)?"Shared with crew…":"Private message…"}
            value={text} onChange={e=>change(e.target.value)}
            onKeyDown={e=>{if (e.key==="Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {e.preventDefault(); message();}}}/>
          <button disabled={busy || !!route?.error || !text.trim()} aria-label="Send message" onClick={message}>↑</button>
        </div>}
      </> : offline || room.setup || room.invitation ? <button onClick={dashboard}>Open dashboard ↗</button> :
        <button disabled={busy} onClick={()=>void post({action:room.members.some(m=>m.connected===false)?"reconnect":"resume"})}>
          {room.members.some(m=>m.connected===false)?"Reconnect agents":"Resume crew"}
        </button>)}
    </footer>}
    {room && start && start===taskScope && <StartWork room={room} send={send} group={group} initial={{target:"",text:""}}
      bar={top} expand={folded ? fold : undefined} busy={busy || folded} error={offline?"Connection lost":error} close={()=>review(undefined)}
      start={action=>post(action)}/>}
  </>}
  </main>;
}
