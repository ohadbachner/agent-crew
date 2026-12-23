// Real Mac CLIs, disposable profiles, local-only deterministic model calls.
// Build the debug host with cargo build --locked --manifest-path src-tauri/Cargo.toml.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, readdirSync, renameSync, mkdirSync, mkdtempSync, symlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { model } from "./model.mjs";

const app = resolve(process.env.CARGO_TARGET_DIR ?? "src-tauri/target", "debug/agent-crew");

// In a temporary profile only, reproduce the Desktop layout observed when
// Claude switches projects. Keep the real CLI, session ID and inbox socket.
function desktopLayout(home, pid) {
  const root = join(home, ".claude/projects");
  const record = join(home, ".claude/sessions", pid + ".json");
  if (!existsSync(record) || !existsSync(root)) return false;
  const info = JSON.parse(readFileSync(record, "utf8"));
  const name = info.sessionId + ".jsonl";
  const log = readdirSync(root).map(dir => join(root, dir, name)).find(existsSync);
  if (!log) return false;
  const data = readFileSync(log, "utf8");
  if (!data.includes(home)) return false;
  // Redirect subsequent CLI appends to the same top-level transcript.
  // Discovery itself must never follow this symlink.
  renameSync(dirname(log), join(home, "initial"));
  symlinkSync(root, dirname(log));
  const old = JSON.stringify({ sessionId: info.sessionId, cwd: "/old", type: "user" });
  writeFileSync(join(root, name), old + "\n" + data);
  writeFileSync(record, JSON.stringify({ ...info, cwd: "" }));
  return true;
}

