import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createServer } from "vite";

test("the panel follows the main Board filter and ignores invalid settings", async (t) => {
  const server = await createServer({ configFile: false, server: { middlewareMode: true }, optimizeDeps: { noDiscovery: true } });
  t.after(() => server.close());
  const { selectedFilter } = await server.ssrLoadModule("/src/status.ts");
  for (const value of ["needs", "failed", "all", "working", "open", null, "invalid", "constructor"]) {
    assert.equal(selectedFilter(value), [null, "invalid", "constructor"].includes(value) ? "open" : value);
  }
});

test("fresh release builds fail without Pro but ordinary setup still builds free views", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "agent-crew-setup-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, "scripts"));
  await mkdir(join(cwd, "src/affect"), { recursive: true });
  await cp("scripts/setup.mjs", join(cwd, "scripts/setup.mjs"));
  await cp("src/fallback", join(cwd, "src/fallback"), { recursive: true });
  const setup = (...args) => execFileSync(process.execPath, ["scripts/setup.mjs", ...args], {
    cwd, env: {}, encoding: "utf8", stdio: "pipe",
  });
  assert.throws(() => setup("--require-pro"), /build secret/);
  assert.match(setup(), /free fallback/);
  assert.throws(() => setup("--require-pro"), /build secret/);
  assert.throws(() => setup("--require-pro", "--fallback"), /require the Pro views/);
});
