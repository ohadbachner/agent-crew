import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServer } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

let server, ui;
before(async () => {
  globalThis.location = { search: "?mock" };
  server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false },
    esbuild: { jsx: "automatic" }, optimizeDeps: { noDiscovery: true } });
  ui = await server.ssrLoadModule("/src/Rooms.tsx");
});
after(async () => { delete globalThis.location; await server?.close(); });

function fixture() {
  return { id: "a", goal: "Check discounts", manager: "codex", conflicts: ["src/cart.ts"], paused: false, notices: 2,
    members: [
      { id: "manager", provider: "codex", cwd: "/project", task: "", files: ["src/Cart.ts"], excluded: [] },
      { id: "worker", provider: "claude", cwd: "/project", task: "Check expiry", files: ["src/cart.ts"], excluded: [] },
    ],
    entries: [{ id: 7, at: 0, text: "Refunds < 10?", to: "codex", from: "claude", kind: "review", delivery: "codex · queued" }],
    pending: 7 };
}

function show(room) {
  const agents = [{ id: "worker", source: "claude", cwd: "/project", files: ["src/expiry.ts"] }];
  return renderToStaticMarkup(createElement(ui.Mission, { room, agents, send: async () => {} }));
}

test("both tool commands quote the same installed path", () => {
  const commands = ui.instructions("/A Desk/O'Hara/app").split("\n");
  assert.equal(commands.length, 2);
  assert.match(commands[0], /^claude mcp add --scope user agent_crew -- /);
  assert.match(commands[1], /^codex mcp add agent_crew -- /);
  assert.equal(commands[0].split(" -- ")[1], commands[1].split(" -- ")[1]);
  assert.ok(commands[1].endsWith("' --mission-mcp"));
  assert.ok(commands[1].includes("'\\''"));
});

test("creating a room uses the app and requires a goal", () => {
  const html = renderToStaticMarkup(createElement(ui.Start, { command: "/app", create: async () => {}, cancel: () => {} }));
  assert.match(html, /Room goal/);
  assert.match(html, /Who manages the room/);
  assert.match(html, /type="submit"[^>]*disabled/);
  assert.match(html, /Create room/);
  assert.match(html, /Cancel/);
  assert.doesNotMatch(html, /Use the Agent Crew mission tool to invite/);
});

test("app-created rooms show both provider invitations and retire each used code", () => {
  const room = { ...fixture(), entries: [], conflicts: [], pending: null };
  const setup = { codex: "ABCDEF000001", claude: "ABCDEF000002", expiresInSeconds: 541 };
  const empty = show({ ...room, members: [], setup });
  assert.match(empty, /Copy for Codex/);
  assert.match(empty, /Copy for Claude Code/);
  assert.match(empty, /10 min left/);
  assert.doesNotMatch(empty, /Mission message/);
  for (const [first, other] of [[0, 1], [1, 0]]) {
    const joined = room.members[first], next = room.members[other];
    const second = show({ ...room, members: [joined], invitation: { code: setup[next.provider], expiresInSeconds: 60 } });
    assert.ok(second.includes(setup[next.provider]));
    assert.ok(!second.includes(setup[joined.provider]));
    assert.match(second, /1 min left/);
  }
  assert.doesNotMatch(show(room), /Copy invitation|Join Agent Crew/);
});

test("a room list distinguishes same-goal rooms and hides message and invitation content", () => {
  const active = fixture();
  const both = { ...active, id:"room-two", members:[], setup:{codex:"CODEX_SECRET",claude:"CLAUDE_SECRET",expiresInSeconds:180} };
  const html = renderToStaticMarkup(createElement(ui.RoomList, {rooms:[active, both], id:active.id, open:()=>{}}));
  assert.match(html, /aria-current="page"/);
  assert.match(html, /Invite both chats/);
  assert.match(html, /File conflict/);
  assert.match(html, /om-two/);
  assert.doesNotMatch(html, /SECRET|Refunds/);
  assert.equal(ui.roomStatus({...active,paused:true}).label, "Paused");
  assert.equal(ui.roomStatus({...active,conflicts:[]}).label, "Review by Codex");
  assert.equal(ui.roomStatus({...active,conflicts:[],notices:8}).label, "Notices on hold");
  active.members[0].connected = false;
  assert.equal(ui.roomStatus(active).label, "Reconnect");
});

