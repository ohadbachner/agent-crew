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
  desktop:"Claude", cursor:"Cursor", gemini:null, grok:null,
};
const colors = {antigravity:"#2a60ce",devin:"#1a8c7c",copilot:"#7953be",desktop:"#c76142",cursor:"#343944",gemini:"#3b68ce",grok:"#252733"};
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
      const results=await Promise.all(appIds.map(target=>config(target).catch(()=>null)));
      if(request===last) setReady(appIds.filter((_,i)=>results[i]?.state==="ready"));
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
      {unavailable && <p role="alert">Open Agent Crew on this Mac and try again. Connection status could not be verified.</p>}
      {pending && <div className="connection-test">
        <strong>Paste this into {name}</strong>
        <p>Waiting for a reply · {Math.ceil((result?.secondsLeft??0)/60)} min left. This tests the connector without joining a crew.</p>
        <pre>{pending}</pre>
        <div className="rm-actions"><Copy label={"Copy for "+name} value={pending}/>
          <button className="personal-link" onClick={()=>void start()} disabled={busy}>New test code</button></div>
      </div>}
      {result?.passedAgo!=null && <p role="status" className="test-outcome">Test passed {age(result.passedAgo)}. The {name} connector reached Agent Crew.</p>}
      {result?.expired && <p role="status">No matching test arrived within five minutes. Refresh the connector and start a new test.</p>}
      {error && <p role="alert">{error}</p>}
      <strong>1. Set up {name}</strong>
      {setup && <>
        <p>{ready?"Already configured. You can go straight to Test connection.":setup.state==="manual"?"Check the existing entry before making changes. Keep your other servers.":"Add agent_crew once on this Mac."}</p>
        {command && <AgentMessage label={"Copy setup message for "+name} value={setupMessage(target,setup,command)}/>}
        <details><summary>Configuration and manual setup</summary>
          <code>{setup.path}</code>
          {primary && command ? <><p>If the server is missing, run this once in Terminal.</p>
            <pre>{primaryCommand(target,command)}</pre><Copy value={primaryCommand(target,command)} label="Copy command"/></>
            : !primary && setup.state==="manual" ? <>
              <p>{setup.snippet?"Add this TOML section once.":"Add this entry inside mcpServers."}</p>
              <pre>{entry}</pre><Copy value={entry} label="Copy entry"/>
            </> : null}
          {ready && <p>To remove this connector, remove only the agent_crew entry.</p>}
          {setup.state!=="empty" && <Button variant="secondary" size="sm" onClick={()=>{
            void revealItemInDir(setup.path).catch(()=>warn("Couldn’t reveal the file in Finder."));
          }}>Show in Finder</Button>}
        </details>
      </>}
      <div className="rm-actions">
        {!primary && setup?.state==="empty" && <Button size="sm" disabled={busy} onClick={()=>void configure(true)}>Set up {name}</Button>}
        <Button variant="secondary" size="sm" disabled={busy} onClick={()=>void configure()}>Check settings again</Button>
        <Docs target={target}/>
      </div>
      <strong>2. Refresh the connector</strong>
      <p>{guides[target].step}</p>
      <strong>3. Test the connection</strong>
      <p>Choose Test connection and paste the message into {name}. Check for a passed test here. If test_connection is missing, refresh the MCP tools and retry.</p>
      <p>{primary?"To return to a saved crew, use Reconnect with the original chat, then Resume.":"To join a crew, choose Add to crew and paste the separate invitation into your chat. The test checks the local helper only."}</p>
      {(target==="antigravity" || target==="devin") && setup && <p>
        <strong>{setup.automatic ? "Automatic pickup available." : "Automatic pickup needs the local CLI."}</strong>{" "}
        {target==="devin" ? "Use Devin Desktop’s bundled CLI or install Devin CLI. Sign in once with devin auth login." : "Install Google’s Antigravity CLI and sign in once with agy login."} Enable automatic pickup for each crew. The provider’s permission rules still apply.
      </p>}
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
        <small>External drafts only · {installed==null?"Unknown":installed?"App found":"App not found"}</small></div>
      <div className="linked-choice">
        <button className="personal-link" aria-expanded={open} onClick={()=>set(!open)}>{open?"Close guide":"Connection guide"}</button>
        <Button size="sm" variant="secondary" onClick={async()=>{set(true);confirm(await refresh());}}>Check app</Button>
      </div>
    </div>
    {open && <div className="linked-options">
      {checked && <strong role="status">{installed==null?"Could not check this Mac.":installed?"Grok Bot was found in Applications. Sign-in is unverified.":"Grok Bot was not found in Applications."}</strong>}
      <p>{guides.grokbot.step}</p>
      <AgentMessage label="Copy draft for Grok Bot" value="Please confirm you received this test draft. Do not run tools or send anything elsewhere."/>
      <div><Docs target="grokbot"/></div>
    </div>}
  </div>;
}

export function LinkedApps() {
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
  return <>
    <h3>Linked apps</h3>
    <p className="linked-intro">Open a connection guide for setup. To test, copy the test message and paste it into the agent’s chat. Active means the local connector is running and has contacted Agent Crew in the last 90 seconds.</p>
    <div className="pref-group connection-list" aria-label="App connections">
      {clientIds.map(target=><Connection key={target} target={target} report={report} refresh={refresh} unavailable={unavailable}/>)}
      <GrokBotGuide installed={unavailable?undefined:report?.grokBotInstalled} refresh={refresh}/>
    </div>
    <p className="linked-intro">Tests grant no crew access. Chats sharing an invited connection can read MISSION.md and report progress until removed. Pause suspends access.</p>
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
