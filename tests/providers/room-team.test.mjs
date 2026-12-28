// Each scenario uses installed CLIs with deterministic models in a disposable, local-only profile.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { model } from "./model.mjs";

const app = resolve(process.env.CARGO_TARGET_DIR ?? "src-tauri/target", "debug/agent-crew");

async function fixture(t, separate = false) {
  const home = realpathSync(mkdtempSync("/tmp/act-"));
  const env = {
    HOME: home, TMPDIR: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), CODEX_HOME: join(home, ".codex"),
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin", NO_PROXY: "127.0.0.1", DISABLE_AUTOUPDATER: "1",
    HTTP_PROXY: "http://127.0.0.1:1", HTTPS_PROXY: "http://127.0.0.1:1",
    DISABLE_TELEMETRY: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  };
  mkdirSync(env.CODEX_HOME);
  if (separate) mkdirSync(join(home, "worker"));
  mkdirSync(join(home, ".local/bin"), { recursive: true });
  const cli = name => execFileSync("/usr/bin/which", [name], { encoding: "utf8" }).trim();
  for (const name of ["claude", "codex"]) symlinkSync(cli(name), join(home, ".local/bin", name));
  const children = [];
  t.after(async () => {
    await Promise.all(
      children.map(async (child) => {
        if (child.exitCode != null || child.signalCode != null) return;
        const exit = once(child, "exit");
        child.kill("SIGKILL");
        await exit;
      }),
    );
    for (let i = 0; ; i++) {
      try {
        rmSync(home, { recursive: true, force: true });
        break;
      } catch (e) {
        if (e.code !== "ENOTEMPTY" || i === 20) throw e;
        await new Promise((r) => setTimeout(r, 200));
      }
    }
  });
  const host = spawn(app, ["--mission-test-host"], {
    cwd: home,
    env: { ...env, AGENT_CREW_TEST_CREATE_ROOM: separate ? "claude" : "codex", AGENT_CREW_TEST_START: "1" },
  });
  children.push(host);
  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  const read = async () => JSON.parse((await lines.next()).value);
  const tell = async command => { host.stdin.write(command + "\n"); return read(); };
  const { setup, room } = await read();
  const saved = () => readFileSync(join(home, "Library/Application Support/com.sizo.agentcrew/rooms/rooms.json"), "utf8");

  const thread = Promise.withResolvers();
  const failure = Promise.withResolvers();
  async function client(name, scripts) {
    const claude = name !== "codex";
    let finished = false;
    let previousAction;
    const { url } = await model(t, claude ? "claude" : "codex", async (body, step) => {
      try {
        // A queued inbox notice can trigger a final model turn after the
        // scripted reply has been verified. Never answer that notice twice.
        if (finished) return null;
        let state;
        if (step > 1) {
          const result = claude ? body.messages.at(-1).content.find(c => c.type === "tool_result")?.content
            : body.input.findLast(c => c.type === "function_call_output")?.output;
          const text = Array.isArray(result) ? result.find(c => c.text?.startsWith("{"))?.text : result;
          assert.ok(text?.startsWith("{"), name + " has no room response at step " + step + ": " + JSON.stringify(result));
          state = JSON.parse(text.split("\n")[0]);
          if (previousAction === "test_connection") assert.deepEqual(state, {connectionTest:"passed",connector:name});
          else assert.equal(state.room, room);
        }
        const action = await scripts[name][step - 1](state);
        previousAction = action?.action;
        finished = step === scripts[name].length;
        return action ?? null;
      } catch (error) { failure.reject(error); return null; }
    });
    const config = { command: app, args: ["--mission-mcp"] };
    if (!claude) writeFileSync(join(env.CODEX_HOME, "config.toml"), `model = "gpt-5.4"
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
    const args = claude
      ? [
          "-p",
          "Test the team",
          "--strict-mcp-config",
          "--tools",
          "",
          "--mcp-config",
          JSON.stringify({ mcpServers: { agent_crew: config } }),
          "--allowedTools",
          "mcp__agent_crew__mission",
          "--model",
          "claude-sonnet-4-6",
        ]
      : ["exec", ...(separate ? ["--json"] : []), "--skip-git-repo-check", "Test the team"];
    const child = spawn(cli(claude ? "claude" : "codex"), args, {
      cwd: separate && !claude ? join(home, "worker") : home,
      timeout: 50000,
      env: claude ? { ...env, ANTHROPIC_BASE_URL: url, ANTHROPIC_API_KEY: "local-test-only" } : env,
    });
    children.push(child);
    child.stdin.end();
    if (!claude && separate)
      createInterface({ input: child.stdout }).on("line", (line) => {
        const row = JSON.parse(line);
        if (row.type === "thread.started") thread.resolve(row.thread_id);
      });
    else child.stdout.resume();
    child.stderr.resume();
    assert.deepEqual(await once(child, "close"), [0, null]);
    assert.ok(finished, name + " exited before its last check");
  }

  function companion(name) {
    const child=spawn(app, ["--mission-link", name], {cwd:home,env});
    children.push(child);
    const replies=createInterface({input:child.stdout})[Symbol.asyncIterator]();
    let id=0;
    return async (method, params={}) => {
      child.stdin.write(JSON.stringify({jsonrpc:"2.0",id:++id,method,params})+"\n");
      const msg=JSON.parse((await replies.next()).value);
      assert.equal(msg.id,id);
      return msg.result;
    };
  }

  const run = scripts => Promise.race([
    failure.promise, Promise.all(Object.keys(scripts).map(name=>client(name, scripts))),
  ]);
  return { home, setup, room, tell, saved, run, companion, thread };
}

test("one Everyone message gets four replies through separate processes without a task", { timeout: 60000 }, async t => {
  const {setup, tell, saved, run, companion} = await fixture(t);
  const first = Promise.withResolvers(), paired = Promise.withResolvers(), notified = Promise.withResolvers();
  const clients = Object.fromEntries(["codex","claude"].map(name => [name, [
    async () => {
      if (name === "claude") await first.promise;
      return {action:"join", code:setup[name]};
    },
    async () => {
      (name === "codex" ? first : paired).resolve();
      const alerts = await notified.promise;
      assert.match(alerts[name], /New user chat message/);
      return {action:"check"};
    },
    state => {
      assert.equal(state.userTask, undefined);
      assert.equal(state.awaitingYourReply.length, 1);
      const [message] = state.awaitingYourReply;
      assert.equal(message.text, "Is everyone here?");
      return {action:"reply", reply_to:message.id, text:name+" here"};
    },
    state => assert.deepEqual(state.awaitingYourReply, []),
  ]]));

  async function listeners() {
    await paired.promise;
    const chats = [];
    for (const name of ["devin","antigravity"]) {
      const send = companion(name);
      const call = args => send("tools/call", {name:"mission_link", arguments:args});
      const {code} = await tell(name);
      assert.equal((await call({action:"join",code})).isError, false);
      assert.equal((await call({action:"listen"})).isError, true);
      await tell(name+"-chat");
      chats.push({name,call});
    }
    // Both helpers must be actively waiting before the window sends the message.
    const answers = chats.map(async ({name,call}) => {
      const result = await call({action:"listen"});
      assert.equal(result.isError, false);
      const data = JSON.parse(result.content[0].text);
      for (const key of ["mission","pendingWork","userTask"]) assert.equal(data[key], undefined);
      assert.equal(data.chat.awaitingYourReply.length, 1);
      const [message] = data.chat.awaitingYourReply;
      assert.equal(message.text, "Is everyone here?");
      const reply = {action:"reply", reply_to:message.id, text:name+" here"};
      assert.equal((await call(reply)).isError, false);
      assert.equal((await call(reply)).isError, true);
    });
    async function broadcast() {
      for (let i = 0; await tell("chat-listeners") !== 2; i++) {
        assert.ok(i < 100, "Both linked helpers must be listening");
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      notified.resolve(await tell("everyone-message"));
    }
    await Promise.all([...answers, broadcast()]);
  }

  await Promise.all([run(clients), listeners()]);
  const [room] = JSON.parse(saved()).rooms;
  const messages = room.entries.filter(e => e.kind === "message");
  assert.equal(messages.length, 1);
  const replies = room.entries.filter(e => e.reply_to === messages[0].id && e.to === "both");
  assert.deepEqual(replies.map(e => e.app ?? e.from).sort(), ["antigravity","claude","codex","devin"]);
  assert.ok(!room.team && !room.pipeline);
  assert.ok(!room.entries.some(e => ["work","linked_work","assign"].includes(e.kind)));
});

test("Codex and two Claude chats split, answer and finish a started task without the user", { timeout: 60000 }, async t => {
  const {home, setup, room, tell, saved, run, companion} = await fixture(t);
  const delivered = /codex · queued, claude · inbox, claude-2 · inbox/;
  const gate = () => Promise.withResolvers();
  const ready = { codex: gate(), claude: gate(), "claude-2": gate() };
  const started = gate(), assigned = gate(), answered = gate(), last = gate();
  const picked = { codex: gate(), claude: gate(), "claude-2": gate() };
  const everyone = gates => Promise.all(Object.values(gates).map(g => g.promise));

  // Each chat's next mission call, given the room state it just received.
  const scripts = {
    codex: [
      () => ({ action: "join", code: setup.codex }),
      async () => { ready.codex.resolve(); return (await started.promise).codex; },
      async state => {
        assert.equal(state.userTask.for, "codex");
        assert.match(state.guidance, /without waiting for the user/);
        picked.codex.resolve();
        await everyone(picked);
        return { action: "assign", target: "claude-2", text: "Check the refund total" };
      },
      async state => { assert.equal(state.pending.to, "claude-2"); assigned.resolve(); await answered.promise; return { action: "check" }; },
      state => {
        assert.equal(state.recent.find(e => e.kind === "reply").text, "Refund total is right");
        return { action: "update", text: "Refund fix is ready", step: "build", status: "passed", version: "abc1234" };
      },
      state => {
        assert.equal(state.pipeline.version, "abc1234");
        assert.deepEqual(state.pipeline.steps.map(s => s.state), ["waiting", "passed", ...Array(5).fill("waiting")]);
        return { action: "finish", text: "Split and checked" };
      },
      state => { assert.equal(state.team.state, "active"); last.resolve(); },
    ],
    claude: [
      async () => { await ready.codex.promise; return { action: "join", code: setup.claude }; },
      async () => { ready.claude.resolve(); return (await started.promise).claude; },
      async state => { assert.equal(state.userTask.for, "claude"); picked.claude.resolve(); await last.promise; return { action: "update", text: "Tests pass", step: "test", status: "passed", version: "abc1234" }; },
      state => { assert.equal(state.pipeline.steps[2].by, "claude"); return { action: "finish", text: "Tests written" }; },
      state => assert.equal(state.team.state, "finished"),
    ],
    "claude-2": [
      async () => {
        await ready.claude.promise;
        const { code } = await tell("helper-fixture");
        assert.ok(!saved().includes(code));
        return { action: "join", code };
      },
      async state => {
        assert.equal(state.yourName, "claude-2");
        const alerts = Object.entries(await tell("start-fixture"));
        // Every chat is still open here, so each real delivery must land.
        for (let i = 0; !delivered.test(saved()); i++) {
          assert.ok(i < 100, "Start work never reached all three chats");
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        started.resolve(Object.fromEntries(alerts.map(([name, text]) => [name, JSON.parse(text.match(/\{.*\}/)[0])])));
        return (await started.promise)["claude-2"];
      },
      async state => { assert.equal(state.userTask.for, "claude-2"); picked["claude-2"].resolve(); await assigned.promise; return { action: "check" }; },
      state => {
        assert.equal(state.pending.text, "Check the refund total");
        return { action: "reply", reply_to: state.waitingForReply, text: "Refund total is right" };
      },
      () => ({ action: "finish", text: "Refunds checked" }),
      state => { assert.ok(state.team.parts.find(p => p.name === "claude-2").done); answered.resolve(); },
    ],
  };

  await run(scripts);
  const [stored] = JSON.parse(saved()).rooms;
  assert.deepEqual(stored.members.map(m => m.name), ["codex", "claude", "claude-2"]);
  assert.ok(stored.team.parts.every(p => p.done));
  assert.deepEqual(stored.pipeline.evidence.map(e => [e.step, e.by]), [["build", "codex"], ["test", "claude"]]);

  // Exercise the installed stdio protocol against the same temporary room.
  // No external app, model, account or global config participates.
  const links=[];
  for(const name of ["antigravity","devin","grok"]) {
    const send=companion(name);
    const call=args=>send("tools/call",{name:"mission_link",arguments:args});
    const {code}=await tell(name);
    assert.ok(code && !saved().includes(code));
    assert.equal((await send("initialize",{protocolVersion:"2025-06-18"})).protocolVersion,"2025-06-18");
    assert.deepEqual((await send("tools/list")).tools.map(t=>t.name),["mission_link"]);
    assert.equal((await call({action:"check"})).isError,true);
    const joined=await call({action:"join",code});
    assert.equal(joined.isError,false,JSON.stringify(joined));
    assert.match(joined.content[0].text,/Test discounts/);
    assert.doesNotMatch(joined.content[0].text,/userTask|session|helperInvite/);
    assert.equal((await call({action:"update",text:name+" checked checkout"})).isError,false);
    links.push(call);
  }
  const file=readFileSync(join(home, "Library/Application Support/com.sizo.agentcrew/rooms/missions",room,"MISSION.md"),"utf8");
  for(const call of links) {
    const {mission}=JSON.parse((await call({action:"check"})).content[0].text);
    assert.ok(file.includes(mission));
    assert.match(mission,/antigravity checked checkout/);
    assert.match(mission,/devin checked checkout/);
    assert.match(mission,/grok checked checkout/);
  }
  // Chat goes through the real helper only after the user turns it on.
  const [other,devin]=links;
  const ask=async (call,args)=>JSON.parse((await call(args)).content[0].text);
  assert.equal((await ask(devin,{action:"check"})).chat,undefined);
  await tell("devin-chat");
  const incoming = ask(devin,{action:"wait"});
  await new Promise(resolve=>setTimeout(resolve,150));
  await tell("devin-message");
  const [message]=(await incoming).chat.awaitingYourReply;
  assert.equal(message.text,"Did checkout pass?");
  const answer={action:"reply",reply_to:message.id,text:"Yes, all of it"};
  assert.equal((await other(answer)).isError,true);
  assert.deepEqual((await ask(devin,answer)).chat.awaitingYourReply,[]);
  assert.equal((await devin(answer)).isError,true);
  assert.equal((await ask(other,{action:"check"})).chat,undefined);
  // Two linked processes wait without blocking each other or the owner.
  const inboxes=[other,devin].map(call=>ask(call,{action:"wait"}));
  await new Promise(resolve=>setTimeout(resolve,150));
  assert.deepEqual(await tell("linked-start"),{});
  const offers=await Promise.all(inboxes);
  assert.equal((await ask(links[2],{action:"check"})).pendingWork,undefined);
  const ids=offers.map(v=>v.pendingWork.id);
  assert.notEqual(ids[0],ids[1]);
  for(const [i,call] of [other,devin].entries()) {
    assert.equal(offers[i].userTask,undefined);
    assert.equal((await call({action:"pickup",reply_to:ids[1-i]})).isError,true);
    const pickup={action:"pickup",reply_to:ids[i]};
    const result=await ask(call,pickup);
    assert.equal(result.userTask.for,["antigravity","devin"][i]);
    assert.equal(result.userTask.text,"Check the receipt totals");
    assert.equal(result.mission,undefined);
    assert.equal((await call(pickup)).isError,true);
    assert.equal((await call({action:"update",reply_to:ids[i],text:"Checking receipts"})).isError,false);
    assert.equal((await ask(call,{action:"finish",reply_to:ids[i],text:"Totals verified"})).finished,ids[i]);
  }
  assert.deepEqual(JSON.parse(saved()).rooms[0].entries.filter(e=>e.kind==="linked_work").map(e=>e.delivery),["finished","finished"]);
  const waiting=other({action:"wait"});
  await tell("pause-fixture");
  assert.equal((await waiting).isError,true);
  for(const call of links) assert.equal((await call({action:"check"})).isError,true);
});

test("Settings tests work before joining, return no room data and require the matching connector", {timeout:45000},async t=>{
  const {tell,run,companion,saved}=await fixture(t);
  const start=async app => (await tell("connection-"+app))[app].code;
  const primary={};
  for (const app of ["codex","claude"]) {
    const code=await start(app);
    primary[app]=[()=>({action:"test_connection",code}), result=>{
      assert.deepEqual(result,{connectionTest:"passed",connector:app});
    }];
  }
  await run(primary);
  for(const app of ["devin","antigravity","cursor","desktop","copilot","gemini","grok"]){
    const send=companion(app);
    const call=code=>send("tools/call",{name:"mission_link",arguments:{action:"test_connection",code}});
    const code=await start(app);
    assert.equal((await call(await start("codex"))).isError,true);
    const result=await call(code);
    assert.equal(result.isError,false);
    assert.deepEqual(JSON.parse(result.content[0].text),{connectionTest:"passed",connector:app});
    assert.equal((await call(code)).isError,true);
    const status=(await tell("connection-status"))[app];
    assert.equal(status.status,"active");
    assert.equal(typeof status.passedAgo,"number");
    assert.equal(status.code,undefined);
  }
  // The disposable host saves rooms only after two chats join.
  assert.throws(saved,{code:"ENOENT"});
});

test(
  "Claude coordinates Codex in its own folder through receipt, evidence and review",
  { timeout: 60000 },
  async (t) => {
    const { home, setup, run, tell, saved, thread } = await fixture(t, true);
    const first = Promise.withResolvers(),
      start = Promise.withResolvers(),
      ready = Promise.withResolvers();
    const sent = Promise.withResolvers(),
      report = Promise.withResolvers(),
      done = Promise.withResolvers();
    const check = () => ({ action: "check" });
    let id;
    const send = (body) => ({ action: "coordinate", reply_to: id, text: JSON.stringify(body) });
    const checkpoint = () => send({ op: "checkpoint", summary: "Checking totals", dirty: false });
    const task = (s) => s.mission.record.tasks[0];
    const disk = () => JSON.parse(saved()).rooms[0];
    await run({
      claude: [
        () => ({ action: "join", code: setup.claude }),
        async () => {
          first.resolve();
          return (await start.promise).claude;
        },
        (s) => {
          assert.equal(s.userTask.for, "claude");
          assert.match(s.guidance, /Coordinate and review. Never implement, edit/);
          assert.match(s.guidance, /Without owner-specified manager_checks, review reports only/);
          return checkpoint();
        },
        async () => {
          await ready.promise;
          return check();
        },
        (s) => {
          const m = s.mission.record;
          assert.equal(m.manager, "claude");
          assert.notEqual(m.people.codex.workspace, m.people.claude.workspace);
          assert.ok(!JSON.stringify(m).includes(home));
          return send({
            op: "assign",
            revision: m.revision,
            owner: "codex",
            goal: "Read the total",
            acceptance: "42",
          });
        },
        async (s) => {
          assert.equal(task(s).state, "pending");
          assert.equal(disk().mission.tasks[0].state, "pending");
          sent.resolve();
          await report.promise;
          return check();
        },
        (s) => {
          assert.equal(task(s).evidence, "6 x 7 = 42");
          return send({ op: "accept", task: task(s).id, revision: task(s).revision, summary: "Matches 42" });
        },
        (s) =>
          send({
            op: "complete",
            revision: s.mission.record.revision,
            summary: "Checked",
            evidence: "42 matches",
          }),
        (s) => {
          assert.equal(s.mission.record.state, "done");
          done.resolve();
        },
      ],
      codex: [
        async () => {
          await first.promise;

          await tell(
            "bind-fixture " +
              JSON.stringify({
                action: "bind_session",
                code: setup.codex,
                target: "codex",
                file: await thread.promise,
                text: join(home, "worker"),
              }),
          );
          return { action: "join", code: setup.codex };
        },
        async (s) => {
          assert.equal(s.yourName, "codex");
          const alerts = Object.entries(await tell("coordinate-fixture"));
          for (let i = 0; !["claude · inbox", "codex · queued"].every((msg) => saved().includes(msg)); i++) {
            assert.ok(i < 150, "Delivery failed");
            await new Promise((r) => setTimeout(r, 50));
          }
          id = disk().mission.id;
          start.resolve(
            Object.fromEntries(alerts.map(([name, text]) => [name, JSON.parse(text.match(/\{.*\}/)[0])])),
          );
          return (await start.promise).codex;
        },
        (s) => {
          assert.equal(s.userTask.for, "codex");
          assert.match(s.guidance, /Wait for a task/);
          return checkpoint();
        },
        async () => {
          ready.resolve();
          await sent.promise;
          return check();
        },
        (s) => send({ op: "ack", task: task(s).id, revision: task(s).revision }),
        (s) => {
          assert.equal(disk().mission.tasks[0].state, "received");
          return send({
            op: "report",
            task: task(s).id,
            revision: task(s).revision,
            summary: "42",
            evidence: "6 x 7 = 42",
            next: "Review",
          });
        },
        async (s) => {
          assert.equal(task(s).state, "review");
          report.resolve();
          await done.promise;
          return check();
        },
        (s) => {
          assert.equal(s.team.state, "finished");
          assert.equal(task(s).state, "accepted");
        },
      ],
    });
    assert.equal(disk().mission.state, "done");
  },
);
