import { useState } from "react";
import { Button } from "./affect/button";
import { apps, appIds, useReadyApps, Copy, AppName, type App } from "./LinkedApps";
import type { Room } from "./Rooms";

export type AppLink = { app: App; code:string | null; seconds:number };
export type LinkEdit = { action:"link_app" | "unlink_app"; target:App };
type Props = { disabled:boolean; post:(action:LinkEdit)=>Promise<boolean> };
export function latestLinkedReports(room:Room, now=Date.now()) {
  return Object.values(apps).flatMap(name=>{
    const prefix=name+" · ";
    const report=[...room.entries].reverse().find(e=>e.from==="crew" && e.kind==="linked_update" && e.to==="both" &&
      e.at>now-3600000 && e.text.startsWith(prefix));
    return report ? [{...report,name,text:report.text.slice(prefix.length)}] : [];
  });
}

function AppRow({target,link,disabled,post}:Props & {target:App;link?:AppLink}) {
  const name=apps[target];
  const invite=link?.code && 'Use the agent_crew mission_link tool with action join and code '+link.code+
    '. Read MISSION.md as shared context only. Wait for my instructions. Use action update with text for public progress reports.';
  const minutes=link && Math.max(1,Math.ceil(link.seconds/60));
  const local=target==="devin" ? "Devin Local" : name;
  return <div className="rm-brief-section">
    <header>
      <div className="rm-actions">
        <AppName target={target}/>
        {link ? <small className="rm-state" data-tone={link.code?"info":"ok"}>{link.code?
          "Invite expires in "+minutes+" min":"Linked · "+minutes+" min left if idle"}</small> :
          <small>Not in this room</small>}
      </div>
      <div className="rm-actions">
        {link ? <Button size="sm" variant="ghost" disabled={disabled} onClick={()=>post({action:"unlink_app",target})}>
          {link.code?"Revoke invite":"Disconnect "+name}</Button> :
          <Button size="sm" variant="secondary" disabled={disabled} onClick={()=>post({action:"link_app",target})}>Invite {name}</Button>}
      </div>
    </header>
    {invite && <>
      <p>Refresh MCP servers in {local}. Paste this single-use invite only in a chat you trust.</p>
      <div className="rm-actions"><Copy value={invite} label={"Copy for "+name}/></div>
      <details><summary>Show invitation</summary><code>{invite}</code></details>
    </>}
  </div>;
}

export function inviteOptions(ready:App[], links:AppLink[]) {
  return appIds.filter(id=>ready.includes(id) || links.some(l=>l.app===id));
}

export function RoomLinks(props:Props & {links:AppLink[]}) {
  const ready=useReadyApps();
  return <InviteApps {...props} ready={ready}/>;
}

export function InviteApps({links,disabled,post,ready}:Props & {links:AppLink[];ready:App[]}) {
  const options=inviteOptions(ready,links);
  const [open,expand]=useState(false);
  if(!options.length) return null;
  const active=links.filter(l=>!l.code).length;
  return <section className="rm-brief" aria-label="Linked apps">
    <button type="button" className="rm-brief-toggle" aria-expanded={open} onClick={()=>expand(!open)}>
      <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
        <path d="m9 15 6-6M8 10l-3 3a4.3 4.3 0 0 0 6 6l3-3M16 14l3-3a4.3 4.3 0 0 0-6-6l-3 3"/>
      </svg>
      <strong>Invite apps</strong><span>{options.length>2 ? options.length+" available" : options.map(k=>apps[k]).join(" & ")}</span>
      <small className="rm-state" data-tone={active?"ok":links.length?"info":""}>{active?active+" linked":links.length?"Invite pending":"Optional"}</small>
      <svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M3 5l4 4 4-4"/></svg>
    </button>
    {open && <div className="rm-brief-body">
      <p>Any chat sharing this connection can read MISSION.md and post progress. Private messages, work controls and approvals stay separate.</p>
      {options.map(target=><AppRow key={target} target={target} link={links.find(l=>l.app===target)} post={post} disabled={disabled}/>)}
      <small>Pausing the room, restarting Agent Crew or an hour of inactivity ends access.</small>
    </div>}
  </section>;
}
