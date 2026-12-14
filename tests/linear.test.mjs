import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "vite";

const server = await createServer({ configFile: false, server: { middlewareMode: true }, optimizeDeps: { noDiscovery: true } });
const { issueIdOf, boardUpdates, members } = await server.ssrLoadModule("/src/issueMatch.ts");
await server.close();

test("the current branch and latest prompt take precedence over old session references", () => {
  const old = { title: "OHA-160", issueIds: ["OHA-161"], lastPrompt: "Work on OHA-163" };
  assert.equal(issueIdOf({ ...old, branch: "codex/oha-165-linear-matching" }), "OHA-165");
  assert.equal(issueIdOf(old), "OHA-163");
  assert.equal(issueIdOf({ ...old, lastPrompt: "Keep going" }), "OHA-161");
  assert.equal(issueIdOf({ title: "GPT-5 and OHA-163" }), "OHA-163");
  assert.equal(issueIdOf({ title: "UTF-8 • SHA-256 • PR-123" }), null);
});

test("project identifiers never become issue matches or hide a real issue", () => {
  assert.equal(issueIdOf({ title: "Open P-ENG-15" }), null);
  assert.equal(issueIdOf({ branch: "codex/p-eng-15", lastPrompt: "See P-ENG-15, then ENG-166" }), "ENG-166");
  assert.equal(issueIdOf({ lastPrompt: "Update P-ENG-15", issueIds: ["ENG-165"] }), "ENG-165");
  assert.equal(issueIdOf({ branch: "codex/app-eng-15" }), "ENG-15");
});

test("a session can contribute a PR, an issue and edits across multiple areas without duplicate output counts", () => {
  const agent = { id: "a", title: "Multiple files", source: "codex", repo: "/sample", updatedAt: 100,
    files: ["app/a.ts", "lib/b.ts"], prNumber: 14, children: [] };
  const issues = new Map([["a", { identifier: "OHA-163" }]]);
  const updates = boardUpdates([["app", [agent]], ["lib", [agent]]], issues);
  assert.deepEqual(updates.map((u) => u.ref).filter(Boolean).sort(), ["#14", "2 files", "OHA-163"]);
  assert.equal(new Set(updates.map((u) => u.id)).size, updates.length);
  assert.equal(new Set(updates.map((u) => u.project)).size, 2);
});

test("nested children contribute their own issues and shared IDs are counted once", () => {
  const a = { id: "a", files: [], source: "claude", title: "Editor", updatedAt: 1, children: [] };
  const child = { ...a, id: "c", children: [{ ...a, id: "d" }] };
  const parent = { ...a, children: [child] };
  const issues = new Map([["c", { identifier: "OHA-163" }], ["d", { identifier: "OHA-163" }]]);
  assert.deepEqual(members([parent]).map((a) => a.id), ["a", "c", "d"]);
  const updates = boardUpdates([["app", [parent]]], issues);
  assert.equal(updates.filter((u) => u.output === "issues").length, 1);
});