for (const [manager, codeMode] of [["claude", false], ["codex", false], ["codex", true]]) {
  test(manager + (codeMode ? " in code mode" : "") + " invites, asks, receives a reply and requests review in a verified room", { timeout: 45000 }, async (t) => {
    // Short path stays within macOS's Unix socket limit.
    const home = realpathSync(mkdtempSync("/tmp/acm-"));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const env = {
      HOME: home, TMPDIR: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), CODEX_HOME: join(home, ".codex"),
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin", NO_PROXY: "127.0.0.1", DISABLE_AUTOUPDATER: "1",
      HTTP_PROXY: "http://127.0.0.1:1", HTTPS_PROXY: "http://127.0.0.1:1",
      DISABLE_TELEMETRY: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    };
    mkdirSync(env.CODEX_HOME);
    mkdirSync(join(home, ".local/bin"), { recursive: true });
    for (const cli of ["claude", "codex"]) {
      symlinkSync(execFileSync("/usr/bin/which", [cli], { encoding: "utf8" }).trim(), join(home, ".local/bin", cli));
    }
    const children = [];
    async function start() {
      const host = spawn(app, ["--mission-test-host"], { cwd: home, env });
      children.push(host);
      t.after(() => { if (host.exitCode == null) host.kill(); });
      const [ready] = await Promise.race([
        once(host.stdout, "data"),
        once(host, "close").then(() => { throw Error("Mission host closed before startup"); }),
      ]);
      assert.match(ready.toString(), /ready/);
      return host;
    }
    const host = await start();
    const saved = () => readFileSync(join(home, "Library/Application Support/com.sizo.agentcrew/rooms/rooms.json"), "utf8");
    let code;
    const invite = Promise.withResolvers(), joined = Promise.withResolvers(), assigned = Promise.withResolvers();
    const concern = Promise.withResolvers(), reply = Promise.withResolvers(), done = Promise.withResolvers();
    const restarted = Promise.withResolvers();
    const gates = [invite, joined, assigned, concern, reply, done, restarted];
    const failure = Promise.withResolvers();

    const config = { command: app, args: ["--mission-mcp"] };

    let desktop = false;
    async function client(provider) {
      const lead = manager === provider;
      let step = 0, retries = 0;
      const { url } = await model(t, provider, async body => {
        step++;
        try {
          if (manager === "codex" && provider === "claude" && step === 1) {
            for (let i = 0; i < 40 && !desktop; i++) {
              await new Promise(resolve => setTimeout(resolve, 25));
              desktop = desktopLayout(home, child.pid);
            }
            assert.ok(desktop, "could not stage the desktop registry and transcript");
          }
          let state;
          if (step > 1) {
            let result = provider === "claude" ? body.messages.at(-1).content.find(c => c.type === "tool_result")?.content :
              body.input.findLast(c => c.type === "function_call_output")?.output;
            if (codeMode && provider === "codex") {
              const output = body.input.findLast(c => c.type === "custom_tool_call_output")?.output;
              const nested = output?.find(c => c.text?.startsWith("["))?.text;
              assert.ok(nested, JSON.stringify(output)?.slice(0, 260));
              result = JSON.parse(nested);
            }
            const text = Array.isArray(result) ? result.find(c => c.text?.startsWith("{"))?.text : result;
            assert.ok(text, provider + " step " + step + " " + JSON.stringify(result)?.slice(0, 260));
            assert.ok(text.startsWith("{"), provider + " " + step + " " + text.slice(0, 110));
            state = JSON.parse(text.split("\n")[0]);
          }
          // Observe a real receipt for the notice, independently of reading
          // the content via MCP. A busy client may take several polls.
          if (state && [3, 5].includes(step)) {
            if (state.recent[0].delivery === "sending" && retries++ < 20) {
              step--;
              await new Promise(resolve => setTimeout(resolve, 100));
              return { action: "check" };
            }
            assert.equal(state.recent[0].delivery, provider === "claude" ? "claude · inbox" : "codex · queued");
          }
          if (lead) {
            if (step === 1) return { action: "invite", text: "Test discounts" };
            if (step === 2) {
              assert.match(state.code, /^[A-F0-9]{12}$/);
              invite.resolve(code = state.code);
              await joined.promise;
              return { action: "check" };
            }
            if (step === 3) {
              assert.equal(state.recent[0].kind, "joined");
              return { action: "ask", text: "Test expired codes?" };
            }
            if (step === 4) {
              assert.equal(state.yourRole, "manager");
              assigned.resolve(state.waitingForReply);
              await concern.promise;
              return { action: "check" };
            }
            if (step === 5) {
              assert.equal(state.recent[0].text, "Unsure about refunds");
              return { action: "review", text: "Skip refunds?" };
            }
            if (step === 6) {
              assert.equal(state.pending.kind, "review");
              reply.resolve();
              await done.promise;
              // Restart the host while both real chats stay open.
              host.kill();
              await once(host, "close");
              const text = saved();
              assert.ok(text.includes("Unsure about refunds"));
              for (const hidden of [code, "Skip refunds?"]) assert.ok(!text.includes(hidden));
              await start();
              restarted.resolve();
              return { action: "check" };
            }
            assert.deepEqual(state, { paused: true });
          } else {
            if (step === 1) return { action: "join", code: await invite.promise };
            if (step === 2) {
              assert.equal(state.yourRole, "worker");
              joined.resolve();
              await assigned.promise;
              return { action: "check" };
            }
            if (step === 3) {
              assert.equal(state.pending.text, "Test expired codes?");
              return { action: "reply", text: "Unsure about refunds", reply_to: state.waitingForReply };
            }
            if (step === 4) {
              assert.equal(state.recent[0].kind, "reply");
              concern.resolve();
              await reply.promise;
              return { action: "check" };
            }
            if (step === 5) {
              assert.equal(state.recent[0].text, "Skip refunds?");
              done.resolve(true);
              await restarted.promise;
              return { action: "check" };
            }
            assert.deepEqual(state, { paused: true });
          }
        } catch (error) {
          failure.reject(error);
        }
      }, codeMode);
      const executable = execFileSync("/usr/bin/which", [provider], { encoding: "utf8" }).trim();
      const claude = provider === "claude";
      if (!claude) writeFileSync(join(env.CODEX_HOME, "config.toml"), `model = "${codeMode ? "gpt-6-astra" : "gpt-5.4"}"
features.code_mode = ${codeMode}
model_provider = "fixture"
[model_providers.fixture]
name = "fixture"
base_url = "${url}/v1"
wire_api = "responses"
[mcp_servers.agent_crew]
command = ${JSON.stringify(app)}
args = ["--mission-mcp"]
required = true
[mcp_servers.agent_crew.tools.mission]
approval_mode = "approve"
`);
      const args = claude ? ["-p", "Test the mission", "--strict-mcp-config", "--tools", "",
        "--mcp-config", JSON.stringify({ mcpServers: { agent_crew: config } }),
        "--allowedTools", "mcp__agent_crew__mission", "--model", "claude-sonnet-4-6"] :
        ["exec", "--skip-git-repo-check", "Test the mission"];
      const profile = claude ? { ...env, ANTHROPIC_BASE_URL: url, ANTHROPIC_API_KEY: "local-test-only" } : env;
      const child = spawn(executable, args, { env: profile, cwd: home, timeout: 35000 });
      children.push(child);
      child.stdin.end();
      child.stdout.resume();
      child.stderr.resume();
      assert.deepEqual(await once(child, "close"), [0, null]);
    }
    try {
      await Promise.race([failure.promise, Promise.all([client("claude"), client("codex"), done.promise])]);
      for (const name of ["Claude Code", "Codex"]) assert.ok(saved().includes(name + " reconnected"));
    } finally {
      gates.forEach(g => g.resolve(null));
      for (const child of children) if (child.exitCode == null) child.kill("SIGKILL");
    }
  });
}
