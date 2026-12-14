import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { build, createServer } from "vite";

// Exercise the real Vite configuration without reading or replacing a developer's snapshot.
async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "agent-crew-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "dev"));
  await writeFile(join(root, "index.html"), "<p>fixture</p>");
  const agent = {
    id: "session-1",
    title: "Fix OHA-161 sk-synthetic-only",
    lastPrompt: "Bearer synthetic-only",
    children: [{ title: "ghp_synthetic-only", events: [{ summary: "API_KEY=synthetic-only" }] }],
    prUrl: "https://example.org/?token=synthetic-only",
    files: ["src/main.ts", "src/sk-synthetic-only/file", "src/sk-synthetic-other/file"],
  };
  await writeFile(join(root, "dev/mock-crew.json"), JSON.stringify([{ agents: [agent] }]));
  return { root, configFile: resolve("vite.config.ts"), logLevel: "silent" };
}

test("development serves a masked snapshot and keeps the raw file private", async (t) => {
  const config = await fixture(t);
  const server = await createServer({ ...config, server: { port: 0, host: "127.0.0.1" } });
  try {
    await server.listen();
    const base = server.resolvedUrls.local[0];
    const response = await fetch(base + "mock-crew.json");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await response.text();
    assert.ok(!body.includes("synthetic"));
    const [project] = JSON.parse(body);
    const [agent] = project.agents;
    assert.equal(agent.id, "session-1");
    assert.equal(agent.title, "Fix OHA-161 ••••");
    assert.equal(agent.prUrl, null);
    assert.equal(agent.files[0], "src/main.ts");
    assert.notEqual(agent.files[1], agent.files[2]);
    assert.equal((await fetch(base + "dev/mock-crew.json")).status, 403);
    await writeFile(join(config.root, "dev/mock-crew.json"), "invalid sk-synthetic-only");
    const invalid = await fetch(base + "mock-crew.json");
    assert.equal(invalid.status, 404);
    assert.ok(!(await invalid.text()).includes("synthetic"));
  } finally {
    await server.close();
  }
});

test("plain and Tauri builds exclude development files", async (t) => {
  const config = await fixture(t);
  const previous = process.env.TAURI_ENV_PLATFORM;
  t.after(() => {
    if (previous === undefined) delete process.env.TAURI_ENV_PLATFORM;
    else process.env.TAURI_ENV_PLATFORM = previous;
  });
  for (const platform of [undefined, "macos"]) {
    if (platform) process.env.TAURI_ENV_PLATFORM = platform;
    else delete process.env.TAURI_ENV_PLATFORM;
    await build(config);
    const dist = join(config.root, "dist");
    assert.deepEqual(await readdir(dist), ["index.html"]);
    assert.ok(!(await readFile(join(dist, "index.html"), "utf8")).includes("synthetic"));
  }
});
