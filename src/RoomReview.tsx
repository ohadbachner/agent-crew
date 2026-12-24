import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { call } from "./api";
import type { MergeRequest } from "./RoomMerges";
import { FileCredits, ReviewPeople, contributions, type People, type RoomContext } from "./ReviewPeople";
import "./room-review.css";

type Pull = NonNullable<MergeRequest["pull"]>;
type Details = NonNullable<MergeRequest["details"]>;
type Line = { kind:"hunk"|"add"|"del"|"same"; old:number|null; new:number|null; text:string };
type FileChange = {
  path:string; previous:string|null; status:string; additions:number; deletions:number;
  lines:Line[]|null; note:string|null;
};
type Check = { name:string; state:"passed"|"failed"|"running"|"skipped" };
type Comment = { by:string; path:string|null; line:number|null; text:string };
export type Review = {
  sha:string; files:FileChange[]; more:number|null; checks:Check[]|null; comments:Comment[]|null;
  people?:People|null;
};
export type ReviewScope = { id:string; audience:string[][] };
export type ReviewRequest = ReviewScope & { request:string; sha:string };
const changed = "The pull request changed. Ask for a fresh merge request.";

// Keep the native call read-only. No code, comments or check results go to
// mission_action, localStorage, or the approval command.
export async function readReview(args:ReviewRequest, fetch=call<Review>) {
  const result = await fetch("mission_merge_review",args);
  if (!result || result.sha !== args.sha) throw changed;
  return result;
}

function GitHub({url,children}:{url:string;children:string}) {
  const [failed,fail]=useState(false);
  return <>
    <button className="personal-link" type="button" onClick={()=>void openUrl(url).catch(()=>fail(true))}>
      {children} <span aria-hidden="true">↗</span>
    </button>
    {failed && <span role="alert">Couldn’t open GitHub. <code>{url}</code></span>}
  </>;
}

// Removed files have no blob at the head. Display-escaped names may not be
// actual paths, so fall back to the PR file list instead of guessing.
export function fileUrl(pr:Pull,sha:string,file:FileChange) {
  const root="https://github.com/"+pr.repo;
  const parts=file.path.split("/");
  if(file.status==="removed" || parts.some(p=>!p || p==="." || p==="..") ||
     /⟨U\+| … \d+ more characters$/.test(file.path)) return root+"/pull/"+pr.number+"/files";
  return root+"/blob/"+sha+"/"+parts.map(encodeURIComponent).join("/");
}

function Counts({additions,deletions}:{additions:number;deletions:number}) {
  return <span className="rv-counts"><span>+{additions}</span> <span>−{deletions}</span></span>;
}

const Patch = memo(function Patch({lines}:{lines:Line[]}) {
  return <table className="rv-diff" aria-label="Changes with old and new line numbers">
    <tbody>{lines.map((line,index)=>line.kind==="hunk" ?
      <tr key={index} data-kind="hunk"><td colSpan={4}><code>{line.text}</code></td></tr> :
      <tr key={index} data-kind={line.kind}>
        <td>{line.old}</td><td>{line.new}</td>
        <td>{line.kind==="add"?"+":line.kind==="del"?"−":" "}</td>
        <td><code dir="ltr">{line.text}</code></td>
      </tr>)}</tbody>
  </table>;
});

function Changes({file,pull,sha,children}:{file:FileChange;pull:Pull;sha:string;children:React.ReactNode}) {
  const [wrap,setWrap]=useState(true);
  const url=fileUrl(pull,sha,file);
  const clipped=file.lines?.some(line=>/ … \d+ more characters$/.test(line.text));
  return <section className="rv-file" aria-label="Selected file">
    <div className="rv-file-head">
      <div>
        <strong dir="ltr">{file.path}</strong>
        <span className="rv-status">{file.status}</span>
        {file.previous && <small>Previously <bdi>{file.previous}</bdi></small>}
      </div>
      <Counts {...file}/>
      {file.lines && <button className="rv-btn rv-wrap" type="button" aria-pressed={wrap} onClick={()=>setWrap(!wrap)}>Wrap lines</button>}
    </div>
    {children}
    {clipped && <p className="rv-warning">Some lines are shortened. <GitHub url={url}>Read the full file</GitHub></p>}
    {file.lines ? <div className="rv-scroll" tabIndex={0} data-wrap={wrap}><Patch lines={file.lines}/></div> :
      <div className="rv-blank">
        <p>{file.note ?? "No inline preview for this file."}</p>
        <GitHub url={url}>{url.endsWith("/files")?"View changed files on GitHub":"Open file on GitHub"}</GitHub>
      </div>}
  </section>;
}

