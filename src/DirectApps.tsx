import {useState} from "react";
import {call,isMock} from "./api";
import {Button} from "./affect/button";
import {appProvider,apps,type App} from "./appNames";
import {redact} from "./privacy";

async function openAgent(target:string,draft="") {
  if(isMock) throw "Open the installed Mac app to launch an agent.";
  await call("mission_open_agent",{target,draft});
}

export function OpenAgent({app,connect,disabled,name=apps[app]}:{app:App;name?:string;connect?:()=>Promise<boolean>;disabled:boolean}) {
  const provider=appProvider(app);
  const [busy,working]=useState(false);
  const [error,warn]=useState("");
  if(provider!=="devin" && provider!=="antigravity") return null;
  return <>
    <Button type="button" aria-label={(connect?"Open & connect ":"Open ")+name} size="sm" variant="secondary" disabled={busy || disabled} onClick={async()=>{
      working(true);warn("");
      try {
        await openAgent(provider);
        if(connect) await connect();
      } catch(e) {warn(typeof e==="string"?e:"Couldn’t open the app.");}
      finally {working(false);}
    }}>{connect?"Open & connect ":"Open "}{apps[provider]}</Button>
    {error && <small role="alert">{error}</small>}
  </>;
}

// A separate, owner-written draft. No crew data, invitation or composer value
// enters this component. Only the allowlisted local application may open it.
export function GrokBot({disabled=false}:{disabled?:boolean}) {
  const [draft,edit]=useState("");
  const [busy,working]=useState(false);
  const [status,report]=useState("");
  const invalid=redact(draft)!==draft || new TextEncoder().encode(draft.trim()).length>1000;
  async function show(text:string) {
    working(true);report("");
    try {
      await openAgent("grokbot",text);
      report(text?"Check the draft in Grok Bot. Nothing was sent.":"Requested Grok Bot to open.");
    } catch(e) {report(typeof e==="string"?e:"Couldn’t open Grok Bot.");}
    finally {working(false);}
  }
  return <details className="rm-grok">
    <summary>xAI Grok Bot · External draft</summary>
    <p>Opens your primary Bot. Sign in and leave its message box empty. You send the draft there. For a crew connection, use Add agent in the task picker.</p>
    <label className="rm-field">Draft for Grok Bot
      <input autoComplete="off" value={draft} maxLength={1000} disabled={disabled||busy}
        onChange={e=>{edit(e.target.value);report("")}} placeholder="Only the text you enter here"/>
    </label>
    {invalid && <small role="alert">Use a shorter message without credentials.</small>}
    <div className="rm-actions">
      <Button type="button" size="sm" variant="secondary" disabled={disabled||busy} onClick={()=>show("")}>Open Grok Bot</Button>
      <Button type="button" size="sm" disabled={disabled||busy||invalid||!draft.trim()} onClick={()=>show(draft.trim())}>Open draft</Button>
    </div>
    {status && <small role="status">{status}</small>}
  </details>;
}
