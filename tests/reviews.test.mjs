import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let server, ui, messaging;
before(async () => {
  globalThis.location = { search: "?mock" };
  server = await createServer({ configFile: false, server: { middlewareMode: true },
    esbuild: { jsx: "automatic" }, optimizeDeps: { noDiscovery: true } });
  messaging = await server.ssrLoadModule("/src/Messages.tsx");
  ui = await server.ssrLoadModule("/src/Reviews.tsx");
});
after(async () => {
  delete globalThis.location;
  await server?.close();
});

function review(overrides) {
  const request = { id: "req1", session: "session-1", provider: "codex", cwd: "/my project",
    command: "echo <script> && npm test", remainingMs: 41000, ...overrides };
  return renderToStaticMarkup(createElement(ui.Review, { request }));
}

test("the edge and log-only views expose no decisions", () => {
  const edge = renderToStaticMarkup(createElement(ui.Edge));
  assert.match(edge, /Open Agent Crew panel/);
  assert.doesNotMatch(edge, /Approve once|Reject|Send reply/);
  assert.equal(renderToStaticMarkup(createElement(ui.Reviews)), "");
});

test("a command shows its exact scope and escapes content before offering one decision", () => {
  const view = review();
  for (const value of ["Codex", "session-1", "/my project", "echo &lt;script&gt; &amp;&amp; npm test",
    "outside its sandbox", "Approve once", "Reject", "Feedback on rejection", "Use original tool"]) {
    assert.ok(view.includes(value), value);
  }
  assert.doesNotMatch(view, /<script>|Send reply/);
  assert.match(review({ remainingMs: 0 }), /<button[^>]*disabled[^>]*>[^<]*Approve once|disabled=""[^>]*>.*Approve once/s);
});

const agent = { source: "claude", kind: "session", id: "11223344-1111-4444-abcd-112233445566", cwd: "/a", title: "<test>" };

test("messages use a specific root session and never show permission controls", () => {
  for (const source of ["claude", "codex"]) assert.ok(messaging.supportsMessages({ ...agent, source }));
  for (const invalid of [{ id: "recent" }, { kind: "subagent" }, { source: "cursor" }, { cwd: "" }, { cwd: "relative" }]) {
    assert.ok(!messaging.supportsMessages({ ...agent, ...invalid }));
  }
  const drafts = new Map([[agent.source + agent.id + agent.cwd, "Saved draft"]]);
  const view = renderToStaticMarkup(createElement(messaging.MessageComposer, { agent, drafts }));
  assert.match(view, /&lt;test&gt;/);
  assert.match(view, /Saved draft/);
  assert.doesNotMatch(view, /Approve once|Reject|45s|Send reply/);
  assert.doesNotMatch(renderToStaticMarkup(createElement(messaging.MessageComposer,
    { agent: { ...agent, source: "codex" }, drafts })), /Saved draft/);
  assert.equal(messaging.actions.resume.label, "Resume & send");
  assert.match(messaging.actions.resume.hint, /quota/);
  assert.equal(messaging.actions.queue.label, "Queue message");
  assert.equal(messaging.actions.inbox.label, "Send");
});

test("session search combines tool, ID, folder and title independently of dashboard age", () => {
  const saved = { provider: "codex", cwd: "/local/work", title: "Archived project", id: agent.id, updatedAt: 0 };
  const rows = [saved, { ...saved, provider: "claude" }];
  assert.deepEqual(messaging.filterSessions(rows, "work CODEX 5566 project"), [saved]);
  assert.deepEqual(messaging.filterSessions(rows, "missing"), []);
  assert.deepEqual(messaging.filterSessions(rows, ""), rows);
});

test("setup generates only opt-in hooks and never changes provider permissions", () => {
  const command = "exec '/Applications/Agent Crew.app/Contents/MacOS/agent-crew' --permission-hook";
  const base = JSON.parse(ui.hookConfig(command));
  const hook = { type: "command", command, timeout: 55 };
  assert.deepEqual(base, { hooks: { PermissionRequest: [{ matcher: "Bash", hooks: [hook] }] } });
});
