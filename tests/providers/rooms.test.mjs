// Real Mac CLIs, disposable profiles, local-only deterministic model calls.
// Build the debug host with cargo build --locked --manifest-path src-tauri/Cargo.toml.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, copyFileSync, existsSync, readFileSync, readdirSync, renameSync, mkdirSync, mkdtempSync, symlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { model } from "./model.mjs";

const binary = resolve(process.env.CARGO_TARGET_DIR ?? "src-tauri/target", "debug/agent-crew");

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

// Sign disposable copies like a local macOS install. Never touch the running app.
function installCopy(path, identifier = "com.sizo.agentcrew") {
  copyFileSync(binary, path);
  execFileSync("/usr/bin/codesign", ["--force", "--sign", "-", "--identifier", identifier, path], {stdio:"pipe"});
}

test("a changed schema stays pending across updates until the client reads tools/list", {timeout:15000}, async t => {
  const home = realpathSync(mkdtempSync("/tmp/ac-schema-"));
  const app = join(home, "agent-crew");
  t.after(() => rmSync(home, {recursive:true, force:true}));
  installCopy(app);
  // Simulate the exec handoff from a connector whose last tools/list predates this schema.
  const child = spawn(app, ["--mission-mcp", "--listed-revision", "0000000000000000"],
    {cwd:home, env:{HOME:home, PATH:"/usr/bin:/bin"}});
  t.after(() => {if(child.exitCode == null) child.kill();});
  const lines = createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const read = async () => JSON.parse((await lines.next()).value);
  const send = (id,method) => child.stdin.write(JSON.stringify({jsonrpc:"2.0",id,method})+"\n");
  const changed = {jsonrpc:"2.0",method:"notifications/tools/list_changed"};
  send(1,"ping");
  assert.deepEqual(await read(),changed);
  assert.equal((await read()).id,1);
  for (const id of [2,3]) {
    renameSync(app,join(home,"old-"+id));
    installCopy(app);
    send(id,"ping");
    if (id === 2) {
      assert.deepEqual(await read(),changed);
      assert.equal((await read()).id,id);
      send(4,"tools/list");
      assert.equal((await read()).result.tools[0].name,"mission");
    } else {
      assert.equal((await read()).id,id);
    }
  }
  child.stdin.end();
  assert.deepEqual(await once(child,"close"),[0,null]);
});

test("a running connector refuses untrusted replacements and recovers on the same pipes", { timeout: 15000 }, async t => {
  const home = realpathSync(mkdtempSync("/tmp/ac-mcp-"));
  const app = join(home, "agent-crew");
  t.after(() => rmSync(home, { recursive: true, force: true }));
  installCopy(app);
  const child = spawn(app, ["--mission-mcp"], { cwd: home, env: { HOME:home, PATH:"/usr/bin:/bin" } });
  t.after(() => { if (child.exitCode == null) child.kill(); });
  const lines = createInterface({input:child.stdout})[Symbol.asyncIterator]();
  let id = 0;
  async function check(ok, count = 1) {
    const ids = Array.from({length:count}, () => ++id);
    child.stdin.write(ids.map(id => JSON.stringify({jsonrpc:"2.0", id, method:"ping"}) + "\n").join(""));
    for (const expected of ids) {
      const reply = JSON.parse((await lines.next()).value);
      assert.equal(reply.id, expected);
      if (ok) assert.deepEqual(reply.result, {});
      else assert.match(reply.error.message, /Could not verify/);
    }
  }
  await check(true);
  renameSync(app, join(home, "old"));
  await check(false); // Replacement is not in place yet.
  installCopy(app, "other.identifier");
  await check(false, 2);
  renameSync(app, join(home, "other"));
  symlinkSync(join(home, "old"), app);
  await check(false);
  rmSync(app);
  installCopy(app);
  chmodSync(app, 0o777);
  await check(false);
  chmodSync(app, 0o755);
  await check(true, 3);
  // This stream started on a ping, as after a pre-revision exec. The
  // process must seed a baseline even though tools/list was never repeated.
  const args = execFileSync("/bin/ps", ["-p",String(child.pid),"-o","command="], {encoding:"utf8"});
  assert.match(args, /--mission-mcp --listed-revision [0-9a-f]{16}\s*$/);
  // A second update removes the old executable entirely.
  rmSync(app);
  installCopy(app);
  await check(true, 2);
  child.stdin.end();
  assert.deepEqual(await once(child, "close"), [0, null]);
});

