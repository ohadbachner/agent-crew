import { useEffect, useRef, useState, useSyncExternalStore, type ClipboardEvent, type DragEvent } from "react";
import { call } from "./api";
import { Button } from "./affect/button";
import "./room-images.css";

import { names, type Seat } from "./roomTeam";
export type RoomImage = { kind: string; opened_by: Seat[] };
type Attachment = { url: string; data: string };

const MAX_BYTES = 1_500_000;
const MAX_SIDE = 2000;

export function fit(width: number, height: number, max = MAX_SIDE) {
  const scale = Math.min(1, max / Math.max(width, height));
  return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))] as const;
}

// Draw the picture again rather than sending the file. That drops the file
// name, location and other metadata, and keeps it within the room's limit.
async function prepare(file: File): Promise<Attachment> {
  let bitmap: ImageBitmap;
  try {
    if (file.size > 40_000_000) throw 0;
    bitmap = await createImageBitmap(file);
  } catch { throw "Agent Crew can’t open that image. Try a PNG or JPEG under 40 MB."; }
  try {
    const canvas = document.createElement("canvas");
    for (const max of [MAX_SIDE, 1400, 1000]) {
      [canvas.width, canvas.height] = fit(bitmap.width, bitmap.height, max);
      for (const [type, quality] of [["image/png"], ["image/jpeg", 0.9], ["image/jpeg", 0.75]] as const) {
        const context = canvas.getContext("2d")!;
        context.fillStyle = "#fff";
        if (type === "image/jpeg") context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        const blob = await new Promise<Blob | null>(done => canvas.toBlob(done, type, quality));
        if (!blob || blob.size > MAX_BYTES) continue;
        const url = await new Promise<string>((done, fail) => {
          const reader = new FileReader();
          reader.onload = () => done(reader.result as string);
          reader.onerror = () => fail("Agent Crew can’t read that image.");
          reader.readAsDataURL(blob);
        });
        return { url, data: url.slice(url.indexOf(",") + 1) };
      }
    }
  } finally { bitmap.close(); }
  throw "That image is too large. Crop it and try again.";
}

// Like a text draft, an unsent image belongs to one room and recipient.
// Choosing another recipient never sends it to them.
export function createAttachments() {
  let items = new Map<string, Attachment>();
  const listeners = new Set<() => void>();
  const key = (room: string, target: string) => room + ":" + target;
  function set(id: string, value?: Attachment) {
    items = new Map(items);
    if (value) items.set(id, value);
    else items.delete(id);
    listeners.forEach(f => f());
  }
  return {
    get: (room: string, target: string) => items.get(key(room, target)),
    set: (room: string, target: string, value?: Attachment) => set(key(room, target), value),
    // A late confirmation clears only the image that was sent.
    sent(room: string, target: string, value: Attachment) {
      if (items.get(key(room, target)) === value) set(key(room, target));
    },
    retain(active: Set<string>, recipients?: Map<string, Set<string>>) {
      for (const id of items.keys()) {
        const [room, target] = id.split(":");
        if (!active.has(room) || (recipients && !recipients.get(room)?.has(target))) set(id);
      }
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
export const attachments = createAttachments();

export function useAttachment(room: string, target: string) {
  const image = useSyncExternalStore(attachments.subscribe, () => attachments.get(room, target), () => undefined);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  async function attach(file?: File | null) {
    if (!file) return;
    setError(""); setLoading(true);
    try { attachments.set(room, target, await prepare(file)); }
    catch (e) { setError(typeof e === "string" ? e : "Agent Crew can’t open that image."); }
    finally { setLoading(false); }
  }
  const pick = (files: FileList) => [...files].find(f => f.type.startsWith("image/"));
  return {
    image, error, loading, attach,
    has: (other: string) => !!attachments.get(room, other),
    remove: () => { setError(""); attachments.set(room, target); },
    clear: () => { if (image) attachments.sent(room, target, image); },
    paste: (e: ClipboardEvent) => {
      const file = pick(e.clipboardData.files);
      if (file) { e.preventDefault(); void attach(file); }
    },
    drop: (e: DragEvent) => {
      if (!e.dataTransfer.types.includes("Files")) return;
      e.preventDefault();
      const file = pick(e.dataTransfer.files);
      if (file) void attach(file);
      else setError("Drop a PNG or JPEG image.");
    },
  };
}
type Draft = ReturnType<typeof useAttachment>;

export function AttachButton({ draft, disabled }: { draft: Draft; disabled: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  return <>
    <button type="button" className="rm-attach" aria-label="Attach a screenshot" title="Attach a screenshot. You can also paste or drop one."
      disabled={disabled || draft.loading} onClick={() => input.current?.click()}>
      <svg width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true">
        <rect x="2.5" y="3.5" width="15" height="13" rx="2.5"/><circle cx="7" cy="8" r="1.4"/><path d="m3 14.5 4.5-4 3 2.5 3-3.5 4 4"/>
      </svg>
    </button>
    <input ref={input} type="file" accept="image/*" hidden tabIndex={-1} aria-hidden="true"
      onChange={e => { void draft.attach(e.target.files?.[0]); e.target.value = ""; }}/>
  </>;
}

export function AttachmentPreview({ draft, to, disabled }: { draft: Draft; to: string; disabled: boolean }) {
  return <>
    {draft.error && <p role="alert" className="rm-shot-error">{draft.error}</p>}
    {draft.loading && <small role="status">Preparing image…</small>}
    {draft.image && <div className="rm-attached">
      <img src={draft.image.url} alt="Screenshot to send"/>
      <div><strong>Ready to send to {to}</strong>
        <small>Check it for private details. Anyone who opens it may keep a copy.</small></div>
      <Button size="sm" variant="ghost" disabled={disabled} onClick={draft.remove}>Remove</Button>
    </div>}
  </>;
}

export function Screenshot({ room, entry, image, remove, disabled, agent = false }: {
  room: string; entry: number; image: RoomImage; agent?: boolean; remove: () => void; disabled: boolean;
}) {
  const [url, setUrl] = useState<string | null>();
  const viewer = useRef<HTMLDialogElement>(null);
  const removed = image.kind === "removed";
  useEffect(() => {
    if (removed) { setUrl(undefined); return; }
    let current = true;
    call<string | null>("mission_image", { id: room, entry })
      .then(value => { if (current) setUrl(value ?? null); })
      .catch(() => { if (current) setUrl(null); });
    return () => { current = false; };
  }, [room, entry, removed]);
  const readers = image.opened_by.map(p => names[p]).join(" and ");
  if (removed) return <small className="rm-shot-note">Screenshot removed.{readers && " " + readers + " opened it and may keep a copy."}</small>;
  return <div className="rm-shot">
    {url ? <button type="button" className="rm-shot-open" aria-label="Enlarge screenshot" onClick={() => viewer.current?.showModal()}>
      <img src={url} alt={"Screenshot in message " + entry}/>
    </button> : <small>{url === null ? "Screenshot unavailable" : "Loading screenshot…"}</small>}
    <div className="rm-actions">
      <small>{agent ? "Picture for you · Only visible on this Mac" : readers ? "Opened by " + readers : "Not opened yet"}</small>
      <Button size="sm" variant="ghost" disabled={disabled} onClick={remove}>Remove screenshot</Button>
    </div>
    {url && <dialog ref={viewer} className="rm-viewer" aria-label="Screenshot" onClick={() => viewer.current?.close()}>
      <img src={url} alt={"Screenshot in message " + entry}/>
      <button type="button" autoFocus>Close</button>
    </dialog>}
  </div>;
}
