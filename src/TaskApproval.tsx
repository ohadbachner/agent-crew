import { useState } from "react";
import { Button } from "./affect/button";
import { AppName } from "./LinkedApps";
import { agentName } from "./roomTeam";
import type { LinkEdit } from "./RoomLinks";
import type { Room } from "./Rooms";
import "./automatic-tasks.css";
import "./task-approval.css";

// A second step on purpose. One click must not hand over a whole task.
export function AllowForTask({name, task, disabled, allow, open=false}: {name:string; task:number; disabled:boolean; allow:()=>void; open?:boolean}) {
  const [asking, ask] = useState(open);
  if (!asking) return <Button size="sm" variant="secondary" disabled={disabled}
    aria-label={"Allow " + name + " for task #" + task} onClick={() => ask(true)}>Allow for this task…</Button>;
  return <div className="rm-task-allow" role="group" aria-label={"Allow every action by " + name + " in task #" + task}>
    <p><strong>Stop asking for task #{task}?</strong> {name} can then run any command until the task ends, up to 2 hours. That includes changing or deleting files, also outside its folder.</p>
    <div className="rm-actions">
      <Button size="sm" variant="secondary" disabled={disabled} onClick={() => ask(false)}>Cancel</Button>
      <Button size="sm" disabled={disabled} onClick={allow}>Allow every action</Button>
    </div>
  </div>;
}

export function TaskAllowances({room, disabled, post}: {room:Room; disabled:boolean; post:(action:LinkEdit)=>Promise<boolean>}) {
  const cards = room.links?.flatMap(link => {
    const allowed = link.work?.allowance, task = link.work?.current;
    if (!allowed || !task?.picked || !link.automatic || room.paused) return [];
    const name = agentName(room, link.app);
    return [<section key={link.app} className="rm-auto-approval rm-task-allowed" aria-label={name + " task-wide approval"}>
      <header><strong><AppName target={link.app} size={18} iconOnly/>{name}</strong><span>Not asking · Task #{task.id}</span></header>
      <details><summary>{allowed.count} {allowed.count === 1 ? "action" : "actions"} allowed</summary>
        {allowed.count > allowed.recent.length && <small>Latest {allowed.recent.length}</small>}
        {allowed.recent.map((text, i) => <pre key={allowed.count - i} tabIndex={0} dir="ltr">{text}</pre>)}
      </details>
      <div className="rm-actions">
        <Button size="sm" variant="ghost" disabled={disabled} aria-label={"Stop task #" + task.id + " for " + name}
          onClick={() => post({action:"close_link_work", target:link.app, reply_to:task.id})}>Stop task</Button>
        <Button size="sm" variant="secondary" disabled={disabled} aria-label={"Ask before each " + name + " action"}
          onClick={() => post({action:"ask_link_again", target:link.app, reply_to:task.id})}>Ask each time</Button>
      </div>
    </section>];
  });
  if (!cards?.length) return null;
  return <div className="rm-auto-approvals">{cards}</div>;
}
