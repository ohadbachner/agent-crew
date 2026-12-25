import {agentName} from "./roomTeam";
import type { Room } from "./Rooms";
import { names, seat } from "./roomTeam";

type Commit = {
  sha:string; title:string; authors:string[]; files:number[]|null;
  signature:"unsigned"|"verified"|"unverified"|"unknown"; signer:string|null;
};
type Reviewer = { by:string; state:string; current:boolean };
export type People = { opened:string|null; reviewers:Reviewer[]|null; commits:Commit[]; earlier:boolean };
export type Credit = { by:string; prefix:string; entry:number };
export type RoomContext = { requester?:string; credits?:Credit[]; connected?:string[] };

// Only explicit first-person declarations in shared progress updates count.
// Never infer authorship from a branch name, file plan, request, or reviewer.
export function reviewContext(room:Pick<Room,"members"|"entries"|"aliases">):RoomContext {
  const result:Credit[]=[];
  for(const e of room.entries) {
    if(e.kind!=="update" || e.to!=="both") continue;
    const m=room.members.find(m=>seat(m)===e.from);
    if(!m || e.id<(m.since??0)) continue;
    const match=/^I authored ([a-f0-9]{12}(?:, [a-f0-9]{12})*)\.(?: |$)/.exec(e.text);
    if(match) for(const prefix of match[1].split(", ")) result.push({prefix,by:agentName(room,seat(m)),entry:e.id});
  }
  return {credits:result,connected:room.members.filter(m=>m.connected).map(m=>agentName(room,seat(m)))};
}

export function contributions(people:People, credits:Credit[]=[]) {
  return people.commits.map(c=>{
    const prefix=c.sha.slice(0,12);
    const unique=!people.earlier && people.commits.filter(x=>x.sha.startsWith(prefix)).length===1;
    const reports=unique ? credits.filter(r=>r.prefix===prefix) : [];
    return {...c,reports};
  });
}

type Contribution = ReturnType<typeof contributions>[number];
const joined = (values:string[]) => Array.from(new Set(values)).join(", ");
const gitCredits = (items:Contribution[]) => joined(items.flatMap(c=>c.authors));
export function FileCredits({items,partial,show}:{items:Contribution[];partial:boolean;show:()=>void}) {
  const agents=joined(items.flatMap(c=>c.reports.map(r=>r.by)));
  const authors=gitCredits(items);
  return <button type="button" className="rv-credit" onClick={show}>
    {agents && <span>Reported by <bdi>{agents}</bdi></span>}
    {authors && <span>Git credits <bdi>{authors}</bdi></span>}
    {!items.length && <span>File credits unavailable</span>}
    <span>{partial && "Partial · "}{items.length ? items.length+(items.length===1?" commit":" commits") : "People"} →</span>
  </button>;
}

const reviewStates:Record<string,string>={APPROVED:"Approved",CHANGES_REQUESTED:"Requested changes",COMMENTED:"Commented",DISMISSED:"Dismissed",PENDING:"Pending"};
function Signer({item:c}:{item:Commit}) {
  if(c.signature==="verified") return <span className="rv-verified">GitHub verified{c.signer && <> · <bdi>{c.signer}</bdi></>}</span>;
  return <span>{c.signature==="unsigned"?"Unsigned":c.signature==="unverified"?"Signature unverified":"Signature unavailable"}</span>;
}

export function ReviewPeople({requester,connected,people,items,file,partial,all,link}:RoomContext & {
  people?:People|null; items:Contribution[]; file?:string; partial:boolean;
  all:()=>void; link:(sha?:string)=>React.ReactNode;
}) {
  const authors=gitCredits(items);
  return <div className="rv-list rv-people" tabIndex={0}>
    {connected?.length ? <p>Connected in this crew <strong>{connected.join(", ")}</strong></p> : null}
    {requester && <p>Merge requested by <strong>{requester}</strong></p>}
    {!people ? <p role="status">GitHub credits unavailable. {link()}</p> : <>
      <p>Pull request opened by <bdi>{people.opened??"Unknown"}</bdi></p>
      <div className="rv-reviewers">
        {!people.reviewers ? "GitHub reviews unavailable." : !people.reviewers.length ? "No GitHub reviews yet." :
          people.reviewers.map((r,i)=><p key={i}><bdi>{r.by}</bdi> · {reviewStates[r.state]??"Reviewed"} · {r.current?"This commit":"Other or unknown commit"}</p>)}
      </div>
      <div className="rv-byline">
        <strong>{file ? <bdi dir="ltr">{file}</bdi> : "All commits"}</strong>
        {file && <button type="button" className="personal-link" onClick={all}>All commits</button>}
      </div>
      {authors && <p className="rv-authors">Git credits <bdi>{authors}</bdi></p>}
      <small>Agents report their own work. A verified signature covers the Git commit.</small>
      {people.earlier && <p className="rv-warning">Showing the latest 100 commits. {link()}</p>}
      {file && <p className={partial?"rv-warning":""}>
        {partial?"Partial history. ":""}Matches this file’s current path. {partial && link()}
      </p>}
      {!items.length && <p>Couldn’t match a commit to this path. {link()}</p>}
      {items.map(c=><article key={c.sha}>
        <div className="rv-byline">{link(c.sha)}<Signer item={c}/></div>
        <strong dir="auto">{c.title}</strong>
        <p>Git author <bdi>{c.authors[0]??"Unknown"}</bdi>
          {c.authors.length>1 && <> · {c.authors.length===2?"Co-author":"Co-authors"} <bdi>{c.authors.slice(1).join(", ")}</bdi></>}</p>
        {c.reports.length>0 && <p>Reported by {joined(c.reports.map(r=>r.by+" #"+r.entry))}</p>}
      </article>)}
    </>}
  </div>;
}
