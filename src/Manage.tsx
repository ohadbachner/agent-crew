import {Coordination,MapSession,WorkspaceChat} from "./Coordination";
import {LinkedApps, Copy} from "./LinkedApps";
import {appProvider} from "./appNames";
import {useState} from "react";
import {Face, type Post} from "./WorkspaceDock";
import {CrewIcon as Icon} from "./CrewIcon";
import {missionGoal} from "./missionSummary";
import {managerChoice, seat, type AgentId} from "./roomTeam";
import {Leadership, Rename} from "./Roster";
import {InviteApps} from "./RoomLinks";
import {Invitations} from "./Rooms";
import {participants} from "./Subcrews";
import {isMerging} from "./DeleteCrew";
import type {Branch} from "./crewWorkspaceModel";
import "./manage.css";

type Props={
  branch:Branch; childrenOfCrew:Branch[]; busy:boolean; post:Post;
  expanded?:AgentId; expand:(id?:AgentId)=>void;
  select:(b:Branch)=>void; back:()=>void; add:()=>void; edit:()=>void;
  groups:()=>void; inbox:()=>void; remove?:()=>void; advanced:()=>void;
};

export function Manage({branch,back,add,edit,groups,select,childrenOfCrew,inbox,post,busy,remove,advanced,expanded,expand}:Props) {
  const {people,room,group}=branch;
  const [more,settings]=useState(false);
  const [requested,mark]=useState(false);
  const waiting=room.chat_only ? !!room.setup : room.members.length<2;
  const missing=!waiting && room.members.some(m=>m.connected===false);
  const paused=room.paused;
  const disabled=busy || paused || waiting;
  const members=participants(room);
  const pending=!!room.requests?.length || room.pending!=null;
  const parentOnly=!group;
  return <div className="cm">
    <div className="spread">
      <div className="cm-title orbrow"><button className="ico" aria-label="Back" onClick={back}><Icon name="back" size={18}/></button><h1>Manage {group?"sub-crew":"crew"}</h1></div>
      {!waiting && !missing && parentOnly && <button className="act" disabled={busy} onClick={()=>void post(room,{action:paused?"resume":"pause"})}><Icon name={paused?"play":"pause"} size={14}/>{paused?"Resume":"Pause"}</button>}
    </div>
    {waiting && <div className="native"><Invitations room={room}/></div>}
    {(waiting||room.helperInvite)&&<MapSession key={room.helperInvite?.code??room.invitation?.code??room.id} room={room} post={post} disabled={busy||paused}/>}
    {missing && <div className="spread" role="status">
      <small>{requested?"Waiting for":"Reconnect"} {room.members.filter(m=>m.connected===false).map(m=>m.name==="claude"?"Claude Code":m.name==="codex"?"Codex":m.name).join(", ")}. {room.user_paused?"Resume after both chats return.":"Sharing resumes when all chats return."}</small>
      <button className="act" disabled={busy} onClick={async()=>{if(await post(room,{action:"reconnect"}))mark(true)}}>Reconnect</button>
    </div>}
    {paused && !missing && !waiting && <div className="spread"><small>Resume the crew to add agents.</small>
      {group && <button className="act" disabled={busy} onClick={()=>void post(room,{action:"resume"})}>Resume crew</button>}</div>}
    <div className="cm-list">
      <button className="cm-item" disabled={disabled} onClick={edit}><Icon name="Missions" size={17}/><span className="grow"><small>Goal</small><strong>{missionGoal(room,group)}</strong></span><Icon name="edit" size={15}/></button>
      {parentOnly && <div className="cm-manager"><Icon name="user" size={17}/><Leadership compact ids={members.map(m=>m.name)} aliases={room.aliases} selected={managerChoice(room)} disabled={disabled || pending || room.mission?.state==="active"}
        choose={target=>void post(room,{action:"set_lead",target,reply_to:members.find(m=>m.name===target)?.since})}/></div>}
      {parentOnly && (pending||room.delegate) && <div className="cm-inside"><small>{pending?"Close open requests before changing managers.":"Changing managers turns off delegated assignments."}</small></div>}
    </div>
    {parentOnly&&!room.chat_only&&!waiting&&<Coordination key={JSON.stringify([room.id,room.coordinator,room.members.map(m=>[m.id,m.since]),room.mission?.id,room.mission?.state])} branch={branch} post={post} disabled={disabled}/>}
    <div className="spread"><h2>Agents <small>{people.length}</small></h2>
      <button className="act" onClick={add} disabled={disabled}><Icon name="plus" size={14}/>Add agent</button></div>
    <div className="cm-list">
      {people.map(p=>{
        const id=p.id;
        const link=room.links?.find(l=>l.app===id);
        const member=room.members.find(m=>seat(m)===id);
        const client=member?.provider ?? (link && appProvider(link.app));
        const part=members.find(m=>m.name===id);
        const status=member?.connected===false?"Reconnect":paused?"Paused":link?
          link.code?"Invited":link.automatic||link.botAutomatic?"Auto pickup":link.status==="linked"?"Manual pickup":"Check connection":
          member?.connected?"Connected":"Waiting";
        const color=paused?"sub":status==="Connected"||status==="Auto pickup"?"green":"amber";
        return <div key={id}>
          <button className="cm-item" onClick={()=>expand(expanded===id?undefined:id)} aria-expanded={expanded===id}>
            <Face id={id} size={23}/><strong className="cut">{p.name}</strong>{id==="grokbot"&&<small>Grok Bot</small>}
            {p.lead && <span className="cm-lead">Manager</span>}
            <span className="cm-state" style={{color:"var(--"+color+")"}}><i/>{status}</span><Icon name={expanded===id?"down":"next"} size={14}/>
          </button>
          {expanded===id && <div key={part?.since} className="cm-inside native">
            {member && <WorkspaceChat key={member.id} member={member}/>}
            {member && <small>{room.chat_only?"Chat only":"Paired chat"} · {member.connected?"Connected":"Waiting for check-in"}</small>}
            {part && <Rename room={room} id={id} since={part.since} disabled={disabled} ready={[]} post={a=>post(room,a)}/>}
            {client && client!=="custom" && client!=="grokbot" && <LinkedApps only={client}/> }
            {link && <InviteApps room={room} links={[link]} disabled={disabled} ready={[]} post={a=>post(room,a)}/>}
          </div>}
        </div>
      })}
      {parentOnly && room.helperInvite && <div className="cm-inside native">
        <small>Waiting for {room.helperInvite.alias}</small><Copy label="Copy invitation" value={"Join Agent Crew "+room.helperInvite.code}/>
      </div>}
      {!people.length && <div className="cm-inside">No agents yet</div>}
    </div>
    <div className="cm-list">
      <button className="cm-item" disabled={disabled} onClick={groups}><Icon name="Graph"/>Sub-crews <small className="ml">{childrenOfCrew.length}</small><Icon name="next" size={14}/></button>
      {childrenOfCrew.map(c=><button className="cm-item" key={c.key} onClick={()=>select(c)}>{c.name}<Icon name="next" size={14}/></button>)}
      <button className="cm-item" onClick={inbox}><Icon name="Decisions"/>Approvals <small className="ml">You approve merges</small><Icon name="next" size={14}/></button>
      <button className="cm-item" onClick={()=>settings(!more)} aria-expanded={more}><Icon name="Settings"/>Advanced<span className="ml"/><Icon name={more?"down":"next"} size={14}/></button>
      {more && <div className="cm-inside">
        <button className="act" onClick={advanced}>Session details</button>
        {parentOnly && remove && <button className="act" disabled={busy||isMerging(room)} onClick={remove}>Delete crew…</button>}
      </div>}
    </div>
  </div>
}