test("show the manager, worker, review, separate edit evidence and overlap", () => {
  const room = fixture();
  const html = show(room);
  for (const text of ["Manager", "Worker", "Review requested from Codex", "Check expiry", "Refunds &lt; 10?",
    "Queued in Codex", "Last edit", "src/expiry.ts", "Plans to edit", "Who should edit"]) assert.ok(html.includes(text), text);
  room.conflicts = [];
  assert.doesNotMatch(show(room), /Who should edit/);
});

test("pause blocks sending, queued notices are explained, waiting shows no composer", () => {
  const room = fixture();
  const paused = show({ ...room, paused: true, notices: 8 });
  assert.match(paused, /Sharing paused/);
  assert.match(paused, /Allow 8 more notices/);
  assert.match(paused, /<input[^>]*disabled/);
  room.members.pop();
  const waiting = show(room);
  assert.match(waiting, /Waiting for Claude Code/);
  assert.doesNotMatch(waiting, /Mission message|Refunds/);
  const invitation = show({ ...room, invitation:{code:"AACCDDEEFF11",expiresInSeconds:301} });
  assert.match(invitation,/Copy invitation/);
  assert.match(invitation,/Join Agent Crew AACCDDEEFF11/);
  assert.match(invitation,/6 min left/);
});

test("a restored room names the missing chat and cannot resume without it", () => {
  const room = { ...fixture(), paused: true };
  room.members[0].connected = true;
  room.members[1].connected = false;
  const html = show(room);
  assert.equal(html.match(/Waiting to reconnect/g)?.length, 1);
  assert.match(html, /Open the same Claude Code chat/);
  assert.match(html, /<button[^>]*disabled=""[^>]*>(?:<[^>]*>)*Resume/);
  room.members[1].connected = true;
  const ready = show(room);
  assert.doesNotMatch(ready, /Waiting to reconnect|Agent Crew restarted/);
  assert.doesNotMatch(ready, /<button[^>]*disabled=""[^>]*>(?:<[^>]*>)*Resume/);
});

test("diagram follows the last speaker, assignments stay with the user and the Architect seat starts empty", () => {
  const room = fixture();
  const html = show(room);
  for (const label of ["Claude Code → Codex · Review requested", "You assign work", "Waiting for your assignment",
    "Close request", "Open seat", "Read only", "Invite a chat"]) assert.ok(html.includes(label),label);
  const invited = show({ ...room, architect_code: "ACACACACACAC" });
  assert.match(invited,/Join Agent Crew ACACACACACAC/);
  assert.match(invited,/Revoke code/);
  const watching=show({ ...room, architect:{provider:"codex",id:"observer",cwd:"/project"} });
  assert.match(watching,/Private messages stay hidden/);
  assert.doesNotMatch(watching,/Open seat/);
});

test("renders every planned path, directory exceptions and each independently actionable conflict", () => {
  const room = fixture();
  room.members[0].files = ["src", "docs/tips.md"];
  room.members[0].excluded = ["src/test.ts"];
  room.conflicts = ["src/cart.ts","docs/tips.md"];
  const html = show(room);
  assert.equal(html.match(/Who should edit/g)?.length,2);
  assert.match(html,/Handed off/);
  assert.match(html,/src\/test.ts/);
});

test("chat distinguishes fetching from answering and labels private answers", () => {
  const room = fixture();
  const question = {id: 8, at: 0, from: "you", to: "both", text: "Who can help?", kind: "message",
    delivery: "codex · queued, claude · inbox", fetched_by: ["codex"]};
  room.entries.push(question);
  assert.match(show(room), /Codex · Checked/);
  assert.match(show(room), /Claude Code · In inbox/);
  room.entries.push({id: 9, at: 0, from: "codex", to: "both", text: "I can help.", kind: "reply", reply_to: 8, delivery: "room"});
  const html = show(room);
  assert.match(html, /Codex · Replied/);
  assert.match(html, /rm-quote/);
  assert.match(html, /I can help/);
  assert.match(html, /role="log"/);
  room.entries[1].to = "codex";
  room.entries[2].to = "you";
  assert.equal(show(room).match(/>Private</g)?.length, 2);
  assert.doesNotMatch(show(room), /Claude Code · In inbox/);
});
