import {agentName, type AgentId, type Aliases} from "./roomTeam";
import { useState } from "react";
import { defaultPlan, planError, stageName, stages, type Plan, type Stage } from "./pipelineView";
import { Button } from "./affect/button";

const presets = [
  {name:"Plan only",route:["plan"]},
  {name:"Build & review",route:["plan","build","test","review","preview"]},
  {name:"Full release",route:stages},
] as const;

type Choices = {ids?:AgentId[];aliases?:Aliases};
export function PlanFields({ids=["codex","claude"],aliases,plan,change,disabled,expanded=false}:Choices & {plan:Plan;change:(p:Plan)=>void;disabled:boolean;expanded?:boolean}) {
  const error=planError(plan);
  const route=plan.stages.map(s=>s.step);
  function choose(selected:readonly Stage[]) {
    change({...plan,stages:stages.filter(step=>selected.includes(step)).map(step=>plan.stages.find(s=>s.step===step)??{step,lead:"team"})});
  }
  return <fieldset className="rp-fields" disabled={disabled}>
    <legend>Your pipeline</legend>
    <div className="rp-presets">
      {presets.map(p=><button type="button" key={p.name} aria-pressed={route.join()===p.route.join()}
        onClick={()=>choose(p.route)}>{p.name}</button>)}
    </div>
    <label className="rm-field">What does done look like?
      <input placeholder="Optional · e.g. Tests pass and I’ve seen a preview" value={plan.outcome} maxLength={240}
        onChange={e=>change({...plan,outcome:e.target.value})}/>
    </label>
    <details>
      <summary>Roles and skills</summary>
      <small>Shared planning notes. These don’t install tools or grant access.</small>
      {ids.map(id=>{
        const part=plan.roles?.[id]??{role:"",skills:""};
        const set=(field:"role"|"skills",value:string)=>change({...plan,roles:{...plan.roles,[id]:{...part,[field]:value}}});
        return <div className="rm-role" key={id}>
          <strong>{agentName({aliases},id)}</strong>
          <label>Role<input maxLength={96} placeholder="Reviewer" value={part.role} onChange={e=>set("role",e.target.value)}/></label>
          <label>Skills<input maxLength={240} placeholder="Accessibility, browser testing" value={part.skills} onChange={e=>set("skills",e.target.value)}/></label>
        </div>;
      })}
    </details>
    <details open={expanded||undefined}>
      <summary>Stages and leads · {route.length} selected</summary>
      {stages.map(step=>{
        const item=plan.stages.find(x=>x.step===step);
        return <div className="rp-choice" key={step}>
          <label><input type="checkbox" checked={!!item} onChange={e=>choose(e.target.checked?[...route,step]:route.filter(s=>s!==step))}/>
            {stageName[step]}</label>
          {item && <select aria-label={stageName[step]+" lead"} value={item.lead}
            onChange={e=>change({...plan,stages:plan.stages.map(s=>s===item?{...s,lead:e.target.value as typeof item.lead}:s)})}>
            <option value="team">Team</option>{ids.map(id=><option key={id} value={id}>{agentName({aliases},id)}</option>)}
          </select>}
        </div>;
      })}
    </details>
    {error && <p role="alert">{error}</p>}
    <small>Only you can edit the plan. Leads guide the team. Saving never starts work or approves a merge.</small>
  </fieldset>;
}

export function PlanEditor({ids,aliases,saved=defaultPlan,save,close,disabled}:Choices & {saved?:Plan;save:(p:Plan)=>Promise<boolean>;close:()=>void;disabled:boolean}) {
  const [draft,edit]=useState(saved);
  const stale=saved.revision!==draft.revision;
  return <form className="rp-form" onSubmit={async e=>{
    e.preventDefault();
    if (!disabled && !stale && !planError(draft) && await save({...draft,outcome:draft.outcome.trim()})) close();
  }}>
    <PlanFields ids={ids} aliases={aliases} plan={draft} change={edit} disabled={disabled||stale} expanded/>
    {stale && <p role="alert">The plan changed in another window. Cancel and reopen it to see the latest version.</p>}
    <div className="rm-actions">
      <Button type="button" size="sm" variant="ghost" onClick={close}>Cancel</Button>
      <Button size="sm" type="submit" disabled={disabled||stale||!!planError(draft)}>Save plan</Button>
    </div>
  </form>;
}