for (const { manager, codeMode = false, firstJoin, replace = false, handoff = false } of [
  { manager: "claude", handoff: true },
  { manager: "claude" }, { manager: "codex" }, { manager: "codex", codeMode: true },
  { manager: "codex", firstJoin: "claude" }, { manager: "codex", firstJoin: "codex", codeMode: true },
  { manager: "codex", firstJoin: "codex", codeMode: true, replace: true },
]) {
  const scenario = handoff ? "Claude review handoff queues one notice in Codex and receives a single answer" : replace ? "both live clients reconnect after replacing the Agent Crew executable and continue by themselves" : firstJoin
    ? `App room with ${firstJoin} joining first keeps invitations private, delivers Start work and reconnects both chats`
    : manager + (codeMode ? " in code mode" : "") + " invites, asks, receives a reply and requests review in a verified room";
  test(scenario, { timeout: 45000 }, async (t) => {
    // Short path stays within macOS's Unix socket limit.
    const home = realpathSync(mkdtempSync("/tmp/acm-"));
    // Codex can still write its own database files for a moment after it exits.
    t.after(async () => {
      for (let tries = 0; ; tries++) {
        try { return rmSync(home, { recursive: true, force: true }); }
        catch (error) {
          if (error.code !== "ENOTEMPTY" || tries >= 20) throw error;
          await new Promise(done => setTimeout(done, 100));
        }
      }
    });
    const app = replace ? join(home,"agent-crew") : binary;
    if (replace) installCopy(app);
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
    const returned = [];
    let setup, roomId, signals;
    async function start(seed = false) {
      const hostEnv = seed ? { ...env, AGENT_CREW_TEST_CREATE_ROOM: manager, AGENT_CREW_TEST_START: "1" } : env;
      const host = spawn(app, ["--mission-test-host"], { cwd: home, env: hostEnv });
      children.push(host);
      t.after(() => { if (host.exitCode == null) host.kill(); });
      const lines = createInterface({ input: host.stdout });
      const [ready] = await Promise.race([
        once(lines, "line"),
        once(host, "close").then(() => { throw Error("Mission host closed before startup"); }),
      ]);
      if (!seed) lines.close();
      if (seed) {
        signals = lines;
        // Do not print the handshake or include it in assertion diagnostics.
        let data;
        try { data = JSON.parse(ready); }
        catch { throw Error("Invalid app room handshake"); }
        assert.ok(data.ready && data.room && data.setup);
        ({ setup, room: roomId } = data);
        assert.ok([setup.claude, setup.codex].every(value => /^[A-F0-9]{12}$/.test(value)));
        assert.ok(setup.claude !== setup.codex);
      } else assert.ok(ready === "ready");
      return host;
    }
    const host = await start(Boolean(firstJoin));
    const saved = () => readFileSync(join(home, "Library/Application Support/com.sizo.agentcrew/rooms/rooms.json"), "utf8");
    let code;
    const invite = Promise.withResolvers(), joined = Promise.withResolvers(), assigned = Promise.withResolvers();
    const concern = Promise.withResolvers(), reply = Promise.withResolvers(), done = Promise.withResolvers();
    const restarted = Promise.withResolvers();
    const pickup = Promise.withResolvers(), collected = Promise.withResolvers();
    const built = Promise.withResolvers();
    const gates = [invite, joined, assigned, concern, reply, done, restarted, pickup, collected, built];
    // Reading a join or reply before the background delivery runs correctly
    // suppresses its redundant notice. Wait for the persisted receipt first
    // so this test actually exercises the provider inbox or queue every time.
    async function waitForDelivery(kind) {
      for (let i = 0; i < 100; i++) {
        const entry = JSON.parse(saved()).rooms[0].entries.findLast(e => e.kind === kind);
        if (entry && entry.delivery !== "sending") return;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      throw Error("No delivery receipt for " + kind);
    }
    async function requestStart() {
      const issued = once(signals, "line");
      host.stdin.write("start-fixture\n");
      const [line] = await issued;
      signals.close();
      const alerts = JSON.parse(line);
      const calls = {};
      for (const who of ["codex", "claude"]) {
        assert.ok(!alerts[who].includes("discount total"));
        const call = JSON.parse(alerts[who].match(/\{.*\}/)[0]);
        assert.ok(call.action === "check" && call.reply_to > 0 && /^[a-f0-9]{32}$/.test(call.code));
        calls[who] = call;
      }
      assert.ok(calls.codex.code !== calls.claude.code);
      assert.equal(calls.codex.reply_to, calls.claude.reply_to);
      // Confirm both real delivery paths independently before giving the
      // matching notice to each local model in its still-running turn.
      for (let i = 0; i < 100; i++) {
        const disk = saved();
        assert.ok(!disk.includes(calls.codex.code) && !disk.includes(calls.claude.code));
        if (/codex · queued, claude · inbox|claude · inbox, codex · queued/.test(disk)) return calls;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      throw Error("Missing Start work inbox or queue receipt");
    }
    const failure = Promise.withResolvers();

    // Read the real Codex queue from a second process, like the app does.
    async function queued() {
      const log = readdirSync(join(env.CODEX_HOME, "sessions"), { recursive: true }).find(f => f.endsWith(".jsonl"));
      const threadId = log.match(/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.jsonl$/)[1];
      const server = spawn(join(home, ".local/bin/codex"), ["app-server", "--stdio"], { env, cwd: home });
      children.push(server);
      server.stderr.resume();
      const send = message => server.stdin.write(JSON.stringify(message) + "\n");
      send({ id: 1, method: "initialize", params: { clientInfo: { name: "test", version: "1" }, capabilities: { experimentalApi: true } } });
      send({ method: "initialized", params: {} });
      send({ id: 2, method: "thread/queue/list", params: { threadId, limit: 100 } });
      try {
        for await (const line of createInterface({ input: server.stdout })) {
          const message = JSON.parse(line);
          if (message.id !== 2) continue;
          assert.ok(message.result, JSON.stringify(message.error));
          return message.result.data.map(item => item.clientUserMessageId);
        }
      } finally { server.kill(); }
    }

    const config = { command: app, args: ["--mission-mcp"] };

    let desktop = false;
    async function client(provider) {
      // The first chat starts the exchange, even if it's the worker.
      const first = (firstJoin ?? manager) === provider;
      const role = manager === provider ? "manager" : "worker";
      const other = provider === "claude" ? "codex" : "claude";
      let checkedWaiting = false, requestedMerge = false;
      let step = 0, retries = 0;
      const { url } = await model(t, provider, async body => {
        step++;
        try {
          if (setup) {
            assert.ok(!JSON.stringify(body).includes(setup[other]), "Another chat's invitation reached the model");
          }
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
              assert.ok(nested, "Missing code mode result");
              result = JSON.parse(nested);
            }
            if (setup) assert.ok(!JSON.stringify(result ?? null).includes(setup[provider]), "Join code echoed in mission response");
            const text = Array.isArray(result) ? result.find(c => c.text?.startsWith("{"))?.text : result;
            assert.ok(text?.startsWith("{"), provider + " missing room response at step " + step);
            state = JSON.parse(text.split("\n")[0]);
          }
          if (handoff) {
            // Local model fixtures drive the real CLIs. Only a notice in the
            // isolated Codex queue may trigger a check. No Start work or user message.
            if (provider === "claude") {
              if (step === 1) return {action:"invite",text:"Review fixture"};
              if (step === 2) {
                invite.resolve(state.code);
                await joined.promise;
                return {action:"update",text:"Both totals are 42",reviewer:"codex",next:"Do they match?"};
              }
              if (step === 3) {
                assert.equal(state.pending.kind,"review");
                assert.deepEqual(state.pending.fetched_by,[]);
                const answer = await done.promise;
                assert.equal(state.pending.id,answer);
                await waitForDelivery("reply");
                return {action:"check"};
              }
              assert.deepEqual(state.openRequests,[]);
              assert.equal(state.recent[0].text,"They match.");
              assert.equal(state.recent[0].delivery,"claude · inbox");
              assert.equal(state.recent[0].reply_to,await done.promise);
              return;
            }
            if (step === 1) return {action:"join",code:await invite.promise};
            if (step === 2) {
              assert.deepEqual(await queued(),[]);
              joined.resolve();
              for (let i=0; i<24; i++) {
                const notices = await queued();
                if (notices.length) {
                  assert.equal(notices.length,1);
                  assert.ok(notices[0].startsWith("agent-crew.check."+state.room+"."));
                  return {action:"check"};
                }
                await new Promise(resolve=>setTimeout(resolve,100));
              }
              throw Error("No review notice in the isolated queue");
            }
            if (step === 3) {
              assert.deepEqual(state.reviewsForYou,[state.pending.id]);
              assert.deepEqual(state.pending.fetched_by,["codex"]);
              assert.equal(state.pending.text,"Do they match?");
              assert.equal(state.userTask,undefined);
              return {action:"reply",reply_to:state.pending.id,text:"They match."};
            }
            assert.deepEqual(state.openRequests,[]);
            done.resolve(state.recent[0].reply_to);
            return;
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
          // Both real CLIs must be able to request a harmless merge test,
          // including Codex code mode. No decision token goes back to either.
          if (!setup && step === 3) {
            if (!requestedMerge) {
              requestedMerge = true;
              step--;
              return {action:"request_merge", text:"test"};
            }
            const card = state.mergeRequests.find(m => m.by === provider);
            assert.equal(card.status, "ready");
            assert.equal(card.test, true);
            assert.equal(card.id, undefined);
            assert.ok(!saved().includes("mergeRequests"));
          }
          const pictureSent = !!setup && step === (first ? 8 : 7);
          const claimed = !!setup && step === (first ? 9 : 8);
          if (setup && step === (first ? 7 : 6)) {
            assert.equal(state.room, roomId);
            assert.equal(state.userTask?.for, provider);
            assert.equal(state.userTask?.text, "Test the discount total");
            assert.equal(state.userTask?.id, (await pickup.promise)[provider].reply_to);
            assert.deepEqual(state.plan, {
              revision: 1, outcome: "Verify the discount total",
              stages: [{ step:"build", lead:"codex" }, { step:"review", lead:"claude" }],
            });
            assert.ok(!state.recent && !state.pending);
            const task = state.userTask.id;
            const out = join(home,"Library/Application Support/com.sizo.agentcrew/rooms/exports",roomId,provider,String(task));
            mkdirSync(out,{recursive:true,mode:0o700});
            const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=","base64");
            writeFileSync(join(out, "result.png"),png,{mode:0o600});
            return { action:"update", file:"picture:result.png", reply_to:task, text:"Discount preview by " + provider };
          }
          if (pictureSent) {
            assert.equal(state.recent[0].image?.kind,"image/png");
            assert.equal(state.recent[0].from,provider);
            assert.equal(state.recent[0].reply_to, state.pipeline.task);
            assert.equal(state.pipeline.task, (await pickup.promise)[provider].reply_to);
            const preview = state.recent[0].text;
            assert.match(preview, /^Discount preview/);
            assert.equal(state.pipeline.people.find(p => p.name === provider)?.note, preview);
            assert.ok(!JSON.stringify(body).includes("iVBORw0KGgo"));
            assert.ok(!saved().includes("iVBORw0KGgo"));
            if (provider === "codex") {
              let left = await queued();
              const expected = first ? 0 : 1; // The worker still has an open review to answer.
              for (let i = 0; i < 20 && left.length > expected; i++) {
                await new Promise(resolve => setTimeout(resolve, 200));
                left = await queued();
              }
              assert.ok(left.filter(id => id.startsWith("agent-crew.check.")).length <= expected, "Notices piled up: " + left);
              if (first) assert.deepEqual(left, []);
            }
            if (provider === "claude") await built.promise;
            return {
              action:"update", step:provider === "codex" ? "build" : "review",
              status:"passed", version:"abc1234",
              text:preview + (provider === "codex" ? " · Built the app" : " · Reviewed the build"),
            };
          }
          if (claimed) {
            const stages = state.pipeline.steps;
            const build = stages.find(s => s.step === "build");
            assert.equal(build.state, "passed");
            assert.equal(build.by, "codex");
            assert.equal(build.version, "abc1234");
            if (provider === "codex") built.resolve();
            else {
              const review = stages.find(s => s.step === "review");
              assert.equal(review.by, "claude");
              assert.equal(review.version, build.version);
              assert.equal(review.state, "passed");
              assert.equal(state.pipeline.people.length, 2);
              assert.equal(stages.find(s => s.step === "merge").state, "waiting");
            }
          }
          if (first) {
            if (step === 1) return setup ? { action: "join", code: setup[provider] } : { action: "invite", text: "Test discounts" };
            if (step === 2) {
              if (setup) {
                assert.equal(state.room, roomId);
                assert.equal(state.manager, manager);
                assert.match(state.status, /Waiting for the other chat/);
                if (!checkedWaiting) {
                  checkedWaiting = true;
                  step--;
                  return { action: "check" };
                }
                // Supply the other code from the test UI, never from this chat.
                invite.resolve(setup[other]);
              } else {
                assert.match(state.code, /^[A-F0-9]{12}$/);
                invite.resolve(code = state.code);
              }
              await joined.promise;
              await waitForDelivery("joined");
              return { action: "check" };
            }
            if (step === 3) {
              assert.equal(state.recent[0].kind, "joined");
              assert.deepEqual(state.missionBrief.roadmap, []);
              return { action: "ask", text: "Test expired codes?" };
            }
            if (step === 4) {
              assert.equal(state.yourRole, role);
              assigned.resolve(state.waitingForReply);
              await concern.promise;
              await waitForDelivery("reply");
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
              if (setup) {
                pickup.resolve(await requestStart());
                return (await pickup.promise)[provider];
              }
            }
            if (claimed || (!setup && step === 6)) {
              if (claimed) {
                await collected.promise;
                assert.equal(JSON.parse(saved()).rooms[0].entries.filter(e=>e.image?.kind==="image/png").length,2);
              }
              // Restart the host while both real chats stay open.
              host.kill();
              await once(host, "close");
              const text = saved();
              assert.ok(text.includes("Unsure about refunds"));
              const codes = setup ? [setup.codex, setup.claude] : [code];
              for (const hidden of [...codes, "Skip refunds?"]) assert.ok(!text.includes(hidden));
              const room = JSON.parse(text).rooms[0];
              const briefPath = join(home, "Library/Application Support/com.sizo.agentcrew/rooms/missions",room.id,"MISSION.md");
              const brief = readFileSync(briefPath,"utf8");
              assert.ok(brief.includes(room.goal));
              for (const hidden of [...codes,"Skip refunds?","iVBORw0KGgo","codex-session","claude-session"])
                assert.ok(!brief.includes(hidden));
              if (setup) {
                for (const who of ["codex","claude"]) assert.ok(brief.includes("Discount preview by " + who));
              }
              if (replace) {
                // Existing MCP helpers still run from the renamed backup.
                renameSync(app, join(home,"previous"));
                installCopy(app);
              }
              await start();
              assert.equal(readFileSync(briefPath,"utf8"),brief);
              restarted.resolve();
              return { action: "check" };
            }
            returned.push(state);
          } else {
            if (step === 1) return { action: "join", code: await invite.promise };
            if (step === 2) {
              if (setup) assert.equal(state.room, roomId);
              assert.equal(state.yourRole, role);
              assert.deepEqual(state.missionBrief.roadmap, []);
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
              if (setup) return (await pickup.promise)[provider];
            }
            if (claimed || (!setup && step === 5)) {
              collected.resolve();
              await restarted.promise;
              return { action: "check" };
            }
            returned.push(state);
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
      if (handoff) {
        const history = JSON.parse(saved()).rooms[0].entries;
        for (const kind of ["review","reply"]) assert.equal(history.filter(e=>e.kind===kind).length,1);
        assert.ok(!history.some(e=>["work","assign","message"].includes(e.kind)));
        return;
      }
      for (const name of ["Claude Code", "Codex"]) assert.ok(saved().includes(name + " reconnected"));
      // The first chat back waits. The second one continues the crew without Resume.
      assert.equal(returned.length, 2);
      assert.deepEqual(returned[0], { paused: true });
      assert.equal(returned[1].goal, JSON.parse(saved()).rooms[0].goal);
      assert.match(returned[1].recent[0].text, /reconnected\. Sharing is on\./);
    } finally {
      gates.forEach(g => g.resolve(null));
      for (const child of children) if (child.exitCode == null) child.kill("SIGKILL");
    }
  });
}
