// Free fallback for the affectUI Pro "Agent Lanes" component (MIT, part of Agent Crew).
// Same props: a lane per agent, its tasks as blocks along the last `span` of time.
import { useEffect, useState, type ReactNode } from "react";
import "../fallback/fallback.css";

export type LaneAgent = { id: string; name: string; model?: string; avatar?: ReactNode };
export type LaneTaskStatus = "done" | "running" | "waiting" | "failed";
export type LaneTask = {
  id: string;
  agentId: string;
  title: string;
  status: LaneTaskStatus;
  start: number | Date;
  end?: number | Date;
  handoffTo?: string;
  ask?: string;
  summary?: string[];
  tools?: ReactNode[];
};
export type AgentLanesProps = {
  agents: LaneAgent[];
  tasks: LaneTask[];
  span?: number;
  now?: number;
  onApprove?: (task: LaneTask) => void;
  onReject?: (task: LaneTask) => void;
  onOpen?: (task: LaneTask) => void;
  title?: string;
  className?: string;
};

const ms = (t: number | Date) => (t instanceof Date ? t.getTime() : t);

export function AgentLanes({ agents, tasks, span = 30 * 60_000, now: nowProp, onApprove, onOpen, title = "Agents", className }: AgentLanesProps) {
  const [clock, setClock] = useState(Date.now());
  useEffect(() => {
    if (nowProp !== undefined) return;
    const t = setInterval(() => setClock(Date.now()), 5000);
    return () => clearInterval(t);
  }, [nowProp]);
  const now = nowProp ?? clock;
  const from = now - span;
  const x = (t: number) => `${Math.max(0, Math.min(100, ((t - from) / span) * 100))}%`;
  const running = tasks.filter((t) => t.status === "running").length;
  const waiting = tasks.filter((t) => t.status === "waiting").length;

  return (
    <section className={["fb", className].filter(Boolean).join(" ")} aria-label={title}>
      <div className="fb-bar">
        <h3>{title}</h3>
        <span className="fb-sum">
          {running > 0 && <span className="run">{running} running</span>}
          {waiting > 0 && <span className="wait">{waiting} need you</span>}
        </span>
      </div>
      <div className="fb-lanes">
        {agents.map((a) => (
          <div key={a.id} className="fb-lane">
            <div>
              <span className="fb-logo">{a.avatar}</span>
              <span style={{ minWidth: 0 }}>
                <div className="fb-name">{a.name}</div>
                {a.model && <div className="fb-sub">{a.model}</div>}
              </span>
            </div>
            <div className="fb-track">
              {tasks
                .filter((t) => t.agentId === a.id && ms(t.end ?? now) >= from)
                .map((t) => {
                  const s = Math.max(ms(t.start), from);
                  const e = ms(t.end ?? now);
                  return (
                    <button
                      key={t.id}
                      className="fb-block"
                      data-s={t.status}
                      title={[t.title, t.ask, ...(t.summary ?? [])].filter(Boolean).join("\n")}
                      style={{ left: x(s), width: `calc(${x(e)} - ${x(s)})` }}
                      onClick={() => (t.status === "waiting" ? onApprove?.(t) : onOpen?.(t))}
                    >
                      {t.title}
                    </button>
                  );
                })}
              <span className="fb-now" />
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
