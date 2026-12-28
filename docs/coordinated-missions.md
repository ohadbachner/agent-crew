# Coordinated missions

In **Manage**, choose a paired chat as manager. Expand **Coordinated mission**, enter the goal, acceptance criteria and constraints, then select workers. Edit assignments are off by default. Optional linked reviews start once per selected app. Select **Allow one read-only correction per selected reviewer** to let the manager send a report back once. A coordinator can distribute work only inside this selection. The ordinary Start work flow remains available outside coordinated missions.

After an update, a chat can reconnect while its client still lists the earlier MCP actions. In this case the **Read only** label means the chat can participate with edits off. The mission protocol uses the existing update action with `file` set to `mission://coordinate` and `reply_to` set to the mission ID. This route requires a connected participant, an owner-started read-only mission and the normal receipt and role checks. Reload the affected client’s MCP tools for edit assignments.

Open **Missions** to review the latest result. Expand a worker to see evidence and the manager’s review. Corrections keep the original task ID and evidence. The same reviewer gets a fresh delivery ID with the original goal, acceptance criteria, constraints and feedback. A new delivery inherits no tool approvals. Use revise with the current task revision and summary only when the linked task ID appears in correctableTasks. A changed connection or restart invalidates unused correction grants.

## Sessions and access

- Use **Use an existing chat** on an open invitation to choose its original Codex or Claude Code session. Confirm the folder and bind the invitation before pasting it in that same chat at a safe checkpoint. A session bound to another crew stays there.
- A route check indicates delivery capability. Only a verified join connects the chat. If delivery is unavailable, reopen the exact session and use the invitation there. Use **Add agent** to invite another named chat, including a second chat from the same provider. The owner starts it separately on the mission.
- Expand an agent to open its installed app or view recent local dialogue. This opens the app without forcing a thread switch. The preview reads at most the last 512 KiB and shows up to 20 text turns. It excludes tool output and stays outside the mission transport.
- The crew sees the shared goal, plans and handoff. Workers should use repository labels and relative artifact paths. A reference does not grant read access. The owner keeps command, provider, merge and installation decisions. A coordinator can clarify work or ask for input through Inbox. A clarification cannot authorize a command.
- Linked apps can review when their connector supports tasks and the owner selected them. A chat listener alone is insufficient. A configured automatic runner can open a local review session. Grok Bot uses the existing automatic pickup routine when configured. Only a task ID goes to the webhook. A successful notification still needs a pickup receipt. Manual fallback is available. No general terminal launcher or credential transfer is involved.

## Protocol and persistence

The optional schema 1 record in the local room store holds the latest mission. The existing room ID plus a monotonic entry ID identifies each mission and task. Seat name and membership epoch refer to the original session in the room, with a local workspace number for each canonical root. The shared record omits raw session IDs, absolute working directories and reusable secrets. Checkpoints and evidence are supplied by participants. The app checks structure and state transitions. The manager must verify the claims.

1. A trusted window issues a separate, expiring receipt to each selected native chat. Each collects its start once. A subsequent check returns the assigned skill, protocol, current record and available next actions. A checkpoint records current goal, dirty state and Git metadata where applicable. The manager only coordinates and reviews.
2. The manager uses `coordinate` with the mission ID in `reply_to` and a JSON command in `text`. Assignment requires the current mission revision, a reconciled worker, a bounded goal and acceptance. Optional stage and sub-crew fields identify responsibility. Sub-crew assignments use the owner's existing roster and report into the parent task board.
3. Task commands require the task ID and its current revision. Only its owner may acknowledge a pending task after all dependencies are accepted. Receipt, evidence and acceptance are separate states. Retrying a pending delivery keeps its ID, advances its revision and allows at most three attempts per instruction. Recheck the record after a lost response.
4. The worker reports a summary, evidence and next step, plus a relative artifact and revision for edits. The manager can request a revision, answer a blocker, escalate to the owner or accept evidence. Completion requires all selected native checkpoints, accepted tasks and a final result with evidence.
5. The store is authoritative. On a contested save, the staged start is discarded before dispatch. The generated MISSION.md is a human-readable handoff. Starting another coordinated mission replaces the current record. Preserve any needed historical evidence before starting another.

## Recovery and integration

On restart, reconnect the original sessions. A manual pause stays paused. Unclaimed receipts and unused review grants expire. Use **Retry start** for a missing receipt. A previously acknowledged task keeps its state. Check its current revision, local edits and artifacts before resuming. Interrupted linked work is blocked until the manager supplies alternate evidence or the owner cancels. **Stop work** suspends coordination. It cannot interrupt an already running command in a provider. **End mission** cancels remaining work.

Dirty checkpoints prohibit edit assignments. Separate simultaneous writers by worktree and branch with a common base, or declare dependencies to serialize work. Integrate one reviewed revision at a time. Cross-repository work needs an explicit interface and joint test evidence. No automatic checkout, stash, merge or install runs here. Worktree isolation reduces conflicts without guaranteeing compatibility.

## Verification

Run `npm run build`, `npm test`, `cargo test --locked --manifest-path src-tauri/Cargo.toml` and `npm run test:providers`. The provider fixtures use installed CLI processes, localhost model scripts and disposable profiles. They exercise transport and permissions. Real account behavior, independent model judgment and quality compared with a solo run require a separate evaluation.
