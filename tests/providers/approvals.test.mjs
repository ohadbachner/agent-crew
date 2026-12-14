// Opt in with npm run test:providers. Real CLI processes, no real model or account.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { command, model } from "./model.mjs";

function fixture(t, provider) {
  const executable = execFileSync("/usr/bin/which", [provider], { encoding: "utf8" }).trim();
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "agent-crew-permissions-")));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  // Do not inherit credentials or user configuration. Both CLIs use a loopback model.
  const env = {
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: cwd, TMPDIR: cwd, CODEX_HOME: cwd, CLAUDE_CONFIG_DIR: cwd,
    NO_PROXY: "127.0.0.1", HTTPS_PROXY: "http://127.0.0.1:1", HTTP_PROXY: "http://127.0.0.1:1",
    DISABLE_AUTOUPDATER: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_TELEMETRY: "1",
  };
  function run(args) {
    const child = spawn(executable, args, { cwd, env, timeout: 20_000, killSignal: "SIGKILL" });
    child.stderr.resume();
    t.after(() => { if (child.exitCode == null) child.kill(); });
    return { child, closed: once(child, "close") };
  }
  return { cwd, env, run };
}

function hookSettings(cwd, action) {
  const hook = join(cwd, "hook.cjs");
  const reply = action === "reply";
  const eventName = reply ? "Stop" : "PermissionRequest";
  const result = reply ? { decision: "block", reason: "Check the fixture" } :
    { hookSpecificOutput: { hookEventName: eventName, decision: action === "allow" ?
      { behavior: "allow" } : { behavior: "deny", message: "Use the fixture instead" } } };
  // The test helper only answers a single matching request in its private directory.
  writeFileSync(hook, `
    const fs = require("node:fs");
    const event = JSON.parse(fs.readFileSync(0, "utf8"));
    if (event.hook_event_name !== "${eventName}" || event.cwd !== __dirname) process.exit(1);
    if (event.hook_event_name === "Stop") {
      if (event.stop_hook_active !== false) process.exit(0);
    } else if (event.tool_name !== "Bash" || event.tool_input.command !== ${JSON.stringify(command)}) process.exit(1);
    fs.writeFileSync(__dirname + "/observed.json", JSON.stringify(event), { flag: "wx" });
    console.log(JSON.stringify(${JSON.stringify(result)}));
  `);
  const quote = (s) => "'" + s.replaceAll("'", "'\\''") + "'";
  const hooks = [{ type: "command", command: "exec " + quote(process.execPath) + " " + quote(hook) }];
  return { hooks: { [eventName]: [reply ? { hooks } : { matcher: "Bash", hooks }] } };
}

function appServer(run) {
  const { child, closed } = run(["app-server", "--stdio"]);
  const send = (value) => child.stdin.write(JSON.stringify(value) + "\n");
  send({ id: 1, method: "initialize", params: {
    clientInfo: { name: "crew_fixture", title: "Fixture", version: "0.1.0" },
    capabilities: { experimentalApi: true },
  } });
  return { child, closed, send, lines: createInterface({ input: child.stdout }) };
}

// Only this generated hook in the disposable CODEX_HOME is trusted.
async function trustFixture(cwd, run) {
  const { child, closed, send, lines } = appServer(run);
  let saved = false;
  for await (const line of lines) {
    const msg = JSON.parse(line);
    assert.equal(msg.error, undefined);
    if (!msg.method && msg.id === 1) {
      send({ method: "initialized", params: {} });
      send({ id: 2, method: "hooks/list", params: { cwds: [cwd] } });
    } else if (!msg.method && msg.id === 2) {
      const hooks = msg.result.data[0].hooks;
      assert.equal(hooks.length, 1);
      const { key, currentHash } = hooks[0];
      assert.ok(key && currentHash);
      writeFileSync(join(cwd, "config.toml"),
        `\n[hooks.state.${JSON.stringify(key)}]\ntrusted_hash = ${JSON.stringify(currentHash)}\n`, { flag: "a" });
      saved = true;
      child.stdin.end();
    }
  }
  assert.deepEqual(await closed, [0, null]);
  assert.ok(saved);
}

