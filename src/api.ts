import { invoke, isTauri } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import type { Project } from "./types";

/**
 * In the Tauri app this calls Rust. In a plain browser with `?mock` in the URL,
 * the dev server serves a masked dev/mock-crew.json snapshot so the UI can be checked
 * without the app.
 */
export const isMock = import.meta.env.DEV && !isTauri() && new URLSearchParams(location.search).has("mock");
export const isLive = isTauri() || isMock;

// Only the room ID crosses windows. A null ID opens the new-room form.
const SHOW_ROOM = "show-room";
export type RoomRequest = { id: string | null };

export async function openRoomInDashboard(id: string | null) {
  if (!isMock) await emitTo("main", SHOW_ROOM, id);
  await call("open_main", { agent: null });
}

export function listenForRoomRequests(show: (request: RoomRequest) => void) {
  return listen<unknown>(SHOW_ROOM, ({ payload }) => {
    // Create a fresh request even if the panel reopens the same room.
    if (payload === null || (typeof payload === "string" && payload.trim())) show({ id: payload });
  }, { target: "main" });
}

export async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!isMock) return invoke<T>(cmd, args);
  switch (cmd) {
    case "get_crew": {
      const response = await fetch("/mock-crew.json");
      if (!response.ok) throw new Error("Missing or invalid dev/mock-crew.json");
      const data = await response.json();
      // Shift timestamps so "x ago" labels look current.
      const newest = Math.max(...data.flatMap((p: any) => p.agents.map((a: any) => a.updatedAt)));
      const now = Date.now();
      const shift = now - newest;
      const since = now - Number(args?.hours ?? 24) * 3_600_000;
      const fix = (a: any) => {
        a.updatedAt += shift;
        a.startedAt += shift;
        a.events.forEach((e: any) => (e.ts += shift));
        a.children = a.children.filter(fix);
        return a.updatedAt >= since || a.children.length > 0;
      };
      for (const project of data) project.agents = project.agents.filter(fix);
      return data.filter((p: Project) => p.agents.length > 0) as T;
    }
    case "get_sources":
      return [{ id: "claude", name: "Claude Code", found: true, running: true }, { id: "codex", name: "Codex · ChatGPT", found: true, running: true }, { id: "cursor", name: "Cursor", found: true, running: false }] as T;
    case "toggle_mini":
    case "open_main":
    case "set_tray_status":
      return undefined as T;
    case "linear_connected":
      return false as T;
    case "linear_issue":
      return null as T;
    default:
      return undefined as T;
  }
}

// Wait for each scan before scheduling the next. A time-window change invalidates
// both successful and failed responses from the previous poll.
export function pollCrew(refresh: (current: () => boolean) => Promise<void>) {
  let current = true;
  let timer: number;
  const poll = async () => {
    await refresh(() => current);
    if (current) timer = window.setTimeout(poll, 2000);
  };
  void poll();
  return () => {
    current = false;
    clearTimeout(timer);
  };
}

export async function readCrew(hours: string, current: () => boolean) {
  try {
    const projects = await call<Project[]>("get_crew", { hours: Number(hours) });
    return current() ? projects : null;
  } catch (error) {
    if (current()) throw error;
    return null;
  }
}
