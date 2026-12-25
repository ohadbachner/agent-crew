import {useState} from "react";
import {Button} from "./affect/button";
import {agentName, coordinator, managerChoice, names, seat, type AgentId, type Aliases, type Lead, type Provider} from "./roomTeam";
import {apps, type App} from "./appNames";
import type {Room} from "./Rooms";
import {participants} from "./Subcrews";

export type RosterEdit =
  | {action:"set_lead";target:Lead;reply_to?:number}
  | {action:"rename_agent";target:AgentId;text:string;reply_to:number}
  | {action:"invite_helper";target:Provider;text:string}
  | {action:"add_devin";target:App;text:string;file?:string};

export const suggestedNames:Aliases = {
  codex:"Atlas","codex-2":"Nova","codex-3":"Sage","codex-4":"Reed",
  claude:"Iris","claude-2":"Kai","claude-3":"Ash","claude-4":"Robin",
  devin:"Rio","devin-2":"June","devin-3":"Leo","devin-4":"Eden",
  antigravity:"Orbit",copilot:"Max",desktop:"Kit",cursor:"Ari",gemini:"Sky",grok:"Finn",
};
const multiple = ["codex","claude","devin"] as const;
function nextSeat(ids:AgentId[], base:typeof multiple[number]) {
  return ([2,3,4] as const).map(n=>`${base}-${n}` as const).find(id=>!ids.includes(id));
}
type Options = {ids:AgentId[];aliases?:Aliases;disabled:boolean};
export function Roster({ids,aliases,rename,toggle,disabled}:Options & {aliases:Aliases;rename:(a:Aliases)=>void;toggle:(id:AgentId)=>void}) {
  return <fieldset className="rm-names" disabled={disabled}>
    <legend>Agent names</legend>
    <small>Edit a suggestion or clear it to use the app name.</small>
    {ids.map(id=><div key={id}>
      <label>{agentName(undefined,id)}
        <input maxLength={24} value={aliases[id]??""} placeholder={agentName(undefined,id)}
          onChange={e=>rename({...aliases,[id]:e.target.value})}/>
      </label>
      {id.includes("-") && <button className="personal-link" type="button" onClick={()=>toggle(id)}>Remove</button>}
    </div>)}
    <div className="rm-actions">{multiple.map(base=>{
      const next=nextSeat(ids,base);
      return ids.includes(base) && next && <Button key={base} variant="secondary" size="sm" type="button"
        onClick={()=>toggle(next)}>＋ Add {agentName(undefined,base)}</Button>;
    })}</div>
  </fieldset>;
}

export function Leadership({ids,aliases,selected,choose,disabled}:Options & {selected:Lead;choose:(id:Lead)=>void}) {
  return <label className="rm-field">Which agent coordinates the chats?
    <select value={selected} disabled={disabled} onChange={e=>choose(e.target.value as Lead)}>
      <option value="auto">Automatic</option>
      <option value="none">No manager</option>
      {ids.map(id=><option key={id} value={id}>{agentName({aliases},id)}</option>)}
      {selected!=="none" && selected!=="auto" && !ids.includes(selected) &&
        <option value={selected} disabled>{agentName({aliases},selected)} · Waiting to join</option>}
    </select>
    <small>You own the plan and approve merges. Changing the manager turns off delegated assignments.</small>
    {selected==="auto" && <small>Automatic picks the first connected paired chat, then an automatic task agent, then a connected app or remaining chat. Only you assign work.</small>}
    {selected!=="auto" && selected!=="none" && <small>Managers coordinate work. Linked apps and chat-only members can advise but can’t assign tasks.</small>}
  </label>;
}

type Props={room:Room;disabled:boolean;post:(a:RosterEdit)=>Promise<boolean>;ready:App[]};
function Rename({room,disabled,post,id,since}:Props & {id:AgentId;since:number}) {
  const saved=room.aliases?.[id]??"";
  const [draft,edit]=useState(saved);
  return <form onSubmit={async e=>{
    e.preventDefault();
    if(await post({action:"rename_agent",target:id,reply_to:since,text:draft.trim()})) edit(draft.trim());
  }}>
    <label>{agentName(undefined,id)}<input maxLength={24} disabled={disabled} value={draft} placeholder={suggestedNames[id]}
      onChange={e=>edit(e.target.value)}/></label>
    <Button size="sm" type="submit" variant="secondary" disabled={disabled || saved===draft.trim()}>Save</Button>
  </form>;
}

export function TeamSettings(props:Props) {
  const {room,ready,disabled,post}=props;
  const members=participants(room);
  const ids=members.map(m=>m.name);
  const current=coordinator(room);
  const [adding,add]=useState<Provider|"devin">();
  const [alias,edit]=useState("");
  const occupied=[...room.members.map(seat),...room.links?.map(l=>l.app)??[]];
  const devin=nextSeat(occupied,"devin") as App|undefined;
  const waiting=!!room.requests?.length || room.pending!=null;
  return <div className="rm-team-settings">
    <details>
      <summary>Manager · {current ? agentName(room,current) : managerChoice(room)==="none" ? "None" : "Waiting for a member"} · Edit team</summary>
      <Leadership ids={ids} selected={managerChoice(room)} aliases={room.aliases} disabled={disabled || waiting}
        choose={target=>void post({action:"set_lead",target,reply_to:members.find(m=>m.name===target)?.since})}/>
      {waiting && <small>Close open requests before changing managers.</small>}
      <fieldset className="rm-names">
        <legend>Rename agents</legend>
        {members.map(({name,since})=><Rename key={name+":"+since+":"+room.aliases?.[name]} {...props} id={name} since={since}/>)}
      </fieldset>
    </details>
    <div className="rm-actions">{multiple.map(base=>{
      const next=nextSeat(occupied,base);
      if(!next || (base==="devin" ? !ready.includes(base) || !occupied.includes(base) :
          room.helperInvite || !room.members.some(m=>m.provider===base))) return null;
      return <Button key={base} size="sm" variant="secondary" disabled={disabled}
        onClick={()=>{add(base);edit(suggestedNames[next]??"")}}>＋ Add {base==="devin"?apps.devin:names[base]}</Button>;
    })}</div>
    {adding && <form className="rm-names" onSubmit={async e=>{
      e.preventDefault();
      if(disabled) return;
      const text=alias.trim();
      if(adding==="devin" ? devin && await post({action:"add_devin",target:devin,text}) :
        await post({action:"invite_helper",target:adding,text})) add(undefined);
    }}>
      <label>New {agentName(undefined,adding)} name<input value={alias} maxLength={24} onChange={e=>edit(e.target.value)}/></label>
      <div className="rm-actions"><Button size="sm" type="submit" disabled={disabled}>Create invitation</Button>
        <Button size="sm" variant="ghost" type="button" onClick={()=>add(undefined)}>Cancel</Button></div>
    </form>}
  </div>;
}
