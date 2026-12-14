// Free fallback for the affectUI Pro "Agent Board" component (MIT, part of Agent Crew).
// Same props: agents on top, the projects they work on, and what came out of it.
import type { ReactNode } from "react";
import "../fallback/fallback.css";

export type BoardTone = "blue" | "purple" | "teal" | "orange" | "pink" | "green";
export type BoardAgent = { id: string; name: string; logo?: ReactNode; tone?: BoardTone; status?: "working" | "idle" | "failed" };
export type BoardProject = { id: string; name: string; source?: { name: string; logo?: ReactNode }; needs?: { agent?: string; text: string } };
export type BoardOutput = { id: string; name: string; icon?: ReactNode };
export type BoardUpdate = { id: string; agent: string; project: string; text: string; output?: string; ref?: string };
export type AgentBoardProps = {
  agents: BoardAgent[];
  projects: BoardProject[];
  outputs?: BoardOutput[];
  updates: BoardUpdate[];
  onReview?: (project: BoardProject) => void;
  title?: string;
  className?: string;
};

export function AgentBoard({ agents, projects, outputs = [], updates, onReview, title = "Agent board", className }: AgentBoardProps) {
  const byId = new Map(agents.map((a) => [a.id, a]));
  return (
    <section className={["fb", className].filter(Boolean).join(" ")} aria-label={title}>
      <p className="fb-label">Agents</p>
      <div className="fb-row">
        {agents.map((a) => (
          <div key={a.id} className="fb-card" style={{ cursor: "default" }}>
            <div className="fb-head">
              <span className="fb-logo">{a.logo}</span>
              <span className="fb-name">{a.name}</span>
              <span className="fb-status" data-s={a.status ?? "idle"}>
                {a.status === "working" ? "Working" : a.status === "failed" ? "Failed" : "Idle"}
              </span>
            </div>
            <div className="fb-sub">{updates.filter((u) => u.agent === a.id).length} updates</div>
          </div>
        ))}
      </div>

      <p className="fb-label">Where they work</p>
      <div className="fb-row">
        {projects.map((p) => {
          const mine = updates.filter((u) => u.project === p.id);
          const who = [...new Set(mine.map((u) => u.agent))];
          return (
            <div key={p.id} className="fb-card" style={{ cursor: "default" }}>
              <div className="fb-head">
                <span className="fb-logo">{p.source?.logo}</span>
                <span className="fb-name">{p.name}</span>
              </div>
              {p.source && <div className="fb-sub">{p.source.name}</div>}
              <div className="fb-who">
                {who.map((id) => (
                  <span key={id} className="fb-chip" style={{ cursor: "default" }}>
                    <span className="fb-logo" style={{ width: 16, height: 16 }}>
                      {byId.get(id)?.logo}
                    </span>
                    <span>{byId.get(id)?.name ?? id}</span>
                  </span>
                ))}
              </div>
              <ul className="fb-feed">
                {mine.slice(-3).reverse().map((u) => (
                  <li key={u.id}>
                    <span>{u.ref ?? "•"}</span>
                    <span>{u.text}</span>
                  </li>
                ))}
              </ul>
              {p.needs && (
                <div className="fb-needs">
                  {p.needs.agent && <strong>{byId.get(p.needs.agent)?.name ?? p.needs.agent} asks: </strong>}
                  {p.needs.text}
                  {onReview && (
                    <div style={{ marginTop: 6 }}>
                      <button className="fb-btn" onClick={() => onReview(p)}>
                        Review
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {outputs.length > 0 && (
        <>
          <p className="fb-label">What came out of it</p>
          <div className="fb-row">
            {outputs.map((o) => {
              const mine = updates.filter((u) => u.output === o.id);
              return (
                <div key={o.id} className="fb-card" style={{ cursor: "default" }}>
                  <div className="fb-head">
                    <span className="fb-logo">{o.icon}</span>
                    <span className="fb-name">{o.name}</span>
                  </div>
                  <div className="fb-sub">
                    {mine.length}
                    {mine.length ? ` · latest ${mine[mine.length - 1].ref ?? ""}` : ""}
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}
