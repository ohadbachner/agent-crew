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
  details: {
    base: string; branch: string; sha: string; title: string; account: string;
    github_state: string; user_exception: number | null;
  } | null;
};

export type MergeDecision = { action: "decide_merge"; request: string; sha: string; approve: boolean };
type Actions = { disabled: boolean; post: (choice: MergeDecision) => Promise<boolean> };

function MergeCard({ item, post, disabled }: Actions & { item: MergeRequest }) {
  const { by, pull, details, status, secondsLeft } = item;
  const test = item.test && !pull && !details;
  const exception = details?.github_state === "blocked" && !!details.user_exception;
  const canMerge = test || details?.github_state === "clean" || exception;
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
    if (!locked && (!approve || canMerge)) void post({ action: "decide_merge", request: item.id, sha: details?.sha ?? "", approve });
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
      {exception ? <p className="rm-merge-warning">
        GitHub reports this branch as blocked. @{details.account} has an exception to the update rule.
      </p> : canMerge ? <p>GitHub reports this pull request is ready.</p> :
        <p className="rm-merge-warning">GitHub status · {details.github_state || "unknown"}. Check the pull request on GitHub, then ask again.</p>}
      {canMerge && <p>Creates a merge commit. This may trigger a deployment.</p>}
    </>}
    {status === "ready" && <footer>
      <button type="button" disabled={locked} onClick={() => decide(false)}>{test ? "Reject test" : "Reject"}</button>
      {canMerge && <button type="button" disabled={locked} onClick={() => decide(true)}>
        {test ? "Approve test" : exception ? "Use exception & merge" : "Approve & merge"}
      </button>}
    </footer>}
  </article>;
}

export function RoomMerges({ requests, ...actions }: Actions & { requests?: MergeRequest[] }) {
  if (!requests?.length) return null;
  return <section className="rm-merges" aria-label="Merge approvals">
    {requests.map((item, index) => <MergeCard key={item.id + ":" + index} item={item} {...actions}/>)}
  </section>;
}
