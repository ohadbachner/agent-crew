import {useLayoutEffect,useRef,useState} from "react";
import {branchId,layoutFrom,layoutKey} from "./crewWorkspaceModel";
import {readLocal,writeLocal} from "./personal";
import {AppName, Copy, useReadyApps} from "./LinkedApps";
import {appIds, appProvider} from "./appNames";
import {defaultPlan,planError} from "./pipelineView";
import {suggestedNames,Leadership,Roster} from "./Roster";
import {isApp,agentName,providerOf,seat,type AgentId,type Lead,type Aliases,type Provider} from "./roomTeam";
import {harnessLogo} from "./logos";
import {invalidTask} from "./roomChatWork";
import {linkState} from "./RoomLinks";
import {type Room,type Create,Invitations} from "./Rooms";
import {panelAudience} from "./activityModel";
import {participants,planProblem,type Subcrew} from "./Subcrews";
import {missionCandidates,missionProblem,prepareMission,taskText,unavailable,type Part,type PanelMission} from "./panelMission";
import type { Send } from "./Rooms";

const Face=({id}:{id:AgentId})=><span className="pc-face">{isApp(id)?<AppName target={id} size={21} iconOnly/>:harnessLogo(providerOf(id),21)}</span>;
type Shared={close:()=>void;busy:boolean};
export function CreateCrew({create,close,busy,following,rooms}:{create:Create;following:boolean;rooms:Room[]}&Shared){
  const ready=useReadyApps();
  const [parent,nest]=useState("");
  const [name,setName]=useState("");
  const [goal,change]=useState("");
  const [ids,set]=useState<AgentId[]>(["codex","claude"]);
  const [aliases,rename]=useState<Aliases>(suggestedNames);
  const [lead,choose]=useState<Lead>("auto");
  const [error,fail]=useState("");
  const missingApps=appIds.filter(a=>!ready.includes(a)&&!ids.includes(a));
  const providers=ids.filter((id):id is Provider=>id==="codex"||id==="claude");
  const links=ids.filter(isApp);
  const extras=ids.filter(id=>!isApp(id)).filter(id=>id.includes("-"));
  const manager=lead==="auto"||lead==="none"||ids.includes(lead)?lead:"none";
  const plan={...defaultPlan,outcome:goal.trim()};
  const problem=planError(plan) || (name && invalidTask(name)||new TextEncoder().encode(name.trim()).length>160?"Use a short crew name without credentials.":"");
  const blocked=busy||!!parent&&!rooms.some(r=>branchId(r)===parent)||!name.trim()||!goal.trim()||!ids.length||!!problem||links.some(a=>!ready.includes(appProvider(a)));
  function toggle(id:AgentId){
    set(ids.includes(id)?ids.filter(a=>a!==id&&!a.startsWith(id+"-")):[...ids,id]);
  }
  return <form className="pc" onSubmit={async e=>{
    e.preventDefault();
    if(blocked)return;
    fail("");
    try{
      const id=await create(name.trim(),manager==="claude"?"claude":"codex",plan,providers,links,extras,
        Object.fromEntries(ids.map(i=>[i,aliases[i]?.trim()??""])),manager);
      if(parent){
        const layout=layoutFrom(readLocal(layoutKey));
        layout.parents["r/"+encodeURIComponent(id)]=parent;
        if(!writeLocal(layoutKey,layout)) window.alert("Crew created. Choose its parent in the dashboard to retry saving the layout.");
      }
    }catch(err){fail(typeof err==="string"?err:"Check the crew list before retrying.");}
  }}>
    <h2>New crew</h2>
    <small>{following?"Your new crew will stay pinned until you turn Follow back on.":"Choose who to invite. You’ll start work separately."}</small>
    <label>Crew name<input autoFocus required value={name} maxLength={160} onChange={e=>setName(e.target.value)} placeholder="Release team"/></label>
    <label>Goal<input required value={goal} maxLength={240} onChange={e=>change(e.target.value)} placeholder="Keep stock counts accurate"/></label>
    {!!rooms.length&&<label>Parent crew<select aria-label="Parent crew" value={parent} onChange={e=>nest(e.target.value)}>
      <option value="">No parent</option>
      {rooms.map(r=><option key={r.id} value={branchId(r)}>{r.goal}</option>)}
    </select>{parent&&<small>Nested in your workspace. Separate invitations and chat.</small>}</label>}
    <fieldset disabled={busy}><legend>Agents · {ids.length}</legend>
      {(["codex","claude",...appIds.filter(a=>!missingApps.includes(a))] as AgentId[]).map(id=>{
        const missing=isApp(id)&&!ready.includes(appProvider(id));
        return <label className="pc-choice" key={id}><Face id={id}/><span>{agentName(undefined,id)}{missing&&<small>Set up in Apps</small>}</span>
          <input type="checkbox" checked={ids.includes(id)} disabled={missing&&!ids.includes(id)} onChange={()=>toggle(id)}/></label>
      })}
    </fieldset>
    {!!missingApps.length&&<details><summary>Other apps · {missingApps.length}</summary><small>Set up in Linked apps to invite {missingApps.map(a=>agentName(undefined,a)).join(", ")}.</small></details>}
    <Roster ids={ids} aliases={aliases} rename={rename} toggle={toggle} disabled={busy}/>
    <Leadership ids={ids} aliases={aliases} selected={manager} choose={choose} disabled={busy}/>
    <small>{providers.length===1?"One paired agent can chat only. ":""}Creating a crew prepares invitations. No work starts.</small>
    {(error||problem)&&<p role="alert">{error||problem}</p>}
    <footer><button type="button" disabled={busy} onClick={close}>Cancel</button><button disabled={blocked} className="pc-primary">Create crew</button></footer>
  </form>
}
export function CrewWelcome({room,close,mission,group,dashboard}:{room:Room;close:()=>void;mission:()=>void;group:()=>void;dashboard:()=>void}){
  const setup=!!(room.setup||room.invitation);
  const joined=participants(room).length;
  const canStart=!setup&&!room.paused&&participants(room).some(p=>!unavailable(room,p.name));
  return <section className="pc">
    <small className="pc-step">{setup?"Connect your crew":room.paused?"Sharing paused":"Crew overview"}</small>
    <h2>{room.goal}</h2>
    {room.plan?.outcome&&<p>{room.plan.outcome}</p>}
    <div className="pc-progress"><strong>{joined} joined</strong><small>{setup?"Invitations ready":room.paused?"Paused":joined?"Ready to plan":"Waiting for agents"}</small></div>
    {setup?<Invitations room={room}/>:room.members.map(m=><div className="pc-choice" key={seat(m)}><Face id={seat(m)}/><span>{agentName(room,seat(m))}</span><small>{m.connected===false?"Offline":"Joined"}</small></div>)}
    {room.helperInvite&&<Copy label={"Copy for "+room.helperInvite.alias} value={"Join Agent Crew "+room.helperInvite.code}/>}
    {room.links?.map(l=><div className="pc-ticket" key={l.app}>
      <div className="pc-choice"><Face id={l.app}/><span>{agentName(room,l.app)}</span><small>{linkState(l)}</small></div>
      {l.code&&<Copy label={"Copy for "+agentName(room,l.app)} value={"Use agent_crew mission_link action join with code "+l.code+". Wait for my instructions."}/>}
    </div>)}
    {room.links?.some(l=>l.code)&&<small>Paste each invitation into the intended app. Task pickup and chat are separate.</small>}
    {!setup&&joined>0&&<div className="pc-next"><h3>What’s next?</h3><small>Give part of the team a shared goal, or send each agent an assignment after review.</small></div>}
    <button onClick={dashboard}>Manage connections ↗</button>
    {setup&&<small>Once the chats join, create a sub-crew or review your first mission here.</small>}
    <button disabled={setup||room.paused||!joined} onClick={group}>＋ New sub-crew</button>
    <button disabled={!canStart} className="pc-primary" onClick={mission}>＋ New mission</button>
    {!setup&&!room.paused&&!!joined&&!canStart&&<small>{room.chat_only&&!room.links?.length?"A single paired chat supports messages only.":"Connect an available agent to start work."}</small>}
    <button onClick={close}>Back to Activity</button>
  </section>
}

