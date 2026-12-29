import { emitTo, listen } from "@tauri-apps/api/event";
import { relaunch } from "@tauri-apps/plugin-process";
import { check } from "@tauri-apps/plugin-updater";
import { useEffect, useState } from "react";
import { version } from "../package.json";
import { Button } from "./affect/button";
import { call, isLive, isMock } from "./api";
import { parse, preferences, readLocal, useLocal, writeLocal } from "./personal";
import { updateService, type Action, type Status } from "./updateService";

const EVERY = 6 * 60 * 60_000;
const STATUS = "agentCrew.update";
const READ = "agentCrew.releaseRead";
const COMMAND = "crew-update-request";
export const ACTIVITY_DRAFTS = "agentCrew.activityUnsent";
export const DRAFTS = "agentCrew.unsent";

export function startUpdates() {
  if (isMock || !isLive) return;
  const run = updateService({
    check: () => check({ timeout: 20_000 }),
    auto: () => preferences().autoUpdate,
    publish: status => writeLocal(STATUS, status),
    restart: relaunch,
    restartBlock: async () => {
      if (await call<number>("review_count")) return "Finish your pending reviews before restarting.";
      if (readLocal(DRAFTS) === "true" || readLocal(ACTIVITY_DRAFTS) === "true") return "Send or clear your side panel drafts before restarting.";
      return call<string | null>("mission_restart_block");
    },
  });
  void listen<Action>(COMMAND, e => void run(e.payload));
  void run("check");
  window.setInterval(() => void run("check"), EVERY);
}

export function useUpdateStatus(): Status {
  const status = parse(useLocal(STATUS));
  return status?.phase ? status : { phase: "idle" };
}

export function UpdateButton({ onOpen, compact = false }: { onOpen: () => void; compact?: boolean }) {
  const status = useUpdateStatus();
  const read = useLocal(READ);
  if (!status.version && (isMock || read === JSON.stringify(version))) return null;
  const label = status.phase === "installed" ? "Restart to update" : status.version ?
    (compact ? "Update available" : "Update to " + status.version) : "What’s new";
  return <button className="update-link" onClick={onOpen}>{label}</button>;
}

function message(s: Status) {
  switch (s.phase) {
    case "checking": return "Checking for updates…";
    case "current": return "You’re up to date.";
    case "available": return "Version " + s.version + " is available.";
    case "downloading": return s.percent == null ? "Downloading…" : "Downloading " + s.percent + "%";
    case "installing": return "Installing update…";
    case "installed": return "Version " + s.version + " is installed. Paired crews continue once their original chats reconnect. Private messages and unsent crew drafts won’t carry over.";
    default: return isMock ? "Open the Mac app to check for updates." : "";
  }
}

export function UpdateControls() {
  const status = useUpdateStatus();
  const [error, setError] = useState(false);
  const ready = status.phase === "installed";
  const busy = ["checking", "downloading", "installing"].includes(status.phase);
  const request = async (action: Action) => {
    setError(false);
    try { await emitTo("main", COMMAND, action); }
    catch { setError(true); }
  };
  return <div className="update-controls">
    <div>
      <strong>Agent Crew {version}</strong>
      <small role="status">{status.error ? (ready ? message(status) : null) : message(status)}</small>
      {status.checked && !busy && !ready && !status.error && <small>Checked {new Date(status.checked).toLocaleString()}</small>}
      {(error || status.error) && <small role="alert">{error ? "Couldn’t reach the updater. Please reopen Agent Crew." : status.error}</small>}
    </div>
    <div className="update-actions">
      {ready ? <Button size="sm" onClick={() => void request("restart")}>Restart now</Button> :
        <>
          {status.phase === "available" && <Button size="sm" onClick={() => void request("install")}>Install {status.version}</Button>}
          <Button size="sm" variant="secondary" disabled={busy || isMock} onClick={() => void request("check")}>Check for updates</Button>
        </>}
    </div>
  </div>;
}

export function WhatsNew({ onClose }: { onClose: () => void }) {
  const status = useUpdateStatus();
  useEffect(() => { writeLocal(READ, version); }, []);
  return <section className="personal" aria-label="What’s new">
    <header><h2>What’s new</h2><Button size="sm" variant="secondary" onClick={onClose}>Done</Button></header>
    <div className="pref-group release-top"><UpdateControls /></div>
    {status.version && status.notes && <>
      <h3>Version {status.version}</h3>
      <div className="pref-group release-text">{status.notes}</div>
    </>}
    <h3>Version {version}</h3>
    <div className="pref-group release-list">
      <article><strong>Keep your crews</strong><p>Saved crews stay on your Mac until you delete them. If a primary chat leaves a paired crew, sharing pauses and your crew stays saved.</p></article>
      <article><strong>Choose an existing chat</strong><p>Open Manage crew to pair a saved Codex or Claude Code chat.</p></article>
    </div>
    <h3>In 0.4.2</h3>
    <div className="pref-group release-list">
      <article><strong>One Home for all crews</strong><p>See which goals are moving, who’s working and what needs you. Choose a crew or sub-crew to open its tabs.</p></article>
      <article><strong>Keep your place</strong><p>Switch crews while reviewing missions or runs. Both sidebars follow your selection.</p></article>
    </div>
    <h3>Also in 0.4</h3>
    <div className="pref-group release-list">
      <article><strong>Separate pickup from work</strong><p>Open a linked task in Missions to see how long it took to start and how long the agent worked. Each correction has its own times.</p></article>
      <article><strong>Fewer Grok Bot retries</strong><p>Short multiline results arrive as one message. Automatic pickup keeps your existing approval settings.</p></article>
      <article><strong>Organize a crew</strong><p>Choose a manager, add named agents and assign work across crews and sub-crews.</p></article>
      <article><strong>See who owns each task</strong><p>Open Missions to see assignments, linked reviews, corrections and the evidence behind each decision.</p></article>
      <article><strong>Keep a mission beside your chat</strong><p>Follow Codex or Claude from the side panel, or pin a crew. You keep control of permissions.</p></article>
    </div>
    <h3>Also in 0.3</h3>
    <div className="pref-group release-list">
      <article><strong>Move the green tab</strong><p>Drag it up or down the right edge. Agent Crew remembers its position when you close the panel or restart the app. Click the tab to open the panel.</p></article>
      <article><strong>Choose what you share</strong><p>Anonymous usage sharing is off by default. Settings → Privacy lets you share app launches and view choices. Your messages, code and session names stay private.</p></article>
      <article><strong>Find the install guide</strong><p>Open agentcrew.space from Settings. The new disk image shows where to drag Agent Crew into Applications.</p></article>
    </div>
    <h3>Also in 0.2</h3>
    <div className="pref-group release-list">
      <article><strong>Work from the side panel</strong><p>Press ⌥⌘J to message a Claude Code or Codex session or review a command with optional hooks. Daily report shows today’s and yesterday’s activity.</p></article>
    </div>
  </section>;
}
