import { Button } from "./affect/button";
import { apps, appIds, Copy, AppName, type App } from "./LinkedApps";
import { chatLinks } from "./roomTeam";
import type { Room } from "./Rooms";

export type AppLink = {
  app: App; code: string | null; status: "invited" | "linked" | "paused" | "offline";
  lastSeen: number; sinceEntry: number; task?: string | null; chatSince?: number | null;
};
export type LinkEdit = { action:"link_app" | "unlink_app" | "link_chat" | "unlink_chat"; target:App };
type Props = { disabled:boolean; post:(action:LinkEdit)=>Promise<boolean> };

export function latestLinkedReports(room:Room) {
  const entries=[...room.entries].reverse();
  return appIds.flatMap(app=>{
    const name=apps[app], prefix=name+" · ";
    const link=room.links?.find(l=>l.app===app);
    if(!link || (link.code && !link.lastSeen)) return [];
    const since=link.sinceEntry ?? 0;
    const report=entries.find(e=>e.from==="crew" && e.kind==="linked_update" && e.to==="both" &&
      e.id>=since && e.text.startsWith(prefix));
    return report ? [{...report,app,name,text:report.text.slice(prefix.length)}] : [];
  }).sort((a,b)=>b.id-a.id);
}

type Entry = Room["entries"][number];
const answers=(room:Room,entry:Entry,app:App)=>room.entries.some(e=>
  e.kind==="linked_reply" && e.app===app && e.reply_to===entry.id);

// The app reads messages only when it next checks in. Never imply it was woken.
export function linkedReceipts(room:Room, entry:Entry) {
  if(entry.from!=="you" || entry.kind!=="message" || entry.to!=="both") return [];
  return appIds.flatMap(app=>{
    if(entry.app && entry.app!==app) return [];
    const link=chatLinks(room).find(l=>l.app===app);
    const label=answers(room,entry,app) ? "Replied" : !link || entry.id<link.chatSince! ? "" :
      entry.fetched_by?.includes(app) ? "Checked" : "Waiting for "+apps[app]+" to check in";
    return label ? [{app,label}] : entry.app ? [{app,label:"Not answered"}] : [];
  });
}

export const waitingFor=(room:Room, app:App)=>room.entries.filter(e=>
  linkedReceipts(room,e).some(r=>r.app===app && r.label!=="Replied" && r.label!=="Not answered")).length;

export function inviteOptions(ready:App[], links:AppLink[]) {
  return appIds.filter(id=>ready.includes(id) || links.some(l=>l.app===id));
}

export function linkState(link?:AppLink) {
  if(!link) return "Available";
  if(link.code) return "Invited";
  if(link.status==="offline") return "Offline";
  if(link.status==="paused") return "Paused";
  return "Linked";
}

export function InviteApps({links,disabled,post,ready,room}:Props & {links:AppLink[];ready:App[];room:Room}) {
  const reports=room && latestLinkedReports(room);
  return <>{inviteOptions(ready,links).map(target=>{
    const link=links.find(l=>l.app===target);
    const name=apps[target], state=linkState(link);
    const report=link && reports?.find(r=>r.app===target);
    const invite=link?.code && 'Use the agent_crew mission_link tool with action join and code '+link.code+
      '. Read MISSION.md as shared context only. Wait for my instructions. Use action update with task and text for public progress reports.';
    const seen=link?.lastSeen ? new Date(link.lastSeen) : null;
    const chats=!!seen && link?.chatSince!=null;
    const unanswered=chats ? waitingFor(room,target) : 0;
    return <section key={target} className="rm-person rm-linked" aria-label={name+" work"}>
      <header><strong><AppName target={target}/></strong><small>{chats ? "Reads crew chat" : "Mission updates only"}</small>
        <span className="rm-state" data-tone={state==="Linked"?"ok":state==="Offline"?"warn":""}>{state}</span>
      </header>
      <div className="rm-work-body">
        {invite ? <p>Paste this single-use invite in a trusted {name} chat within 10 minutes.</p> :
          !link ? <p className="rm-empty">Can read MISSION.md and report progress. Once it joins, you can turn on chat.</p> :
          <>
            {link.task && <h3 className="rm-progress">{link.task}</h3>}
            {report ? <p className="rm-progress">{report.text}</p> :
              !link.task && <p className="rm-empty">No task reported · Send instructions in the linked app</p>}
          </>}
      </div>
      {state==="Offline" && room?.subcrews?.some(g=>g.parts.some(p=>p.name===target)) &&
        <small>Reconnect keeps this app’s subcrew plans. Remove clears them.</small>}
      {state==="Offline" && chats && <small>After it reconnects, turn on chat again.</small>}
      {seen && !invite && <div className="rm-link-chat">
        {!chats ? <small>Chat is off. Turn it on to let {name} read and answer new messages to everyone and see the replies. Private messages and screenshots stay hidden.</small> :
          unanswered ? <><small>{unanswered} {unanswered===1?"message is":"messages are"} waiting for {name}. Agent Crew can’t wake this app, so ask it to check in.</small>
            <Copy value="Use the agent_crew mission_link tool with action check. Answer each message in chat.awaitingYourReply with action reply." label={"Copy for "+name}/></> :
          <small>{name} reads new messages when it checks in.</small>}
        <Button size="sm" variant={chats?"ghost":"secondary"} disabled={disabled || (!chats && room?.paused)}
          aria-label={(chats?"Turn off chat for ":"Turn on chat for ")+name}
          onClick={()=>post({action:chats?"unlink_chat":"link_chat",target})}>{chats?"Turn off chat":"Turn on chat"}</Button>
      </div>}
      <footer>
        {invite ? <Copy value={invite} label={"Copy for "+name}/> :
          (!link || state==="Offline") && ready.includes(target) ?
            <Button variant="secondary" size="sm" disabled={disabled || room?.paused}
              aria-label={(link?"Reconnect ":"Add ")+name+(link?"":" to crew")}
              onClick={()=>post({action:"link_app",target})}>{link?"Reconnect":"Add to crew"}</Button> :
          seen && <small>Last seen <time dateTime={seen.toISOString()} title={seen.toLocaleString()}>
            {seen.toLocaleString([], {month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"})}
          </time></small>}
        {link && <Button size="sm" variant="ghost" disabled={disabled} onClick={()=>post({action:"unlink_app",target})}>
          {invite && !seen?"Revoke invite":"Remove "+name}</Button>}
      </footer>
      {invite && <details><summary>Show invitation</summary><code>{invite}</code></details>}
    </section>;
  })}</>;
}
