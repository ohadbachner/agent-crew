import { useCallback, useEffect, useRef, useState } from "react";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import { Button } from "./affect/button";
import { AppIcon, Tile, harnessLogo } from "./logos";
import {clients,clientIds,primaryCommand,setupMessage,testMessage,guides,age,connectionStatus,type Client,type Report,type Setup} from "./connectionGuides";
import { call } from "./api";
import { apps, appIds, appProvider, type App } from "./appNames";
export { apps, appIds, type App };
const installedNames = {
  antigravity:"Antigravity", devin:"Devin", copilot:"Visual Studio Code",
  desktop:"Claude", cursor:"Cursor", gemini:null, grok:null, grokbot:"Grok Bot", custom:null,
};
const colors = {antigravity:"#2a60ce",devin:"#1a8c7c",copilot:"#7953be",desktop:"#c76142",cursor:"#343944",gemini:"#3b68ce",grok:"#252733",grokbot:"#171719",custom:"#3f6b85"};
export function AppName({target,size=24,iconOnly=false}:{target:App;size?:number;iconOnly?:boolean}) {
  const name=apps[target], icon=installedNames[appProvider(target)];
  const fallback=<Tile letter={name[0]} bg={colors[appProvider(target)]} size={Math.min(size,22)}/>;
  return <span className="linked-name">
    {icon ? <AppIcon app={icon} alt="" size={size} fallback={fallback}/> : fallback}
    {iconOnly ? null : name}
  </span>;
}
function config(target:Client, install=false) {
  return call<Setup>("mission_link_setup",{target,install});
}

// Recheck when returning from Settings or an external config editor. An
// unavailable config must never hide controls for an existing connection.
export function useReadyApps() {
  const [ready,setReady]=useState<App[]>([]);
  useEffect(()=>{
    let last=0;
    async function refresh(){
      const request=++last;
      const [results,report]=await Promise.all([
        Promise.all(appIds.map(target=>config(target).catch(()=>null))),
        call<Report>("mission_connections",{target:null}).catch(()=>null)
      ]);
      const available:App[]=appIds.filter((_,i)=>results[i]?.state==="ready");
      if(report?.grokBotInstalled) available.push("grokbot");
      if(request===last) setReady([...available,"custom"]);
    }
    void refresh();
    window.addEventListener("focus",refresh);
    return ()=>{ ++last; window.removeEventListener("focus",refresh); };
  },[]);
  return ready;
}

function Docs({target}:{target:Client|"grokbot"}) {
  const [failed,set]=useState(false);
  const url=guides[target].docs;
  return <><button className="personal-link" onClick={()=>void openUrl(url).catch(()=>set(true))}>Official guide ↗</button>
    {failed && <code>{url}</code>}</>;
}

function AgentMessage({value,label}:{value:string;label:string}) {
  const [visible,show]=useState(false);
  return <>
    <div className="rm-actions">
      <Copy label={label} value={value} onFailure={()=>show(true)}/>
      <button className="personal-link" aria-expanded={visible} onClick={()=>show(!visible)}>{visible?"Hide message":"View message"}</button>
    </div>
    {visible && <pre>{value}</pre>}
  </>;
}

