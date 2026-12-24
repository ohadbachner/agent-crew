import { useEffect, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { harnessLogo } from "./logos";
import { names, providerOf, type Seat } from "./roomTeam";
import "./room-merges.css";

export type MergeRequest = {
  id: string;
  by: Seat;
  secondsLeft: number;
  status: "checking" | "ready" | "merging";
  test: boolean;
  pull: { repo: string; number: number } | null;
  details: { base: string; branch: string; sha: string; title: string; account: string } | null;
};

export type MergeDecision = { action: "decide_merge"; request: string; sha: string; approve: boolean };
type Actions = { disabled: boolean; post: (choice: MergeDecision) => Promise<boolean> };

function MergeCard({ item, post, disabled }: Actions & { item: MergeRequest }) {
  const { by, pull, details, status, secondsLeft } = item;
  const test = item.test && !pull && !details;
  const available = status === "ready" && (test || (!item.test && !!pull && !!details));
  const [armed, arm] = useState(false);
  const [linkError, showError] = useState(false);
  // Delay newly arrived actions and re-arm if the other card moves away.
  useEffect(() => {
    if (!available) return;
    const timer = window.setTimeout(() => arm(true), 1000);
    return () => window.clearTimeout(timer);
  }, [available]);
  const locked = disabled || !armed || !available || secondsLeft <= 0;
  const decide = (approve: boolean) => {
    if (!locked) void post({ action: "decide_merge", request: item.id, sha: details?.sha ?? "", approve });
  };
  const url = pull && "https://github.com/" + pull.repo + "/pull/" + pull.number;
  return <article className="rm-merge" aria-label={names[by] + (test ? " merge test" : " merge request")}>
    <header>
      {harnessLogo(providerOf(by), 17)}<strong>{names[by]}</strong>
      <span>{test ? "Merge test" : "Merge request"}</span>
      <small>{status === "merging" ? "Merging…" : secondsLeft < 60 ? secondsLeft + "s left" :
        Math.ceil(secondsLeft / 60) + " min left"}</small>
    </header>
    {test && <p>Test only. Neither button changes GitHub.</p>}
    {pull && url && <>
      <button type="button" className="personal-link" onClick={() => void openUrl(url).catch(() => showError(true))}>
        {pull.repo} #{pull.number} ↗
      </button>
      {linkError && <p role="alert">Open this pull request in GitHub to review it.</p>}
    </>}
    {status === "checking" && <p role="status">Checking this project and pull request…</p>}
    {details && <>
      <strong dir="auto">{details.title}</strong>
      <p>Merge <code>{details.branch}</code> into <bdi>{details.base}</bdi> as @{details.account}</p>
      <code className="rm-merge-sha">{details.sha}</code>
      <p>Creates a merge commit. This may trigger a deployment.</p>
    </>}
    {status === "ready" && <footer>
      <button type="button" disabled={locked} onClick={() => decide(false)}>{test ? "Reject test" : "Reject"}</button>
      <button type="button" disabled={locked} onClick={() => decide(true)}>{test ? "Approve test" : "Approve & merge"}</button>
    </footer>}
  </article>;
}

export function RoomMerges({ requests, ...actions }: Actions & { requests?: MergeRequest[] }) {
  if (!requests?.length) return null;
  return <section className="rm-merges" aria-label="Merge approvals">
    {requests.map((item, index) => <MergeCard key={item.id + ":" + index} item={item} {...actions}/>)}
  </section>;
}
