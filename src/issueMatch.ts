import type { Agent, Issue } from "./types";
import type { BoardUpdate } from "./affect/agent-board";

const otherLabels = new Set(["FEAT", "FIX", "CHORE", "PR", "GPT", "OPUS", "SONNET", "HAIKU", "CLAUDE",
  "UTF", "SHA", "ISO", "HTTP", "HTTPS", "RFC", "CVE", "MIT", "OAUTH", "API", "MD", "UUID", "HMAC", "AES"]);

function firstId(text?: string | null) {
  // Consume the entire project ID so its suffix cannot match an unrelated issue.
  for (const [, project, key, number] of (text ?? "").matchAll(/\b([Pp]-)?([A-Za-z][A-Za-z0-9]{1,5})-(\d{1,5})\b/g)) {
    const team = key.toUpperCase();
    if (!project && !otherLabels.has(team)) return team + "-" + number;
  }
}

export function issueIdOf(a: Agent) {
  // A long-running session may have discussed other tickets in earlier turns.
  return firstId(a.branch) ?? firstId(a.lastPrompt) ?? a.issueIds?.map(firstId).find(Boolean) ?? firstId(a.originalTitle ?? a.title) ?? null;
}

export function members(agents: Agent[]): Agent[] {
  return agents.flatMap((a) => [a, ...members(a.children)]);
}

// A PR, a Linear issue and code changes can all come from one session.
// Keep all area connections, but count a linked output only once on the Board.
export function boardUpdates(areas: [string, Agent[]][], issues: Map<string, Issue>): BoardUpdate[] {
  const seen = new Set<string>();
  const updates: (BoardUpdate & { at: number })[] = [];
  for (const [project, agents] of areas) {
    const leads = new Set(agents);
    for (const a of members(agents)) {
      const base = {
        id: JSON.stringify([a.id, project, a.updatedAt]),
        agent: a.source, project, at: a.updatedAt,
        text: a.title.length > 80 ? a.title.slice(0, 79) + "…" : a.title,
      };
      const before = updates.length;
      function add(output: string, key: string, ref: string) {
        const id = JSON.stringify([output, key]);
        if (seen.has(id)) return;
        seen.add(id);
        updates.push({ ...base, id: base.id + id, output, ref });
      }
      const issue = issues.get(a.id);
      if (a.prNumber) add("prs", a.prUrl || JSON.stringify([a.repo ?? a.id, a.prNumber]), "#" + a.prNumber);
      if (issue) add("issues", issue.identifier, issue.identifier);
      if (a.files.length) add("code", a.id, a.files.length + (a.files.length === 1 ? " file" : " files"));
      if (before === updates.length && leads.has(a)) updates.push(base);
    }
  }
  return updates.sort((a, b) => a.at - b.at).map(({ at: _at, ...update }) => update);
}
