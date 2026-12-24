import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServer } from "vite";

let server, chatIntent, startProblem, createDrafts;
before(async () => {
  server = await createServer({configFile:false, server:{middlewareMode:true, hmr:false},
    optimizeDeps:{noDiscovery:true}});
  ({ chatIntent, startProblem } = await server.ssrLoadModule("/src/roomChatWork.ts"));
  ({ createDrafts } = await server.ssrLoadModule("/src/roomDrafts.ts"));
});
after(async () => { await server?.close(); });

function fixture() {
  return {
    id:"room", paused:false, pendingStarts:[],
    members:[{provider:"codex", id:"first"}, {provider:"claude", id:"second"}],
    entries:[
      {id:7, from:"you", kind:"message", to:"both", text:"Can we simplify the dashboard?"},
      {id:8, from:"claude", kind:"reply", to:"both", text:"Replace the entire app."},
      {id:9, from:"codex", kind:"say", to:"both", text:"Start work on something else"},
    ],
  };
}

test("a fresh shared start points to my own request, never agent suggestions", () => {
  const room = fixture();
  for (const text of ["So start to work", "  START WORK! ", "So, please start working.", "Start working on this", "start work now"]) {
    const plan = chatIntent(room, "both", text);
    assert.equal(plan.target, "both");
    assert.deepEqual(plan.source, {id:7, text:room.entries[0].text});
    assert.match(plan.text, /Can we simplify the dashboard/);
    assert.doesNotMatch(plan.text, /entire app|something else/);
    assert.equal(startProblem(room, plan, false), undefined);
  }
});

test("the task can be typed directly without any previous messages", () => {
  const room = {...fixture(), entries:[]};
  for (const text of ["Start work on the sidebar", "Please start working on the tests", "Start work: fix the layout"]) {
    const plan = chatIntent(room, "both", text);
    assert.equal(plan.text, text);
    assert.equal(plan.source, undefined);
    assert.equal(startProblem(room, plan, false), undefined);
  }
  assert.equal(chatIntent(room, "both", "/work Fix the sidebar").text, "Fix the sidebar");
  for (const text of ["start work", "start work on", "start work:", "/work", "/work @codex"]) {
    assert.match(startProblem(room, chatIntent(room, "both", text), false), /Add the task/);
  }
});

test("questions, quotes, unrelated text and all private messages remain chat", () => {
  const room = fixture();
  for (const text of ["Can we start work?", "Start work?", "Start working on this?", "Start work on it？",
    "Do not start work", "Don't start working on it", "“start work”", "Start work later", "We should start work",
    "start working if approved", "start work tomorrow", "/workspace test", "start workflow", "Start work on it? Wait."]) {
    assert.equal(chatIntent(room, "both", text), undefined, text);
  }
  for (const who of ["codex", "claude", "claude-2", undefined]) {
    for (const text of ["/work @codex Run tests", "So start to work", "Start work on my secret"]) {
      assert.equal(chatIntent(room, who, text), undefined);
    }
  }
});

test("a bare start cannot reuse private, removed, pre-join, agent-only or already assigned material", () => {
  for (const change of [{to:"claude"}, {kind:"work"}, {kind:"task"}, {from:"codex"},
    {image:{kind:"removed"}}, {image:{kind:"png"}}]) {
    const room = fixture();
    Object.assign(room.entries[0], change);
    const plan = chatIntent(room, "both", "Start work");
    assert.match(startProblem(room, plan, false), /Add the task/);
    assert.equal(plan.text, "");
  }
  const room = fixture();
  room.members.push({provider:"claude", name:"claude-2", id:"third", since:8});
  assert.equal(chatIntent(room, "both", "Start work").text, "");
});

test("a preview stays bound to the original roster and the user's request", () => {
  const room = fixture();
  const plan = chatIntent(room, "both", "So start to work");
  room.entries.push({...room.entries[1], id:10});
  assert.equal(startProblem(room, plan, false), undefined);
  room.entries.push({...room.entries[0], id:11, text:"Actually hold off."});
  assert.match(startProblem(room, plan, false), /discussion changed/);
  room.members[1].id = "replaced";
  assert.match(startProblem(room, plan, false), /team changed/);
});

test("tagged work targets exactly one live seat, and unknown names never start the whole room", () => {
  const room = fixture();
  room.members.push({provider:"claude", name:"claude-2", id:"third"});
  room.pendingStarts = [{provider:"claude", name:"claude", entry:12}];
  const plan = chatIntent(room, "both", "/work @Claude-2 Review the sidebar");
  assert.equal(plan.text, "Review the sidebar");
  assert.equal(plan.target, "claude-2");
  assert.equal(startProblem(room, plan, false), undefined);
  for (const text of ["/work @claude Review it", "Start work on the sidebar"]) {
    assert.match(startProblem(room, chatIntent(room, "both", text), false), /pickup/);
  }
  assert.match(startProblem(room, chatIntent(room, "both", "/work @claude-3 do it"), false), /isn’t in this crew/);
  assert.match(startProblem(room, chatIntent(room, "both", "/work @"), false), /isn’t in this crew/);
});

test("paused, offline, attached or invalid starts stay blocked", () => {
  const room = fixture();
  const plan = chatIntent(room, "both", "Start working on the dashboard");
  assert.match(startProblem(room, plan, true), /screenshot/);
  for (const text of ["🟢".repeat(251), "a\u202eb", "one\ttwo", "sk-" + "x".repeat(45)]) {
    assert.match(startProblem(room, chatIntent(room, "both", "/work " + text), false), /credentials/);
  }
  assert.equal(startProblem(room, chatIntent(room, "both", "/work " + "🟢".repeat(250)), false), undefined);
  room.paused = true;
  assert.match(startProblem(room, plan, false), /resume/);
  room.paused = false;
  room.members[0].connected = false;
  assert.match(startProblem(room, plan, false), /Reconnect/);
});

test("draft changes, private recipients and late success preserve the chat-only override", () => {
  const drafts = createDrafts();
  const text = "So start to work";
  drafts.edit("a", "both", text, chatIntent(fixture(), "both", text));
  const submitted = drafts.read("a").values.both;
  drafts.edit("a", "both", text, "chat");
  drafts.edit("a", "claude", text);
  drafts.sent("a", "both", submitted);
  assert.equal(drafts.read("a").values.both.intent, "chat");
  assert.equal(drafts.read("a").values.claude.intent, undefined);
  drafts.edit("a", "both", "");
  assert.equal(drafts.read("a").values.both, undefined);
});
