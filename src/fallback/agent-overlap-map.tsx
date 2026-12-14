// Free fallback for the affectUI Pro "Agent Overlap Map" component (MIT, part of Agent Crew).
// Same props: the open conflicts, most urgent first, with the agents involved.
import type { ReactNode } from "react";
import "../fallback/fallback.css";

export type OverlapPerson = { id: string; name: string; note?: string };
export type OverlapSide = { personId: string; agentName: string; harness?: string };
export type OverlapConflict = { id: string; label: string; title: string; severity: "high" | "medium" | "low"; sides: OverlapSide[] };
export type OverlapHarness = { name?: string; logo?: ReactNode };
export type AgentOverlapMapProps = {
  people: OverlapPerson[];
  conflicts: OverlapConflict[];
  harnesses?: Record<string, OverlapHarness>;
  onSelectPerson?: (id: string | null) => void;
  onSelectConflict?: (id: string | null) => void;
  title?: string;
  className?: string;
};

const RANK = { high: 0, medium: 1, low: 2 } as const;
const WORD = { high: "Needs a decision", medium: "Heads-up", low: "Minor" } as const;

export function AgentOverlapMap({ people, conflicts, harnesses = {}, onSelectPerson, title = "Agent overlaps", className }: AgentOverlapMapProps) {
  const byId = new Map(people.map((p) => [p.id, p]));
  const involved = new Set(conflicts.flatMap((c) => c.sides.map((s) => s.personId)));
  const inSync = people.filter((p) => !involved.has(p.id));
  return (
    <section className={["fb", className].filter(Boolean).join(" ")} aria-label={title}>
      <div className="fb-bar">
        <h3>{title}</h3>
        <span className="fb-sum">
          <span>{conflicts.length} overlaps</span>
        </span>
      </div>
      <div className="fb-conf">
        {[...conflicts]
          .sort((a, b) => RANK[a.severity] - RANK[b.severity])
          .map((c) => (
            <div key={c.id} className="fb-card">
              <div className="fb-head">
                <span className="fb-sev" data-s={c.severity}>
                  {c.label} · {WORD[c.severity]}
                </span>
              </div>
              <p className="fb-act">{c.title}</p>
              <div className="fb-who">
                {c.sides.map((s) => (
                  <button key={`${s.personId}-${s.agentName}`} className="fb-chip" onClick={() => onSelectPerson?.(s.personId)} title={byId.get(s.personId)?.note}>
                    <span className="fb-logo" style={{ width: 16, height: 16 }}>
                      {s.harness ? harnesses[s.harness]?.logo : null}
                    </span>
                    <span>
                      {(byId.get(s.personId)?.name ?? s.personId).replace(/ /g, " ")} · {s.agentName}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          ))}
      </div>
      {inSync.length > 0 && <p className="fb-note">In sync: {inSync.map((p) => p.name.replace(/ /g, " ")).join(", ")}</p>}
    </section>
  );
}
