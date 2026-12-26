import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ThinkingLoader } from "./affect/thinking-loader";
import { call, openRoomInDashboard } from "./api";
import { activityRows, chatKey, chatLabel, panelAudience, panelLayout, panelThread, type Row } from "./activityModel";
import { linkedTargets, startAction } from "./linkedWork";
import { AppName, apps, type App } from "./LinkedApps";
import { harnessLogo } from "./logos";
import { readLocal, writeLocal } from "./personal";
import { usePendingApprovals } from "./Reviews";
import { StartWork } from "./RoomStart";
import { chatLinks, entryName, isApp, providerOf, seat, type Recipient } from "./roomTeam";
import { recentSteps } from "./roomWork";
import type { Room, Send } from "./Rooms";
import type { Agent } from "./types";
import { ACTIVITY_DRAFTS } from "./Updater";
import mark from "../website/assets/mark.svg";
import "./activity.css";

const EDGE = "agentCrew.panelEdge";
type Props = {
  follow: ReturnType<typeof import("./usePanelChat").usePanelChat>;
  rooms?: Room[]; room?: Room; agents: Agent[]; offline: boolean; warning?: string | null;
  open: (id: string) => void; send: Send; classic: () => void; hide: () => void;
};
type View = "activity" | "chat" | "menu";
type Draft = { room: string; key: string; text: string };
const targets = (room: Room): Recipient[] => ["both", ...room.members.map(seat), ...chatLinks(room).map(l=>l.app)];
const measure = () => panelLayout(window.innerWidth,window.innerHeight);

function Person({ row, click }: {row: Row; click: () => void}) {
  const { name, id, tone, label } = row;
  return <button className="ap-person" data-tone={tone} data-lead={row.lead}
    title={name + " · " + label} aria-label={name + ", " + label} onClick={click}>
    <span className="ap-avatar" aria-hidden="true">
      {isApp(id) ? <AppName target={id} size={40} iconOnly/> : harnessLogo(providerOf(id),40)}
      <i>{tone==="done" ? "✓" : tone==="review" || tone==="warn" ? "!" : ""}</i>
    </span>
    <span className="ap-info">
      <span className="ap-name"><b>{name}</b>{row.lead && <small>Lead</small>}</span>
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
          <p dir="auto">{kinds[e.kind] && <small>{kinds[e.kind]} · </small>}{text || "Open attachment in dashboard"}</p>
        </article>;
      }) : <p>No recent messages</p>}
    </div>
    {unread && <button className="ap-latest" onClick={()=>{if(thread.current) thread.current.scrollTop=thread.current.scrollHeight;}}>New messages ↓</button>}
  </section>;
}