function Connection({target,report,refresh,unavailable}:{
  target:Client; report?:Report; refresh:(id?:Client)=>Promise<boolean>; unavailable:boolean
}) {
  const name=clients[target];
  const primary=target==="claude"||target==="codex";
  const [setup,set]=useState<Setup>();
  const [open,expand]=useState(false);
  const [error,warn]=useState("");
  const [busy,working]=useState(false);
  const result=unavailable ? undefined : report?.connectors[target];
  const configure=useCallback(async(install=false)=>{
    working(true); warn("");
    try { set(await config(target,install)); }
    catch(e) { set(undefined); warn(typeof e==="string" ? e : "Couldn’t check MCP settings."); }
    finally { working(false); }
  },[target]);
  useEffect(()=>{
    const check=()=>void configure();
    check();
    window.addEventListener("focus",check);
    return ()=>window.removeEventListener("focus",check);
  },[configure]);
  const ready=setup?.state==="ready";
  const entry=setup?.snippet ?? (setup ? JSON.stringify(setup.sample.mcpServers,null,2).slice(1,-1).trim() : "");
  const command=report?.command;
  const label=unavailable ? "Status unavailable" : connectionStatus(setup,result,!!error);
  const start=async()=>{
    expand(true);
    working(true);
    try { await refresh(target); } finally { working(false); }
  };
  const pending=result?.code && testMessage(target,result.code);
  const panel="guide-"+target;
  return <div className="linked-option">
    <div className="pref-action">
      <div>
        {primary ? <span className="linked-name">{harnessLogo(target,24)}{name}</span> : <AppName target={target}/>}
        <small className="connection-state" data-state={pending?"waiting":result?.status}>{label}</small>
      </div>
      <div className="linked-choice">
        <button className="personal-link" aria-expanded={open} aria-controls={panel}
          aria-label={(open?"Close guide for ":"Connection guide for ")+name} onClick={()=>expand(!open)}>{open?"Close guide":"Connection guide"}</button>
        <Button variant="secondary" size="sm" disabled={busy} aria-label={"Test connection with "+name}
          onClick={()=>pending ? expand(!open) : void start()}>{pending?(open?"Hide test":"View test"):"Test connection"}</Button>
      </div>
    </div>
    {open && <div className="linked-options" id={panel}>
      {unavailable && <p role="alert">Can’t verify status. Open Agent Crew on this Mac and retry.</p>}
      {pending && <div className="connection-test">
        <strong>Paste into {name} · {Math.ceil((result?.secondsLeft??0)/60)} min left</strong>
        <AgentMessage key={result?.code} label={"Copy for "+name} value={pending}/>
        <button className="personal-link" onClick={()=>void start()} disabled={busy}>New test code</button>
      </div>}
      {result?.passedAgo!=null && <p role="status" className="test-outcome">Test passed {age(result.passedAgo)}.</p>}
      {result?.expired && <p role="status">Test expired. Refresh MCP and try again.</p>}
      {error && <p role="alert">{error}</p>}
      <details open={!ready && !pending}>
        <summary>Set up {name}{ready && " · Configured"}</summary>
        {setup && <>
          {!ready && <p>{setup.state==="manual"?"Check agent_crew first. Keep other servers.":"Add agent_crew once on this Mac."}</p>}
          {command && <AgentMessage label={"Copy setup message for "+name} value={setupMessage(target,setup,command)}/>}
          <details><summary>Manual setup</summary>
            <code>{setup.path}</code>
            {primary && command ? <><p>If missing, run once in Terminal.</p>
              <pre>{primaryCommand(target,command)}</pre><Copy value={primaryCommand(target,command)} label="Copy command"/></>
              : !primary && setup.state==="manual" ? <>
                <p>{setup.snippet?"Add this TOML section once.":"Add this entry inside mcpServers."}</p>
                <pre>{entry}</pre><Copy value={entry} label="Copy entry"/>
              </> : null}
            {ready && <p>To disconnect, remove only agent_crew.</p>}
            {setup.state!=="empty" && <Button variant="secondary" size="sm" onClick={()=>{
              void revealItemInDir(setup.path).catch(()=>warn("Couldn’t reveal the file in Finder."));
            }}>Show in Finder</Button>}
          </details>
        </>}
        <div className="rm-actions">
          {!primary && setup?.state==="empty" && <Button size="sm" disabled={busy} onClick={()=>void configure(true)}>Set up {name}</Button>}
          <Button variant="secondary" size="sm" disabled={busy} onClick={()=>void configure()}>Check again</Button>
        </div>
      </details>
      {!pending && <p>{primary?"Saved crew? Choose Reconnect, then check in from the original chat.":"To join, choose Add to crew and paste the invitation into "+name+"."}</p>}
      <details>
        <summary>Refresh MCP</summary>
        <p>{guides[target].step}</p>
        <Docs target={target}/>
      </details>
      {(target==="antigravity" || target==="devin") && setup && <details>
        <summary>Automatic pickup · {setup.automatic ? "CLI found" : "CLI required"}</summary>
        <p>{target==="devin" ? "Use Devin Desktop’s CLI or install Devin CLI. Sign in with devin auth login." : "Install Antigravity CLI and sign in with agy login."} Enable pickup per crew. Normal permissions apply.</p>
      </details>}
    </div>}
  </div>;
}

