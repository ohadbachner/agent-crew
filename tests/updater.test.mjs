import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { createServer } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

let server, updateService, pendingVersion, ui, settings;
before(async () => {
  globalThis.location = { search: "?mock" };
  server = await createServer({ configFile: false, server: { middlewareMode: true },
    esbuild: { jsx: "automatic" }, optimizeDeps: { noDiscovery: true } });
  ({ updateService, pendingVersion } = await server.ssrLoadModule("/src/updateService.ts"));
  ui = await server.ssrLoadModule("/src/Updater.tsx");
  settings = await server.ssrLoadModule("/src/Settings.tsx");
});
after(async () => { delete globalThis.location; await server?.close(); });

function fixture() {
  const states = [];
  const calls = { download: 0, check: 0, install: 0, close: 0, restart: 0 };
  const release = {
    version: "1.2.3", body: "New feature token=example-value",
    close: async () => { calls.close++; },
    download: async report => {
      calls.download++;
      report({ event: "Started", data: { contentLength: 100 } });
      report({ event: "Progress", data: { chunkLength: 40 } });
    },
    install: async () => { calls.install++; },
  };
  const deps = {
    auto: () => false,
    check: async () => { calls.check++; return release; },
    publish: next => states.push(next),
    restartBlock: async () => null,
    restart: async () => { calls.restart++; },
  };
  return { deps, release, calls, states, last: () => states.at(-1), run: updateService(deps) };
}

test("manual checks and repeated install clicks share one handle, with a separate restart", async () => {
  const f = fixture();
  await f.run("install");
  await Promise.all([f.run("check"), f.run("check"), f.run("restart")]);
  assert.equal(f.calls.check, 1);
  assert.equal(f.calls.download, 0);
  assert.equal(f.last().phase, "available");
  assert.doesNotMatch(f.last().notes, /example-value/);
  await Promise.all([f.run("install"), f.run("install"), f.run("check")]);
  assert.equal(f.last().phase, "installed");
  assert.ok(f.states.some(s => s.percent === 40));
  assert.deepEqual(f.calls, { check: 1, install: 1, download: 1, close: 1, restart: 0 });
  f.deps.restartBlock = async () => "Pending reviews";
  await f.run("restart");
  assert.equal(f.last().error, "Pending reviews");
  assert.equal(f.calls.restart, 0);
  f.deps.restartBlock = async () => null;
  await f.run("restart");
  assert.equal(f.calls.restart, 1);
});

test("automatic installation never restarts and honors a change of mind during download", async () => {
  const enabled = fixture();
  enabled.deps.auto = () => true;
  await enabled.run("check");
  assert.equal(enabled.calls.install, 1);
  assert.equal(enabled.calls.restart, 0);
  const cancelled = fixture();
  cancelled.deps.auto = () => true;
  cancelled.release.download = async () => { cancelled.deps.auto = () => false; };
  await cancelled.run("check");
  assert.equal(cancelled.calls.install, 0);
  assert.equal(cancelled.last().phase, "available");
});

test("offline, interrupted and failed updates can recover without running a failed download", async () => {
  const f = fixture();
  const fail = async () => { throw Error("token=example-value"); };
  await f.run("check");
  f.deps.check = fail;
  await f.run("check");
  assert.equal(f.last().phase, "available");
  assert.ok(f.last().error);
  const download = f.release.download, install = f.release.install;
  f.release.download = fail;
  await f.run("install");
  assert.equal(f.calls.install, 0);
  assert.equal(f.last().phase, "available");
  f.release.download = download;
  f.release.install = fail;
  await f.run("install");
  assert.ok(f.last().error);
  assert.doesNotMatch(JSON.stringify(f.states), /example-value/);
  f.release.install = install;
  await f.run("install");
  assert.equal(f.last().phase, "installed");
});

test("a fresh check clears the old handle and reports the current version", async () => {
  const f = fixture();
  await f.run("check");
  f.deps.check = async () => null;
  await f.run("check");
  assert.equal(f.calls.close, 1);
  assert.equal(f.last().phase, "current");
  assert.equal(f.last().version, undefined);
  await f.run("install");
  assert.equal(f.calls.download, 0);
});