export function ActivityPanel({ follow, rooms, room, agents, offline, warning, open, send, classic, hide }: Props) {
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
  const roster = room && panelAudience(room);
  const previous = useRef(roster);
  const previousRoom = useRef(room?.id);
  const rows = room && !offline ? activityRows(room,agents,approvals) : [];
  const selected = rows.find(r=>r.id===detail);
  const recipients = room ? targets(room) : [];
  const targetKey = room && chatKey(room,recipient);
  const draft = drafts.find(d=>d.room===room?.id && d.key===targetKey);
  const text = draft?.text ?? "";
  const available = room && !offline && !room.paused;
  const canChat = available && recipients.length > 1 && recipients.includes(recipient);
  const canStart = available && (!room.chat_only || linkedTargets(room).length > 0);

  const dirty = !!(drafts.length || start || busy);
  const screen = (next: View) => { show(next); inspect(undefined); fail(""); };
  const dashboard = () => void openRoomInDashboard(room?.id ?? null).catch(()=>fail("Couldn’t open the dashboard."));
  const fold = () => void call("fold_panel",{folded:!folded}).catch(()=>fail("Couldn’t resize the panel."));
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
    if (previous.current !== roster) {
      if (previous.current) {
        input.current?.blur();
        // Only shared chat can follow the active conversation across roster changes.
        if (view !== "menu" && !(view === "chat" && recipient === "both" && (follow.following || previousRoom.current === room?.id))) screen("activity");
        if (start || (room && !recipients.includes(recipient))) fail("Crew changed. Check recipients.");
      }
      review(undefined);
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
    if (lock.current || !available || folded) return;
    lock.current = true;
    pending(true);
    fail("");
    try {
      await send(action);
      if (action.action === "message") {
        edit(all=>all.filter(d=>d!==draft));
        screen("chat");
      } else {
        review(undefined);
        screen("activity");
      }
    } catch(e) { fail(typeof e === "string" ? e : "Check the crew before trying again."); }
    finally { pending(false); lock.current=false; }
  }
  function message() {
    if (canChat && text.trim()) void post({action:"message",target:recipient,text});
  }
  const empty = offline ? "Can’t reach crews" : !rooms ? "Checking crews…" : !room ?
    follow.following ? follow.selection.hint ?? "No crew for this chat" : rooms.length ? "Choose a crew" : "New crew" : !rows.length ? "Invite agents" : "";
  const menu = view==="menu" && !folded;
  const chat = view==="chat" && !folded;
  return <main className="activity-panel" aria-label="Crew activity" data-top={top} data-fold={folded}>
    <header className="ap-bar">
      <button className="ap-title" aria-label="Panel menu" aria-expanded={menu} title="Choose crew or panel position"
        onClick={()=>folded ? fold() : screen(menu ? "activity" : "menu")}>
        <img src={mark} width="22" alt=""/><span>Agent Crew</span><small>⌄</small>
      </button>
      <button className="ap-fold" aria-label={folded?"Expand panel":"Collapse panel"} title={folded?"Expand":"Collapse"} onClick={fold}>
        <svg width="17" height="17" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5">
          <rect x="1.8" y="2.8" width="14.4" height="12.4" rx="2.5"/><path d={top?"M2 7h14":"M11 3v12"}/>
        </svg>
      </button>
    </header>
    {!folded && !!room && !menu && <nav className="ap-tabs" aria-label="Panel view">
      <button aria-pressed={!chat} onClick={()=>screen("activity")}>Activity</button>
      <button aria-pressed={chat} onClick={()=>screen("chat")}>Chat</button>
    </nav>}
    {menu ? <section className="ap-menu" aria-label="Panel settings">
      <label>Position<select aria-label="Panel position" value={top?"top":"right"} onChange={e=>void position(e.target.value==="top"?"top":"right")}>
        <option value="right">Right</option><option value="top">Top</option>
      </select></label>
      <label>Follow active chat<input type="checkbox" checked={follow.following} disabled={busy}
        onChange={e=>follow.toggle(e.target.checked)}/></label>
      <small>Uses macOS Accessibility to match the open chat to its crew on this Mac.</small>
      <button onClick={dashboard}>Open dashboard ↗</button>
      <button disabled={dirty} title={dirty?"Finish drafts first":undefined} onClick={classic}>Classic panel</button>
      <button onClick={hide}>Hide panel</button>
    </section> : chat && room ? <Conversation key={room.id+(recipient==="both" ? "" : targetKey)} room={room} recipient={recipient} back={()=>choose("both")}/> : selected && room && !folded ? <section className="ap-detail">
      <button onClick={()=>screen("activity")}>‹ Activity</button>
      <Person row={selected} click={()=>screen("activity")}/>
      {recentSteps(room,agents).filter(s=>s.provider===selected.id).slice(0,3).map((s,i)=><p key={i}>{s.label}</p>)}
      {recipients.includes(selected.id) && <button disabled={busy} onClick={()=>{choose(selected.id); screen("chat"); input.current?.focus();}}>Message</button>}
      <button onClick={dashboard}>Open crew ↗</button>
    </section> : empty ? <button className="ap-empty" disabled={!rooms} onClick={folded?fold:follow.following ? ()=>screen("menu") : dashboard}>{folded?"…":empty}</button> :
    <div className="ap-tree" data-led={rows[0]?.lead}>
      {rows.map(row=><Person key={row.id} row={row} click={()=>{
        if (row.tone==="review") return dashboard();
        if (folded) fold();
        screen("activity"); inspect(row.id);
      }}/>)}
    </div>}
    {!folded && <footer className="ap-controls">
      {(error || warning) && <div className="ap-alert" role="alert">{error || warning}</div>}
      {!!rooms?.length && <div className="ap-crew">
        <select disabled={busy} aria-label="Crew" title={room?.goal} value={room?.id??""}
          onChange={e=>{if (follow.following) follow.toggle(false); screen("activity"); open(e.target.value);}}>
          {!room && <option value="" disabled>Choose a crew</option>}
          {rooms.map(r=><option key={r.id} value={r.id}>{r.goal}</option>)}
        </select>
        {follow.following && <button className="ap-follow" title="Following active chat. Choosing a crew switches to manual." aria-label="Following active chat" onClick={()=>screen("menu")}>◎</button>}
        <button onClick={dashboard} aria-label="Open crew in dashboard" title="Open crew in dashboard">↗</button>
      </div>}
      {room && !menu && (available ? <>
        <div className="ap-actions">
          {canStart && <button disabled={busy} onClick={()=>{fail("");review(roster);}}>＋ Task</button>}
          {!!room.mergeRequests?.some(m=>m.status==="ready") && <button title="Review merge" aria-label="Review merge" onClick={dashboard}>{top?"!":"Review merge"}</button>}
        </div>
        {canChat && <div className="ap-write">
          <select aria-label="Message recipient" value={recipient} title={chatLabel(room,recipient)} disabled={busy}
            onChange={e=>{choose(e.target.value as Recipient); screen("chat");}}>
            {recipients.map(t=><option key={t} value={t}>{chatLabel(room,t)}{drafts.some(d=>d.room===room.id && d.key===chatKey(room,t)) && t!==recipient ? " · Draft" : ""}</option>)}
          </select>
          <textarea ref={input} aria-label="Message" rows={1} disabled={busy}
            placeholder={recipient==="both"?"Message everyone…":isApp(recipient)?"Shared with crew…":"Private message…"}
            value={text} onChange={e=>change(e.target.value)}
            onKeyDown={e=>{if (e.key==="Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {e.preventDefault(); message();}}}/>
          <button disabled={busy || !text.trim()} aria-label="Send message" onClick={message}>↑</button>
        </div>}
      </> : <button onClick={dashboard}>{offline?"Reconnect":"Sharing paused"} ↗</button>)}
    </footer>}
    {room && start && start===roster && <StartWork room={room} initial={{target:"",text:""}}
      bar={top} expand={folded ? fold : undefined} busy={busy || folded} error={offline?"Connection lost":error} close={()=>review(undefined)}
      start={(choice,text)=>post(startAction(choice.target,choice.linked_targets,text))}/>}
  </main>;
}
