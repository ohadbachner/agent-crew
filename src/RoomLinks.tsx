import type {ReactNode} from "react";
import {appSeats,appProvider} from "./appNames";
import { botInvite, BotPickup, BotPrompt } from "./BotPrompt";
import {OpenAgent} from "./DirectApps";
import { PickupSetting } from "./AutomaticTasks";
import { Button } from "./affect/button";
import { apps, appIds, Copy, AppName, type App } from "./LinkedApps";
import { linkedStatus, lastLinkedTask, workLabel } from "./linkedWork";
import { chatLinks,agentName,coordinator,type Seat } from "./roomTeam";
import type { Room } from "./Rooms";

export type AppLink = {
  app: App; botHandle?:string|null; botAutomatic?:boolean; code: string | null; status: "invited" | "linked" | "paused" | "offline";
  automatic?:string|null; chatConnected?:boolean;
  work?: {chatListening?:boolean;permission?:{token:string;detail:string;secondsLeft?:number}|null; allowance?:{count:number;recent:string[]}|null; revision:string|null; listening:boolean; current?:{id:number;pickupSeconds?:number|null;workingSeconds?:number|null;wake?:boolean|null;text:string;picked:boolean;by?:Seat|"you"}|null};
  lastSeen: number; sinceEntry: number; cardRevision?:number; task?: string | null; chatSince?: number | null;
};
// A runner can keep its task history when a different optional chat joins.
// Return the identity shown in the window that initiated the action.
export function linkCardRevision(link?:AppLink) {
  return link ? [link.cardRevision ?? link.sinceEntry, link.code, link.work?.revision ?? null] as const : null;
}

export type LinkEdit =
  | {action:"automatic_on";target:App;file:string}
  | {action:"automatic_off";target:App}
  | {action:"allow_link_once"|"allow_link_task"|"deny_link_once";target:App;reply_to:number;code:string}
  | { action:"link_app" | "revoke_link" | "unlink_app" | "link_chat" | "unlink_chat"; target:App; text?:string } | {action:"close_link_work"|"ask_link_again";target:App;reply_to:number};
type Props = { disabled:boolean; post:(action:LinkEdit)=>Promise<boolean> };

export function latestLinkedReports(room:Room) {
  const entries=[...room.entries].reverse();
  return appSeats.flatMap(app=>{
    const name=apps[app], prefix=name+" · ";
    const link=room.links?.find(l=>l.app===app);
    if(!link || (link.code && !link.lastSeen)) return [];
    const since=link.sinceEntry ?? 0;
    const task=lastLinkedTask(room,link);
    const report=entries.find(e=>e.from==="crew" && e.kind==="linked_update" && e.to==="both" &&
      e.id>=since && e.text.startsWith(prefix));
    // A cancelled run's last progress message may still say it needs approval.
    // Keep that message in history, never present it as current work.
    const stopped = task && ["closed","expired","interrupted"].includes(task.delivery);
    if(task && (!report || task.id>report.id || (stopped && report.reply_to===task.id)))
      return [{...task,app,name,text:task.text}];
    return report ? [{...report,app,name,text:report.text.slice(prefix.length)}] : [];
  }).sort((a,b)=>b.id-a.id);
}

type Entry = Room["entries"][number];
const answers=(room:Room,entry:Entry,app:App)=>room.entries.some(e=>
  e.kind==="linked_reply" && e.app===app && e.reply_to===entry.id);

// The app reads messages only when it next checks in. Never imply it was woken.
export function linkedReceipts(room:Room, entry:Entry) {
  if(entry.from!=="you" || entry.kind!=="message" || entry.to!=="both") return [];
  return appSeats.flatMap(app=>{
    if(entry.app && entry.app!==app) return [];
    const link=chatLinks(room).find(l=>l.app===app);
    const label=answers(room,entry,app) ? "Replied" : !link || entry.id<link.chatSince! ? "" :
      entry.fetched_by?.includes(app) ? "Checked" : "Waiting for "+agentName(room,app)+" to check in";
    return label ? [{app,label}] : entry.app ? [{app,label:"Not answered"}] : [];
  });
}

export const waitingFor=(room:Room, app:App)=>room.entries.filter(e=>
  linkedReceipts(room,e).some(r=>r.app===app && r.label!=="Replied" && r.label!=="Not answered")).length;

export function inviteOptions(ready:App[], links:AppLink[]) {
  return appSeats.filter(id=>ready.includes(id) || links.some(l=>l.app===id));
}

