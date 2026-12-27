import {agentName} from "./roomTeam";
import { useCallback, useEffect, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { harnessLogo } from "./logos";
import { names, providerOf, type Seat } from "./roomTeam";
import { RoomReview, type ReviewScope, type ReviewRequest } from "./RoomReview";
import type { RoomContext } from "./ReviewPeople";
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
type Actions = { room?:import("./Rooms").Room; scope: ReviewScope; context?: RoomContext; disabled: boolean; post: (choice: MergeDecision) => Promise<boolean> };

function MergeCard({ room, item, post, disabled, scope, context }: Actions & { item: MergeRequest }) {
  const { by, pull, details, status, secondsLeft } = item;
  const test = item.test && !pull && !details;
  const exception = details?.github_state === "blocked" && !!details.user_exception;
  const [stale,mark]=useState(false);
  const changed=useCallback(()=>mark(true),[]);
  const canMerge = !stale && (test || details?.github_state === "clean" || exception);
  const [review,inspect]=useState<ReviewRequest>();
  const available = status === "ready" && (test || (!item.test && !!pull && !!details));
  const [armed, arm] = useState(false);
  const [linkError, showError] = useState(false);
  // Delay newly arrived actions and re-arm if the other card moves away.
  useEffect(() => {
    if (!available || review) { arm(false); return; }
    const timer = window.setTimeout(() => arm(true), 1000);
    return () => window.clearTimeout(timer);
  }, [available,review]);
  const locked = disabled || !!review || !armed || !available || secondsLeft <= 0;
  const decide = (approve: boolean) => {
    if (!locked && (!approve || canMerge)) void post({ action: "decide_merge", request: item.id, sha: details?.sha ?? "", approve });
  };
  const url = pull && "https://github.com/" + pull.repo + "/pull/" + pull.number;
  return <article className="rm-merge" aria-label={agentName(room,by) + (test ? " merge test" : " merge request")}>
    <header>
      {harnessLogo(providerOf(by), 17)}<strong>{agentName(room,by)}</strong>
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
      {stale ? <p className="rm-merge-warning" role="alert">The pull request changed. Reject this request and ask for a new one.</p> :
       exception ? <p className="rm-merge-warning">
        GitHub reports this branch as blocked. @{details.account} has an exception to the update rule.
      </p> : canMerge ? <p>GitHub reports this pull request is ready.</p> :
        <p className="rm-merge-warning">GitHub status · {details.github_state || "unknown"}. Check the pull request on GitHub, then ask again.</p>}
      {canMerge && <p>Creates a merge commit. This may trigger a deployment.</p>}
    </>}
    {available && !item.test && pull && details && secondsLeft>0 && !stale && <button
      className="rm-inspect" type="button" disabled={disabled}
      onClick={()=>inspect({...scope,request:item.id,sha:details.sha})}>
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
        <rect x="1.5" y="1.5" width="13" height="13" rx="2"/><path d="M5 1.5v13M8 5.5h3.5M8 10.5h3.5M9.75 8.75v3.5"/>
      </svg>
      Review changes
    </button>}
    {status === "ready" && <footer>
      <button type="button" disabled={locked} onClick={() => decide(false)}>{test ? "Reject test" : "Reject"}</button>
      {canMerge && <button type="button" disabled={locked} onClick={() => decide(true)}>
        {test ? "Approve test" : exception ? "Use exception & merge" : "Approve & merge"}
      </button>}
    </footer>}
    {review && available && details && pull && secondsLeft>0 && <RoomReview args={review} pull={pull} details={details}
      {...context} requester={agentName(room,by)} seconds={secondsLeft} close={()=>inspect(undefined)} stale={changed}/>}
  </article>;
}

export function RoomMerges({ requests, ...actions }: Actions & { requests?: MergeRequest[] }) {
  if (!requests?.length) return null;
  const context=JSON.stringify(actions.scope);
  return <section className="rm-merges" aria-label="Merge approvals">
    {requests.map((item, index) => <MergeCard key={context + ":" + item.id + ":" + index + ":" + item.details?.sha} item={item} {...actions}/>)}
  </section>;
}
