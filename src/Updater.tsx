import { emitTo, listen } from "@tauri-apps/api/event";
import { relaunch } from "@tauri-apps/plugin-process";
import { check } from "@tauri-apps/plugin-updater";
import { useEffect, useState } from "react";
import { version } from "../package.json";
import { Button } from "./affect/button";
import { call, isLive, isMock } from "./api";
import { parse, preferences, readLocal, useLocal, writeLocal } from "./personal";
import { pendingVersion, updateService, type Action, type Status } from "./updateService";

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
  }, pendingVersion(parse(readLocal(STATUS)).version, version));
  void listen<Action>(COMMAND, e => void run(e.payload));
  void run("check");
  window.setInterval(() => void run("check"), EVERY);
}

export function useUpdateStatus(): Status {
  const status = parse(useLocal(STATUS));
  if (!status?.phase || (status.version && !pendingVersion(status.version, version))) return { phase: "idle" };
  return status;
}

export function UpdateButton({ onOpen }: { onOpen: () => void }) {
  const status = useUpdateStatus();
  const read = useLocal(READ);
  if (status.version || isMock || read === JSON.stringify(version)) return null;
  return <button className="update-link" onClick={onOpen}>What’s new</button>;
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

function useUpdateRequest() {
  const [error, setError] = useState(false);
  const request = async (action: Action) => {
    setError(false);
    try { await emitTo("main", COMMAND, action); }
    catch { setError(true); }
  };
  return { request, error };
}

export function UpdateBanner({ expand }: { expand?: () => void }) {
  const status = useUpdateStatus();
  const { request, error } = useUpdateRequest();
  if (!status.version) return null;
  if (expand) return <button className="update-dot" title="Expand for update" aria-label="Expand for update" onClick={expand}>↑</button>;
  return <UpdateNotice status={status} request={request} failed={error} />;
}

export function UpdateNotice({ status, request, failed }: {
  status: Status; request: (action: Action) => void; failed?: boolean;
}) {
  const { phase, version: next } = status;
  if (!next || phase === "current") return null;
  const action = phase === "installed" ? "restart" : phase === "available" ? "install" : phase === "idle" ? "check" : null;
  const label = action === "restart" ? "Restart" : action === "check" || status.error || failed ? "Retry" : "Install";
  const title = action === "restart" ? "Restart to finish" : action ? "Update available" : message(status);
  const warning = failed ? "Couldn’t reach the updater. Reopen Agent Crew." : status.error;
  return <div className="update-banner" role="region" aria-label="Agent Crew update" data-tauri-drag-region>
    <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M10 3v10M6 9l4 4 4-4M3 13v2a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-2"/>
    </svg>
    <div className="update-copy">
      <div role="status"><strong>{title}</strong> <span>v{next}</span></div>
      {warning ? <small role="alert">{warning}</small> :
        action === "restart" && <small>Save private messages and drafts before restarting.</small>}
    </div>
    {action && <button type="button" onClick={() => request(action)}>{label}</button>}
  </div>;
}

export function UpdateControls() {
  const status = useUpdateStatus();
  const { request, error } = useUpdateRequest();
  const ready = status.phase === "installed";
  const busy = ["checking", "downloading", "installing"].includes(status.phase);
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
      <article><strong>Follow a Codex chat</strong><p>Turn on Follow active chat and keep the Codex sidebar open. If prompted, choose the crew for that chat. Choose again after restarting Agent Crew or if Codex replaces the sidebar row.</p></article>
      <article><strong>Ask for a review</strong><p>Agents can name a reviewer in a progress update. See when the request is queued, picked up and answered. Only the reviewer gets a prompt.</p></article>
    </div>
    <h3>In 0.4.5</h3>
    <div className="pref-group release-list">
      <article><strong>Optional session replay</strong><p>Share masked interactions in Settings → Privacy. Replay is off by default and separate from usage sharing.</p></article>
      <article><strong>Ask one agent</strong><p>Type @ and a name to ask one agent to reply. Check the audience before sending.</p></article>
      <article><strong>Reconnect original chats</strong><p>If a chat is missing, open it and choose Reconnect agents. A verified Codex chat can receive notifications after moving into the crew’s project folder.</p></article>
      <article><strong>Resume sharing</strong><p>If you paused the crew, choose Resume crew from chat once everyone is back. Your saved history and approval settings stay in place.</p></article>
    </div>
    <h3>In 0.4.4</h3>
    <div className="pref-group release-list">
      <article><strong>Update when you’re ready</strong><p>When a new version is available, the dashboard and panel show a reminder until you restart on the new version.</p></article>
      <article><strong>Keep working</strong><p>Follow the download from either window. Finish pending reviews and save drafts before restarting.</p></article>
    </div>
    <h3>In 0.4.3</h3>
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
