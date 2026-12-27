import { useState } from "react";
import { Button } from "./affect/button";
import { Face, type Post } from "./WorkspaceDock";
import { participants, planProblem, type Subcrew } from "./Subcrews";
import { agentName, type AgentId } from "./roomTeam";
import type { Branch } from "./crewWorkspaceModel";

// Freeze the reviewed revisions, including the destination, while the dialog is open.
export function CanvasAssignment({
  branch,
  person,
  destination,
  post,
  busy,
  close,
  launch,
}: {
  branch: Branch;
  person: AgentId;
  destination?: number;
  post: Post;
  busy: boolean;
  close: () => void;
  launch: (text: string) => void;
}) {
  const { room, group } = branch;
  const [plans] = useState(() => room.subcrews ?? []);
  const [seat] = useState(() => participants(room).find((p) => p.name === person));
  const options = plans.filter(
    (g) => !g.done && (!group || group.id === g.id || !g.parts.some((p) => p.name === person)),
  );
  const [id, choose] = useState(destination ?? group?.id ?? options[0]?.id ?? 0);
  const target = options.find((g) => g.id === id);
  const current = group?.parts.find((p) => p.name === person);
  const responsibility = (key: number) =>
    plans.find((g) => g.id === key)?.parts.find((p) => p.name === person)?.task ?? current?.task ?? "";
  const [task, change] = useState(() => responsibility(id));
  const [name, rename] = useState("");
  const [goal, describe] = useState("");
  if (!seat || group?.done || room.paused || (id && !target))
    return <p>Choose an active plan and a connected agent.</p>;
  const moving = group && id !== group.id;
  const part = { ...seat, task: task.trim() };
  const next: Subcrew = target
    ? { ...target, parts: [...target.parts.filter((p) => p.name !== person), part] }
    : { id: 0, revision: 0, name: name.trim(), goal: goal.trim(), parts: [part], done: false };
  const problem = planProblem(room, next);
  return (
    <form
      className="canvas-assignment"
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy || problem || !part.task || !next.name || !next.goal) return;
        if (
          await post(room, {
            action: "save_subcrew",
            subcrew: next,
            ...(moving ? { move_from: [group.id, group.revision] as [number, number] } : {}),
          })
        )
          close();
      }}
    >
      <div>
        <Face id={person} />
        <strong>{agentName(room, person)}</strong>
        <span>{group?.name ?? room.goal}</span>
      </div>
      <label>
        Sub-crew
        <select
          aria-label="Sub-crew"
          value={id}
          disabled={busy}
          onChange={(e) => {
            const key = Number(e.target.value);
            choose(key);
            change(responsibility(key));
          }}
        >
          {options.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
          {!group && plans.length < 8 && <option value={0}>+ New sub-crew</option>}
        </select>
      </label>
      {!target && (
        <>
          <label>
            Name
            <input required maxLength={64} value={name} onChange={(e) => rename(e.target.value)} />
          </label>
          <label>
            Goal
            <input required maxLength={240} value={goal} onChange={(e) => describe(e.target.value)} />
          </label>
        </>
      )}
      <label>
        Responsibility
        <input
          required
          placeholder="What should they do?"
          value={task}
          maxLength={240}
          onChange={(e) => change(e.target.value)}
        />
      </label>
      {problem && <p role="alert">{problem}</p>}
      <small>{moving ? group.name + " → " + target?.name + " · " : ""}Shared plan only. No work starts.</small>
      <footer>
        {!moving && (
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => launch(task.trim())}>
            New task…
          </Button>
        )}
        <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={close}>
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={busy || !!problem || !part.task || !next.goal || !next.name}>
          {moving ? "Move agent" : target ? "Save plan" : "Create sub-crew"}
        </Button>
      </footer>
    </form>
  );
}