for (const action of ["deny", "allow", "reply"]) {
  const allow = action === "allow";
  const reply = action === "reply";
  test("Claude Code hook reaches the calling session: " + action, async (t) => {
    const { cwd, env, run } = fixture(t, "claude");
    const { messages, url } = await model(t, "claude", !reply);
    env.ANTHROPIC_BASE_URL = url;
    env.ANTHROPIC_API_KEY = "local-test-only";
    const settings = { permissions: { ask: ["Bash"] }, ...hookSettings(cwd, action) };
    const { child, closed } = run(["-p", "Create the fixture file", "--no-session-persistence",
      "--tools", "Bash", "--strict-mcp-config", "--settings", JSON.stringify(settings),
      "--permission-mode", "default", "--model", "claude-sonnet-4-6"]);
    child.stdin.end();
    child.stdout.resume();
    assert.deepEqual(await closed, [0, null]);
    assert.ok(JSON.parse(readFileSync(join(cwd, "observed.json"))).session_id);
    assert.equal(messages.length, 2);
    if (reply) {
      assert.match(JSON.stringify(messages[1]), /Check the fixture/);
    } else {
      const outcome = messages.at(-1).messages.at(-1).content.find((c) => c.tool_use_id === "toolu_fixture");
      assert.equal(outcome.is_error, !allow);
      if (!allow) assert.match(JSON.stringify(outcome), /Use the fixture instead/);
    }
    assert.equal(existsSync(join(cwd, "approval-fixture")), allow);
  });

  test("Codex hook reaches the calling session: " + action, async (t) => {
    const { cwd, run } = fixture(t, "codex");
    const { url, messages } = await model(t, "codex", !reply);
    writeFileSync(join(cwd, "hooks.json"), JSON.stringify(hookSettings(cwd, action)));
    writeFileSync(join(cwd, "config.toml"), `model = "gpt-5.4"
model_provider = "fixture"
[model_providers.fixture]
name = "fixture"
base_url = "${url}/v1"
wire_api = "responses"
`);
    await trustFixture(cwd, run);
    const { child, closed, send, lines } = appServer(run);
    let threadId, turnId, result;
    for await (const line of lines) {
      const msg = JSON.parse(line);
      const p = msg.params;
      assert.equal(msg.error, undefined);
      if (!msg.method && msg.id === 1) {
        send({ method: "initialized", params: {} });
        send({ id: 2, method: "thread/start", params: {
          cwd, approvalPolicy: "on-request", sandbox: "read-only", ephemeral: true,
        } });
      } else if (!msg.method && msg.id === 2) {
        threadId = msg.result.thread.id;
        send({ id: 3, method: "turn/start", params: {
          threadId, input: [{ type: "text", text: "Create the fixture file" }],
        } });
      } else if (msg.method === "turn/started") {
        assert.equal(p.threadId, threadId);
        turnId = p.turn.id;
      } else if (msg.method === "item/commandExecution/requestApproval") {
        assert.fail("Unexpected fallback to the original tool");
      } else if (msg.method === "item/completed" && p.item.type === "commandExecution") {
        assert.deepEqual([p.threadId, p.turnId, p.item.id], [threadId, turnId, "call_fixture"]);
        result = p.item.status;
      } else if (msg.method === "turn/completed") {
        child.stdin.end();
      }
    }
    assert.deepEqual(await closed, [0, null]);
    assert.equal(JSON.parse(readFileSync(join(cwd, "observed.json"))).session_id, threadId);
    assert.equal(messages.length, 2);
    if (reply) assert.match(JSON.stringify(messages[1]), /Check the fixture/);
    // Hook rejection happens before Codex starts a commandExecution item.
    else assert.equal(result, allow ? "completed" : undefined);
    if (action === "deny") assert.match(JSON.stringify(messages[1]), /Use the fixture instead/);
    assert.equal(existsSync(join(cwd, "approval-fixture")), allow);
  });
}
