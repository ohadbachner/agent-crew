import { useMemo, useSyncExternalStore } from "react";
import { redact } from "./privacy";
import type { Agent } from "./types";

export const PREFS = "agentCrew.preferences.v1";
const LOCAL_CHANGE = "crew-local-change";

export function readLocal(key: string) {
  try { return localStorage.getItem(key); } catch { return null; }
}

export function writeLocal(key: string, value: unknown) {
  try {
    if (value == null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
    window.dispatchEvent(new Event(LOCAL_CHANGE));
    return true;
  } catch {
    return false;
  }
}

function subscribe(refresh: () => void) {
  window.addEventListener("storage", refresh);
  window.addEventListener(LOCAL_CHANGE, refresh);
  return () => {
    window.removeEventListener("storage", refresh);
    window.removeEventListener(LOCAL_CHANGE, refresh);
  };
}

export function useLocal(key: string) {
  return useSyncExternalStore(subscribe, () => readLocal(key), () => null);
}

export function parse(raw: string | null) {
  try { return JSON.parse(raw || "{}") ?? {}; } catch { return {}; }
}

export type Preferences = {
  theme: "system" | "light" | "dark";
  names: "task" | "project" | "original";
  branches: boolean;
  breaks: number;
  quick: boolean;
  autoUpdate: boolean;
  usageId: string | null;
  aliases: Record<string, string>;
};

export const intervals = [0, 30, 45, 60, 90, 120];
export function preferences(raw = readLocal(PREFS)): Preferences {
  const p = parse(raw);
  const aliases: Record<string, string> = {};
  for (const [key, value] of Object.entries(p.aliases ?? {})) {
    if (typeof value === "string" && /^(claude|codex|cursor|ollama|lmstudio):/.test(key)) {
      aliases[key] = redact(value).trim().slice(0, 80);
    }
  }
  return {
    theme: p.theme === "dark" || p.theme === "light" ? p.theme : "system",
    names: p.names === "project" || p.names === "original" ? p.names : "task",
    branches: p.branches === true,
    breaks: intervals.includes(p.breaks) ? p.breaks : 60,
    quick: p.quick !== false,
    autoUpdate: p.autoUpdate === true,
    usageId: typeof p.usageId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(p.usageId)
      ? p.usageId : null,
    aliases,
  };
}

export function usePreferences() {
  const raw = useLocal(PREFS);
  return useMemo(() => preferences(raw), [raw]);
}

export function changePreferences(patch: Partial<Preferences>) {
  return writeLocal(PREFS, { ...preferences(), ...patch });
}

export function aliasKey(a: { source: string; id: string }) {
  return a.source + ":" + a.id;
}

export function saveName(key: string, name: string) {
  const aliases = preferences().aliases;
  const value = name.trim();
  if (value.length > 80 || redact(value) !== value || /[\x00-\x1f\u202a-\u202e]/.test(value)) return false;
  if (value) aliases[key] = value;
  else delete aliases[key];
  return changePreferences({ aliases });
}

type NameSource = Pick<Agent, "id" | "source" | "title"> &
  Partial<Pick<Agent, "cwd" | "branch" | "project" | "repoName" | "lastPrompt" | "originalTitle" | "startedAt">>;

export function projectName(a: NameSource) {
  let folder = a.cwd?.split(/\/\.(?:claude|orca)\/worktrees\//)[0]?.replace(/\/+$/, "").split("/").pop();
  return redact(a.repoName || a.project || folder || "").replace(/[-_]+/g, " ").trim();
}

export function readable(text?: string | null) {
  if (!text) return "";
  const value = redact(text)
    .replace(/^[\s#>*-]+/, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*\x60]+/g, "").replace(/\s+/g, " ").trim();
  if (/^(?:[a-f0-9-]{8,}|(?:new|untitled)(?: chat| session| thread)?|claude(?: code)?|codex(?: session)?|yes|ok(?:ay)?|continue|go ahead|approved)[.!]?$/i.test(value)
    || /^(?:<|[\[{]|\/|agent[-_][a-f0-9]{6}|(?:agents\.md|system|developer) instructions|this session is being continued)/i.test(value)) return "";
  const repo = value.match(/^https:\/\/github\.com\/[^/]+\/([^/?#\s]+)(?:\/(pull|issues)\/(\d+))?\/?$/i);
  if (repo) return repo[1] + (repo[3] ? (repo[2] === "pull" ? " PR #" : " issue #") + repo[3] : "");
  const task = value.replace(/^https?:\/\/\S+\s*/i, "")
    .replace(/^(?:(?:hey|hi|okay|ok)[,!.]?\s+)?(?:(?:could|can|would) (?:you|we) |i (?:want|need)(?: you)? to |let['’]?s )?(?:please )?/i, "")
    .replace(/[.?!]+$/, "").trim();
  if (!task || /^(yes|ok|okay|continue|go ahead|approved)$/i.test(task)) return "";
  const title = task.charAt(0).toUpperCase() + task.slice(1);
  return title.length > 74 ? title.slice(0, 73).replace(/\s+\S*$/, "") + "…" : title;
}

export function displayName(a: NameSource, p: Preferences) {
  const original = a.originalTitle ?? a.title;
  const alias = p.aliases[aliasKey(a)];
  const project = projectName(a);
  if (p.names === "original" && !alias && original) return redact(original);
  const branch = a.branch && !/^(main|master|develop)$/.test(a.branch)
    ? a.branch.split("/").pop()?.replace(/[-_]+/g, " ") : "";
  const task = alias || readable(original) || readable(a.lastPrompt) || readable(branch);
  if (!task) {
    const time = a.startedAt ? new Date(a.startedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "";
    return [project || "Conversation", time].filter(Boolean).join(" · ");
  }
  return p.names === "project" && project && !task.toLowerCase().startsWith(project.toLowerCase())
    ? project + " · " + task : task;
}

// Keep original identifiers, working folders and Linear lookup inputs intact.
export function withNames(agents: Agent[], p: Preferences): Agent[] {
  return agents.map(a => ({
    ...a, originalTitle: a.originalTitle ?? a.title, title: displayName(a, p), children: withNames(a.children, p),
  }));
}
