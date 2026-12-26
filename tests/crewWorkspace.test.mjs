import assert from "node:assert/strict";
import { before, after, test } from "node:test";
import { createServer } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

let server, model, Workspace;
before(async () => {
  globalThis.location = { search: "?mock" };
  server = await createServer({
    configFile: false,
    server: { middlewareMode: true, hmr: false },
    esbuild: { jsx: "automatic" },
    optimizeDeps: { noDiscovery: true },
  });
  model = await server.ssrLoadModule("/src/crewWorkspaceModel.ts");
  Workspace = (await server.ssrLoadModule("/src/CrewWorkspace.tsx")).CrewWorkspace;
});
after(async () => {
  delete globalThis.location;
  await server?.close();
});
function fixture(id) {
  return {
    id,
    goal: "Same name",
    manager: "codex",
    members: ["codex", "claude"].map((provider) => ({
      id: id + provider,
      provider,
      cwd: "/a",
      files: [],
      since: 0,
      task: "",
      progress: "",
    })),
    links: [],
    conflicts: [],
    entries: [],
    subcrews: [1, 2].map((n) => ({
      id: n,
      revision: n,
      name: "Plan " + n,
      goal: "Check " + id + n,
      done: false,
      parts: [{ name: "codex", since: 0, task: "Read" }],
    })),
  };
}
function tree(rooms, parents = {}) {
  return model.tree(rooms, [], [], model.layoutFrom(JSON.stringify({ parents })));
}
test("room and group IDs separate identical names and plan numbers", () => {
  const a = fixture("a"),
    b = fixture("b");
  const all = tree([a, b]);
  assert.equal(model.jobs(all).length, 4);
  assert.equal(model.scopes(all).length, 2);
  a.subcrews[0].done = true;
  const updated = tree([a, b]);
  assert.equal(model.jobs(model.subtree(updated, "r/a")).filter((j) => j.state === "Done").length, 1);
  assert.equal(model.jobs(model.subtree(updated, "r/b")).filter((j) => j.state === "Done").length, 0);
  assert.equal(model.subtree(updated, "r/missing").length, 0);
});
test("local groups preserve the selected parent even when a child appears earlier", () => {
  const rooms = [fixture("a"), fixture("b")];
  const nodes = tree(rooms, { "r/a/g/1": "r/a/g/2", "r/b/g/1": "r/a/g/1", "r/b": "r/a" });
  const sub = model.subtree(nodes, "r/a/g/2");
  assert.equal(sub.length, 2);
  assert.equal(model.scopes(sub)[0].key, "r/a/g/2");
  assert.equal(model.scopes(sub)[0].people.length, 1);
  assert.equal(model.subtree(nodes, "r/a").length, 6);
  assert.equal(nodes.find((n) => n.key === "r/b/g/1").parent, "r/b");
  assert.equal(model.subtree(tree([rooms[1]], { "r/b": "r/a" }), "r/b").length, 3);
});
test("broken layouts and circular links cannot hide a room or loop forever", () => {
  assert.deepEqual(model.layoutFrom("{"), model.layoutFrom(null));
  const nodes = tree([fixture("a"), fixture("b")], { "r/a": "r/b", "r/b": "r/a", "r/a/g/2": "r/a/g/2" });
  assert.equal(nodes.filter((n) => !n.parent).length, 1);
  for (const n of nodes) assert.equal(model.lineage(nodes, n.key)[0].parent, "");
  const layout = model.layoutFrom(
    JSON.stringify({
      prerequisites: { "r/a": "r/b", "r/b": "r/c", "r/c": "r/a" },
      positions: { "r/a": [0, "bad"] },
    }),
  );
  assert.equal(model.validDependency(layout, "r/c", "r/a"), false);
  assert.equal(layout.prerequisites["r/c"], undefined);
  assert.deepEqual(layout.positions, {});
});
test("only parent broadcasts and current members’ shared entries appear in a plan", () => {
  const a = fixture("a");
  a.entries = [
    { id: 1, kind: "message", from: "you", to: "both", text: "Public" },
    { id: 2, kind: "message", from: "you", to: "codex", text: "Private" },
    { id: 3, kind: "reply", from: "codex", to: "you", text: "Private answer" },
    { id: 4, kind: "say", from: "codex", to: "claude", text: "Peer" },
    { id: 5, kind: "update", from: "claude", to: "both", text: "Other seat" },
  ].map((e) => ({ ...e, at: e.id }));
  const plan = tree([a])[1];
  assert.deepEqual(model.recipients(plan), ["codex"]);
  assert.deepEqual(
    model.sharedFeed([plan]).map((e) => e.entry.id),
    [1, 4],
  );
  const html = renderToStaticMarkup(createElement(Workspace, { rooms: [a], agents: [] }));
  assert.match(html, /Workspace overview/);
  assert.match(html, /Peer/);
  assert.doesNotMatch(html, /Private answer/);
  a.members[0].since = 6;
  const changed = tree([a])[1];
  assert.deepEqual(model.recipients(changed), []);
  assert.deepEqual(model.sharedFeed([changed]), []);
});
test("reviews, active work and linked chats stay bound to the correct room", () => {
  const a = fixture("a"),
    b = fixture("b");
  a.members[1].task = "Run tests";
  a.links = [
    {
      app: "devin",
      lastSeen: 10,
      chatSince: 1,
      sinceEntry: 1,
      status: "linked",
      work: { permission: { detail: "test" } },
    },
  ];
  a.subcrews[0].parts.push({ name: "devin", since: 1, task: "Verify" });
  const nodes = tree([a, b]);
  const req = { id: "test", provider: "codex", session: "acodex", cwd: "/a" };
  assert.equal(model.tickets(nodes, [req]).length, 2);
  assert.equal(model.tickets(model.subtree(nodes, "r/b"), [req]).length, 0);
  assert.deepEqual(model.recipients(nodes[1]), ["codex"]);
  assert.equal(model.jobs(nodes).filter((j) => j.owner === "claude").length, 1);
  assert.equal(model.jobs([nodes[1]]).length, 1);
});
