import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServer } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

let server, ui;
before(async () => {
  globalThis.location = { search: "?mock" };
  server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false },
    esbuild: { jsx: "automatic" }, optimizeDeps: { noDiscovery: true } });
  ui = await server.ssrLoadModule("/src/Rooms.tsx");
});
after(async () => { delete globalThis.location; await server?.close(); });

function fixture() {
  return { id: "a", goal: "Check discounts", manager: "codex", paused: false, notices: 2,
    members: [
      { id: "manager", provider: "codex", cwd: "/project", task: "", file: "src/Cart.ts" },
      { id: "worker", provider: "claude", cwd: "/project", task: "Check expiry", file: "src/cart.ts" },
    ],
    entries: [{ id: 7, at: 0, text: "Refunds < 10?", to: "codex", from: "claude", kind: "review", delivery: "codex · queued" }],
    pending: 7 };
}

function show(room) {
  const agents = [{ id: "worker", source: "claude", cwd: "/project", files: ["src/expiry.ts"] }];
  return renderToStaticMarkup(createElement(ui.Mission, { room, agents, send: async () => {} }));
}

test("both tool commands quote the same installed path", () => {
  const commands = ui.instructions("/A Desk/O'Hara/app").split("\n");
  assert.equal(commands.length, 2);
  assert.match(commands[0], /^claude mcp add --scope user agent_crew -- /);
  assert.match(commands[1], /^codex mcp add agent_crew -- /);
  assert.equal(commands[0].split(" -- ")[1], commands[1].split(" -- ")[1]);
  assert.ok(commands[1].endsWith("' --mission-mcp"));
  assert.ok(commands[1].includes("'\\''"));
});

test("show the manager, worker, review, separate edit evidence and overlap", () => {
  const room = fixture();
  const html = show(room);
  for (const text of ["Manager", "Worker", "Review requested from Codex", "Check expiry", "Refunds &lt; 10?",
    "Queued in Codex", "Last edit", "src/expiry.ts", "Plans to edit", "Who should edit"]) assert.ok(html.includes(text), text);
  assert.equal(ui.overlap(room), "src/cart.ts");
  room.members[1].file = "other.ts";
  assert.equal(ui.overlap(room), null);
  assert.doesNotMatch(show(room), /Who should edit/);
});

test("pause blocks sending, queued notices are explained, waiting shows no composer", () => {
  const room = fixture();
  const paused = show({ ...room, paused: true, notices: 8 });
  assert.match(paused, /Sharing paused/);
  assert.match(paused, /Allow 8 more notices/);
  assert.match(paused, /<input[^>]*disabled/);
  room.members.pop();
  const waiting = show(room);
  assert.match(waiting, /Waiting for Claude Code/);
  assert.doesNotMatch(waiting, /Mission message|Refunds/);
});
