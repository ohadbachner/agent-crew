import { useEffect, useState } from "react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { Button } from "./affect/button";
import { redact } from "./privacy";
import "./mission-brief.css";

export type Brief = {
  sections: { title: string; lines: [string,string][] }[];
  markdown: string;
  path: string | null;
  roadmap: string[];
  revision: number | null;
};
export type PlanEdit = { action: "roadmap"; text: string; reply_to?: number };
type Props = { initiallyOpen?: boolean; brief: Brief; disabled: boolean; post: (action: PlanEdit) => Promise<boolean> };

export function roadmapError(text: string) {
  const steps = text.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
  const bytes = (s: string) => new TextEncoder().encode(s).length;
  if (!steps.length) return "Add a milestone to save the roadmap.";
  if (steps.length > 12 || steps.some(s=>bytes(s) > 240) || bytes(steps.join(" → ")) > 1000)
    return "Use up to 12 short milestones and 1,000 bytes in total.";
  if (steps.some(s=>s.includes("→"))) return "Use a new line between milestones.";
  if (steps.some(s=>s !== redact(s))) return "Remove credentials before sharing.";
  return "";
}

export function MissionBrief({ brief, disabled, post, initiallyOpen }: Props) {
  const [draft, edit] = useState<{ text: string; revision: number | null }>();
  const [notice, notify] = useState("");
  const [open, expand] = useState(!!initiallyOpen);
  const stale = draft && draft.revision !== brief.revision;
  const invalid = !draft ? "" : stale ? "The roadmap changed in another window. Cancel and reopen to edit the latest version." : roadmapError(draft.text);
  useEffect(()=>{
    if (!notice) return;
    const timer = setTimeout(()=>notify(""), 3500);
    return ()=>clearTimeout(timer);
  }, [notice]);
  return <section className="rm-brief" aria-label="Mission document">
    <button type="button" className="rm-brief-toggle" aria-expanded={open} onClick={()=>expand(!open)}>
      <svg aria-hidden="true" viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
        <path d="M4 2h8l4 4v12H4zM12 2v5h4M7 10h6M7 13h5"/>
      </svg>
      <strong>Mission.md</strong>
      <span>Roadmap &amp; handoff</span>
      <small className="rm-state" data-tone={brief.path ? "ok":"warn"}>{brief.path ? "Auto-updated":"File unavailable"}</small>
      <svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M3 5l4 4 4-4"/></svg>
    </button>
    {open && <div className="rm-brief-body">
      <p>Agent Crew updates this document from shared work reports. Private messages stay out.</p>
      {!brief.path && <p role="alert">The live summary is available here. Agent Crew couldn’t save its Markdown copy. If you edited the file outside the app, move your copy before retrying.</p>}
      {brief.sections.map((section,index)=><div className="rm-brief-section" key={index}>
        {section.title && <header>
          <h3>{section.title}</h3>
          {section.title==="Roadmap" && !draft && <Button size="sm" variant="ghost" disabled={disabled}
            onClick={()=>edit({text:brief.roadmap.join("\n"), revision:brief.revision})}>
            {brief.roadmap.length ? "Edit roadmap":"Add milestones"}
          </Button>}
        </header>}
        {section.title==="Roadmap" && draft && <form onSubmit={async e=>{
          e.preventDefault();
          if (!disabled && !invalid && await post({action:"roadmap",text:draft.text,reply_to:draft.revision ?? undefined})) edit(undefined);
        }}>
          <label>Shared milestones, one per line
            <textarea rows={4} value={draft.text} placeholder={"Define the goal\nBuild a prototype\nTest with both agents"}
              onChange={e=>edit({...draft,text:e.target.value})} disabled={disabled} />
          </label>
          <small>Both agents see these on their next check. Saving a plan doesn’t start work.</small>
          {draft.text && invalid && <p role="alert">{invalid}</p>}
          <div className="rm-actions">
            <Button size="sm" type="submit" disabled={disabled || !!invalid}>Save roadmap</Button>
            <Button size="sm" variant="ghost" type="button" onClick={()=>edit(undefined)}>Cancel</Button>
          </div>
        </form>}
        <dl>{section.lines.map(([label,value],i)=><div key={i} data-numbered={/^\d+$/.test(label)}>
          <dt>{label}</dt><dd>{value}</dd>
        </div>)}</dl>
      </div>)}
      <footer className="rm-actions">
        <Button variant="secondary" size="sm" onClick={async()=>{
          try { await navigator.clipboard.writeText(brief.markdown); notify("Markdown copied"); }
          catch { notify("Couldn’t copy. Select the text above."); }
        }}>Copy Markdown</Button>
        {brief.path && <Button variant="secondary" size="sm" title={brief.path} onClick={()=>{
          if (brief.path) void revealItemInDir(brief.path).catch(()=>notify("Couldn’t show the file in Finder."));
        }}>Show in Finder</Button>}
        <small role="status">{notice}</small>
      </footer>
    </div>}
  </section>;
}
