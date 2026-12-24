import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServer } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

let server, ui, images;
before(async () => {
  globalThis.location = { search: "?mock" };
  server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false },
    esbuild: { jsx: "automatic" }, optimizeDeps: { noDiscovery: true } });
  ui = await server.ssrLoadModule("/src/Rooms.tsx");
  images = await server.ssrLoadModule("/src/RoomImages.tsx");
});
after(async () => { delete globalThis.location; await server?.close(); });

function show(image, paused = false) {
  const member = provider => ({ id: provider, provider, cwd: "/project", task: "", progress: "", files: [], excluded: [] });
  const room = { id: "a", goal: "Check the page", manager: "codex", conflicts: [], paused, notices: 0, pending: null,
    members: [member("codex"), member("claude")],
    entries: [{ id: 7, at: 0, text: "Shared a screenshot.", to: "both", from: "you", kind: "message", delivery: "room", image }] };
  return renderToStaticMarkup(createElement(ui.Mission, { room, agents: [], send: async () => {} }));
}

test("a message shows its screenshot, who opened it and how to remove it", () => {
  const unopened = show({ kind: "image/png", opened_by: [] });
  assert.match(unopened, /Loading screenshot/);
  assert.match(unopened, /Not opened yet/);
  assert.match(unopened, /Remove screenshot/);
  assert.match(show({ kind: "image/png", opened_by: ["claude", "codex"] }), /Opened by Claude Code and Codex/);
  assert.doesNotMatch(show(undefined), /Remove screenshot/);
});

test("removal is available while paused and says when a chat may keep a copy", () => {
  const paused = show({ kind: "image/png", opened_by: [] }, true);
  assert.doesNotMatch(paused, /<button[^>]*disabled=""[^>]*>(?:(?!<\/button>).)*Remove screenshot/);
  assert.match(paused, /<button[^>]*aria-label="Attach a screenshot"[^>]*disabled/);
  const opened = show({ kind: "removed", opened_by: ["codex"] });
  assert.match(opened, /Screenshot removed\. Codex opened it and may keep a copy\./);
  assert.doesNotMatch(opened, /Remove screenshot/);
  assert.doesNotMatch(show({ kind: "removed", opened_by: [] }), /may keep a copy/);
});

test("an unsent image stays with its room and recipient", () => {
  const store = images.createAttachments();
  const first = { url: "data:a", data: "a" }, next = { url: "data:b", data: "b" };
  store.set("a", "claude", first);
  assert.equal(store.get("a", "both"), undefined);
  assert.equal(store.get("b", "claude"), undefined);
  store.set("a", "claude", next);
  store.sent("a", "claude", first);
  assert.equal(store.get("a", "claude"), next);
  store.set("b", "both", first);
  store.retain(new Set(["b"]));
  assert.equal(store.get("a", "claude"), undefined);
  assert.equal(store.get("b", "both"), first);
  store.sent("b", "both", first);
  assert.equal(store.get("b", "both"), undefined);
});

test("large screenshots shrink without changing shape and small ones keep their size", () => {
  assert.deepEqual(images.fit(4000, 1000), [2000, 500]);
  assert.deepEqual(images.fit(800, 600), [800, 600]);
  assert.deepEqual(images.fit(1, 100000), [1, 2000]);
});
