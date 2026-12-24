// Real Mac CLIs with disposable profiles and a local stand-in model. Checks
// that a screenshot reaches the model as a picture, only for its recipients.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { crc32, deflateSync } from "node:zlib";
import { model } from "./model.mjs";

const app = resolve(process.env.CARGO_TARGET_DIR ?? "src-tauri/target", "debug/agent-crew");

// Noise does not compress, so this is close to the room's size limit.
function png(side) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(side);
  header.writeUInt32BE(side, 4);
  header.set([8, 2], 8);
  const rows = Buffer.concat(Array.from({ length: side }, () => Buffer.concat([Buffer.from([0]), randomBytes(side * 3)])));
  return Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

for (const { target, codeMode } of [{ target: "both", codeMode: false }, { target: "codex", codeMode: true }]) {
  test(`A large screenshot for ${target} opens as a picture${codeMode ? " in code mode" : ""} only for its recipients`, { timeout: 60000 }, async t => {
    const home = realpathSync(mkdtempSync("/tmp/aci-"));
    const children = [];
    t.after(async () => {
      // Stop everything first, even if removing the profile then fails.
      const open = children.filter(c => c.exitCode == null && c.signalCode == null);
      const closed = open.map(c => once(c, "close"));
      open.forEach(c => c.kill("SIGKILL"));
      await Promise.all(closed);
      rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    });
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
    const data = png(690);
    assert.ok(data.length > 1_400_000 && data.length <= 1_500_000);
    writeFileSync(join(home, "shot.png"), data);
    const host = spawn(app, ["--mission-test-host"], { cwd: home,
      env: { ...env, AGENT_CREW_TEST_IMAGE: join(home, "shot.png"), AGENT_CREW_TEST_IMAGE_TARGET: target } });
    children.push(host);
    const lines = createInterface({ input: host.stdout });
    assert.deepEqual(await once(lines, "line"), ["ready"]);

    const invite = Promise.withResolvers(), failure = Promise.withResolvers(), opened = Promise.withResolvers();
    const seen = {};
    async function client(provider) {
      let phase = "start", polls = 0, entry;
      const { url } = await model(t, provider, async body => {
        try {
          const claude = provider === "claude";
          const output = claude ? body.messages.at(-1).content.find?.(c => c.type === "tool_result")?.content
            : body.input.findLast(c => /_call_output$/.test(c.type))?.output;
          const items = Array.isArray(output) ? output : [{ text: output }];
          const text = items.map(c => c.text ?? "").join("\n");
          if (phase === "start") {
            phase = "joined";
            return claude ? { action: "invite", text: "Check the page" } : { action: "join", code: await invite.promise };
          }
          if (phase === "joined") {
            const code = claude && text.match(/"code":\s*"([A-F0-9]{12})"/);
            if (code) invite.resolve(code[1]);
            // Never as text, not even in a listing.
            assert.ok(!text.includes(data.toString("base64").slice(0, 60)));
            const found = text.match(/Open it with action view, reply_to (\d+)/);
            if (found) {
              assert.ok(target === "both" || target === provider, "Another chat's private screenshot was listed");
              phase = "viewed";
              entry = Number(found[1]);
              return { action: "view", reply_to: entry };
            }
            if (target !== "both" && target !== provider && text.includes('"yourRole"')) {
              // Even with the right number, another chat cannot open it.
              phase = "viewed";
              return { action: "view", reply_to: await opened.promise };
            }
            assert.ok(polls++ < 60, "The screenshot never appeared in the room");
            await new Promise(done => setTimeout(done, 100));
            return { action: "check" };
          }
          if (phase === "viewed") {
            const picture = items.find(c => c.type === "image" || c.type === "input_image");
            seen[provider] = picture ? (picture.source?.data ?? picture.image_url.split(",")[1]) : null;
            if (!picture) {
              assert.match(text, /No image you can open/);
              return null;
            }
            phase = "answered";
            opened.resolve(entry);
            return { action: "reply", reply_to: entry, text: "The total is wrong" };
          }
          if (phase === "answered") {
            phase = "done";
            assert.match(text, /The total is wrong/);
          }
          return null;
        } catch (error) { failure.reject(error); }
      }, provider === "codex" && codeMode);
      const config = { command: app, args: ["--mission-mcp"] };
      if (provider === "codex") writeFileSync(join(env.CODEX_HOME, "config.toml"), `model = "${codeMode ? "gpt-6-astra" : "gpt-5.4"}"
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
      const args = provider === "claude" ? ["-p", "Test the mission", "--strict-mcp-config", "--tools", "",
        "--mcp-config", JSON.stringify({ mcpServers: { agent_crew: config } }),
        "--allowedTools", "mcp__agent_crew__mission", "--model", "claude-sonnet-4-6"] :
        ["exec", "--skip-git-repo-check", "Test the mission"];
      const child = spawn(execFileSync("/usr/bin/which", [provider], { encoding: "utf8" }).trim(), args, { cwd: home, timeout: 50000,
        env: provider === "claude" ? { ...env, ANTHROPIC_BASE_URL: url, ANTHROPIC_API_KEY: "local-test-only" } : env });
      children.push(child);
      child.stdin.end();
      child.stdout.resume();
      child.stderr.resume();
      assert.deepEqual(await once(child, "close"), [0, null]);
    }
    await Promise.race([failure.promise, Promise.all([client("claude"), client("codex")])]);
    assert.equal(seen.codex, data.toString("base64"), "Codex received a different picture");
    if (target === "both") assert.ok(seen.claude?.length > 1000, "Claude Code did not receive a picture");
    else assert.equal(seen.claude, null);
    const rooms = join(home, "Library/Application Support/com.sizo.agentcrew/rooms");
    // A private image is never written to disk by Agent Crew.
    assert.equal(readdirSync(rooms).includes("images"), target === "both");
  });
}
