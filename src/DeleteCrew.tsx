import { useEffect, useRef, useState } from "react";
import { Button } from "./affect/button";
import { agentName } from "./roomTeam";
import type { Room } from "./Rooms";
import "./room-start.css";

export const isMerging = (room: Room) => !!room.mergeRequests?.some(r => r.status === "merging");
export const mergeWait = "Wait for the merge result before deleting this crew or removing a chat.";

export function TrashIcon() {
  return <svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3 5h14M8 5V3h4v2M5 5l1 12h8l1-12M8.5 8.5v5M11.5 8.5v5"/>
  </svg>;
}

// Two crews can share a goal. Always show the folder and short ID as well.
export function DeleteCrew({ room, close, remove }: { room: Room; close: () => void; remove: () => Promise<void> }) {
  const modal = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const merging = isMerging(room);
  const running = room.links?.filter(l => l.automatic && l.work?.current?.picked).map(l => agentName(room, l.app)) ?? [];
  useEffect(() => {
    const dialog = modal.current!;
    const before = document.activeElement as HTMLElement | null;
    dialog.showModal();
    dialog.querySelector("button")?.focus();
    return () => { dialog.close(); before?.focus?.(); };
  }, []);
  return <dialog ref={modal} className="rm-start-work" aria-labelledby="rm-delete-title" onCancel={e => { e.preventDefault(); if (!busy) close(); }}>
    <h2 id="rm-delete-title">Delete “{room.goal}”?</h2>
    <small>{room.members[0]?.cwd && room.members[0].cwd + " · "}#{room.id.slice(-6)}</small>
    <p>This removes its chat history, plans, screenshots and generated MISSION.md from this Mac and disconnects its agents. You can’t undo this.</p>
    {!!running.length && <p>{running.join(" and ")} will stop the current task.</p>}
    <small>Your code and GitHub stay as they are.</small>
    {merging ? <p role="alert">{mergeWait}</p> : error && <p role="alert">{error}</p>}
    <div className="rm-actions">
      <Button variant="ghost" disabled={busy} onClick={close}>Cancel</Button>
      <Button variant="destructive" disabled={busy || merging} onClick={async () => {
        setBusy(true); setError("");
        try { await remove(); }
        catch (e) { setError(typeof e === "string" ? e : "Couldn’t delete this crew. Try again."); setBusy(false); }
      }}>Delete crew</Button>
    </div>
  </dialog>;
}
