import { useEffect, useState } from "react";
import { call } from "./api";
import { Button } from "./affect/button";
import { linearLogo } from "./logos";
import { clearIssueCache } from "./linear";
import type { Room } from "./Rooms";

type Project = {confirm:string; name:string};
export type Tracking = {project:string; reference:string; state:string; issue?:string|null};

export function TrackerStatus({tracking}:{tracking:Tracking}) {
  return <span className="linear-tracker">
    {linearLogo(15)} <b>{tracking.issue || tracking.project}</b> · {tracking.state}
  </span>;
}

function RoomProject({room,connected,refresh}:{room:Room;connected:boolean;refresh:()=>void}) {
  const [key,change]=useState("");
  const task=room.pipeline?.task;
  const [skip,skipCurrent]=useState(true);
  const [preview,select]=useState<Project|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,warn]=useState("");
  async function submit() {
    if(busy) return;
    warn(""); setBusy(true);
    try {
      const result=await call<Project|null>("track_room",{
        id:room.id,skipTask:skip && task ? task : null,source:room.tracking?"":key.trim().toUpperCase(),confirm:preview?.confirm ?? null,
      });
      select(result);
      if(!result) { change(""); refresh(); }
    } catch(e) { warn(typeof e==="string"?e:"Couldn’t change tracking. Try again."); }
    finally { setBusy(false); }
  }
  return <div className="linked-option tracking-room">
    <strong>{room.goal}</strong>
    {room.tracking ? <div className="rm-actions">
      <TrackerStatus tracking={room.tracking}/>
      <Button variant="ghost" size="sm" disabled={busy} onClick={submit}>Stop tracking</Button>
    </div> : connected && <form className="rm-actions" onSubmit={e=>{e.preventDefault(); void submit();}}>
      {task && <label className="tracking-choice"><input type="checkbox" checked={skip} disabled={busy}
        onChange={e=>skipCurrent(e.target.checked)}/>Start with the next task</label>}
      {task && !skip && <small className="tracking-choice">This creates a new tracker for the current task even if you already have an issue.</small>}
      <input placeholder="e.g. ENG-123" aria-label={"Reference issue for "+room.goal} disabled={busy}
        value={key} maxLength={39} onChange={e=>{change(e.target.value);select(null);warn("");}}/>
      <Button variant="secondary" size="sm" disabled={busy || !key.trim()} type="submit">
        {busy?"Checking…":preview?"Track in "+preview.name:"Find project"}
      </Button>
    </form>}
    {error && <small role="alert">{error}</small>}
  </div>;
}

export function LinearTracking({onConnected}:{onConnected?:()=>void}) {
  const [rooms,setRooms]=useState<Room[]>([]);
  const [connected,setConnected]=useState(false);
  const [busy,working]=useState(false);
  const [error,warn]=useState("");
  function refresh(){
    void call<{rooms:Room[]}>("mission_rooms").then(r=>setRooms(r.rooms.filter(room=>room.members.length>=2)))
      .catch(()=>warn("Open the installed app to connect a room."));
  }
  useEffect(()=>{
    refresh();
    void call<boolean>("linear_tracking",{connect:false}).then(setConnected).catch(()=>{});
    const interval=window.setInterval(refresh,15000);
    return ()=>window.clearInterval(interval);
  },[]);
  async function signIn(){
    warn("");working(true);
    try {
      const granted=await call<boolean>("linear_tracking",{connect:true});
      setConnected(granted); clearIssueCache(); onConnected?.();
      if(!granted) warn("Your connection is read-only. Allow writes to track a room.");
    } catch { warn("Couldn’t enable tracking. Check the Linear sign-in and retry."); }
    finally {working(false);}
  }
  return <>
    <h3>Linear tracking</h3>
    <p className="linked-intro">Create one issue per pipeline task. Its description tracks the agents, stages and pull request. You control the assignee and workflow status. Private messages and files stay out of Linear.</p>
    <div className="pref-group" aria-label="Linear tracking">
      {!connected && <div className="pref-action">
        <span>Allow issue updates<small>Sign in once, then choose a project for each room.</small></span>
        <Button size="sm" variant="secondary" disabled={busy} onClick={signIn}>{busy?"Opening Linear…":"Connect Linear for tracking"}</Button>
      </div>}
      {connected && <p className="linked-intro">{rooms.length?
        "Enter any issue key from the project. The reference issue stays unchanged. Only selected rooms sync.":
        "Connect two chats in a room to choose a Linear project."}</p>}
      {error && <p role="alert">{error}</p>}
      {rooms.filter(r=>connected||r.tracking).map(room=>
        <RoomProject key={room.id} room={room} connected={connected} refresh={refresh}/>)}
    </div>
  </>;
}
