import {OpenAgent} from "./DirectApps";
import {agentName} from "./roomTeam";
import { AllowForTask } from "./TaskApproval";
import { useState } from "react";
import { Button } from "./affect/button";
import { AppName, apps, type App } from "./LinkedApps";
import type { Room } from "./Rooms";
import type { AppLink, LinkEdit } from "./RoomLinks";
import "./automatic-tasks.css";

type Props = { disabled:boolean; post:(action:LinkEdit)=>Promise<boolean> };

export function PickupSetting({app, link, project, post, disabled, name=apps[app]}: Props & {name?:string;app:App; link?:AppLink; project?:string}) {
  const [folder, setFolder]=useState(project ?? "");

  if (link?.automatic) return <details className="rm-auto-setting">
    <summary>Automatic pickup on · Task folder</summary>
    <code>{link.automatic}</code>
    <small>Each task uses a new local session. Approve actions here.</small>
    <Button size="sm" variant="secondary" disabled={disabled || !!link.work?.current}
      onClick={()=>post({action:"automatic_off",target:app})}>Turn off automatic pickup</Button>
  </details>;
  if (link?.work?.current) return null;
  return <div className="rm-auto-setting">
    <OpenAgent name={name} app={app} disabled={disabled} connect={()=>post({action:"automatic_on",target:app,file:folder.trim()})}/>
    <Button size="sm" variant="secondary" disabled={disabled} aria-label={"Enable automatic pickup for "+name}
      onClick={()=>post({action:"automatic_on",target:app,file:folder.trim()})}>Enable automatic pickup</Button>
    <small>Each task starts a local {name} session. Chat connects separately.
      {link?.code && " This replaces the pending invitation."}</small>
    <details>
      <summary>Task folder · {folder.trim() || "Separate crew folder"}</summary>
      <label>Trusted project folder
        <input value={folder} disabled={disabled} placeholder="/Users/…/project" onChange={e=>setFolder(e.target.value)} />
      </label>
      <small>Blank uses the crew folder. Normal file and command permissions apply.</small>
    </details>
  </div>;
}

export function AutomaticApprovals({room,disabled,post}: Props & {room:Room}) {
  const requests=room.links?.flatMap(link=>{
    const permission=link.work?.permission, task=link.work?.current;
    if (!permission || !task?.picked || !link.automatic || room.paused) return [];
    const target=link.app;
    const decide=(action:"allow_link_once"|"allow_link_task"|"deny_link_once")=>post({
      action,target,reply_to:task.id,code:permission.token,
    });
    return [<section key={permission.token} className="rm-auto-approval" aria-label={agentName(room,target)+" approval"}>
      <header><strong><AppName target={target} size={18} iconOnly/>{agentName(room,target)}</strong><span>Approval needed · Task #{task.id}{task.by && task.by!=="you" && " from "+agentName(room,task.by)}{permission.secondsLeft!=null && " · "+(permission.secondsLeft<60?permission.secondsLeft+"s":Math.ceil(permission.secondsLeft/60)+" min")+" left"}</span></header>
      {task.text.length > 100
        ? <details><summary>Task details</summary><p>{task.text}</p></details>
        : <p>{task.text}</p>}
      <pre tabIndex={0} aria-label="Requested action" dir="ltr">{permission.detail}</pre>
      <small>Folder · <code>{link.automatic}</code></small>
      <small>Allow once covers only this action. Stop task ends this run.</small>
      <div className="rm-actions">
        <Button size="sm" variant="ghost" disabled={disabled} aria-label={"Stop task #"+task.id+" for "+agentName(room,target)}
          onClick={()=>post({action:"close_link_work",target,reply_to:task.id})}>Stop task</Button>
        <Button size="sm" variant="secondary" disabled={disabled} aria-label={"Deny "+agentName(room,target)+" request"}
          onClick={()=>decide("deny_link_once")}>Deny</Button>
        <Button size="sm" disabled={disabled} aria-label={"Allow "+agentName(room,target)+" once"}
          onClick={()=>decide("allow_link_once")}>Allow once</Button>
        <AllowForTask name={agentName(room,target)} task={task.id} disabled={disabled} allow={()=>decide("allow_link_task")}/>
      </div>
    </section>];
  });
  if (!requests?.length) return null;
  return <div className="rm-auto-approvals" aria-live="polite">{requests}</div>;
}
