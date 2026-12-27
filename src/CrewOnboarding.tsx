import {useLayoutEffect, useRef, useState} from "react";
import {Button} from "./affect/button";
import {appProvider, crewApps} from "./appNames";
import {AppName, useReadyApps} from "./LinkedApps";
import {harnessLogo} from "./logos";
import {agentName, isApp, providerOf, type AgentId, type Aliases, type Lead, type Provider} from "./roomTeam";
import {Roster, Leadership, suggestedNames} from "./Roster";
import {defaultPlan, planError, stageName, type Plan} from "./pipelineView";
import {PlanFields} from "./RoomPlan";
import {FirstCrewGuide} from "./FirstCrewGuide";
import {invalidTask} from "./roomChatWork";
import {branchId, layoutFrom, layoutKey} from "./crewWorkspaceModel";
import {readLocal, writeLocal} from "./personal";
import type {Create, Room} from "./Rooms";
import "./crew-onboarding.css";

const templates=[
  {title:"Build a feature", name:"Feature crew", goal:"Build the feature and show me a working preview.", icon:"M12 3 3 8l9 5 9-5-9-5ZM3 12l9 5 9-5M3 16l9 5 9-5"},
  {title:"Review code",name:"Code review",goal:"Check the latest changes for bugs and missing tests.",icon:"M10 5H5a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4M8 13l3 3L21 5"},
  {title:"Investigate",name:"Investigation",goal:"Find the root cause and share evidence before making changes.",icon:"M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0ZM15 15l6 6"}
];
const labels=["Mission","Agents","Review"];
const headings=["What’s the mission?","Who’s on the crew?","Ready to create your crew?"];

function Icon({path}:{path:string}){
  return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" width="18" height="18"><path d={path}/></svg>
}
function Face({id}:{id:AgentId}){
  return isApp(id)?<AppName target={id} size={21} iconOnly/>:harnessLogo(providerOf(id),21);
}

export function crewPlan(plan:Plan,ids:AgentId[]):Plan{
  return {...plan,roles:Object.fromEntries(ids.flatMap(id=>plan.roles?.[id]?[[id,plan.roles[id]]]:[])),
    stages:plan.stages.map(s=>s.lead==="team"||ids.includes(s.lead)?s:{...s,lead:"team"})};
}
export function toggleAgent(ids:AgentId[],id:AgentId){
  return ids.includes(id)?ids.filter(a=>a!==id&&!a.startsWith(id+"-")):[...ids,id];
}
export function crewChoices(ids:AgentId[],aliases:Aliases,lead:Lead){
  const primary=ids.filter((id):id is Provider=>id==="codex"||id==="claude");
  const linked=ids.filter(isApp);
  const extras=ids.filter(id=>!isApp(id)).filter(id=>id.includes("-"));
  const manager=lead==="auto"||lead==="none"||ids.includes(lead)?lead:"none";
  const names=Object.fromEntries(ids.map(id=>[id,aliases[id]?.trim()??""]));
  return {primary,linked,extras,manager,names};
}
type Props={create:Create;cancel?:()=>void;storageWarning?:string|null;panel?:boolean;following?:boolean;rooms?:Room[];busy?:boolean};

