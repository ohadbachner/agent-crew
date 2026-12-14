import { useEffect, useState } from "react";
import { call } from "./api";
import type { Agent, Issue } from "./types";

/** An issue id like OHA-83 in the branch, title or prompt. */
export function issueIdOf(a: Agent): string | null {
  // What the agent actually worked on: Linear tool calls first, then the ids it mentions most
  if (a.issueIds?.length) return a.issueIds[0];
  const re = /\b([A-Za-z]{2,6})-(\d{1,6})\b/;
  for (const text of [a.branch, a.title, a.lastPrompt]) {
    const m = text?.match(re);
    if (m && !/^(feat|fix|chore|pr|v|gpt|opus|sonnet|haiku|claude)$/i.test(m[1])) {
      return `${m[1].toUpperCase()}-${m[2]}`;
    }
  }
  return null;
}

export type IssueResult = { issue: Issue | null; error?: string };
const cache = new Map<string, { at: number; p: Promise<IssueResult> }>();

function fetchIssue(id: string | null, branch: string | null): Promise<IssueResult> {
  const key = `${id}|${branch}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 120_000) return hit.p;
  const p = call<Issue | null>("linear_issue", { id, branch })
    .then((issue) => ({ issue }))
    .catch((e) => ({ issue: null, error: String(e) }));
  cache.set(key, { at: Date.now(), p });
  return p;
}

export function clearIssueCache() {
  cache.clear();
}

export function useIssue(a: Agent, enabled: boolean): IssueResult | null {
  const id = issueIdOf(a);
  const branch = a.branch && !["main", "master"].includes(a.branch) ? a.branch : null;
  const [res, setRes] = useState<IssueResult | null>(null);
  useEffect(() => {
    if (!enabled || (!id && !branch)) {
      setRes(null);
      return;
    }
    let live = true;
    fetchIssue(id, branch).then((r) => live && setRes(r));
    return () => {
      live = false;
    };
  }, [id, branch, enabled]);
  return res;
}

/** Issues for many agents at once: id → issue (or nothing). */
export function useIssueMap(agents: Agent[], enabled: boolean): Map<string, Issue> {
  const [map, setMap] = useState(new Map<string, Issue>());
  const key = agents.map((a) => `${a.id}:${a.branch ?? ""}:${issueIdOf(a) ?? ""}`).join("|");
  useEffect(() => {
    if (!enabled) {
      setMap(new Map());
      return;
    }
    let live = true;
    Promise.all(
      agents.map(async (a) => {
        const id = issueIdOf(a);
        const branch = a.branch && !["main", "master"].includes(a.branch) ? a.branch : null;
        if (!id && !branch) return null;
        const r = await fetchIssue(id, branch);
        return r.issue ? ([a.id, r.issue] as const) : null;
      }),
    ).then((rows) => {
      if (live) setMap(new Map(rows.filter((r): r is readonly [string, Issue] => !!r)));
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled]);
  return map;
}
