import type { Room } from "./Rooms";
import { panelAudience } from "./activityModel";
import { agentName, isApp, seat, type AgentId } from "./roomTeam";
import { linkedProblem, linkedTargets, type LinkedTarget } from "./linkedWork";
import { participants, type Subcrew } from "./Subcrews";
import { invalidTask } from "./roomChatWork";

export type PanelMission = { action:"start_panel_mission"; subcrew:Subcrew; linked_targets:LinkedTarget[] };
export type Part = Subcrew["parts"][number];

export function missionCandidates(room:Room, group?:Subcrew) {
  return participants(room).filter(p=>!group || group.parts.some(m=>m.name===p.name && m.since===p.since));
}
export function unavailable(room:Room, id:AgentId) {
  if (room.paused) return "Sharing paused";
  if (isApp(id)) {
    const link=room.links?.find(l=>l.app===id);
    if(link?.work?.current) return "Busy";
    if(!linkedTargets(room).some(([a])=>a===id)) return "Reconnect";
  } else {
    if(room.chat_only || room.members.length<2) return "Chat only";
    if(room.members.some(m=>m.connected===false)) return "Reconnect chats";
    if(room.pendingStarts?.some(p=>seat(p)===id)) return "Awaiting pickup";
  }
}
export const taskText=(g:Subcrew|undefined,name:string,goal:string,task:string)=>
  (g?"["+g.name+"] ":"")+[name,goal,task].join(" · ");

export function prepareMission(room:Room, scope:Subcrew|undefined, name:string, goal:string, parts:Part[]): PanelMission {
  const subcrew={id:scope?.id??0,revision:scope?.revision??0,name:name.trim(),goal:goal.trim(),done:false,
    parts:parts.map(p=>({...p,task:p.task.trim()}))};
  return {action:"start_panel_mission",subcrew,linked_targets:linkedTargets(room).filter(([id])=>parts.some(p=>p.name===id))};
}

// Scope and audience are captured when the sheet opens. Never silently rebind
// an old plan to whoever currently occupies the same named seat.
export function missionProblem(room:Room, audience:string, action:PanelMission) {
  const g=action.subcrew;
  if(panelAudience(room)!==audience) return "The crew changed. Reopen the mission to review the new roster.";
  const scope=room.subcrews?.find(s=>s.id===g.id && s.revision===g.revision);
  if(g.id && (!scope || scope.done)) return "This sub-crew changed. Reopen the mission.";
  if(!g.parts.length) return "Choose at least one agent.";
  const possible=missionCandidates(room,scope);
  const texts=[g.name,g.goal,...g.parts.map(p=>p.task)];
  if(texts.some((t,i)=>!t.trim() || invalidTask(t)||new TextEncoder().encode(t).length>(i===0?64:240)))
    return "Use a short name, goal and responsibilities without credentials.";
  for(const p of g.parts){
    if(!possible.some(m=>m.name===p.name&&m.since===p.since)) return "A selected agent changed. Reopen the mission.";
    const reason=unavailable(room,p.name);
    if(reason) return agentName(room,p.name)+" · "+reason;
    if(isApp(p.name)&&!action.linked_targets.some(([a])=>a===p.name)) return "Check the linked app again.";
  }
  return linkedProblem(room,action.linked_targets);
}
