import { Button } from "./affect/button";
import { agentName, providerOf, seat } from "./roomTeam";
import type { Room } from "./Rooms";
import "./agent-starts.css";

export type AgentStartEdit = { action:"agent_starts_on" | "agent_starts_off" };
// Matches MAX_STARTS in rooms/agent_starts.rs.
const LIMIT = 10;
const list = (names:string[]) => names.length < 3 ? names.join(" and ") : names.slice(0,-1).join(", ") + " and " + names[names.length-1];

/** Who can start tasks for the linked apps. Approvals always stay with the user. */
export function AgentStarts({room, disabled, post}: {room:Room; disabled:boolean; post:(action:AgentStartEdit)=>Promise<boolean>}) {
  const left = room.agent_starts, on = left != null;
  const apps = room.links?.filter(l => l.automatic).map(l => agentName(room, l.app)) ?? [];
  if (room.chat_only || !room.members.length || (!apps.length && !on)) return null;
  const chats = [...new Set(room.members.map(m => ({codex:"Codex", claude:"Claude"})[providerOf(seat(m))]))];
  return <div className="rm-agent-starts">
    <label>
      <input type="checkbox" role="switch" checked={on} disabled={disabled}
        onChange={() => post({action: on ? "agent_starts_off" : "agent_starts_on"})}/>
      <span>{list(chats)} can give tasks to {list(apps) || "linked apps"}</span>
    </label>
    <small role="status">{!on ? "Off. Only you start their tasks."
      : left ? left + " of " + LIMIT + " starts left. You still answer their approval requests."
      : "No starts left."}</small>
    {on && left < LIMIT && <Button size="sm" variant="secondary" disabled={disabled}
      onClick={() => post({action:"agent_starts_on"})}>Reset to {LIMIT}</Button>}
  </div>;
}
