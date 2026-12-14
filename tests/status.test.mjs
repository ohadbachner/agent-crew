import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "vite";

const server = await createServer({ configFile: false, server: { middlewareMode: true }, optimizeDeps: { noDiscovery: true } });
const { groupByStatus, trayCounts, filterAgents, flatten, activityText } = await server.ssrLoadModule("/src/status.ts");
await server.close();

const agent = (id, status, children = []) => ({ id, status, children, updatedAt: 1 });
const sessions = [
  agent("finished", "done", [agent("question", "waiting")]),
  agent("running", "active", [agent("error", "failed"), agent("child", "active")]),
  agent("permission", "waiting"),
  agent("quiet", "idle"),
  agent("done", "done"),
];

test("dashboard, panel and tray count agents once and separate failures from questions", () => {
  const counts = trayCounts(groupByStatus(sessions));
  assert.deepEqual(counts, { working: 2, waiting: 2, failed: 1 });
  for (const [filter, ids] of [
    ["working", ["running", "child"]],
    ["needs", ["question", "permission"]],
    ["failed", ["error"]],
  ]) {
    assert.deepEqual(flatten(filterAgents(sessions, filter)).map((a) => a.id), ids);
  }
  assert.deepEqual(trayCounts(groupByStatus([])), { working: 0, waiting: 0, failed: 0 });
});

test("Open retains a completed lead with a pending child and preserves the crew tree", () => {
  assert.deepEqual(filterAgents(sessions, "open"), sessions.slice(0, 4));
  assert.deepEqual(filterAgents(sessions, "all"), sessions);
  assert.equal(flatten(sessions).length, 8);
});

test("Open keeps live Claude sessions between turns without counting them as working", () => {
  const open = { ...agent("desktop", "done"), running: true, source: "claude" };
  const closed = { ...open, id: "closed", running: false };
  const working = { ...open, id: "busy", status: "active" };
  const other = { ...open, id: "other", source: "codex" };
  const all = [open, closed, working, other];
  assert.deepEqual(filterAgents(all, "open"), [open, working]);
  assert.deepEqual(filterAgents(all, "working"), [working]);
  assert.deepEqual(trayCounts(groupByStatus(all)), { working: 1, waiting: 0, failed: 0 });
  assert.deepEqual(filterAgents(all, "needs"), []);
});

test("age never converts a pending request or idle session into another status", () => {
  const pending = { ...agent("q", "waiting"), statusReason: "Waiting for permission", lastActivity: "Running tests" };
  assert.equal(activityText(pending), "Waiting for permission");
  assert.equal(activityText({ ...pending, status: "failed", error: "Failed to build" }), "Failed to build");
  assert.deepEqual(trayCounts(groupByStatus([pending, agent("idle", "idle")])), { working: 0, waiting: 1, failed: 0 });
});