// Bot reviews often wrap the meaningful text in disclosure tags and hidden
// metadata. Never parse remote HTML. Preserve code examples and offer the raw
// text whenever the compact version changes what the reviewer wrote.
export function commentSummary(text:string) {
  return text.replace(/```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`|<!--[\s\S]*?-->|<\/?(?:details|summary|br|hr|div|p|ul|ol|li)\b[^>]*>/gi,
    part=>part.startsWith("<")?"\n":part).replace(/\n[ \t]*\n(?:[ \t]*\n)+/g,"\n\n").trim();
}

function CommentText({text}:{text:string}) {
  const [raw,toggle]=useState(false);
  const summary=commentSummary(text);
  return <>
    <p dir="auto">{raw ? text : summary || "Only hidden metadata in this comment."}</p>
    {summary!==text && <button type="button" className="personal-link" onClick={()=>toggle(!raw)}>
      {raw?"Show summary":"Show original"}
    </button>}
  </>;
}

const tabs=["Files","People","Checks","Comments"] as const;
export function ReviewContent({review,pull,initial="Files",requester,credits,connected}:RoomContext & {review:Review;pull:Pull;initial?:typeof tabs[number]}) {
  const {files,sha,checks,comments,more,people}=review;
  const [tab,select]=useState(initial);
  const [index,choose]=useState(0);
  const [query,filter]=useState("");
  const [onlyFile,limit]=useState(false);
  const file=files[index];
  const commits=people ? contributions(people,credits) : [];
  const matching=commits.filter(c=>c.files?.includes(index));
  const partial=!!people?.earlier || commits.some(c=>c.files===null);
  const list=files.map((f,i)=>({f,i})).filter(({f})=>[f.path,f.previous].some(p=>p?.toLowerCase().includes(query.trim().toLowerCase())));
  const total=files.reduce((n,f)=>({additions:n.additions+f.additions,deletions:n.deletions+f.deletions}),{additions:0,deletions:0});
  const url="https://github.com/"+pull.repo+"/pull/"+pull.number;
  const missing=more===null?"The file list may be incomplete.":more>0?more+" more "+(more===1?"file":"files")+" on GitHub.":"";
  const failed=checks?.some(c=>c.state==="failed");
  const running=checks?.some(c=>c.state==="running");
  return <>
    <div className="rv-tabs" role="group" aria-label="Review sections">
      {tabs.map(name=>{
        const n=name==="Files" ? files.length+(missing?"+":"") : name==="Checks" ? checks?.length : comments?.length;
        return <button type="button" key={name} aria-pressed={tab===name} onClick={()=>{limit(false);select(name);}}>
          {name} {name!=="People" && <span data-state={name==="Checks" && (failed?"failed":running?"running":undefined)}
            title={n===undefined?"Unavailable":undefined}>{n??"?"}</span>}
        </button>;
      })}
      {files.length>0 && <div title="Total for files listed"><Counts {...total}/></div>}
    </div>
    {tab==="Files" && <div className="rv-changes">
      {missing && <p className="rv-warning">{missing} <GitHub url={url+"/files"}>All changes</GitHub></p>}
      {!file ? <div className="rv-blank">No changed files returned. <GitHub url={url+"/files"}>Check on GitHub</GitHub></div> :
        <div className="rv-split">
          <div className="rv-files">
            <input type="search" aria-label="Filter files" placeholder="Filter files" value={query} onChange={e=>filter(e.target.value)}/>
            <div aria-label="Changed files" role="group">
              {!list.length && <p>No matching files</p>}
              {list.map(({f,i})=>{
                const split=f.path.lastIndexOf("/")+1;
                return <button type="button" key={i} title={f.path} aria-pressed={index===i} onClick={()=>choose(i)}>
                  <span><bdi>{f.path.slice(split)}</bdi>{split>0 && <small dir="ltr">{f.path.slice(0,split)}</small>}</span>
                  <Counts {...f}/>
                </button>;
              })}
            </div>
          </div>
          <select aria-label="Changed file" value={index} onChange={e=>choose(Number(e.target.value))}>
            {files.map((f,i)=><option key={i} value={i}>{i+1} / {files.length} · {f.path} (+{f.additions} −{f.deletions})</option>)}
          </select>
          <Changes key={index} file={file} pull={pull} sha={sha}>
            <FileCredits items={matching} partial={partial} show={()=>{limit(true);select("People");}}/>
          </Changes>
        </div>}
    </div>}
    {tab==="People" && <ReviewPeople people={people} requester={requester} connected={connected} partial={partial}
      items={onlyFile?matching:commits} file={onlyFile?file?.path:undefined} all={()=>limit(false)}
      link={id=>id ? <GitHub url={url+"/commits/"+id}>{id.slice(0,8)}</GitHub> : <GitHub url={url+"/commits"}>GitHub commits</GitHub>}/>}
    {tab==="Checks" && <div className="rv-list" tabIndex={0}>
      {!checks ? <p role="status">GitHub checks are unavailable. <GitHub url={url+"/checks"}>View checks on GitHub</GitHub></p> :
       !checks.length ? <p>No checks reported for this commit.</p> :
       checks.map((c,i)=><div key={i} className="rv-check"><bdi>{c.name}</bdi><strong data-state={c.state}>{c.state}</strong></div>)}
    </div>}
    {tab==="Comments" && <div className="rv-list" tabIndex={0}>
      {!comments ? <p role="status">Review comments are unavailable. <GitHub url={url}>View on GitHub</GitHub></p> :
       !comments.length ? <p>No open review comments.</p> :
       <>
         <small>Latest reviews and unresolved threads. Some may refer to earlier commits. <GitHub url={url}>View on GitHub</GitHub></small>
         {comments.map((c,i)=><article key={i}>
           <strong>@{c.by}</strong>
           {c.path && <code dir="ltr">{c.path}{c.line!==null?"#L"+c.line:""}</code>}
           <CommentText text={c.text}/>
         </article>)}
       </>}
    </div>}
  </>;
}

