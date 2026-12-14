import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "vite";

const server = await createServer({ configFile: false, server: { middlewareMode: true }, optimizeDeps: { noDiscovery: true } });
const { findOverlaps } = await server.ssrLoadModule("/src/overlaps.ts");
await server.close();

const agent = (id, files = [], extra = {}) => ({ id, status: "active", repo: "/project", files, children: [], ...extra });

test("one alert per independent pair with every editor and shared file", () => {
  const nested = agent("nested", ["src/a", "src/b", "src/a"], { repo: null });
  const sibling = agent("sibling", ["./src/a"]);
  const a = agent("a", ["src/a"], { children: [agent("child", [], { children: [nested] }), sibling] });
  const b = agent("b", ["src/a"], { children: [agent("other", ["src/b"])] });
  assert.equal(findOverlaps([a]).live.length, 0);
  const { live, history } = findOverlaps([b, a]);
  assert.equal(live.length, 1);
  assert.equal(history.length, 0);
  assert.deepEqual(live[0].sessions, [a, b]);
  assert.deepEqual(live[0].files.map((f) => [f.path, f.editors.map((list) => list.map((e) => e.id))]), [
    ["src/a", [["a", "nested", "sibling"], ["b"]]],
    ["src/b", [["nested"], ["other"]]],
  ]);
  assert.equal(findOverlaps([a, b]).live[0].id, live[0].id);
  assert.equal(findOverlaps([a, b, agent("c", ["src/a"])]).live.length, 3);
});

test("worktree edits match by canonical repository, including children in another checkout", () => {
  const a = agent("a", [], { repo: null, children: [agent("editor", ["dir/../src/a"], { cwd: "/tree/one" })] });
  const b = agent("b", ["src/a"], { cwd: "/tree/two" });
  assert.equal(findOverlaps([a, b]).live.length, 1);
  assert.equal(findOverlaps([a, { ...b, repo: "/another/project" }]).live.length, 0);
  assert.equal(findOverlaps([a, { ...b, repo: null }]).live.length, 0);
});

test("completed sessions move to history unless a descendant is still busy", () => {
  const edit = agent("editor", ["file"]);
  const done = agent("done", [], { status: "done", children: [edit] });
  const b = agent("b", ["file"]);
  assert.equal(findOverlaps([done, b]).live.length, 1);
  edit.status = "done";
  for (const status of ["active", "done"]) {
    const { live, history } = findOverlaps([done, { ...b, status }]);
    assert.equal(live.length, 0);
    assert.equal(history.length, 1);
    assert.deepEqual(history[0].files[0].editors[history[0].sessions.indexOf(done)], [edit]);
  }
});

test("branch warnings stay separate and preserve noise exclusions", () => {
  const files = ["/outside", "../outside", ".claude/a", ".idea/a", ".cursor/a", ".vscode/a", ".codex/a",
    "a/package-lock.json", "yarn.lock", "a/pnpm-lock.yaml", "Cargo.lock", "src/../.claude/test"];
  const sessions = (branch) => ["a","b"].map((id) => agent(id, files, { branch }));
  for (const branch of ["main", "master", null]) assert.equal(findOverlaps(sessions(branch)).live.length, 0);
  const [a, b] = sessions("feature");
  assert.deepEqual(findOverlaps([a, b]).live.map((o) => o.kind), ["branch"]);
  assert.equal(findOverlaps([a, { ...b, status: "done" }]).live.length, 0);
  assert.equal(findOverlaps([a, { ...b, repo: "/other" }]).live.length, 0);
  files.push("src/main.rs");
  assert.deepEqual(findOverlaps([a, b]).live.map((o) => o.kind), ["files", "branch"]);
});

test("an open Claude window with a finished turn does not revive old conflicts", () => {
  const a = agent("live", ["src/file"], { branch: "feature" });
  const b = agent("desktop", ["src/file"], { branch: "feature", source: "claude", running: true, status: "done" });
  const { live, history } = findOverlaps([a, b]);
  assert.equal(live.length, 0);
  assert.equal(history.length, 1);
});
