#!/usr/bin/env node
"use strict";

const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { join, resolve } = require("node:path");
const { homedir } = require("node:os");
const { version } = require("./package.json");

const app = "Agent Crew.app";
const base = "https://github.com/ohadbachner/agent-crew/releases/download/v" + version;
const hashes = {
  aarch64: "46b744ef4c44b909bf21ba1efbca4223bbb9b9ed7177757beef173ba57493adb",
  x64: "7960fc57ac09a61acc84249a7ce47eafb22b673242dd43daec039542bf46aadc",
};

function command(file, args) {
  return execFileSync(file, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 150_000,
  }).trim();
}

function underRosetta() {
  // A translated Node process still needs the Apple silicon application.
  try { return command("/usr/sbin/sysctl", ["-in", "hw.optional.arm64"]) === "1"; }
  catch { return false; }
}

function target(platform, cpu, translated = underRosetta) {
  if (platform !== "darwin" || !["arm64", "x64"].includes(cpu)) {
    throw new Error("Agent Crew requires a Mac with Apple silicon or Intel.");
  }
  return cpu === "arm64" || translated() ? "aarch64" : "x64";
}

function destination(args) {
  if (!args.length) return "/Applications";
  if (args.length === 1 && args[0] === "--user") return join(homedir(), "Applications");
  if (args.length === 2 && args[0] === "--app-dir" && args[1] && !args[1].startsWith("-")) {
    return resolve(args[1]);
  }
  throw new Error("Use --user or --app-dir <folder>. See --help for details.");
}

function download(url, output) {
  command("/usr/bin/curl", [
    "-q", "--fail", "--silent", "--show-error", "--location", "--proto", "=https",
    "--proto-redir", "=https", "--connect-timeout", "15", "--max-time", "120",
    "--max-filesize", "67108864", "--output", output, url,
  ]);
}

function install(folder, arch, fetchFile = download) {
  const path = join(folder, app);
  const present = file => lstatSync(file, { throwIfNoEntry: false });
  if (present(path)) return false;
  mkdirSync(folder, { recursive: true });
  // Stage on the same volume. Never merge into an existing bundle or follow a destination link.
  const scratch = mkdtempSync(join(folder, ".agent-crew-"));
  try {
    const archive = join(scratch, "app.tar.gz");
    fetchFile(base + "/Agent.Crew_" + arch + ".app.tar.gz", archive);
    const digest = createHash("sha256").update(readFileSync(archive)).digest("hex");
    if (digest !== hashes[arch]) throw new Error("Download checksum mismatch. Installation stopped.");
    command("/usr/bin/tar", ["-xzf", archive, "-C", scratch]);
    const staged = join(scratch, app);
    const field = key => command("/usr/bin/plutil", ["-extract", key, "raw", join(staged, "Contents/Info.plist")]);
    if (field("CFBundleIdentifier") !== "com.sizo.agentcrew" || field("CFBundleShortVersionString") !== version) {
      throw new Error("This is not the expected Agent Crew build.");
    }
    command("/usr/bin/codesign", ["--verify", "--deep", "--strict", staged]);
    if (present(path)) return false;
    command("/bin/mv", ["-n", staged, folder]);
    return !present(staged);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function main(args) {
  if (args.includes("--help") || args.includes("-h")) {
    console.log("agent-crew-install [--user | --app-dir <folder>]\nInstall Agent Crew in /Applications, ~/Applications or a folder you choose.\nAn existing copy in that folder is left untouched.");
    return;
  }
  if (args.includes("--version")) return console.log(version);
  const arch = target(process.platform, process.arch);
  const folder = destination(args);
  const path = join(folder, app);
  console.log("Agent Crew " + version + " for " + (arch === "x64" ? "Intel" : "Apple silicon"));
  if (!install(folder, arch)) {
    console.log("Already exists at " + path + ". Nothing changed. Use the app’s built-in updater for a newer version.");
    return;
  }
  console.log("Installed " + path + ". Open it in Finder, then press ⌥⌘J for the side panel.");
  console.log("Apple has not notarized this release. If macOS blocks first launch, see https://agentcrew.space/#first-launch");
}

if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (error) {
    console.error(error.code === "EACCES" || error.code === "EPERM"
      ? "Cannot write to this folder. Try --user to install in your own Applications folder."
      : "Agent Crew installation failed. " + error.message);
    process.exitCode = 1;
  }
}

module.exports = { target, destination, install };