test("Settings makes updates opt-in and release notes are accessible without a network request", () => {
  const controls = renderToStaticMarkup(createElement(settings.Settings));
  assert.match(controls, /Check for updates/);
  assert.match(controls, /Linked apps/);
  assert.match(controls, /within 90 seconds/);
  assert.match(controls, /Tests don’t join crews/);
  assert.match(controls, /Pause suspends access/);
  assert.doesNotMatch(controls, /Open a connection guide for setup/);
  assert.match(controls, /Connection guide for Devin/);
  assert.match(controls, /Test connection with Devin/);
  assert.match(controls, /Install updates automatically.*?<input(?:(?!checked).)*?\/>/);
  assert.match(controls, /What’s new/);
  const notes = renderToStaticMarkup(createElement(ui.WhatsNew));
  assert.match(notes, /Drag it up or down the right edge/);
  assert.match(notes, /Anonymous usage sharing is off by default/);
  assert.match(notes, /agentcrew\.space/);
  assert.match(notes, /Daily report/);
  assert.match(notes, /Claude Code or Codex/);
});

test("the package versions and public update feed agree", async () => {
  const load = async file => readFile(file, "utf8");
  const v = JSON.parse(await load("package.json")).version;
  const bundle = JSON.parse(await load("src-tauri/tauri.conf.json"));
  assert.equal(bundle.version, v);
  assert.equal(bundle.bundle.createUpdaterArtifacts, true);
  assert.equal(bundle.plugins.updater.requireSignedVersion, true);
  assert.deepEqual(bundle.plugins.updater.endpoints, ["https://github.com/ohadbachner/agent-crew/releases/latest/download/latest.json"]);
  const lock = JSON.parse(await load("package-lock.json"));
  assert.equal(lock.version, v);
  assert.equal(lock.packages[""].version, v);
  for (const file of ["src-tauri/Cargo.toml", "src-tauri/Cargo.lock"]) {
    assert.ok((await load(file)).includes('name = "agent-crew"\nversion = "' + v + '"'));
  }
});

function notice(status) {
  return renderToStaticMarkup(createElement(ui.UpdateNotice, { status, request() {} }));
}

test("the banner stays through downloads and blocked restarts, and clears on the new build", async () => {
  const f = fixture();
  assert.equal(notice({ phase: "idle" }), "");
  await f.run("check");
  assert.match(notice(f.last()), /Update available.*v1\.2\.3.*Install/);
  await f.run("install");
  for (const s of f.states.filter(s => s.version)) {
    assert.match(notice(s), /Agent Crew update/);
    assert.doesNotMatch(notice(s), /Dismiss|Close/);
    if (s.percent === 40) assert.match(notice(s), /Downloading 40%/);
    if (s.phase === "installing") assert.match(notice(s), /Installing update/);
  }
  f.deps.restartBlock = async () => "Finish your pending reviews before restarting.";
  await f.run("restart");
  assert.equal(f.calls.restart, 0);
  assert.match(notice(f.last()), /Restart to finish.*pending reviews.*Restart/);
  assert.equal(pendingVersion(f.last().version, "1.2.3"), undefined);
  assert.equal(pendingVersion("1.2.3", "1.2.4"), undefined);
  assert.equal(pendingVersion("1.2.10", "1.2.9"), "1.2.10");
  for (const bad of [null, 123, "1.2.3junk", "1.2.3.4", "https://example.org"]) {
    assert.equal(pendingVersion(bad, "1.0.0"), undefined);
  }
});

test("offline relaunch keeps the reminder and requires a fresh native check", async () => {
  const f = fixture();
  const run = updateService(f.deps, "1.2.3");
  const check = f.deps.check;
  f.deps.check = async () => { throw new Error("offline"); };
  await run("check");
  assert.match(notice(f.states[0]), /Checking for updates.*v1\.2\.3/);
  assert.match(notice(f.last()), /v1\.2\.3.*connection.*Retry/);
  await run("install");
  await run("restart");
  assert.equal(f.calls.download + f.calls.install + f.calls.restart, 0);
  f.deps.check = check;
  await run("check");
  assert.match(notice(f.last()), /Install/);
  f.release.download = async () => { throw new Error("offline"); };
  await run("install");
  assert.match(notice(f.last()), /couldn’t be installed.*Retry/);
  f.deps.check = async () => null;
  await run("check");
  assert.equal(notice(f.last()), "");
});