type Props = RoomContext & { args:ReviewRequest; pull:Pull; details:Details; seconds:number; close:()=>void; stale:()=>void };

export function RoomReview({args,pull,details,seconds,close,stale,requester,credits,connected}:Props) {
  const modal=useRef<HTMLDialogElement>(null);
  const [reload,retry]=useState(0);
  const [review,show]=useState<Review>();
  const [error,warn]=useState("");
  useLayoutEffect(()=>{
    const dialog=modal.current!;
    dialog.showModal();
    return ()=>dialog.close();
  },[]);
  useEffect(()=>{
    let current=true;
    // The card holds the request snapshot from the click. Polling the room
    // must not restart this read or overwrite a more recent review.
    readReview(args).then(data=>{if(current)show(data);},e=>{
      if(!current) return;
      const message=typeof e==="string"?e:"Couldn’t load changes. Try again or open GitHub.";
      warn(message);
      if(message===changed) stale();
    });
    return ()=>{current=false;};
  },[args,reload,stale]);
  return <dialog ref={modal} className="rv" aria-label="Review changes" onCancel={e=>{e.preventDefault();close();}}>
    <div className="rv-title">
      <div><small>{pull.repo} #{pull.number}</small><h2 dir="auto">{details.title}</h2></div>
      <button className="rv-x" type="button" onClick={close} aria-label="Close review">×</button>
    </div>
    <div className="rv-meta">
      <code title={args.sha}>{args.sha.slice(0,8)}</code>
      <span><bdi>{details.branch}</bdi> → <bdi>{details.base}</bdi></span>
      <small>{seconds<60?seconds+"s":Math.ceil(seconds/60)+" min"} left</small>
    </div>
    {review ? <ReviewContent review={review} pull={pull} requester={requester} credits={credits} connected={connected}/> :
      <div className="rv-blank">{error?<p role="alert">{error}</p>:<p role="status">Loading changes for {args.sha.slice(0,8)}…</p>}</div>}
    <div className="rv-bottom">
      <GitHub url={"https://github.com/"+pull.repo+"/pull/"+pull.number}>GitHub</GitHub>
      {(review || error) && error!==changed && <button className="rv-btn" type="button"
        onClick={()=>{show(undefined);warn("");retry(n=>n+1);}}>{error?"Retry":"Refresh"}</button>}
      <button className="rv-btn" type="button" onClick={close}>Back to request</button>
    </div>
  </dialog>;
}
