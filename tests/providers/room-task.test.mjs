// Can the user's answer in Agent Crew decide whether a room task starts?
// Opt in with npm run test:providers. Real CLI processes, no real model or account.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { model } from "./model.mjs";

const task = { action: "start", reply_to: 7, text: "Fix the checkout total" };
const tool = "mcp__agent_crew__mission";
const server = join(import.meta.dirname, "room-task-server.mjs");
const lines = file => existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").map(l => JSON.parse(l)) : [];

function fixture(t, provider, answer) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "agent-crew-task-")));
  const children = [];
  t.after(async () => {
    for (const child of children) {
      if (child.exitCode != null || child.signalCode != null) continue;
      const closed = once(child, "close");
      child.kill("SIGKILL");
      await closed;
    }
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5 });
  });
  // Do not inherit credentials or user configuration.
  const env = {
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: cwd, TMPDIR: cwd, CODEX_HOME: cwd, CLAUDE_CONFIG_DIR: cwd,
    NO_PROXY: "127.0.0.1", HTTPS_PROXY: "http://127.0.0.1:1", HTTP_PROXY: "http://127.0.0.1:1",
    DISABLE_AUTOUPDATER: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_TELEMETRY: "1",
  };
  const executable = execFileSync("/usr/bin/which", [provider], { encoding: "utf8" }).trim();
  const run = args => {
    const child = spawn(executable, args, { cwd, env, timeout: 50_000, killSignal: "SIGKILL" });
    children.push(child);
    child.stderr.resume();
    return child;
  };
  // Waits like a person would, then answers. "none" leaves the normal prompt.
  const decision = { allow: { behavior: "allow" }, deny: { behavior: "deny", message: "Declined in the room" } }[answer];
  const output = decision && JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision } });
  writeFileSync(join(cwd, "hook.cjs"), `
    const fs = require("node:fs");
    fs.appendFileSync(__dirname + "/asked.jsonl", JSON.stringify(JSON.parse(fs.readFileSync(0, "utf8"))) + "\\n");
    ${output ? `setTimeout(() => console.log(${JSON.stringify(output)}), 1000);` : ""}
  `);
  const hooks = { PermissionRequest: [{ matcher: tool, hooks: [
    { type: "command", command: `exec '${process.execPath}' '${join(cwd, "hook.cjs")}'` }] }] };
  return { cwd, env, run, hooks, mcp: { command: process.execPath, args: [server, join(cwd, "ran.jsonl")] } };
}

async function claude({ run, env, hooks, mcp }, url, mode) {
  Object.assign(env, { ANTHROPIC_BASE_URL: url, ANTHROPIC_API_KEY: "local-test-only" });
  const child = run(["-p", "Check the room", "--no-session-persistence", "--strict-mcp-config",
    "--mcp-config", JSON.stringify({ mcpServers: { agent_crew: mcp } }),
    "--settings", JSON.stringify({ permissions: { ask: [tool] }, hooks }),
    "--permission-mode", mode, "--model", "claude-sonnet-4-6"]);
  child.stdin.end();
  child.stdout.resume();
  await once(child, "close");
}

async function codex({ cwd, run, hooks, mcp }, url, mode) {
  const code = mode === "code", config = join(cwd, "config.toml");
  writeFileSync(join(cwd, "hooks.json"), JSON.stringify({ hooks }));
  writeFileSync(config, `model = "${code ? "gpt-6-astra" : "gpt-5.4"}"
features.code_mode = ${code}
model_provider = "fixture"
[model_providers.fixture]
name = "fixture"
base_url = "${url}/v1"
wire_api = "responses"
[mcp_servers.agent_crew]
command = ${JSON.stringify(mcp.command)}
args = ${JSON.stringify(mcp.args)}
required = true
[mcp_servers.agent_crew.tools.mission]
approval_mode = "prompt"
`);
  const session = async receive => {
    const child = run(["app-server", "--stdio"]);
    const send = value => child.stdin.write(JSON.stringify(value) + "\n");
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "crew_fixture", title: "Fixture", version: "0.1.0" },
      capabilities: { experimentalApi: true } } });
    for await (const line of createInterface({ input: child.stdout })) {
      const message = JSON.parse(line);
      if (!message.method && message.id === 1) send({ method: "initialized", params: {} });
      receive(message, send, () => child.stdin.end());
    }
  };
  // Only this generated hook in the disposable CODEX_HOME is trusted.
  await session((m, send, end) => {
    if (m.method) return;
    if (m.id === 1) send({ id: 2, method: "hooks/list", params: { cwds: [cwd] } });
    if (m.id !== 2) return;
    const [{ key, currentHash }] = m.result.data[0].hooks;
    writeFileSync(config, `\n[hooks.state.${JSON.stringify(key)}]\ntrusted_hash = ${JSON.stringify(currentHash)}\n`, { flag: "a" });
    end();
  });
  const prompts = [];
  await session((m, send, end) => {
    if (m.method === "turn/completed") end();
    else if (m.method && m.id != null) {
      prompts.push(m.method);
      send({ id: m.id, result: { action: "decline", content: null } });
    } else if (!m.method && m.id === 1) {
      send({ id: 2, method: "thread/start", params: { cwd, approvalPolicy: "on-request", sandbox: "read-only", ephemeral: true } });
    } else if (!m.method && m.id === 2) {
      send({ id: 3, method: "turn/start", params: { threadId: m.result.thread.id, input: [{ type: "text", text: "Check the room" }] } });
    }
  });
  return prompts;
}

for (const [provider, mode, answer] of [
  ["claude", "default", "allow"], ["claude", "default", "deny"], ["claude", "default", "none"], ["claude", "auto", "allow"],
  ["codex", "direct", "allow"], ["codex", "direct", "deny"], ["codex", "direct", "none"], ["codex", "code", "allow"],
]) {
  test(`${provider} (${mode}) starts a room task only on the user's answer: ${answer}`, { timeout: 60_000 }, async t => {
    const setup = fixture(t, provider, answer);
    const { messages, url } = await model(t, provider, (_, step) => step === 1 ? task : null, mode === "code");
    const prompts = await (provider === "claude" ? claude : codex)(setup, url, mode);

    const asked = lines(join(setup.cwd, "asked.jsonl"));
    assert.equal(asked.length, 1);
    assert.equal(asked[0].tool_name, tool);
    assert.deepEqual(asked[0].tool_input, task); // The exact text the user would see.
    assert.ok(asked[0].session_id);
    assert.deepEqual(lines(join(setup.cwd, "ran.jsonl")), answer === "allow" ? [task] : []);
    const last = JSON.stringify(messages.at(-1));
    assert.equal(last.includes("STARTED"), answer === "allow");
    if (answer === "deny") assert.match(last, /Declined in the room/);
    if (prompts) assert.equal(prompts.length, answer === "none" ? 1 : 0); // Codex falls back to its own prompt.
  });
}