// Adapted from affectUI Onboarding. Navigation only changes the local draft.
// The final review is the sole route to mission_create.
export function CrewOnboarding({create,cancel,storageWarning,panel,following,rooms=[],busy=false}:Props){
  const ready=useReadyApps();
  const root=useRef<HTMLDivElement>(null);
  const [step,setStep]=useState(0);
  const [dir,direction]=useState("next");
  const [name,setName]=useState("");
  const [project,chooseFolder]=useState("");
  const [automatic,enable]=useState(false);
  const folders=[...new Set(rooms.flatMap(r=>[r.project,...r.members.map(m=>m.cwd),...(r.links??[]).map(l=>l.automatic)]).filter((p):p is string=>!!p))];
  const [parent,nest]=useState("");
  const [plan,design]=useState(defaultPlan);
  const [ids,setIds]=useState<AgentId[]>(["codex","claude"]);
  const [lead,choose]=useState<Lead>("auto");
  const [aliases,rename]=useState<Aliases>(suggestedNames);
  const [saving,save]=useState(false);
  const [error,fail]=useState("");
  const {primary,linked,extras,manager,names}=crewChoices(ids,aliases,lead);
  const local=primary.length?[]:linked.filter(id=>["antigravity","devin"].includes(appProvider(id)));
  const pickup=automatic?local:[];
  const visiblePlan=crewPlan(plan,ids);
  const locked=busy||saving;
  const unavailable=linked.filter(id=>!ready.includes(appProvider(id)));
  const invalid=name && (invalidTask(name)||new TextEncoder().encode(name.trim()).length>160)
    ? "Use a shorter crew name without credentials." : planError({...defaultPlan,outcome:plan.outcome});
  const missingParent=parent&&!rooms.some(r=>branchId(r)===parent);
  const missionReady=!!name.trim()&&!invalid&&!missingParent;
  const teamReady=!!ids.length&&!unavailable.length;
  const blocked=locked||!missionReady||!teamReady||!!planError(visiblePlan);
  const work=primary.length===2;
  function toggle(id:AgentId){
    const next=toggleAgent(ids,id);
    setIds(next);
    enable(false);
    if(lead!=="auto"&&lead!=="none"&&!next.includes(lead)) choose("auto");
  }
  function go(i:number){
    if(locked||i===step||i>step+1||i>step&&(!missionReady||i===2&&!teamReady))return;
    fail("");direction(i<step?"back":"next");setStep(i);
  }
  const moved=useRef(false);
  useLayoutEffect(()=>{
    const el=root.current;
    if(!el)return;
    el.scrollTop=0;
    if(moved.current) {
      el.querySelector<HTMLElement>(".ui-onb-step:not([hidden]) h2")?.focus({preventScroll:true});
      if(!panel&&el.getBoundingClientRect().top<0) el.scrollIntoView({block:"start"});
    }
    moved.current=true;
  },[step,panel]);
  const summaries=[name.trim()||"Name your crew",ids.length+" selected",visiblePlan.stages.length+" stages"];
  const options:AgentId[]=["codex","claude",...crewApps];
  const available=(id:AgentId)=>!isApp(id)||ready.includes(appProvider(id));
  const option=(id:AgentId)=>{
    const selected=ids.includes(id);
    return <label className="co-option" key={id} data-selected={selected}>
      <Face id={id}/><span>{agentName(undefined,id)}</span>
      {!available(id)&&!selected?<small>Set up</small>:null}
      <input type="checkbox" aria-label={agentName(undefined,id)} checked={selected} disabled={!available(id)&&!selected} onChange={()=>toggle(id)}/>
    </label>;
  };
  const heading=(i:number)=><div className="ui-onb-step__head">
    <span className="ui-onb-kicker">Step {i+1} of 3</span>
    <h2 className="ui-onb-step__title" tabIndex={-1}>{headings[i]}</h2>
  </div>;
  return <div ref={root} className={"co-shell"+(panel?" co-panel":"")}>
    <div className="ui-onb">
      <aside className="ui-onb-aside">
        <div className="co-brand"><span aria-hidden="true"><Icon path="M19 12a7 7 0 1 1-14 0 7 7 0 1 1 14 0ZM5 12c-3 2-4 4-3 5 2 2 21-7 20-10-.4-1-2-1-5 0M5 3v4M3 5h4"/></span>New crew</div>
        <nav className="ui-onb-check" aria-label="Crew setup">
          <div className="ui-onb-check__bar" role="progressbar" aria-label="Crew setup progress" aria-valuemin={1} aria-valuemax={3} aria-valuenow={step+1}><i style={{transform:"scaleX("+((step+1)/3)+")"}}/></div>
          <div className="ui-onb-check__list">{labels.map((label,i)=>
            <button type="button" key={label} className="ui-onb-check__item" onClick={()=>go(i)}
              aria-current={i===step?"step":undefined} disabled={locked||i>step+1||i>step&&(!missionReady||i===2&&!teamReady)}
              data-state={i===step?"current":i<step?"done":"todo"}>
              <span className="ui-onb-check__mark">{i<step?<Icon path="M5 12l4 4L19 6"/>:i+1}</span>
              <span className="ui-onb-check__text"><span className="ui-onb-check__label">{label}</span>
                <span className="ui-onb-check__sub">{summaries[i]}</span></span>
            </button>)}</div>
        </nav>
        <div className="co-side-foot">
          <div className="co-stack">{ids.slice(0,5).map(id=><span key={id}><Face id={id}/></span>)}{ids.length>5&&<b>+{ids.length-5}</b>}</div>
          {ids.length? <small>{ids.length===1?"1 agent":ids.length+" agents"} · {manager==="auto"?"Auto manager":manager==="none"?"No manager":agentName({aliases},manager)}</small>:<small>Choose your agents</small>}
        </div>
      </aside>
      <form className="ui-onb-card" noValidate onSubmit={async e=>{
        e.preventDefault();
        if(step<2){go(step+1);return;}
        if(!(e.nativeEvent as SubmitEvent).submitter?.hasAttribute("data-create"))return;
        if(blocked)return;
        save(true);fail("");
        try{
          const id=await create(name.trim(),manager==="claude"?"claude":"codex",visiblePlan,primary,linked,extras,names,manager,project.trim(),pickup);
          if(parent){
            const layout=layoutFrom(readLocal(layoutKey));
            layout.parents["r/"+encodeURIComponent(id)]=parent;
            if(!writeLocal(layoutKey,layout))window.alert("Crew created. Choose its parent in the dashboard to retry saving the layout.");
          }
        }catch(err){fail(typeof err==="string"?err:"Check the crew list before trying again.");}
        finally{save(false)}
      }}>
        <section className="ui-onb-step" hidden={step!==0} data-dir={dir}>
          {heading(0)}
          <div className="ui-onb-templates">{templates.map((t,i)=>
            <button key={t.title} type="button" className="ui-onb-template" disabled={locked}
              aria-pressed={t.name===name&&t.goal===plan.outcome}
              style={{animationDelay:i*45+"ms"}} onClick={()=>{setName(t.name);design({...plan,outcome:t.goal})}}>
              <span className="ui-onb-template__icon"><Icon path={t.icon}/></span>{t.title}
            </button>)}</div>
          <label className="co-field">Crew name<input maxLength={160} required autoComplete="off" disabled={locked}
            placeholder="e.g. Storefront team" value={name} onChange={e=>setName(e.target.value)}/></label>
          <label className="co-field"><span>Crew goal <small>Optional</small></span>
            <textarea rows={2} disabled={locked} value={plan.outcome} maxLength={240}
              onChange={e=>design({...plan,outcome:e.target.value.replace(/[\r\n]+/g," ")})}
              placeholder="What should the crew deliver?"/></label>
          <label className="co-field">Shared folder
            <select disabled={locked} value={project===""?"":folders.includes(project)?project:"other"} onChange={e=>chooseFolder(e.target.value==="other"?"/":e.target.value)}>
              <option value="">Automatic</option>
              {folders.map(path=><option key={path} value={path}>{path}</option>)}
              <option value="other">Enter a folder path…</option>
            </select>
          </label>
          {project!==""&&!folders.includes(project)&&<label className="co-field">Project path<input disabled={locked} placeholder="/Users/…/project" value={project} onChange={e=>chooseFolder(e.target.value||" ")}/></label>}
          {!project&&<small>First chat sets the folder. Local runners alone get a private crew folder.</small>}
          {!!rooms.length&&<label className="co-field">Parent crew<select value={parent} onChange={e=>nest(e.target.value)} disabled={locked}>
            <option value="">No parent</option>
            {rooms.map(r=><option key={r.id} value={branchId(r)}>{r.goal}</option>)}
          </select></label>}
          {following&&<small>Pinned until you resume Follow.</small>}
          {(invalid||missingParent)&&<p role="alert">{invalid||"Choose an available parent."}</p>}
        </section>
        <section className="ui-onb-step" hidden={step!==1} data-dir={dir}>
          {heading(1)}
          <fieldset disabled={locked} className="co-options">
            <legend>{ids.length} selected</legend>
            <button type="button" className="co-link" onClick={()=>{setIds(ids.length?[]:["codex","claude"]);choose("auto")}}>{ids.length?"Clear all":"Select Codex + Claude"}</button>
            <div className="co-grid">{options.filter(id=>available(id)||ids.includes(id)).map(option)}</div>
            {options.some(id=>!available(id)&&!ids.includes(id))&&<details><summary>More apps</summary>
              <div className="co-grid">{options.filter(id=>!available(id)&&!ids.includes(id)).map(option)}</div>
              <small>Set up in Settings → Linked apps.</small>
            </details>}
          </fieldset>
          {!!unavailable.length&&<p role="alert">Reconnect unavailable apps or deselect them.</p>}
          {!!local.length&&<label className="co-pick"><input type="checkbox" checked={automatic} onChange={e=>enable(e.target.checked)} disabled={locked}/>
            Connect for tasks · {local.map(id=>agentName(undefined,id)).join(", ")}
          </label>}
          {!!ids.length&&<>
            <Leadership compact ids={ids} aliases={aliases} selected={manager} choose={choose} disabled={locked}/>
            <details><summary>Names & extra agents</summary>
              <Roster ids={ids} aliases={aliases} rename={rename} disabled={locked} toggle={toggle}/>
            </details>
          </>}
        </section>
        <section className="ui-onb-step" hidden={step!==2} data-dir={dir}>
          {heading(2)}
          <div className="co-review">
            <button className="co-link" type="button" disabled={locked} onClick={()=>go(0)}>Edit mission</button>
            <strong>{name}</strong><p>{plan.outcome}</p>
            <small className="co-path">{project.trim()||(primary.length?"First chat sets the project":"Private crew folder for local tasks")}</small>
            {!!pickup.length&&<small>Automatic pickup · {pickup.map(id=>agentName(undefined,id)).join(", ")}. Chat is separate. {pickup.some(id=>appProvider(id)==="devin")&&"Devin can edit files without prompting."}</small>}
            {parent&&<small>Parent crew · {rooms.find(r=>branchId(r)===parent)?.goal}</small>}
          </div>
          <div className="co-review">
            <button type="button" className="co-link" disabled={locked} onClick={()=>go(1)}>Edit agents</button>
            <strong>{ids.length} {ids.length===1?"agent":"agents"}</strong>
            {ids.map(id=><div className="co-person" key={id}><Face id={id}/>{agentName({aliases},id)}{id===manager&&<small>Manager</small>}</div>)}
            <small>{manager==="auto"?"Automatic manager":manager==="none"?"No manager":"Manager · "+agentName({aliases},manager)}</small>
          </div>
          <details className="co-plan" open={!!planError(visiblePlan)||undefined}>
            <summary>Pipeline & roles · {visiblePlan.stages.length} stages</summary>
            <PlanFields plan={visiblePlan} ids={ids} aliases={aliases} change={design} disabled={locked}/>
          </details>
          <div className="co-stages">{visiblePlan.stages.map(s=><span key={s.step}>{stageName[s.step]}</span>)}</div>
          <FirstCrewGuide paired={work} linked={!!linked.length} devin={linked.includes("devin")}/>
          <p className="co-note">{work?"You approve merges.":linked.length?"Linked apps can take tasks. Paired approvals are off.":"Chat only. Add both Codex and Claude Code for paired tasks."} No tasks start until you assign them.</p>
          {!missionReady&&<p role="alert">Check the mission before creating your crew.</p>}
          {!teamReady&&<p role="alert">Check your agent selection.</p>}
          <small>{!storageWarning&&"Saved on this Mac for 7 days after last use. "}Providers may process shared content and use quota.</small>
        </section>
        {error&&<p role="alert">{error}</p>}
        <div className="ui-onb-foot">
          {step===0?cancel?<Button variant="ghost" disabled={locked} onClick={cancel}>Cancel</Button>:<span/>:
            <Button variant="ghost" disabled={locked} onClick={()=>go(step-1)}>Back</Button>}
          {step<2?<Button key="next" type="submit" disabled={locked||!missionReady||step===1&&!teamReady} iconRight={<Icon path="M4 12h15m-6-6 6 6-6 6"/>}>{step?"Review":"Choose agents"}</Button>:
            <Button key="create" data-create="" type="submit" disabled={blocked} loading={saving}>Create crew</Button>}
        </div>
      </form>
    </div>
  </div>
}
