import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const require = createRequire(import.meta.url);
const { install, target, destination } = require("../installer/install.cjs");
const pkg = require("../installer/package.json");
const read = path => readFileSync(path, "utf8");

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), "agent-crew-install-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("native Apple silicon, Rosetta and Intel all choose the right architecture", () => {
  assert.equal(target("darwin", "arm64"), "aarch64");
  assert.equal(target("darwin", "x64", () => true), "aarch64");
  assert.equal(target("darwin", "x64", () => false), "x64");
  assert.throws(() => target("win32", "x64"), /Mac/);
  assert.throws(() => target("linux", "arm64"), /Mac/);
  assert.throws(() => target("darwin", "ia32"), /Mac/);
});

test("install locations are explicit and malformed arguments fail before writing", () => {
  assert.equal(destination([]), "/Applications");
  assert.equal(destination(["--user"]), join(homedir(), "Applications"));
  assert.equal(destination(["--app-dir", "apps with spaces"]), resolve("apps with spaces"));
  for (const args of [["--app-dir"], ["--user", "other"], ["--app-dir", "--user"], ["--force"]]) {
    assert.throws(() => destination(args));
  }
});

test("existing apps and dangling links are untouched, without fetching anything", t => {
  const base = temp(t);
  const folder = join(base, "apps");
  const app = join(folder, "Agent Crew.app");
  mkdirSync(app, { recursive: true });
  writeFileSync(join(app, "sample"), "untouched");
  const never = () => assert.fail("Unexpected download");
  assert.equal(install(folder, "aarch64", never), false);
  assert.equal(read(join(app, "sample")), "untouched");
  symlinkSync(join(base, "missing"), join(base, "Agent Crew.app"));
  assert.equal(install(base, "x64", never), false);
});

test("failed transfers and incorrect hashes leave no partial app", t => {
  const folder = temp(t);
  const release = "https://github.com/ohadbachner/agent-crew/releases/download/v" + pkg.version;
  for (const arch of ["aarch64", "x64"]) {
    assert.throws(() => install(folder, arch, (url, path) => {
      assert.equal(url, release + "/Agent.Crew_" + arch + ".app.tar.gz");
      writeFileSync(path, "invalid");
    }), /checksum mismatch/);
    assert.deepEqual(readdirSync(folder), []);
  }
  assert.throws(() => install(folder, "x64", () => { throw Error("offline"); }), /offline/);
  assert.deepEqual(readdirSync(folder), []);
});

test("the helper ships only its CLI, metadata, license and instructions", t => {
  const folder = temp(t);
  const [packed] = JSON.parse(execFileSync("npm", ["pack", "./installer", "--ignore-scripts", "--json", "--pack-destination", folder], { encoding: "utf8" }));
  assert.deepEqual(packed.files.map(f => f.path).sort(), ["LICENSE", "README.md", "install.cjs", "package.json"]);
  assert.ok(packed.files.find(f => f.path === "install.cjs").mode & 0o111);
  assert.equal(pkg.scripts, undefined);
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.private, true);
  assert.equal(read("installer/LICENSE"), read("LICENSE"));
  const readme = read("README.md");
  const helper = "https://github.com/ohadbachner/agent-crew/releases/download/v" + pkg.version + "/" + packed.filename;
  for (const command of ["npx --yes ", "pnpm dlx ", "bunx agent-crew-mac@", "yarn dlx -p agent-crew-mac@"]) {
    assert.ok(readme.includes(command + helper));
  }
  assert.ok(read("Casks/agent-crew.rb").includes('version "' + pkg.version + '"'));
  assert.ok(readme.includes("brew install --cask ohadbachner/agent-crew/agent-crew"));
});

test("README links to both Mac downloads and existing local guides", () => {
  const readme = read("README.md");
  for (const cpu of ["aarch64", "x64"]) {
    assert.ok(readme.includes("/v" + pkg.version + "/Agent.Crew_" + pkg.version + "_" + cpu + ".dmg"));
  }
  for (const [, file, section] of readme.matchAll(/\]\((docs\/[\w.-]+\.md)(?:#([a-z-]+))?\)/g)) {
    const doc = read(file);
    if (section) assert.ok(doc.toLowerCase().includes("## " + section.replaceAll("-", " ")));
  }
});

test("README dashboard screenshots exist for both color schemes", () => {
  const readme = read("README.md");
  for (const theme of ["light", "dark"]) {
    const file = "docs/board-" + theme + ".png";
    assert.ok(readme.includes((theme === "light" ? "src" : "srcset") + '="' + file + '"'));
    assert.equal(readFileSync(file).subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  }
});
