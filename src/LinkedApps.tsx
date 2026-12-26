import { useEffect, useState } from "react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { Button } from "./affect/button";
import { AppIcon, Tile } from "./logos";
import { call } from "./api";
import { apps, appIds, appProvider, type App } from "./appNames";
export { apps, appIds, type App };
const installedNames = {
  antigravity:"Antigravity", devin:"Devin", copilot:"Visual Studio Code",
  desktop:"Claude", cursor:"Cursor", gemini:null, grok:null,
};
const hints = {
  antigravity:"Antigravity on this Mac", devin:"Devin Local in Devin Desktop",
  copilot:"Copilot in VS Code or the CLI", desktop:"Separate from Claude Code",
  cursor:"Cursor editor", gemini:"Gemini in the terminal", grok:"Grok Build on this Mac · Grok Bot runs in the cloud",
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
type Setup = { automatic?:boolean; state:"ready" | "empty" | "manual"; path:string; snippet?:string|null; sample:{mcpServers:object} };
function config(target:App, install=false) {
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

function Connection({target}:{target:App}) {
  const name=apps[target];
  const [setup,set]=useState<Setup>();
  const [open,expand]=useState(false);
  const [error,warn]=useState("");
  const [busy,working]=useState(false);
  const configure=async(install=false)=>{
    working(true); warn("");
    try { set(await config(target,install)); }
    catch(e) { warn(typeof e==="string" ? e : "Couldn’t check MCP settings."); }
    finally { working(false); }
  };
  useEffect(()=>{ void configure(); },[target]);
  const ready=setup?.state==="ready";
  const entry=setup?.snippet ?? (setup ? JSON.stringify(setup.sample.mcpServers,null,2).slice(1,-1).trim() : "");
  return <div className="linked-option">
    <div className="pref-action">
      <div>
        <AppName target={target}/>
        <small>{hints[appProvider(target)]}</small>
      </div>
      <div className="linked-choice">
        {ready && <span>Available</span>}
        <button className="personal-link" aria-expanded={open} aria-label={(ready?"Manage ":"Add ")+name}
          onClick={()=>expand(!open)}>{open?"Close":ready?"Manage":"Add"}</button>
      </div>
    </div>
    {open && <div className="linked-options">
      {error && <p role="alert">{error}</p>}
      {setup && <>
        {(target==="antigravity" || target==="devin") && <p>
          <strong>{setup.automatic ? "Automatic pickup available." : "Automatic pickup needs the local CLI."}</strong>{" "}
          {target==="devin" ? "Use Devin Desktop’s bundled CLI or install Devin CLI. Sign in once with devin auth login." : "Install Google’s Antigravity CLI and sign in once with agy login."} Enable automatic pickup for each crew. The provider’s permission rules still apply.
        </p>}
        <code>{setup.path}</code>
        {ready ? <p>Configured. Refresh MCP servers in {name}, then invite it from a crew. To remove the tool, delete only the agent_crew entry in this file.</p> :
        setup.state==="empty" ? <p>Set up adds the Agent Crew tool to this app’s local MCP settings. It won’t join a crew or start a chat.</p> :
        <>
          <p>Existing settings are unchanged. {setup.snippet ? "Add this section once to config.toml, then check again." : <>Add this entry inside <code>mcpServers</code>, then check again.</>} Keep your other servers.</p>
          <pre>{entry}</pre>
        </>}
      </>}
      <div className="rm-actions">
        {setup?.state==="empty" && <Button size="sm" disabled={busy} onClick={()=>configure(true)}>Set up {name}</Button>}
        {setup?.state==="manual" && <Copy value={entry} label="Copy entry"/>}
        {setup && setup.state!=="empty" && <Button variant="secondary" size="sm" onClick={()=>{
          void revealItemInDir(setup.path).catch(()=>warn("Couldn’t reveal the file in Finder."));
        }}>Show in Finder</Button>}
        <Button variant="ghost" size="sm" disabled={busy} onClick={()=>configure()}>Check again</Button>
      </div>
    </div>}
  </div>;
}

export function instructions(command: string) {
  const path = "'" + command.replaceAll("'", "'\\''") + "' --mission-mcp";
  return "claude mcp add --scope user agent_crew -- " + path + "\ncodex mcp add agent_crew -- " + path;
}

export function LinkedApps() {
  const [command,setCommand]=useState("");
  useEffect(()=>{ void call<{command:string}>("mission_rooms").then(r=>setCommand(r.command)).catch(()=>{}); },[]);
  return <>
    <h3>Linked apps</h3>
    <p className="linked-intro">Set up once, then choose who joins each crew. Chats sharing an invited connection can read MISSION.md and report progress until removed. Pause suspends access.</p>
    <div className="pref-group" aria-label="Optional app connections">
      <details className="linked-option linked-core">
        <summary>Codex and Claude Code</summary>
        <div className="linked-options">
          <p>Run these commands once in Terminal, then reload the tools in each chat. Keep permission prompts enabled.</p>
          {command ? <><pre>{instructions(command)}</pre><Copy value={instructions(command)} label="Copy commands"/></> :
            <small>Open the installed Agent Crew app to see the commands.</small>}
        </div>
      </details>
      {appIds.map(target=><Connection key={target} target={target}/>)}
      <div className="linked-option"><strong>xAI Grok Bot</strong>
        <p>External drafts only. Install Grok Bot in Applications, sign in and choose a primary Bot. Open a draft from a crew and send it yourself. Grok Build uses its own local connector.</p>
      </div>
    </div>
  </>;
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
