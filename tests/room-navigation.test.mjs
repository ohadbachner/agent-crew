import assert from "node:assert/strict";
import test from "node:test";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { createServer } from "vite";

test("the panel targets the main window and can reopen the same room or the new-room form", async t => {
  globalThis.window = { crypto: globalThis.crypto };
  globalThis.isTauri = true;
  const server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false },
    optimizeDeps: { noDiscovery: true } });
  t.after(async () => {
    await server.close();
    clearMocks();
    delete globalThis.window;
    delete globalThis.isTauri;
  });

  // Tauri's event mock supports broadcasts but not emitTo. Route targeted calls
  // through the registered callback and check what actually crosses windows.
  const events = [], requests = [];
  let listener;
  mockIPC((cmd, args) => {
    switch (cmd) {
      case "plugin:event|listen":
        listener = args;
        return args.handler;
      case "plugin:event|emit_to":
        assert.deepEqual(args.target, { kind: "AnyLabel", label: "main" });
        assert.deepEqual(listener.target, args.target);
        assert.equal(args.event, listener.event);
        events.push(args.payload);
        window.__TAURI_INTERNALS__.runCallback(listener.handler, { payload: args.payload });
        return;
      case "open_main":
        assert.deepEqual(args, { agent: null });
        events.push("open");
        return;
      case "plugin:event|unlisten":
        assert.equal(args.eventId, listener.handler);
        listener = undefined;
        return;
      default:
        assert.fail(cmd);
    }
  });
  const { listenForRoomRequests, openRoomInDashboard } = await server.ssrLoadModule("/src/api.ts");
  const stop = await listenForRoomRequests(request => requests.push(request));
  const id = "0123456789abcdef";
  for (const room of [id, id, null]) await openRoomInDashboard(room);
  assert.deepEqual(events, [id, "open", id, "open", null, "open"]);
  assert.deepEqual(requests, [{ id }, { id }, { id: null }]);
  assert.notEqual(requests[0], requests[1]);

  for (const payload of ["", " ", { id }, 42]) {
    window.__TAURI_INTERNALS__.runCallback(listener.handler, { payload });
  }
  assert.equal(requests.length, 3);
  await stop();
  assert.equal(listener, undefined);

  const calls = [];
  mockIPC(cmd => { calls.push(cmd); throw Error("unavailable"); });
  await assert.rejects(openRoomInDashboard(id), /unavailable/);
  assert.deepEqual(calls, ["plugin:event|emit_to"]);
});
