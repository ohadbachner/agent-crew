import { useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { homepage } from "../package.json";
import { usage } from "./usage";
import { Button } from "./affect/button";
import { IconButton } from "./affect/icon-button";
import { aliasKey, changePreferences, displayName, intervals, preferences, saveName, usePreferences, writeLocal, type Preferences } from "./personal";
import { BREAK_KEY, QUICK_KEY } from "./Pace";
import { ReviewSetup } from "./Reviews";
import { UpdateControls } from "./Updater";

export type Page = "rooms" | "settings" | "report" | "updates" | null;

export function PageButtons({ page, onPage }: { page: Page; onPage: (page: Page) => void }) {
  return <div className="page-buttons">
    <button className="report-link" aria-pressed={page === "rooms"} onClick={() => onPage(page === "rooms" ? null : "rooms")}>
      <svg width="16" height="16" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.8" fill="none" aria-hidden="true">
        <path d="m9 15 6-6M11 6l2.5-2.5a5 5 0 0 1 7 7L18 13M13 18l-2.5 2.5a5 5 0 0 1-7-7L6 11" />
      </svg>Rooms
    </button>
    <button className="report-link" aria-pressed={page === "report"} onClick={() => onPage(page === "report" ? null : "report")}>
      <svg viewBox="0 0 20 20" width="16" height="16" stroke="currentColor" strokeWidth="1.55" fill="none" aria-hidden="true">
        <rect x="2.5" y="4" width="15" height="13.5" rx="3"/><path d="M6 2v4m8-4v4M3 8h14M6 11h5m-5 3h8"/>
      </svg>Daily report
    </button>
    <IconButton size="sm" label="Settings" pressed={page === "settings"}
      onClick={() => onPage(page === "settings" ? null : "settings")}
      icon={<svg viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" strokeWidth="1.7" fill="none" strokeLinecap="round" aria-hidden="true">
        <path d="M3 6h4m4 0h10M3 12h10m4 0h4M3 18h5m4 0h9"/>
        <circle cx="9" cy="6" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="10" cy="18" r="2"/>
      </svg>} />
  </div>;
}

export function Rename({ agent }: { agent: Parameters<typeof displayName>[0] }) {
  const key = aliasKey(agent);
  const prefs = usePreferences();
  const saved = prefs.aliases[key];
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState(false);
  function save(value: string) {
    if (!saveName(key, value)) { setError(true); return; }
    setError(false);
    setDraft(null);
  }
  return draft === null ? <button className="personal-link" onClick={() => setDraft(saved || displayName(agent, { ...prefs, names: "task" }))}>Rename</button> :
    <form className="rename" onSubmit={e => { e.preventDefault(); save(draft); }}>
      <input aria-label="Session name" value={draft} autoFocus onFocus={e => e.target.select()} maxLength={80}
        onChange={e => setDraft(e.target.value)} placeholder="Name on this Mac" />
      <div><button disabled={!draft.trim()}>Save</button>
        <button type="button" onClick={() => { setDraft(null); setError(false); }}>Cancel</button>
        {saved && <button type="button" onClick={() => save("")}>Use automatic name</button>}</div>
      {error && <small role="alert">Couldn’t save. Use a short name without credentials.</small>}
    </form>;
}

export function Settings({ onClose, onUpdates }: { onClose: () => void; onUpdates: () => void }) {
  const p = usePreferences();
  const [setup, setSetup] = useState(false);
  const [error, setError] = useState(false);
  const update = (patch: Partial<Preferences>) => {
    if (!changePreferences(patch)) {setError(true);return;}
    if (patch.breaks === 0) writeLocal(BREAK_KEY, null);
    if (patch.quick === false) writeLocal(QUICK_KEY, null);
    setError(false);
  };
  return <section className="personal settings" aria-label="Personal settings">
    <header><h2>Settings</h2><Button size="sm" variant="secondary" onClick={onClose}>Done</Button></header>
    <p className="personal-intro">Saved on this Mac for the dashboard and side panel.</p>
    {error && <p role="alert">Couldn’t save preferences on this Mac.</p>}
    <h3>Display</h3>
    <div className="pref-group">
      <label><span>Appearance</span>
        <select value={p.theme} onChange={e => update({ theme: e.target.value as Preferences["theme"] })}>
          <option value="system">Match Mac</option><option value="light">Light</option><option value="dark">Dark</option>
        </select>
      </label>
      <label><span>Session names<small>Use Rename in a session to give it your own title.</small></span>
        <select value={p.names} onChange={e => update({ names: e.target.value as Preferences["names"] })}>
          <option value="task">Task first</option><option value="project">Project first</option><option value="original">Original</option>
        </select>
      </label>
      <label><span>Git branches in the side panel</span><input type="checkbox" role="switch" checked={p.branches} onChange={e => update({ branches: e.target.checked })}/></label>
    </div>
    <h3>Breaks and approvals</h3>
    <div className="pref-group">
      <label><span>Remind me to rest<small>Based on prompts and Agent Crew decisions. A 15-minute gap starts a new stretch.</small></span>
        <select value={p.breaks} onChange={e => update({ breaks: Number(e.target.value) })}>
          {intervals.map(n => <option key={n} value={n}>{n === 0 ? "Off" : n + " minutes"}</option>)}
        </select>
      </label>
      <label><span>Flag quick approvals<small>Remind me after three approvals in a minute if each took under three seconds.</small></span>
        <input type="checkbox" role="switch" checked={p.quick} onChange={e => update({ quick: e.target.checked })}/></label>
      <div className="pref-action"><span>Claude Code and Codex</span><button className="personal-link" aria-expanded={setup} onClick={() => setSetup(!setup)}>Set up approvals</button></div>
      {setup && <ReviewSetup onClose={() => setSetup(false)} />}
    </div>
    {(usage || p.usageId) && <>
      <h3>Privacy</h3>
      <div className="pref-group">
        <label><span>Share anonymous usage
          <small>Send launches, selected views, app version and a random ID to PostHog. Session content stays private. Turning this off forgets the ID.</small>
        </span>
          <input type="checkbox" role="switch" checked={!!p.usageId} onChange={e => {
            const enabled = e.target.checked;
            try {
              if (!changePreferences({ usageId: enabled ? crypto.randomUUID() : null })) { setError(true); return; }
              setError(false);
            } catch { setError(true); return; }
            if (enabled) void usage?.({ event: "mac_usage_enabled" });
          }} />
        </label>
      </div>
    </>}
    <h3>Updates</h3>
    <div className="pref-group">
      <UpdateControls />
      <label><span>Install updates automatically<small>Check at launch and every six hours. Signed updates take effect when you restart.</small></span>
        <input type="checkbox" role="switch" checked={p.autoUpdate} onChange={e => update({ autoUpdate: e.target.checked })} /></label>
      <div className="pref-action">
        <button className="personal-link" onClick={onUpdates}>What’s new</button>
        <button className="personal-link" onClick={() => void openUrl(homepage).catch(() => window.open(homepage, "_blank", "noopener,noreferrer"))}>agentcrew.space ↗</button>
      </div>
    </div>
    <div className="pref-foot">
      <button className="personal-link" onClick={() => update({ ...preferences(null), aliases: p.aliases })}>Restore defaults</button>
      <small>Your custom session names stay saved.</small>
    </div>
  </section>;
}
