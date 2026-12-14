import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let server, ui;
before(async () => {
  globalThis.location = { search: "?mock" };
  server = await createServer({ configFile: false, server: { middlewareMode: true },
    esbuild: { jsx: "automatic" }, optimizeDeps: { noDiscovery: true } });
  ui = await server.ssrLoadModule("/src/Reviews.tsx");
});
after(async () => {
  delete globalThis.location;
  await server?.close();
});

function review(overrides) {
  const request = { id: "req1", session: "session-1", provider: "codex", cwd: "/my project",
    command: "echo <script> && npm test", preview: null, remainingMs: 41000, ...overrides };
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

test("follow-ups cannot approve a command and start with sending disabled", () => {
  const view = review({ provider: "claude", command: null, preview: "Fixture complete" });
  assert.match(view, /Fixture complete/);
  assert.match(view, /Follow-up message/);
  assert.match(view, /<button[^>]*disabled[^>]*>.*Send reply/s);
  assert.doesNotMatch(view, /Approve once|Reject|Use original tool/);
});

test("setup generates only opt-in hooks and never changes provider permissions", () => {
  const command = "exec '/Applications/Agent Crew.app/Contents/MacOS/agent-crew' --permission-hook";
  const base = JSON.parse(ui.hookConfig(command, false));
  const hook = { type: "command", command, timeout: 55 };
  assert.deepEqual(base, { hooks: { PermissionRequest: [{ matcher: "Bash", hooks: [hook] }] } });
  assert.deepEqual(JSON.parse(ui.hookConfig(command, true)), {
    hooks: { ...base.hooks, Stop: [{ hooks: [hook] }] },
  });
});
