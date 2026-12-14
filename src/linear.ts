import { useEffect, useMemo, useState } from "react";
import { call } from "./api";
import { changed } from "./linearConnection";
import { issueIdOf, members } from "./issueMatch";
import type { Agent, Issue } from "./types";

export { issueIdOf } from "./issueMatch";

type IssueResult = { issue: Issue | null; error?: string };
type Query = { id: string | null; branch: string | null };
const cache = new Map<string, { at: number; p: Promise<IssueResult> }>();
const TTL = 120_000;

function query(a: Agent): Query {
  const branch = a.branch && !["main", "master"].includes(a.branch) ? a.branch : null;
  return { id: issueIdOf(a), branch };
}

function fetchIssue({ id, branch }: Query): Promise<IssueResult> {
  const key = JSON.stringify([id, branch]);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.p;
  const p: Promise<IssueResult> = call<Issue | null>("linear_issue", { id, branch })
    .then((issue) => ({ issue }))
    .catch((e) => {
      if (cache.get(key)?.p === p) cache.delete(key);
      return { issue: null, error: String(e) };
    });
  cache.set(key, { at: Date.now(), p });
  return p;
}

export function clearIssueCache() {
  cache.clear();
  window.dispatchEvent(new Event(changed));
  localStorage.setItem(changed, String(Date.now()));
}

function useResults(agents: Agent[], enabled: boolean) {
  // A new snapshot arrives every two seconds. Only restart requests for new
  // queries, an explicit retry, a connection change or the cache expiry.
  const key = JSON.stringify((enabled ? agents : []).map((a) => [a.id, query(a)]));
  const [results, setResults] = useState<{ key: string; rows: Map<string, IssueResult> }>();
  useEffect(() => {
    const entries: [string, Query][] = JSON.parse(key);
    if (!entries.length) {
      if (!enabled) cache.clear();
      setResults(undefined);
      return;
    }
    let generation = 0;
    const refresh = () => {
      const run = ++generation;
      const rows = new Map<string, IssueResult>();
      for (const [agentId, q] of entries) {
        if (!q.id && !q.branch) {
          rows.set(agentId, { issue: null });
          continue;
        }
        void fetchIssue(q).then((result) => {
          if (run !== generation) return;
          rows.set(agentId, result);
          setResults({ key, rows: new Map(rows) });
        });
      }
      setResults({ key, rows: new Map(rows) });
    };
    const onChange = (e: StorageEvent) => {
      if (e.key === changed) { cache.clear(); refresh(); }
    };
    refresh();
    const timer = window.setInterval(refresh, TTL);
    window.addEventListener(changed, refresh);
    window.addEventListener("storage", onChange);
    return () => {
      generation++;
      clearInterval(timer);
      window.removeEventListener(changed, refresh);
      window.removeEventListener("storage", onChange);
    };
  }, [key, enabled]);
  return results?.key === key ? results.rows : undefined;
}

export function useIssue(a: Agent, enabled: boolean) {
  return useResults([a], enabled)?.get(a.id);
}

export function useIssueMap(agents: Agent[], enabled: boolean) {
  const rows = useResults(members(agents), enabled);
  return useMemo(() => {
    const map = new Map<string, Issue>();
    rows?.forEach(({ issue }, id) => { if (issue) map.set(id, issue); });
    return map;
  }, [rows]);
}