export function CreatePlan({room,scope,group,close,busy,submit}:Shared&{
  room:Room;scope?:Subcrew;group:boolean;submit:Send
}){
  const form=useRef<HTMLFormElement>(null);
  const [audience]=useState(()=>panelAudience(room));
  const [name,setName]=useState("");
  const [goal,change]=useState("");
  const [chosen,select]=useState(group?undefined:scope);
  const selection=chosen?.id??0;
  const current=room.subcrews?.find(g=>g.id===selection);
  const [parts,edit]=useState<Part[]>([]);
  const [serial,order]=useState(false);
  const [review,confirm]=useState<PanelMission>();
  const [started,track]=useState(0);
  const [error,fail]=useState("");
  const candidates=missionCandidates(room,current);
  const selected=serial?parts.slice(0,1):parts;
  const prepared=review??prepareMission(room,current,name,goal,selected);
  const draft=prepared.subcrew;
  const problem=group?(audience!==panelAudience(room)?"The crew changed. Reopen the plan.":planProblem(room,draft)):missionProblem(room,audience,prepared);
  const stale=!!selection&&(!current||current.done||current.revision!==chosen?.revision);
  const blocked=busy||!!problem||stale||!name.trim()||!goal.trim()||!parts.length||parts.some(p=>!p.task.trim())||room.paused;
  const title=group?"New sub-crew":review?"Review mission":"New mission";
  useLayoutEffect(()=>{form.current?.scrollTo(0,0)},[review,started]);
  return <form ref={form} className="pc" onSubmit={async e=>{
    e.preventDefault();
    if(blocked)return;
    if(!group&&!review){confirm(prepared);return;}
    fail("");
    try{
      await submit(group?{action:"save_subcrew",subcrew:draft}:prepared);
      if(!group&&serial&&parts.length>1){
        edit(parts.slice(1));track(started+1);confirm(undefined);
      }else close();
    }catch(e){fail(typeof e==="string"?e:"Check the crew before retrying.")}
  }}>
    <h2>{title}</h2>
    <small>{room.goal}{review&&current?" / "+current.name:""}</small>
    {!!started&&<div role="status">{started} sent. Review the next assignment when you’re ready.</div>}
    {review?<>
      <h3>{draft.name}</h3><p>{draft.goal}</p>
      <small>Each agent receives the mission and their own part. Activity is shared with the crew.</small>
      {draft.parts.map(p=>{
        const link=room.links?.find(l=>l.app===p.name);
        const m=room.members.find(m=>seat(m)===p.name);
        return <div className="pc-ticket" key={p.name}>
          <div className="pc-choice"><Face id={p.name}/><strong>{agentName(room,p.name)}</strong></div>
          <p>{taskText(current,draft.name,draft.goal,p.task)}</p>
          {m?<small>{m.cwd} · {m.id.slice(-6)}</small>:link?.automatic?<small>Automatic pickup in {link.automatic}. {p.name.startsWith("devin")&&"Devin Code mode can edit files without prompting."}</small>:<small>Check the project in the linked app. Any chat sharing its connection can pick this up.</small>}
        </div>
      })}
      <small>Normal tool permissions apply. You approve merges.</small>
    </>:<>
      {!group&&!!room.subcrews?.length&&<label>Scope<select value={selection} disabled={!!started} onChange={e=>{select(room.subcrews?.find(g=>g.id===+e.target.value));edit([])}}>
        <option value={0}>Whole crew</option>
        {room.subcrews.map(g=><option key={g.id} disabled={g.done} value={g.id}>{g.name}</option>)}
      </select></label>}
      <label>{group?"Sub-crew name":"Mission name"}<input autoFocus required maxLength={64} value={name} onChange={e=>setName(e.target.value)} placeholder={group?"Launch checks":"Check the release"}/></label>
      <label>Goal<input required maxLength={240} value={goal} onChange={e=>change(e.target.value)} placeholder="What does done look like?"/></label>
      <fieldset disabled={busy}><legend>Responsibilities</legend>
        {candidates.map(p=>{
          const picked=parts.find(m=>m.name===p.name);
          const reason=!group&&unavailable(room,p.name);
          return <div key={p.name}><label className="pc-choice"><Face id={p.name}/><span>{agentName(room,p.name)}{reason&&<small>{reason}</small>}</span>
            <input type="checkbox" checked={!!picked} disabled={!!reason&&!picked} onChange={()=>{
              edit(picked?parts.filter(a=>a!==picked):[...parts,{...p,task:current?.parts.find(a=>a.name===p.name)?.task??""}]);
            }}/></label>
            {picked&&<input aria-label={agentName(room,p.name)+" responsibility"} maxLength={240} placeholder="Their part" required value={picked.task}
              onChange={e=>edit(parts.map(a=>a===picked?{...a,task:e.target.value}:a))}/>}
          </div>
        })}
        {!candidates.length&&<small>Connect an agent before adding a responsibility.</small>}
      </fieldset>
      {group?<small>Shared in the parent crew’s MISSION.md. Saving a plan does not start work.</small>:parts.length>1&&<label>Order<select value={serial?"one":"all"} onChange={e=>order(e.target.value==="one")}>
        <option value="all">Start together</option><option value="one">Review one at a time</option>
      </select>{serial&&<small>{parts.map(p=>agentName(room,p.name)).join(" → ")}. Each start needs your confirmation. Closing discards unsent parts.</small>}</label>}
    </>}
    {room.paused&&<small>Sharing paused. Resume in the dashboard before sending.</small>}
    {(stale||error||((review||!!parts.length&&parts.every(p=>p.task.trim()))&&problem))&&<p role="alert">{stale?"The sub-crew changed. Reopen this mission.":error||problem}</p>}
    <footer><button type="button" disabled={busy} onClick={()=>{if(review){confirm(undefined);fail("")}else close()}}>{review?"Edit":"Cancel"}</button>
      <button type="submit" key={title} className="pc-primary" disabled={blocked}>{group?"Save sub-crew":review?"Start "+draft.parts.length+(draft.parts.length===1?" agent":" agents"):"Review mission"}</button>
    </footer>
  </form>
}