export function instructions(command: string) {
  return primaryCommand("claude",command)+"\n"+primaryCommand("codex",command);
}

function GrokBotGuide({installed,refresh}:{installed?:boolean;refresh:()=>Promise<boolean>}) {
  const [open,set]=useState(false);
  const [checked,confirm]=useState(false);
  return <div className="linked-option">
    <div className="pref-action">
      <div><span className="linked-name"><Tile letter="X" bg="#36363b" size={24}/>xAI Grok Bot</span>
        <small>Local command · {installed==null?"Unknown":installed?"App found":"App not found"}</small></div>
      <div className="linked-choice">
        <button className="personal-link" aria-expanded={open} onClick={()=>set(!open)}>{open?"Close guide":"Connection guide"}</button>
        <Button size="sm" variant="secondary" onClick={async()=>{set(true);confirm(await refresh());}}>Check app</Button>
      </div>
    </div>
    {open && <div className="linked-options">
      {checked && <strong role="status">{installed==null?"Could not check this Mac.":installed?"App found. Sign-in unverified.":"Missing from Applications."}</strong>}
      <p>{guides.grokbot.step}</p>
      <AgentMessage label="Copy draft for Grok Bot" value="Please confirm you received this test draft. Do not run tools or send anything elsewhere."/>
      <div><Docs target="grokbot"/></div>
    </div>}
  </div>;
}

export function LinkedApps({only}:{only?:Client}={}) {
  const [report,setReport]=useState<Report>();
  const [unavailable,fail]=useState(false);
  const sequence=useRef(0);
  const refresh=useCallback(async(target?:Client)=>{
    const n=++sequence.current;
    try {
      const next=await call<Report>("mission_connections",{target:target??null});
      if(n===sequence.current){ setReport(next); fail(false); }
      return true;
    } catch { if(n===sequence.current)fail(true); return false; }
  },[]);
  useEffect(()=>{
    const update=()=>void refresh();
    update();
    const timer=window.setInterval(update,2000);
    return ()=>window.clearInterval(timer);
  },[refresh]);
  if(only)return <div className="pref-group connection-list">
    <Connection key={only} target={only} report={report} refresh={refresh} unavailable={unavailable}/>
  </div>;
  return <>
    <h3>Linked apps</h3>
    <p className="linked-intro">Active means a running connector checked in within 90 seconds. Tests don’t join crews.</p>
    <div className="pref-group connection-list" aria-label="App connections">
      {clientIds.map(target=><Connection key={target} target={target} report={report} refresh={refresh} unavailable={unavailable}/>)}
      <GrokBotGuide installed={unavailable?undefined:report?.grokBotInstalled} refresh={refresh}/>
    </div>
    <p className="linked-intro">Chats sharing an invited connection can read MISSION.md and report progress. Pause suspends access.</p>
  </>;
}

export function Copy({ value, label, onFailure }: { value: string; label: string; onFailure?:()=>void }) {
  const [result, set] = useState("");
  useEffect(() => { set(""); }, [value]);
  useEffect(() => {
    if (!result) return;
    const timer = window.setTimeout(() => set(""), 2500);
    return () => window.clearTimeout(timer);
  }, [result]);
  return <Button size="sm" variant="secondary" onClick={async () => {
    try { await navigator.clipboard.writeText(value); set("Copied"); }
    catch { onFailure?.(); set("Select and copy the text"); }
  }}>{result || label}</Button>;
}
