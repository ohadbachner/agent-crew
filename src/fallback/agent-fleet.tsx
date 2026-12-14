// Free fallback for the affectUI Pro "Agent Fleet" component (MIT, part of Agent Crew).
// Same props: main agents on the left, the open one's sub-agents on the right.
import { useState, type ReactNode } from "react";
import "../fallback/fallback.css";

export type FleetAgentStatus = "queued" | "running" | "waiting" | "done" | "failed" | "stopped";
export type FleetStep = { title: string; status?: FleetAgentStatus; tool?: ReactNode; took?: number };
export type FleetAgent = {
  id: string;
  name: string;
  task: string;
  model?: string;
  avatar?: ReactNode;
  tools?: ReactNode[];
  status: FleetAgentStatus;
  steps?: FleetStep[];
  ask?: string;
  error?: string;
  cost?: number;
  started?: number;
  ended?: number;
  children?: FleetAgent[];
};
export type AgentFleetProps = {
  agents: FleetAgent[];
  open?: string | null;
  defaultOpen?: string | null;
  onOpenChange?: (id: string | null) => void;
  onSelect?: (agent: FleetAgent) => void;
  title?: string;
  className?: string;
};

const LABEL: Record<FleetAgentStatus, string> = { queued: "Queued", running: "Running", waiting: "Needs you", done: "Done", failed: "Failed", stopped: "Stopped" };
const cost = (a: FleetAgent): number => (a.cost ?? 0) + (a.children ?? []).reduce((s, c) => s + cost(c), 0);

function Row({ a, onClick, open }: { a: FleetAgent; onClick: () => void; open?: boolean }) {
  return (
    <div className="fb-card" data-open={open || undefined} role="button" tabIndex={0} onClick={onClick}>
      <div className="fb-head">
        <span className="fb-logo">{a.avatar}</span>
        <span className="fb-name" title={a.name}>
          {a.name}
        </span>
        <span className="fb-status" data-s={a.status}>
          {LABEL[a.status]}
        </span>
      </div>
      {a.model && <div className="fb-sub">{a.model}</div>}
      <p className="fb-act">{a.error ?? a.task}</p>
      <div className="fb-tools">
        {a.tools?.slice(0, 4).map((t, i) => <span key={i}>{t}</span>)}
        <em style={{ fontStyle: "normal", marginInlineStart: "auto" }}>
          {a.children?.length ? `${a.children.length} sub-agents · ` : ""}${cost(a).toFixed(2)}
        </em>
      </div>
    </div>
  );
}

export function AgentFleet({ agents, open, defaultOpen, onOpenChange, onSelect, title = "Agents", className }: AgentFleetProps) {
  const [own, setOwn] = useState<string | null>(defaultOpen === undefined ? agents[0]?.id ?? null : defaultOpen);
  const cur = open !== undefined ? open : own;
  const pick = (id: string) => {
    const next = cur === id ? null : id;
    setOwn(next);
    onOpenChange?.(next);
  };
  const lead = agents.find((a) => a.id === cur);
  return (
    <section className={["fb", className].filter(Boolean).join(" ")} aria-label={title}>
      <div className="fb-bar">
        <h3>{title}</h3>
        <span className="fb-sum">
          <span>{agents.length} agents</span>
          <span>${agents.reduce((s, a) => s + cost(a), 0).toFixed(0)}</span>
        </span>
      </div>
      <div className="fb-split">
        <div className="fb-list">
          {agents.map((a) => (
            <Row key={a.id} a={a} open={a.id === cur} onClick={() => pick(a.id)} />
          ))}
        </div>
        <div className="fb-list">
          {lead?.children?.length ? (
            lead.children.map((c) => <Row key={c.id} a={c} onClick={() => onSelect?.(c)} />)
          ) : (
            <p className="fb-note">{lead ? "No sub-agents yet" : "Pick an agent to see its sub-agents"}</p>
          )}
        </div>
      </div>
    </section>
  );
}
