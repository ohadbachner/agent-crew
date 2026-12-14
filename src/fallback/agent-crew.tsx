// Free fallback for the affectUI Pro "Agent Crew" component (MIT, part of Agent Crew).
// Same props, simpler look: a lead card and its sub-agents as an indented tree.
import { useEffect, useRef, useState, type ReactNode } from "react";
import "../fallback/fallback.css";

export type CrewStatus = "active" | "idle" | "paused" | "waiting" | "done" | "failed";
export type CrewAgent = {
  id: string;
  name: string;
  status: CrewStatus;
  model?: string;
  activity?: string;
  context?: number;
  contextLimit?: number;
  tools?: { logo: ReactNode; name: string }[];
  last?: { from: string; text: string };
  task?: string;
  started?: number;
  ended?: number;
  cost?: number;
  modelLogo?: ReactNode;
  logo?: ReactNode;
  children?: CrewAgent[];
};
export type CrewProject = { id: string; name: string; working?: number; needsYou?: number };
export type CrewHandoff = { id: string; from: string; to: string; label?: string };
export type AgentCrewProps = {
  root: CrewAgent;
  handoffs?: CrewHandoff[];
  title?: string;
  projects?: CrewProject[];
  project?: string;
  onProjectChange?: (id: string) => void;
  onSelect?: (agent: CrewAgent) => void;
  className?: string;
};

const LABEL: Record<CrewStatus, string> = { active: "Working", idle: "Idle", paused: "Paused", waiting: "Needs you", done: "Done", failed: "Failed" };
const walk = (a: CrewAgent): CrewAgent[] => [a, ...(a.children ?? []).flatMap(walk)];

export function AgentCrew({ root, handoffs = [], title = "Agents", projects, project, onProjectChange, onSelect, className }: AgentCrewProps) {
  const [open, setOpen] = useState<string | null>(null);
  const [flash, setFlash] = useState<Set<string>>(new Set());
  const seen = useRef<Set<string> | null>(null);

  // New handoffs light up the card they reach (the ones there on mount don't)
  useEffect(() => {
    if (!seen.current) {
      seen.current = new Set(handoffs.map((h) => h.id));
      return;
    }
    const fresh = handoffs.filter((h) => !seen.current!.has(h.id));
    fresh.forEach((h) => seen.current!.add(h.id));
    if (!fresh.length) return;
    setFlash(new Set(fresh.map((h) => h.to)));
    const t = setTimeout(() => setFlash(new Set()), 1300);
    return () => clearTimeout(t);
  }, [handoffs]);

  const all = walk(root);
  const working = all.filter((a) => a.status === "active").length;
  const waiting = all.filter((a) => a.status === "waiting").length;

  const failed = all.filter((a) => a.status === "failed").length;

  const card = (a: CrewAgent): ReactNode => {
    const pct = Math.round((a.context ?? 0) * 100);
    return (
      <div key={a.id}>
        <div
          className="fb-card"
          data-flash={flash.has(a.id) || undefined}
          role="button"
          tabIndex={0}
          onClick={() => {
            setOpen(open === a.id ? null : a.id);
            onSelect?.(a);
          }}
        >
          <div className="fb-head">
            <span className="fb-logo">{a.logo ?? a.modelLogo}</span>
            <span className="fb-name" title={a.name}>
              {a.name}
            </span>
            <span className="fb-status" data-s={a.status}>
              {LABEL[a.status]}
            </span>
          </div>
          {a.model && <div className="fb-sub">{a.model}</div>}
          {a.activity && <p className="fb-act">{a.activity}</p>}
          {a.context != null && (
            <div className="fb-ctx" title={`context ${pct}%`}>
              <i style={{ width: `${pct}%` }} data-hot={pct >= 80 || undefined} />
            </div>
          )}
          {(a.tools?.length || a.last) && (
            <div className="fb-tools">
              {a.tools?.slice(0, 5).map((t) => (
                <span key={t.name} title={t.name}>
                  {t.logo}
                </span>
              ))}
              {a.last && (
                <em style={{ fontStyle: "normal", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  ↳ {a.last.from}: {a.last.text}
                </em>
              )}
            </div>
          )}
          {open === a.id && (a.task || a.cost != null) && (
            <div className="fb-details">
              {a.task}
              {a.cost != null && `\n\nCost so far: $${a.cost.toFixed(2)}`}
            </div>
          )}
        </div>
        {a.children?.length ? <div className="fb-kids">{a.children.map(card)}</div> : null}
      </div>
    );
  };

  return (
    <section className={["fb", className].filter(Boolean).join(" ")} aria-label={title}>
      <div className="fb-bar">
        {projects?.length ? (
          <select value={project ?? projects[0].id} onChange={(e) => onProjectChange?.(e.target.value)} aria-label="Project">
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
                {p.working ? ` · ${p.working} working` : ""}
                {p.needsYou ? ` · ${p.needsYou} need you` : ""}
              </option>
            ))}
          </select>
        ) : (
          <h3>{title}</h3>
        )}
        <span className="fb-sum">
          {working > 0 && <span className="run">{working} working</span>}
          {waiting > 0 && <span className="wait">{waiting} need you</span>}
          {failed > 0 && <span>{failed} failed</span>}
          <span>{all.length} agents</span>
        </span>
      </div>
      <div className="fb-tree">{card(root)}</div>
    </section>
  );
}
