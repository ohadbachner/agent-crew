import type { Update } from "@tauri-apps/plugin-updater";
import { redact } from "./privacy";

export type Action = "check" | "install" | "restart";
export type Status = {
  phase: "idle" | "checking" | "current" | "available" | "downloading" | "installing" | "installed";
  version?: string;
  notes?: string;
  error?: string;
  percent?: number;
  checked?: number;
};
type Release = Pick<Update, "version" | "body" | "download" | "install" | "close">;

type Dependencies = {
  check: () => Promise<Release | null>;
  auto: () => boolean;
  restartBlock: () => Promise<string | null>;
  restart: () => Promise<void>;
  publish: (status: Status) => void;
};

export function pendingVersion(saved: unknown, running: string): string | undefined {
  // Only restore a label. The native updater must reacquire the release before installation.
  if (typeof saved !== "string" || !/^\d+\.\d+\.\d+$/.test(saved)) return;
  const current = running.split(".").map(Number);
  const parts = saved.split(".").map(Number);
  if (!parts.every(Number.isSafeInteger)) return;
  for (const [i, part] of parts.entries()) {
    if (part !== current[i]) return part > current[i] ? saved : undefined;
  }
}

// The dashboard owns the native handle. The other windows can request an action,
// but cannot supply a download URL or turn a saved status into an install.
export function updateService(deps: Dependencies, lastVersion?: string) {
  let release: Release | null = null;
  let status: Status = { phase: "idle", version: lastVersion };
  let busy = false;
  function send(next: Status) {
    status = next;
    deps.publish(next);
  }
  async function discard() {
    const old = release;
    release = null;
    await old?.close().catch(() => {});
  }
  async function run(action: Action) {
    if (busy) return;
    busy = true;
    try {
      if (status.phase === "installed") {
        if (action !== "restart") return;
        try {
          const error = await deps.restartBlock();
          if (error) send({ ...status, error });
          else await deps.restart();
        } catch {
          send({ ...status, error: "Quit and reopen Agent Crew to finish updating." });
        }
        return;
      }
      if (action !== "check" && action !== "install") return;
      if (action === "check") {
        const previous = status;
        send({ ...status, error: undefined, phase: "checking" });
        let next;
        try {
          next = await deps.check();
        } catch {
          send({ ...previous, error: "Couldn’t check for updates. Check your connection and try again." });
          return;
        }
        await discard();
        release = next;
        const checked = Date.now();
        if (!release) {
          send({ phase: "current", checked });
          return;
        }
        send({ phase: "available", checked, version: release.version, notes: redact(release.body || "").slice(0, 2400) });
        if (!deps.auto()) return;
      }
      if (!release) return;
      const available: Status = { ...status, phase: "available", error: undefined };
      try {
        send({ ...available, phase: "downloading" });
        let total = 0;
        let bytes = 0;
        await release.download(event => {
          if (status.phase !== "downloading") return;
          if (event.event === "Started") total = event.data.contentLength ?? 0;
          if (event.event === "Progress" && total) {
            bytes += event.data.chunkLength;
            const percent = Math.min(100, Math.round(100 * bytes / total));
            if (percent !== status.percent) send({ ...status, percent });
          }
        }, { timeout: 120_000 });
        if (action === "check" && !deps.auto()) {
          send(available);
          return;
        }
        send({ ...available, phase: "installing" });
        await release.install();
        send({ ...available, phase: "installed" });
        await discard();
      } catch {
        send({ ...available, error: "Update couldn’t be installed. Check that Agent Crew is in Applications and try again." });
      }
    } finally {
      busy = false;
    }
  }
  return run;
}
