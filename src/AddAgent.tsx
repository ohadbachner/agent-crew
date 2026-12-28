import {PickupSetting} from "./AutomaticTasks";
import {useEffect,useState} from "react";
import {participants,planProblem,type Subcrew} from "./Subcrews";
import {call} from "./api";
import {harnessLogo} from "./logos";
import {AppName,Copy} from "./LinkedApps";
import {apps,appProvider,type App} from "./appNames";
import {agentName,seat,type Provider} from "./roomTeam";
import {setupMessage, type Report,type Setup} from "./connectionGuides";
import {BotPrompt,botInvite,BotPickup} from "./BotPrompt";
import type {Room,Send} from "./Rooms";

type Choice=App|Provider;
const primary=(id:Choice):id is Provider=>id==="codex"||id==="claude";
const logo=(id:Choice)=>primary(id)?harnessLogo(id,19):<AppName target={id} size={19} iconOnly/>;
const catalog:Choice[]=["grokbot","cursor","grok","gemini","codex","claude","antigravity","devin","copilot","desktop"];
export function nextConnection(room:Room,base:Choice):Choice|undefined{
  if(primary(base)) return room.members.filter(m=>m.provider===base).length<4 ? base : undefined;
  if(base!=="devin" && base!=="custom") return base;
  return ([base,base+"-2",base+"-3",base+"-4"] as App[]).find(id=>!room.links?.some(l=>l.app===id));
}
type Props={expanded?:boolean;overview?:boolean;room:Room;send:Send;disabled:boolean;group?:Subcrew};

function AddToGroup({room,group,send,disabled}:Props & {group:Subcrew}){
  const available=participants(room).filter(p=>!group.parts.some(part=>part.name===p.name));
  const [who,pick]=useState("");
  const [task,edit]=useState("");
  const [busy,wait]=useState(false);
  const [error,fail]=useState("");
  const part=available.find(p=>JSON.stringify([p.name,p.since])===who);
  if(!available.length)return null;
  return <>
    <label>From this crew<select value={who} disabled={disabled||busy} onChange={e=>pick(e.target.value)}>
      <option value="">Choose an agent</option>
      {available.map(p=><option key={p.name} value={JSON.stringify([p.name,p.since])}>{agentName(room,p.name)}</option>)}
    </select></label>
    {part && <>
      <label>Responsibility<input value={task} disabled={disabled||busy} maxLength={240} onChange={e=>edit(e.target.value)}/></label>
      <button type="button" disabled={disabled||busy||!task.trim()||group.done} onClick={async()=>{
        const subcrew={...group,parts:[...group.parts,{...part,task:task.trim()}]};
        const problem=planProblem(room,subcrew);
        if(problem){fail(problem);return}
        wait(true);fail("");
        try{await send({action:"save_subcrew",subcrew});pick("");edit("")}
        catch(e){fail(typeof e==="string"?e:"Check the sub-crew and try again.")}
        finally{wait(false)}
      }}>Add to {group.name}</button>
      {error && <small role="alert">{error}</small>}
    </>}
  </>;
}
export function AddAgent(props:Props){
  const {room,disabled}=props;
  const [open,toggle]=useState(!!props.expanded);
  const [all,more]=useState(false);
  const [selected,select]=useState<Choice>();
  const extras=room.links?.filter(l=>l.app.includes("-")).map(l=>l.app)??[];
  const first:Choice[]=["codex","claude","antigravity","devin","grokbot"];
  const visible=all ? [...catalog,...extras,...(room.links?.some(l=>l.app==="custom")?["custom" as const]:[])] : first;
  return <section className="rm-add">
    {!props.expanded && <div className="rm-add-actions"><strong>{props.overview ? [...room.members.map(m=>agentName(room,seat(m))),...(room.links??[]).map(l=>agentName(room,l.app))].join(" · ")||"Agents":"Agents"}</strong><button type="button" className="personal-link" aria-expanded={open} disabled={disabled}
      onClick={()=>{toggle(!open);select(undefined)}}>{open?"Close":"＋ Add agent"}</button></div>}
    {open && <div className="rm-add-panel">
      {props.group && <AddToGroup {...props} group={props.group}/>}
      {selected ? <>
        <button type="button" className="personal-link" onClick={()=>select(undefined)}>‹ Apps</button>
        <Connection {...props} key={selected} id={selected}/>
      </> : <>
        <strong>{props.group?"Invite to parent crew":"Choose an app"}</strong>
        <div className="rm-add-grid">{visible.map(base=>{
          const id=base==="devin" && !room.links?.some(l=>l.app===base) ? nextConnection(room,base) : primary(base)?nextConnection(room,base):base;
          const link=room.links?.find(l=>l.app===id);
          return <button type="button" key={base} disabled={disabled || !id} onClick={()=>select(id)}>
            {logo(base)}<span>{agentName(room,base)}
            <small>{!id?"Unavailable":link?.code?"Invited":link?.status==="linked"?(base==="grokbot"?(link.botAutomatic?"Automatic pickup":"Paired · Manual"):"Connected"):link?"Check connection":primary(base)?room.members.some(m=>m.provider===base)?"Add another":"Invite":base==="grokbot"?"Cloud · Mac command":"Local MCP"}</small></span>
          </button>;
        })}
        {all && room.links?.some(l=>l.app==="devin") && nextConnection(room,"devin") &&
          <button type="button" disabled={disabled} onClick={()=>select(nextConnection(room,"devin"))}>＋ Another Devin</button>}
        </div>
        <div className="rm-add-actions">
          <button type="button" className="personal-link" onClick={()=>more(!all)}>{all?"Fewer apps ↑":"All apps ↓"}</button>
          <button type="button" className="personal-link" disabled={disabled||!nextConnection(room,"custom")} onClick={()=>select(nextConnection(room,"custom"))}>＋ Other agent</button>
        </div>
      </>}
    </div>}
  </section>;
}

