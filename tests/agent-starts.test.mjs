import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let server, AgentStarts, AutomaticApprovals;
before(async () => {
  globalThis.location = { search: "?mock" };
  server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false },
    esbuild: { jsx: "automatic" }, optimizeDeps: { noDiscovery: true } });
  ({ AgentStarts } = await server.ssrLoadModule("/src/AgentStarts.tsx"));
  ({ AutomaticApprovals } = await server.ssrLoadModule("/src/AutomaticTasks.tsx"));
});
after(async () => { delete globalThis.location; await server?.close(); });
const link = (app, automatic = "/project", work = {}) => ({ app, automatic, status: "linked", code: null, lastSeen: 1, sinceEntry: 1,
  work: { revision: "r", listening: false, current: null, ...work } });
const room = extra => ({ id: "82c9b2ab55390001", paused: false, entries: [], agent_starts: null,
  members: [{ provider: "codex" }, { provider: "claude" }, { provider: "claude", name: "claude-2" }],
  links: [link("devin"), link("antigravity")], ...extra });
const render = (view, room) => renderToStaticMarkup(createElement(view, { room, disabled: false, post: async () => true }));

test("Agent starts are off and name exactly who can start whom", () => {
  const html = render(AgentStarts, room());
  assert.match(html, /Codex and Claude can give tasks to Devin and Antigravity/);
  assert.match(html, /Only you start their tasks/);
  assert.doesNotMatch(html, /checked|Reset/);
  const one = render(AgentStarts, room({ links: [link("devin"), link("antigravity", null)] }));
  assert.match(one, /can give tasks to Devin</);
});

test("The limit stays visible and only the user can reset it", () => {
  const full = render(AgentStarts, room({ agent_starts: 10 }));
  assert.match(full, /checked/);
  assert.match(full, /10 of 10 starts left. You still answer their approval requests./);
  assert.doesNotMatch(full, /Reset/);
  const none = render(AgentStarts, room({ agent_starts: 0 }));
  assert.match(none, /No starts left/);
  assert.match(none, /Reset to 10/);
});

test("The switch hides where agents could not use it but can always be turned off", () => {
  assert.equal(render(AgentStarts, room({ chat_only: true })), "");
  assert.equal(render(AgentStarts, room({ members: [] })), "");
  assert.equal(render(AgentStarts, room({ links: [link("devin", null)] })), "");
  assert.match(render(AgentStarts, room({ links: [], agent_starts: 4 })), /checked/);
});

test("An approval says which agent gave the task", () => {
  const ask = by => render(AutomaticApprovals, room({ links: [link("devin", "/project", {
    current: { id: 71, text: "Check the tests", picked: true, by }, permission: { token: "t", detail: "ls", secondsLeft: 60 } })] }));
  assert.match(ask("codex"), /Task #71 from Codex/);
  assert.doesNotMatch(ask("you"), /Task #71 from/);
});
