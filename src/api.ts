import { invoke, isTauri } from "@tauri-apps/api/core";

/**
 * In the Tauri app this calls Rust. In a plain browser with `?mock` in the URL,
 * the dev server serves a masked dev/mock-crew.json snapshot so the UI can be checked
 * without the app.
 */
export const isMock = import.meta.env.DEV && !isTauri() && new URLSearchParams(location.search).has("mock");
export const isLive = isTauri() || isMock;

export async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!isMock) return invoke<T>(cmd, args);
  switch (cmd) {
    case "get_crew": {
      const response = await fetch("/mock-crew.json");
      if (!response.ok) throw new Error("Missing or invalid dev/mock-crew.json");
      const data = await response.json();
      // Shift timestamps so "x ago" labels look current.
      const newest = Math.max(...data.flatMap((p: any) => p.agents.map((a: any) => a.updatedAt)));
      const shift = Date.now() - newest;
      const fix = (a: any) => {
        a.updatedAt += shift;
        a.startedAt += shift;
        a.events.forEach((e: any) => (e.ts += shift));
        a.children.forEach(fix);
      };
      data.forEach((p: any) => p.agents.forEach(fix));
      return data as T;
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
