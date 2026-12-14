import { hasUnfinishedWork } from "./status";
import type { Agent } from "./types";

type SharedFile = {
  repo: string;
  path: string;
  // Columns correspond to the two independent sessions, even for sibling edits.
  editors: [Agent[], Agent[]];
};

export type FileOverlap = {
  id: string;
  kind: "files";
  sessions: [Agent, Agent];
  files: SharedFile[];
};

type BranchOverlap = { id: string; kind: "branch"; sessions: Agent[]; repo: string; branch: string };
export type Overlap = FileOverlap | BranchOverlap;
export type OverlapReport = { live: Overlap[]; history: FileOverlap[]; open: Agent[] };

const excluded = /^(?:\.claude|\.codex|\.cursor|\.vscode|\.idea)\/|(?:^|\/)(?:package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock)$/;

// Native snapshots resolve worktrees and return relative paths. Older snapshots
// can contain dot segments. Never let an absolute or escaping path match.
function relativePath(path: string) {
  if (path.startsWith("/")) return;
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (part === "..") {
      if (!parts.pop()) return;
    } else if (part && part !== ".") parts.push(part);
  }
  const file = parts.join("/");
  if (file && !excluded.test(file)) return file;
}

type Owner = { session: Agent; editors: Map<string, Agent> };
type FileOwners = { repo: string; path: string; owners: Map<string, Owner> };

export function findOverlaps(agents: Agent[]): OverlapReport {
  const files = new Map<string, FileOwners>();
  const branches = new Map<string, BranchOverlap>();
  const open = agents.filter(hasUnfinishedWork);
  const openIds = new Set(open.map((a) => a.id));

  function collect(session: Agent, editor: Agent, inherited?: string) {
    const repo = editor.repo ?? (editor.cwd ? undefined : inherited);
    if (repo) {
      for (const raw of editor.files) {
        const path = relativePath(raw);
        if (!path) continue;
        const key = JSON.stringify([repo, path]);
        let file = files.get(key);
        if (!file) {
          file = { repo, path, owners: new Map() };
          files.set(key, file);
        }
        let owner = file.owners.get(session.id);
        if (!owner) {
          owner = { session, editors: new Map() };
          file.owners.set(session.id, owner);
        }
        owner.editors.set(editor.id, editor);
      }
    }
    for (const child of editor.children) collect(session, child, repo);
  }

  for (const session of agents) {
    collect(session, session);
    // Branch warnings belong to the open checkout, independent of file edits.
    const { repo, branch } = session;
    if (!repo || !branch || branch === "main" || branch === "master" || session.status === "done") continue;
    const id = JSON.stringify(["branch", repo, branch]);
    const group = branches.get(id) ?? { id, kind: "branch", repo, branch, sessions: [] as Agent[] };
    group.sessions.push(session);
    branches.set(id, group);
  }

  const pairs = new Map<string, FileOverlap>();
  for (const { repo, path, owners } of files.values()) {
    if (owners.size < 2) continue;
    // Stable ordering keeps each editor in the same column across polls.
    const sides = [...owners.values()].sort((a, b) => a.session.id.localeCompare(b.session.id));
    for (let i = 0; i < sides.length; i++) {
      for (const right of sides.slice(i + 1)) {
        const left = sides[i];
        const id = JSON.stringify(["files", left.session.id, right.session.id]);
        let pair = pairs.get(id);
        if (!pair) {
          pair = { id, kind: "files", sessions: [left.session, right.session], files: [] };
          pairs.set(id, pair);
        }
        pair.files.push({ repo, path, editors: [[...left.editors.values()], [...right.editors.values()]] });
      }
    }
  }

  const live: Overlap[] = [];
  const history: FileOverlap[] = [];
  for (const pair of pairs.values()) {
    if (pair.sessions.every((a) => openIds.has(a.id))) live.push(pair);
    else history.push(pair);
  }
  for (const group of branches.values()) {
    if (group.sessions.length > 1) live.push(group);
  }
  return { live, history, open: open.filter((a) => a.repo) };
}
