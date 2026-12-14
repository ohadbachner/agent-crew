export type Status = "active" | "waiting" | "idle" | "done" | "failed";

export interface ToolEvent {
  name: string;
  summary: string;
  ts: number;
}

export interface Agent {
  id: string;
  source: "claude" | "codex" | "cursor" | "ollama" | "lmstudio";
  kind: string;
  title: string;
  status: Status;
  statusReason?: string;
  model?: string | null;
  cwd?: string | null;
  project: string;
  branch?: string | null;
  prUrl?: string | null;
  prNumber?: number | null;
  originalTitle?: string;
  lastInputAt?: number;
  lastPrompt?: string | null;
  lastActivity?: string | null;
  events: ToolEvent[];
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number };
  contextTokens: number;
  costUsd?: number | null;
  startedAt: number;
  updatedAt: number;
  error?: string | null;
  running: boolean;
  files: string[];
  repo?: string | null;
  repoName?: string | null;
  issueIds: string[];
  children: Agent[];
}

export interface Project {
  name: string;
  agents: Agent[];
}

export interface Issue {
  identifier: string;
  title: string;
  url: string;
  state: string;
  branch?: string | null;
  assignee?: string | null;
}

export interface Source {
  id: "claude" | "codex" | "cursor" | "ollama" | "lmstudio";
  name: string;
  found: boolean;
  running: boolean;
}