// A task runner can be available even when its separate chat is offline.
// Both chat-only waits and manual task/message waits can receive a message.
export function chatState(link:AppLink) {
  if(link.app==="grokbot" && link.status==="linked" && !link.work?.chatListening && !link.work?.listening) return link.botAutomatic?"Chat on demand":"Manual check-in";
  if (link.status!=="linked" || !link.chatConnected) return "Chat offline";
  return link.work?.chatListening || link.work?.listening ? "Listening" : "Chat idle";
}

export function linkState(link?:AppLink) {
  if(!link) return "Available";
  if(link.code) return "Invited";
  if(link.status==="offline") return "Offline";
  if(link.status==="paused") return "Paused";
  return "Linked";
}

function Fold({when,name,children}:{when:boolean;name:string;children:ReactNode}) {
  return when ? <details className="rm-link-more"><summary aria-label={name+" details"}>Details</summary>{children}</details> : <>{children}</>;
}

export function InviteApps({links,disabled,post,ready,room,newTask}:Props & {links:AppLink[];ready:App[];room:Room;newTask?:(app:App)=>void}) {
  const reports=room && latestLinkedReports(room);
  return <>{inviteOptions(ready,links).map(target=>{
    const link=links.find(l=>l.app===target);
    const name=agentName(room,target), state=linkState(link);
    const report=link && reports?.find(r=>r.app===target);
    const invite=link?.code && (target==="grokbot" ? botInvite(link.code) : 'Use the agent_crew mission_link tool with action join and code '+link.code+
      '. Read MISSION.md as shared context only. Wait for my instructions. Use action update with task and text for public progress reports.');
    const task=link?.work?.current;
    const last=room && link && lastLinkedTask(room,link);
    const work=linkedStatus(link);
    const auto=!!link?.automatic;
    const available=!!room?.automaticApps?.includes(appProvider(target));
    const primary=appProvider(target);
    const seen=link?.lastSeen ? new Date(link.lastSeen) : null;
    const chats=!!seen && link?.chatSince!=null;
    const unanswered=chats ? waitingFor(room,target) : 0;
    const chat=chats && !room.paused && !invite ? chatState(link) : "";
    return <section key={target+":"+(link?.sinceEntry??"new")} className="rm-person rm-linked" aria-label={name+" work"}>
      <header><strong><AppName target={target} iconOnly/>{name}</strong>{room && coordinator(room)===target && <small>Manager</small>}<small>{work || (auto || link?.botAutomatic ? "Automatic pickup" : link?.work?.revision ? "Ready for tasks" : chats ? "Chat only" : "Mission updates only")}</small>
        {chat && chat!==work && <small>{chat}</small>}
        <span className="rm-state" data-tone={state==="Linked"?"ok":state==="Offline"?"warn":""}>{state}</span>
      </header>
      <div className="rm-work-body">
        {target==="grokbot" && (invite ? <BotPrompt prompt={invite} disabled={disabled || room.paused}/> :
          link?.botHandle && <BotPickup key={link.botHandle} id={room.id} handle={link.botHandle} automatic={link.botAutomatic} busy={!!task} disabled={disabled || (!!room.paused && !link.botAutomatic)}/>)}
        {target==="grokbot" && task && !task.picked && task.wake===false && <small role="alert">Couldn’t confirm delivery. Check Grok Bot or use manual fallback.</small>}
        {invite ? <p>Paste this single-use invite in a trusted {name} chat within 10 minutes.</p> :
          !link ? <p className="rm-empty">Not in this crew yet</p> :
          <>
            {task ? <>
              <h3 className="rm-progress">{task.text}</h3>
              {task.picked && report?.reply_to===task.id && <p className="rm-progress">{report.text}</p>}
              {target!=="grokbot" && !auto && !task.picked && !link.work?.listening && <>
                <small>Ask {name} to check the crew in its own app.</small>
                <Copy label={"Copy pickup for "+name} value={"Use agent_crew mission_link action pickup with reply_to "+task.id+". Work only if you get the matching one-time userTask. Use update and finish with the task ID in reply_to and a public summary in text. Normal permissions apply."}/>
              </>}
              <Button size="sm" variant="secondary" disabled={disabled} onClick={()=>post({action:"close_link_work",target,reply_to:task.id})}>
                {auto ? "Stop task" : task.picked?"Close task":"Cancel start"}
              </Button>
              {task.picked && !auto && <small>Closing ends tracking. Stop running work in {name}.</small>}
            </> : <>
            {link.task && <h3 className="rm-progress">{link.task}</h3>}
            {last && !link.task && <small>{workLabel(last.delivery)} · {last.text}</small>}
            {report?.kind==="linked_update" ? <p className="rm-progress">{report.text}</p> :
              !link.task && !last && <p className="rm-empty">No task assigned</p>}
            {link.status==="linked" && link.work && !link.work.revision && <small>Reload the Agent Crew connector in {name} and reconnect to receive tasks.</small>}
            {link.status==="linked" && link.work?.revision && newTask && <Button variant="secondary" size="sm" disabled={disabled}
              aria-label={"New task for "+name} onClick={()=>newTask(target)}>New task</Button>}
            </>}
          </>}
      </div>
      {room && (primary==="devin" || primary==="antigravity") && !available && <small>Automatic tasks · CLI unavailable</small>}
      {unanswered>0 && !invite && <div className="rm-link-chat"><small>{unanswered} {unanswered===1?"message is":"messages are"} waiting for {name}.</small>
            {target!=="grokbot" && chat==="Chat idle" && <Copy value="Use the agent_crew mission_link tool with action check. Answer each message in chat.awaitingYourReply with action reply." label={"Copy for "+name}/>}</div>}
      {/* A linked app keeps its rarely used controls folded. Anything needing a decision stays open. */}
      <Fold when={state==="Linked"} name={name}>
      {room && (primary==="devin" || primary==="antigravity") && <>
        {(auto || !available || task) && <OpenAgent name={name} app={target} disabled={disabled}/>}
        {auto && !task && !link?.chatConnected && !invite && ready.includes(primary) &&
          <Button size="sm" variant="secondary" disabled={disabled} onClick={()=>post({action:"link_app",target})}>Invite chat separately</Button>}
      </>}
      {(auto || available) && <PickupSetting name={name} app={target} link={link} project={room?.project||room?.members[0]?.cwd} post={post} disabled={disabled}/>}
      {target!=="grokbot" && !auto && state==="Linked" && link?.work?.revision && !link.work.listening && !task && <details>
        <summary>Listen for the next task or message</summary>
        <small>Paste in the intended {name} chat. It can wait for up to 40 seconds at a time.</small>
        <Copy label={"Copy for "+name} value="Use agent_crew mission_link action wait once. Answer each message in chat.awaitingYourReply with reply. For pendingWork use pickup with its id in reply_to. Only a matching one-time userTask starts work. Keep normal tool permissions. Report with update and finish, using the task ID in reply_to and a short summary in text."/>
      </details>}
      {!auto && seen && (state==="Offline" || invite) && <small>When a new chat joins, its name, personal role, skills and leadership reset.</small>}
      {state==="Offline" && room?.subcrews?.some(g=>g.parts.some(p=>p.name===target)) &&
        <small>Reconnect keeps this app’s subcrew plans. Remove clears them.</small>}
      {state==="Offline" && chats && <small>After it reconnects, turn on chat again.</small>}
      {seen && !invite && (!auto || link?.chatConnected || chats) && <div className="rm-link-chat">
        {!chats && <small>Chat is off. When on, {name} reads new messages to everyone and the replies. Private messages and screenshots stay hidden.</small>}
        <Button size="sm" variant={chats?"ghost":"secondary"} disabled={disabled || (!chats && room?.paused)}
          aria-label={(chats?"Turn off chat for ":"Turn on chat for ")+name}
          onClick={()=>post({action:chats?"unlink_chat":"link_chat",target})}>{chats?"Turn off chat":"Turn on chat"}</Button>
      </div>}
      <footer>
        {invite ? target==="grokbot" ? null : <Copy value={invite} label={"Copy for "+name}/> :
          (!link || state==="Offline") && ready.includes(primary) && !auto ?
            <Button variant="secondary" size="sm" disabled={disabled || room?.paused}
              aria-label={(link?"Reconnect ":"Add ")+name+(link?"":" to crew")}
              onClick={()=>post({action:"link_app",target})}>{link?"Reconnect":"Add to crew"}</Button> :
          seen && <small>Last seen <time dateTime={seen.toISOString()} title={seen.toLocaleString()}>
            {seen.toLocaleString([], {month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"})}
          </time></small>}
        {link && <Button size="sm" variant="ghost" disabled={disabled} onClick={()=>post({action:"unlink_app",target})}>
          {invite && !seen?"Revoke invite":"Remove "+name}</Button>}
      </footer>
      </Fold>
      {invite && seen && <Button size="sm" variant="ghost" disabled={disabled} onClick={()=>post({action:"revoke_link",target})}>Revoke invitation</Button>}
      {invite && <details><summary>Show invitation</summary><code>{invite}</code></details>}
    </section>;
  })}</>;
}