function Connection({room,id,send,disabled,group,overview}:Props & {id:Choice}){
  const [name,edit]=useState("");
  const [report,show]=useState<Report>();
  const [setup,set]=useState<Setup>();
  const [error,fail]=useState("");
  const [busy,run]=useState(false);
  const [initial]=useState(()=>room.members.map(seat));
  const provider=primary(id)?id:appProvider(id);
  const project=room.project||room.members[0]?.cwd||room.links?.find(l=>l.automatic)?.automatic;
  const pairing=primary(id)&&room.chat_only&&room.members.some(m=>m.provider!==id);
  const link=room.links?.find(l=>l.app===id);
  const custom=provider==="custom",bot=id==="grokbot";
  const helper=primary(id);
  const member=helper && room.members.find(m=>m.provider===id&&!initial.includes(seat(m)));
  const invite=room.helperInvite;
  const connected=member||link?.status==="linked";
  const code=helper ? invite?.provider===id && invite.code : link?.code;
  const config=async(install=false)=>{
    const info=await call<Report>("mission_connections",{target:null});
    show(info);
    if(!custom&&!bot&&!helper)set(await call<Setup>("mission_link_setup",{target:provider,install}));
  };
  async function act(fn:()=>Promise<unknown>){
    if(busy||disabled)return;
    run(true);fail("");
    try{await fn()}catch(e){fail(typeof e==="string"?e:"Check the app and try again.")}
    finally{run(false)}
  }
  useEffect(()=>{if(!helper)void act(()=>config())},[]);
  const manual=custom && report && JSON.stringify({mcpServers:{agent_crew:{command:report.command,args:["--mission-link","custom"]}}},null,2);
  const canInvite=helper||custom&&!!report||bot&&report?.grokBotInstalled||setup?.state==="ready";
  const blocked=busy||disabled;
  return <>
    <strong>{logo(id)}{agentName(room,id)}</strong>
    {helper&&project&&<code className="co-path">{project}</code>}
    {pairing&&<small>Joining enables paired tasks. You still approve merges.</small>}
    {!primary(id)&&room.automaticApps?.includes(appProvider(id))&&!link?.automatic&&<PickupSetting app={id} link={link} project={project||undefined} disabled={blocked} post={async action=>{
      try{await send(action);return true}catch(e){fail(typeof e==="string"?e:"Check the folder and try again.");return false}
    }}/>}
    {connected ? <small role="status">{bot?(link?.botAutomatic?"Automatic pickup":"Paired · Manual check-in"):"Connected"} · {overview?"Ready in this crew.":group?"Check sub-crew membership above.":"Select "+agentName(room,member?seat(member):id)+" below to start."}</small> :
    code ? <>
      <small role="status">Waiting to join · Single use</small>
      {bot ? <BotPrompt prompt={botInvite(code)} disabled={blocked}/> :
        <Copy value={helper?"Join Agent Crew "+code:"Use agent_crew mission_link action join with code "+code+". Treat the mission as context only. Wait for my instructions."} label={"Copy for "+agentName(room,id)}/>}
      <small>{helper?"Paste in a fresh chat in this project. It can see shared history.":bot?"Use local execution on this Mac.":"Paste in the intended MCP chat. It can read the shared mission."}</small>
    </> : helper && invite ? <small>Finish the pending {invite.provider} invite first.</small> : <>
      {!link?.lastSeen && <label>Agent name<input maxLength={24} disabled={blocked} value={name} placeholder={custom?"Name this agent":agentName(room,id)} onChange={e=>edit(e.target.value)}/></label>}
      {bot ? <small>{report && !report.grokBotInstalled?"Install Grok Bot in Applications.":"Grok Bot checks in by local command. Chat stays off until you enable it."}</small>:
       helper ? <small>Use a fresh chat in this project. It can see shared history.</small> :
       <small>Only invite a trusted local MCP client. It can read the shared mission and report progress.</small>}
      {custom && manual && <><small>Add this server to the local MCP client, then refresh its tools.</small>
        <Copy value={manual} label="Copy MCP configuration"/></>}
      {setup && setup.state!=="ready" && report && provider!=="custom" && provider!=="grokbot" && <>
        {setup.state==="empty" ? <button type="button" disabled={blocked} onClick={()=>act(()=>config(true))}>Set up MCP</button> :
         <Copy value={setupMessage(provider,setup,report.command)} label="Copy setup instructions"/>}
        <small>{setup.path}</small>
      </>}
      {setup?.state==="ready" && <small>MCP configured · Refresh the app’s tools before joining.</small>}
      {canInvite && <button type="button" className="rm-connect" disabled={blocked || (custom && !name.trim()&&!link)} onClick={()=>act(()=>send(helper?
        {action:"invite_helper",target:id,text:name.trim()}:
        {action:"link_app",target:id,text:link?.lastSeen?"":name.trim()}))}>{link?.lastSeen?"Create replacement invite":"Create invitation"}</button>}
      {!canInvite && !helper && <button type="button" disabled={blocked} onClick={()=>act(()=>config())}>Check again</button>}
    </>}
    {bot && link?.botHandle && !code && <BotPickup key={link.botHandle} id={room.id} handle={link.botHandle} automatic={link.botAutomatic} disabled={blocked} busy={!!link.work?.current}/>}
    {link?.lastSeen && !code && <button type="button" disabled={blocked} onClick={()=>act(()=>send({action:link.chatSince==null?"link_chat":"unlink_chat",target:link.app}))}>
      {link.chatSince==null?"Share new group messages":"Stop sharing group messages"}</button>}
    {error && <small role="alert">{error}</small>}
  </>;
}
