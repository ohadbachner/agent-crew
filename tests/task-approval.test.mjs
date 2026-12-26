import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let server, ui, AutomaticApprovals;
before(async () => {
  globalThis.location = { search: "?mock" };
  server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false },
    esbuild: { jsx: "automatic" }, optimizeDeps: { noDiscovery: true } });
  ui = await server.ssrLoadModule("/src/TaskApproval.tsx");
  ({ AutomaticApprovals } = await server.ssrLoadModule("/src/AutomaticTasks.tsx"));
});
after(async () => { delete globalThis.location; await server?.close(); });
const link = work => ({ app: "devin", automatic: "/project", status: "linked", code: null, lastSeen: 1, sinceEntry: 1,
  work: { revision: "r", listening: false, current: { id: 71, text: "Check the tests", picked: true }, ...work } });
const room = (work, extra) => ({ id: "82c9b2ab55390001", paused: false, members: [], entries: [], links: [link(work)], ...extra });
const render = (view, room) => renderToStaticMarkup(createElement(view, { room, disabled: false, post: async () => true }));

test("Task-wide approval takes a second step that names the app, task and risk", () => {
  const html = open => renderToStaticMarkup(createElement(ui.AllowForTask, { name: "Devin", task: 71, disabled: false, allow: () => {}, open }));
  assert.match(html(false), /aria-label="Allow Devin for task #71"/);
  assert.doesNotMatch(html(false), /Allow every action/);
  for (const text of ["Stop asking for task #71?", "Devin can then run any command", "up to 2 hours",
    "changing or deleting files, also outside its folder", "Cancel", "Allow every action"]) assert.ok(html(true).includes(text), text);
});

test("A request offers once or the whole task", () => {
  const html = render(AutomaticApprovals, room({ permission: { token: "t", detail: "ls", secondsLeft: 60 } }));
  assert.match(html, /aria-label="Allow Devin once"/);
  assert.match(html, /aria-label="Allow Devin for task #71"/);
});

test("An allowed task stays visible with its actions and a way back", () => {
  const work = { allowance: { count: 27, recent: ["git status", "ls <src>"] } };
  const html = render(ui.TaskAllowances, room(work));
  for (const text of ["Not asking · Task #71", "27 actions allowed", "Latest 2", "git status", "ls &lt;src&gt;", "Ask each time", "Stop task"])
    assert.ok(html.includes(text), text);
  assert.equal(render(ui.TaskAllowances, room(work, { paused: true })), "");
  assert.equal(render(ui.TaskAllowances, room({})), "");
});
