import { useEffect, useState } from "react";
import { Button } from "./affect/button";
import { call } from "./api";
import type { Room } from "./Rooms";

const apps = { antigravity:"Antigravity", devin:"Devin" };
type App = keyof typeof apps;
export type AppLink = { app: App; code:string | null; seconds:number };
export type LinkEdit = { action:"link_app" | "unlink_app"; target:App };
type Props = { disabled:boolean; post:(action:LinkEdit)=>Promise<boolean> };
type Setup = { state:"ready" | "empty" | "manual"; path:string; sample:{mcpServers:object} };

export function latestLinkedReports(room:Room, now=Date.now()) {
  return Object.values(apps).flatMap(name=>{
    const prefix=name+" · ";
    const report=[...room.entries].reverse().find(e=>e.from==="crew" && e.kind==="linked_update" && e.to==="both" &&
      e.at>now-3600000 && e.text.startsWith(prefix));
    return report ? [{...report,name,text:report.text.slice(prefix.length)}] : [];
  });
}

export function Copy({ value, label }: { value: string; label: string }) {
  const [result, set] = useState("");
  useEffect(() => { set(""); }, [value]);
  useEffect(() => {
    if (!result) return;
    const timer = window.setTimeout(() => set(""), 2500);
    return () => window.clearTimeout(timer);
  }, [result]);
  return <Button size="sm" variant="secondary" onClick={async () => {
    try { await navigator.clipboard.writeText(value); set("Copied"); }
    catch { set("Select and copy the text"); }
  }}>{result || label}</Button>;
}

function AppRow({target,link,disabled,post}:Props & {target:App;link?:AppLink}) {
  const name=apps[target];
  const [setup,set]=useState<Setup>();
  const [error,warn]=useState("");
  const [busy,working]=useState(false);
  const configure=async(install=false)=>{
    working(true); warn("");
    try { set(await call<Setup>("mission_link_setup",{target,install})); }
    catch(e) { warn(typeof e==="string" ? e : "Couldn’t check the app’s MCP settings."); }
    finally { working(false); }
  };
  useEffect(()=>{ void configure(); },[target]);
  const invite=link?.code && 'Use the agent_crew mission_link tool with action join and code '+link.code+
    '. Read MISSION.md as shared context only. Wait for my instructions. Use action update with text for public progress reports.';
  const minutes=link && Math.max(1,Math.ceil(link.seconds/60));
  const local=target==="devin" ? "Devin Local" : name;
  return <div className="rm-brief-section">
    <header>
      <div className="rm-actions">
        <h3>{name}</h3>
        {link ? <small className="rm-state" data-tone={link.code?"info":"ok"}>{link.code?
          "Invite expires in "+minutes+" min":"Linked · "+minutes+" min left if idle"}</small> :
          setup?.state==="ready" && <small>Set up · No room access</small>}
      </div>
      <div className="rm-actions">
        {link ? <Button size="sm" variant="ghost" disabled={disabled} onClick={()=>post({action:"unlink_app",target})}>
          {link.code?"Revoke invite":"Disconnect "+name}</Button> :
          setup?.state==="empty" ? <Button size="sm" variant="secondary" disabled={busy} onClick={()=>configure(true)}>Set up {name}</Button> :
          <Button size="sm" variant="secondary" disabled={disabled || busy || !setup} onClick={()=>post({action:"link_app",target})}>Invite {name}</Button>}
      </div>
    </header>
    {error && <p role="alert">{error} <button type="button" className="personal-link" onClick={()=>configure()}>Retry</button></p>}
    {setup?.state==="empty" && <small>Set up adds the local Agent Crew tool to <code>{setup.path}</code>.</small>}
    {setup?.state==="manual" && <details>
      <summary>Existing MCP settings kept. Add Agent Crew manually</summary>
      <p>Add this entry inside <code>mcpServers</code> in <code>{setup.path}</code>. Keep your existing servers.</p>
      <pre>{JSON.stringify(setup.sample.mcpServers,null,2)}</pre>
      <Copy value={JSON.stringify(setup.sample.mcpServers,null,2).slice(1,-1).trim()} label="Copy entry"/>
    </details>}
    {invite && <>
      <p>Refresh MCP servers in {local}. Paste this single-use invite only in a chat you trust.</p>
      <div className="rm-actions"><Copy value={invite} label={"Copy for "+name}/></div>
      <details><summary>Show invitation</summary><code>{invite}</code></details>
    </>}
  </div>;
}

export function RoomLinks({links,disabled,post}:Props & {links:AppLink[]}) {
  const [open,expand]=useState(false);
  const active=links.filter(l=>!l.code).length;
  return <section className="rm-brief" aria-label="Linked apps">
    <button type="button" className="rm-brief-toggle" aria-expanded={open} onClick={()=>expand(!open)}>
      <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
        <path d="m9 15 6-6M8 10l-3 3a4.3 4.3 0 0 0 6 6l3-3M16 14l3-3a4.3 4.3 0 0 0-6-6l-3 3"/>
      </svg>
      <strong>Linked apps</strong><span>Antigravity &amp; Devin</span>
      <small className="rm-state" data-tone={active?"ok":links.length?"info":""}>{active?active+" linked":links.length?"Invite pending":"Optional"}</small>
      <svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M3 5l4 4 4-4"/></svg>
    </button>
    {open && <div className="rm-brief-body">
      <p>Any chat sharing this connection can read MISSION.md and post progress. Private messages, work controls and approvals stay separate.</p>
      {(Object.keys(apps) as App[]).map(target=><AppRow key={target} target={target} link={links.find(l=>l.app===target)} post={post} disabled={disabled}/>)}
      <small>Pausing the room, restarting Agent Crew or an hour of inactivity ends access. Set up only once per app.</small>
    </div>}
  </section>;
}
