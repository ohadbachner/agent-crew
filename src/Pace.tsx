import { useEffect, useState } from "react";
import { parse, preferences, readLocal, useLocal, usePreferences, writeLocal } from "./personal";
import type { Agent } from "./types";

const MINUTE = 60_000;
const GAP = 15 * MINUTE;
export const BREAK_KEY = "agentCrew.break.v1";
export const QUICK_KEY = "agentCrew.quick.v1";

type Stretch = { start: number; last: number; until: number };
export function stretch(raw: string | null, now: number): Stretch {
  const v = parse(raw);
  const last = Number.isFinite(v.last) && v.last <= now ? v.last : 0;
  const start = Number.isFinite(v.start) && v.start > 0 && v.start <= last && now - last < GAP ? v.start : 0;
  return { start, last, until: Number.isFinite(v.until) ? v.until : 0 };
}

export function recordInput(at = Date.now()) {
  const now = Date.now();
  if (!preferences().breaks || !at || at > now || now - at > 2 * MINUTE) return;
  const previous = stretch(readLocal(BREAK_KEY), now);
  if (at <= previous.last) return;
  writeLocal(BREAK_KEY, { start: previous.start || at, last: at, until: previous.until });
}

export function usePromptActivity(agents?: Agent[]) {
  const at = (agents ?? []).reduce((max, a) =>
    a.kind === "session" ? Math.max(max, a.lastInputAt ?? 0) : max, 0);
  useEffect(() => { if (at) recordInput(at); }, [at]);
}

export function isDue(s: Stretch, minutes: number, now: number) {
  return minutes > 0 && !!s.start && now >= s.until && now - s.last < GAP && now - s.start >= minutes * MINUTE;
}

function useClock() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const timer = setInterval(tick, 10_000);
    window.addEventListener("focus", tick);
    return () => { clearInterval(timer); window.removeEventListener("focus", tick); };
  }, []);
  return now;
}

export function useBreak() {
  const { breaks } = usePreferences();
  const raw = useLocal(BREAK_KEY);
  const now = Math.max(useClock(), Date.now());
  const session = stretch(raw, now);
  return { due: isDue(session, breaks, now), minutes: Math.floor((now - session.start) / MINUTE) };
}

function postpone(today: boolean) {
  const now = Date.now();
  const until = today ? new Date(now).setHours(24, 0, 0, 0) : now + 10 * MINUTE;
  writeLocal(BREAK_KEY, { ...stretch(readLocal(BREAK_KEY), now), until });
}

export function BreakNotice() {
  const { due, minutes } = useBreak();
  if (!due) return null;
  return <div className="pace-note" role="status">
    <div><strong>Time for a breather?</strong><span>You’ve been checking in for {minutes} minutes. Take a few minutes away and come back fresh.</span></div>
    <div className="pace-buttons">
      <button onClick={() => postpone(false)}>Snooze 10 min</button>
      <button onClick={() => postpone(true)}>Quiet today</button>
    </div>
  </div>;
}

export function quickTimes(raw: string | null, now: number): number[] {
  const list = parse(raw);
  return Array.isArray(list) ? list.filter(at => Number.isFinite(at) && at <= now && now - at < MINUTE).slice(-3) : [];
}

// Only an acknowledged decision counts. No commands, text or IDs are stored.
export function recordDecision(allow: boolean, elapsed: number, now = Date.now()) {
  recordInput(now);
  if (!preferences().quick) return;
  const times = allow && elapsed >= 0 && elapsed < 3000
    ? [...quickTimes(readLocal(QUICK_KEY), now), now].slice(-3) : [];
  writeLocal(QUICK_KEY, times);
}

export function ApprovalNotice() {
  const { quick } = usePreferences();
  const raw = useLocal(QUICK_KEY);
  useClock();
  if (!quick || quickTimes(raw, Date.now()).length < 3) return null;
  return <div className="pace-note pace-review" role="status">
    <div><strong>Take a moment before the next approval</strong>
      <span>You approved three commands in under three seconds each. Check the folder and read the full command before approving.</span></div>
    <button onClick={() => writeLocal(QUICK_KEY, null)}>Dismiss</button>
  </div>;
}
