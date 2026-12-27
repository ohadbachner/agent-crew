import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServer } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

let server, ui, work;
before(async () => {
  globalThis.location = { search: "?mock" };
  server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false },
    esbuild: { jsx: "automatic" }, optimizeDeps: { noDiscovery: true } });
  ui = await server.ssrLoadModule("/src/Rooms.tsx");
  work = await server.ssrLoadModule("/src/roomWork.ts");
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

function show(room, agents = [{ id: "worker", source: "claude", cwd: "/project", files: ["src/expiry.ts"] }]) {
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

test("New crew starts on Mission and requires a name before choosing agents", () => {
  const html = renderToStaticMarkup(createElement(ui.Start, { command: "/app", create: async () => {}, cancel: () => {} }));
  assert.match(html, /Crew goal/);
  assert.match(html, /Crew name/);
  assert.match(html, /Manager<select/);
  assert.match(html, /What’s the mission/);
  assert.match(html, /Choose agents/);
  assert.equal((html.match(/class="ui-onb-step" hidden/g)??[]).length,2);
  assert.match(html, /You approve merges/);
  for (const label of ["Plan only","Build &amp; review","Full release","Stages and leads","What does done look like?"])
    assert.ok(html.includes(label),label);
  assert.match(html, /type="submit"[^>]*disabled/);
  assert.doesNotMatch(html, />Create crew<\/button>/);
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
  assert.equal(ui.roomStatus({...active,conflicts:[],notices:8}).label, "Review by Codex");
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
  assert.doesNotMatch(paused, /Allow 8 more notices/);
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
  assert.match(html, />Reconnect</);
  assert.match(html, /<button[^>]*disabled=""[^>]*>(?:<[^>]*>)*Resume/);
  room.members[1].connected = true;
  const ready = show(room);
  assert.doesNotMatch(ready, /Waiting to reconnect|Agent Crew restarted/);
  assert.doesNotMatch(ready, /<button[^>]*disabled=""[^>]*>(?:<[^>]*>)*Resume/);
});

test("update help targets only missing chats and leaves sharing under owner control", () => {
  const room = { ...fixture(), paused:true };
  for (const m of room.members) m.connected = false;
  const both = show(room);
  assert.match(both, /choose Reconnect. Choose Resume once everyone is back/);
  const automatic = show({ ...room, user_paused:false });
  assert.match(automatic, /Sharing continues when everyone is back/);
  assert.doesNotMatch(automatic, /Choose Resume/);
  assert.match(both, /Still waiting after an update/);
  assert.match(both, /Copy reconnect message/);
  assert.match(both, /\/mcp/);
  assert.match(both, /quit and reopen the desktop app once/);
  room.members[1].connected = true;
  assert.doesNotMatch(show(room), /\/mcp/);
  room.members[0].connected = true;
  assert.doesNotMatch(show(room), /Still waiting after an update/);
  assert.match(show(room), /Sharing paused. Choose Resume/);
});

test("work view replaces counts and the shared task picker, assignments stay with the user", () => {
  const room = fixture();
  const html = show(room);
  assert.doesNotMatch(html, /rm-flow|Assign to|Roles and assignments/);
  assert.match(show({...room,conflicts:[]}), /Claude Code requested a review from Codex/);
  for (const label of ["Choose who edits the shared files", "You assign work", "Review for Claude Code",
    "Assign task for Codex", "Change task for Claude Code",
    "Close request", "Open seat", "Read only", "Invite a chat"]) assert.ok(html.includes(label),label);
  const invited = show({ ...room, architect_code: "ACACACACACAC" });
  assert.match(invited,/Join Agent Crew ACACACACACAC/);
  assert.match(invited,/Revoke code/);
  const settings = html => html.slice(html.indexOf('class="rm-settings"'));
  assert.ok(!settings(invited).includes("ACACACACACAC"), "an open invitation is never folded");
  const pending = show({ ...room, links:[{app:"devin",code:"DEDEDEDEDEDE",status:"invited"}] });
  assert.doesNotMatch(pending, /aria-label="Devin details"/);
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

test("the picker searches only goal, project and room ID and never falls back to a different requested room", () => {
  const room = { ...fixture(), id: "first-720f9b", invitation: { code: "0123456789AF" } };
  for (const q of ["DISCOUNT", "Project", "#720f9b", " 720f9B "]) assert.ok(ui.matchesRoom(room, q), q);
  for (const q of ["refunds", "worker", "0123456789AF", "expiry"]) assert.ok(!ui.matchesRoom(room, q), q);
  assert.equal(ui.selectedRoom([room], ""), room);
  assert.equal(ui.selectedRoom([room], room.id), room);
  assert.equal(ui.selectedRoom([room], "expired"), undefined);
  const html = renderToStaticMarkup(createElement(ui.RoomList, {rooms:[room],id:room.id,open:()=>{}}));
  assert.match(html, /Find a crew/);
  assert.match(html, /Needs you/);
  assert.doesNotMatch(html, /0123456789AF|Refunds/);
});

test("new activity counts only agent entries since the last visit", () => {
  const room = fixture();
  room.entries.push({id:8,from:"you"}, {id:9,from:"crew"}, {id:10,from:"codex"});
  assert.equal(ui.newActivity(room, 6), 2);
  assert.equal(ui.newActivity(room, 7), 1);
  assert.equal(ui.newActivity(room, 10), 0);
  assert.equal(ui.newActivity(room, undefined), 0);
});

test("search includes earlier messages, keeps open requests visible outside search and stays in the selected room", () => {
  const room = fixture();
  room.entries.push(...Array.from({length:15}, (_,i) => ({id:8+i, text:"message " + i})));
  assert.deepEqual(ui.visibleEntries(room,false,"").map(e=>e.id), [7,15,16,17,18,19,20,21,22]);
  assert.deepEqual(ui.visibleEntries(room,false,"  MESSAGE 2 ").map(e=>e.id), [10]);
  assert.deepEqual(ui.visibleEntries({...room,entries:[]},true,"Refunds"), []);
  assert.equal(ui.visibleEntries(room,true,"").length, 16);
  assert.match(show(fixture()), /Find messages/);
});

test("drafts are isolated by room and recipient and late delivery cannot erase a newer edit", async () => {
  const { createDrafts } = await server.ssrLoadModule("/src/roomDrafts.ts");
  const drafts = createDrafts();
  drafts.edit("a", "claude", "Private");
  const sent = drafts.read("a").values.claude;
  drafts.edit("a", "both");
  assert.equal(drafts.read("a").values.both, undefined);
  drafts.edit("a", "both", "Public");
  drafts.edit("b", "claude", "Other room");
  drafts.edit("a", "claude", "Private");
  drafts.sent("a", "claude", sent);
  assert.equal(drafts.read("a").values.claude.text, "Private");
  drafts.sent("a", "claude", drafts.read("a").values.claude);
  assert.equal(drafts.read("a").values.claude, undefined);
  assert.equal(drafts.read("a").values.both.text, "Public");
  assert.equal(drafts.read("b").values.claude.text, "Other room");
  drafts.retain(new Set(["b"]));
  assert.equal(drafts.read("a"), undefined);
});

test("a chat's local work needs its exact session and never includes raw prompts or tool text", () => {
  const room = fixture();
  const m = room.members[0];
  const a = { source:m.provider, id:m.id, cwd:m.cwd, status:"active", files:[],
    events:[{name:"apply_patch",ts:Date.now(),summary:"SECRET argument"}],
    lastActivity:"SECRET transcript",lastPrompt:"SECRET prompt",title:"SECRET title",error:"SECRET details" };
  const html = show(room, [a]);
  assert.match(html, /Editing files/);
  assert.doesNotMatch(html, /SECRET/);
  for (const other of [{id:"other"}, {source:"claude"}, {cwd:"/other"}]) {
    assert.equal(work.localChat(m,[{...a,...other}]), undefined);
  }
  assert.equal(work.localChat(m,[a,a]), undefined);
  assert.equal(work.localChat(m,[{...a,status:"done",statusReason:"Outside the selected window"}]), undefined);
  assert.doesNotMatch(show({...room, members:[{...m,connected:false},room.members[1]]},[a]), /Editing files/);
  assert.equal(work.workStatus(m, {...a, status:"done"}).label,"Turn finished");
  assert.equal(work.workStatus(m, {...a, status:"waiting",statusReason:"Waiting for permission"}).label,"Needs permission");
  assert.equal(work.workStatus(m, {...a, status:"failed"}).label,"Turn failed");
  assert.equal(work.workStatus(m, {...a, status:"idle",running:true}).label,"Idle");
  assert.equal(work.workStatus(m,a,Date.now()+31_000).label,"Working");
  assert.equal(work.workStatus(m,{...a, lastInputAt:Date.now()+1}).label,"Working");
  assert.equal(work.workStatus(m, {...a, events:[{name:"SECRET",ts:Date.now()}]}).label,"Working");
});

test("a new assignment supersedes earlier reports and private messages never become work reports", () => {
  const room = {...fixture(), pending:null, conflicts:[]};
  const m = room.members[0];
  const update = {id:6,kind:"update",from:"codex",to:"both",text:"First pass",delivery:"room",at:1};
  room.entries.unshift(update);
  const reply = {id:8,kind:"reply",from:"codex",to:"claude",reply_to:7,text:"Rechecked the fix",delivery:"room",at:2};
  room.entries.push(reply, {...reply,id:9,to:"you",text:"PRIVATE"}, {...reply,id:10,to:"both",text:"PUBLIC CHAT"});
  assert.equal(work.workReport(room,m).entry,reply);
  const summary = show(room).split("rm-thread")[0];
  assert.match(summary,/Last review reply/);
  assert.doesNotMatch(summary,/First pass|PRIVATE|PUBLIC CHAT/);
  room.entries.push({...reply,id:11,from:"you",kind:"task",to:"codex",text:"New work"});
  m.task="New work";
  room.entries.push({...reply,id:12,text:"Reply to previous assignment"});
  assert.equal(work.workReport(room,m),undefined);
  assert.match(show(room),/Change task for Codex/);
  room.entries.push({...update,id:13,text:"Checking the new task"});
  assert.equal(work.workReport(room,m).entry.id,13);
});

test("show the outstanding request even after chat activity, and clear it on closure", () => {
  const room = {...fixture(), conflicts:[]};
  room.entries.push(...Array.from({length:12},(_,i)=>({id:i+8,kind:"say",from:"codex",to:"claude",text:"Other work"})));
  assert.equal(work.connectionLabel(room),"Claude Code requested a review from Codex");
  room.entries[0].kind="ask";
  assert.equal(work.connectionLabel(room),"Claude Code asked Codex a question");
  assert.match(work.connectionLabel({...room,paused:true}),/paused/);
  assert.match(work.connectionLabel({...room,conflicts:["src/cart.ts"]}),/Choose/);
  room.pending=null;
  assert.equal(work.connectionLabel(room),"Chats paired");
});

test("a review still links to the open request while each side keeps its own progress", () => {
  const room = {...fixture(),conflicts:[]};
  room.members[0].task = "Implement pricing";
  room.entries.unshift({id:6,kind:"update",at:0,from:"codex",to:"both",text:"Pricing tests ready",delivery:"room"});
  const html = show(room);
  const workView = html.split('aria-label="Work by chat"')[1].split('class="rm-thread"')[0];
  assert.match(workView, /Pricing tests ready/);
  assert.match(workView, /Claude Code requested a review from Codex/);
  assert.match(workView, /View request/);
  assert.doesNotMatch(workView, /Refunds/);
  assert.doesNotMatch(show({...room,pending:null}), /View request/);
});

test("Start work is a separate decision, available only on the user's shared messages", async () => {
  const room = {...fixture(), pending:null, conflicts:[]};
  const shared = { id:8, from:"you", kind:"message", to:"both", text:"Check totals", at:1, delivery:"room" };
  room.entries.push({...shared, id:9, to:"claude"}, {...shared, id:10, from:"codex"});
  assert.doesNotMatch(show(room), /Start work from this message/);
  room.entries.push({...shared, id:11});
  assert.equal(show(room).match(/Start work from this message/g)?.length,1);
  const { StartWork } = await server.ssrLoadModule("/src/RoomStart.tsx");
  const dialog = (target, text) => renderToStaticMarkup(createElement(StartWork, {
    room, initial:{target,text}, busy:false, error:"", close:()=>{}, start:async()=>{}
  }));
  assert.match(dialog("both", "Check totals"), /Start 2 agents/);
  assert.match(dialog("claude", "Check totals"), /Start Claude Code/);
  assert.match(dialog("codex", "Check totals"), /Start Codex/);
  for (const text of ["", "  ", "one\ntwo", "🟢".repeat(251)]) {
    assert.match(dialog("both", text), /<button[^>]*disabled=""[^>]*>(?:<[^>]*>)*Start 2 agents/);
  }
  room.pendingStarts = [{provider:"claude", entry:11, secondsLeft:600}];
  assert.match(dialog("both","Check totals"), /pending start/);
  assert.doesNotMatch(dialog("codex","Check totals"), /pending start/);
  room.paused = true;
  assert.match(dialog("codex","Check totals"), /resume sharing first/);
});

test("Now and pickup receipts stay specific to each selected chat", () => {
  const room = {...fixture(), pending:null, conflicts:[], pendingStarts:[{provider:"claude", entry:10, secondsLeft:61}]};
  const [codex, claude] = room.members;
  const now = 1_000_000;
  const event = {from:"codex",to:"both",kind:"update",text:"Running tests",id:8,at:now-61000,delivery:"room"};
  const start = {id:10,from:"you",to:"both",kind:"work",text:"Check totals",at:now,delivery:"codex · queued, claude · inbox",fetched_by:["codex"]};
  const agent = { source:"codex",id:codex.id,cwd:codex.cwd,status:"active",updatedAt:now,files:[],events:[] };
  room.entries.push(event, {...event,from:"claude",id:9}, start);
  codex.task = start.text;
  assert.equal(work.workReport(room,codex),undefined);
  assert.equal(work.workReport(room,claude).entry.id,9);
  assert.equal(work.nowLine(room,codex,[agent],now).label,"Working · Check totals");
  assert.equal(work.nowLine(room,claude,[agent],now).label,"Awaiting pickup");
  assert.equal(ui.roomStatus(room).label,"Awaiting pickup");
  const html = show(room,[agent]);
  assert.match(html,/aria-label="Now"/);
  assert.match(html,/Codex · Picked up/);
  assert.match(html,/Claude Code · In inbox · 2 min left/);
  assert.match(html,/Cancel start for Claude Code/);
  assert.doesNotMatch(html,/Cancel start for Codex/);
  room.pendingStarts = [];
  assert.match(show(room), /Claude Code · Not picked up/);
  room.entries.push({...event,id:11}, {...event,id:12,kind:"reply",text:"PRIVATE",to:"you"});
  assert.equal(work.nowLine(room,codex,[agent],now).label,"Working · Running tests");
  assert.equal(work.nowLine(room,codex,[agent],now).time,"1m ago");
  assert.equal(work.nowLine(room,codex,[agent],now+600_000).label,"Working · Check totals");
});

test("the room has its own approvals control but no decision on the basis of local activity",()=>{
  const room = fixture();
  const agent = { source:"codex",id:"manager",cwd:"/project",status:"waiting",statusReason:"Waiting for permission",files:[] };
  const html=show(room,[agent]);
  assert.match(html,/Approvals/);
  assert.match(html,/Needs permission/);
  assert.doesNotMatch(html,/Approve once|Review command|Reject and send/);
  assert.ok(html.indexOf("rm-current") < html.indexOf("Work by chat"));
  room.entries.push({id:8,kind:"update",from:"codex",to:"both",text:"Sample",at:1,delivery:"room",image:{kind:"image/png",opened_by:[]}});
  assert.match(show(room),/Picture for you · Only visible on this Mac/);
});

test("a paired room has a single live document and gracefully reports a blocked copy", () => {
  const brief = { sections: [], markdown: "# Mission", path: "/mock/missions/a/MISSION.md", roadmap: [], revision:null };
  const room = { ...fixture(), brief };
  const html = show(room);
  assert.match(html,/Mission\.md/);
  assert.match(html,/Auto-updated/);
  assert.equal(html.match(/aria-label="Mission document"/g).length, 1);
  assert.ok(html.indexOf("Task pipeline") < html.indexOf("Mission document"));
  assert.match(show({...room, brief:{...brief,path:null}}), /File unavailable/);
  assert.doesNotMatch(show({...room, members:room.members.slice(0,1),invitation:{code:"A",expiresInSeconds:42}}),/Mission document/);
});

test("milestones fit in a single room update and use one line each", async () => {
  const {roadmapError}=await server.ssrLoadModule("/src/MissionBrief.tsx");
  assert.equal(roadmapError("Plan\nCheck totals\nDeliver"), "");
  for(const invalid of ["   ","Plan → Merge","x".repeat(241),"🧪".repeat(61),"Test\n".repeat(13),("a".repeat(225)+"\n").repeat(5)]) {
    assert.ok(roadmapError(invalid),invalid);
  }
});

test("linked apps are optional and only their shared reports appear in Recent activity", () => {
  const room = {...fixture(),links:[{app:"devin",status:"linked"},{app:"antigravity",status:"linked"}],entries:[
    {id:1,from:"crew",to:"both",kind:"linked_update",at:Date.now()-3600001,text:"Devin · out of date"},
    {id:2,from:"crew",to:"both",kind:"linked_update",at:Date.now(),text:"Devin · public report"},
    {id:3,from:"you",to:"codex",kind:"message",at:Date.now(),text:"Antigravity · private note"},
    {id:4,from:"crew",to:"both",kind:"linked_update",at:Date.now(),text:"Antigravity · tested the build"},
    {id:5,from:"crew",to:"both",kind:"linked_update",at:Date.now(),text:"Antigravity · latest build"},
  ].map(e=>({...e,delivery:"room"}))};
  const html=show(room);
  assert.doesNotMatch(html,/Invite apps|Set up Antigravity|Set up Devin/);
  const latest=html.match(/<ol aria-label="Latest from linked apps">(.+?)<\/ol>/s)[1];
  assert.match(latest,/public report/);
  assert.match(latest,/latest build/);
  assert.doesNotMatch(latest,/private note|tested the build|out of date/);
  assert.match(show({...room,links:[{app:"devin",code:null,status:"linked"}]}),/Devin work/);
  assert.equal(ui.newActivity(room,3),2);
});

test("settings offer all seven app connectors while rooms only invite configured apps", async () => {
  const {providers:apps}=await server.ssrLoadModule("/src/appNames.ts");
  const {LinkedApps} = await server.ssrLoadModule("/src/LinkedApps.tsx");
  const {InviteApps,inviteOptions} = await server.ssrLoadModule("/src/RoomLinks.tsx");
  const catalog = renderToStaticMarkup(createElement(LinkedApps));
  assert.deepEqual(Object.values(apps), ["Antigravity","Devin","GitHub Copilot","Claude Desktop","Cursor","Gemini CLI","Grok Build"]);
  for(const name of [...Object.values(apps),"Codex","Claude Code"]) {
    assert.ok(catalog.includes("Connection guide for "+name));
    assert.ok(catalog.includes("Test connection with "+name));
  }
  assert.equal(catalog.match(/Test connection with /g).length,9);
  assert.match(catalog,/xAI Grok Bot/);
  assert.match(catalog,/Check app/);
  assert.doesNotMatch(catalog,/Test connection with xAI Grok Bot/);
  assert.doesNotMatch(catalog,/Invite apps|Copy for/);
  const render = (ready,links=[]) => renderToStaticMarkup(createElement(InviteApps,{ready,links,disabled:false,post:async()=>true}));
  assert.equal(render([]),"");
  const panel = render(["antigravity","devin"]);
  assert.match(panel,/Add Antigravity to crew/);
  assert.match(panel,/Add Devin to crew/);
  assert.doesNotMatch(catalog,/Codex and Claude Code/);
  const offline=render(["devin"],[{app:"devin",status:"offline",task:"Test the handoff",lastSeen:123}]);
  assert.match(offline,/Reconnect Devin/);
  assert.match(offline,/Test the handoff/);
  assert.match(offline,/Remove Devin/);
  const linked=render(["antigravity"],[{app:"antigravity",status:"linked",lastSeen:123}]);
  assert.match(linked,/Last seen/);
  assert.doesNotMatch(linked+panel+offline,/min left|idle|expires|Invite apps|MCP/);
  assert.match(render([], [{app:"devin",status:"invited",code:"once"}]),/Copy for Devin/);
  assert.doesNotMatch(panel,/Set up|Cursor|Copilot|Gemini|Claude Desktop|Grok/);
  // Removing a config outside the app must leave existing links revocable.
  assert.deepEqual(inviteOptions(["devin"],[{app:"gemini",code:null,seconds:60}]),["devin","gemini"]);
  assert.match(render([], [{app:"desktop",code:null,seconds:60}]),/Claude Desktop/);
});


test("the Now line and team keep long-lived contributors and isolate replacement connections", () => {
  const links=[{app:"devin",status:"linked",task:"Verify restores",sinceEntry:3},{app:"antigravity",status:"linked",sinceEntry:2}];
  const room={...fixture(),links,entries:[
    {id:1,from:"crew",to:"both",kind:"linked_update",delivery:"room",at:1,text:"Devin · prior connection"},
    {id:2,from:"crew",to:"both",kind:"linked_update",delivery:"room",at:2,text:"Antigravity · tested layouts"},
  ]};
  const html=show(room);
  const now=html.match(/aria-label="Now"(.+?)<\/section>/s)[1];
  assert.match(now,/Devin.+Verify restores/s);
  assert.match(now,/Antigravity.+tested layouts/s);
  assert.doesNotMatch(now,/prior connection/);
  assert.doesNotMatch(html,/Latest from linked apps/);
  const removed=show({...room,links:[],entries:room.entries.map(e=>({...e,at:Date.now()}))});
  assert.doesNotMatch(removed,/Latest from linked apps/);
  assert.doesNotMatch(html,/min left if idle|Invite apps|First time\? Connect/);
});

test("Linear setup stays in Settings while rooms display tracker status", async () => {
  const {LinearTracking}=await server.ssrLoadModule("/src/LinearTracking.tsx");
  const setup=renderToStaticMarkup(createElement(LinearTracking));
  assert.match(setup,/Connect Linear for tracking/);
  const html=show({...fixture(),tracking:{project:"Product",issue:"ENG-2",state:"Synced"}});
  assert.match(html,/ENG-2.+Synced/s);
  assert.doesNotMatch(html,/Connect Linear|Find project|Stop tracking|Copy commands/);
});

test("subcrew plans show goals and responsibilities while protecting membership changes",async()=>{
  const {participants,planProblem}=await server.ssrLoadModule("/src/Subcrews.tsx");
  const plan={name:"Launch",goal:"Verify checkout",parts:[{name:"grok",since:9,task:"Check receipts"}],id:10,revision:10,done:false};
  const room={...fixture(),subcrews:[plan],links:[
    {app:"grok",status:"linked",lastSeen:42,sinceEntry:9},
    {app:"devin",status:"invited",lastSeen:0,sinceEntry:9}
  ]};
  assert.deepEqual(participants(room).map(p=>p.name),["codex","claude","grok"]);
  assert.equal(planProblem(room,plan),"");
  assert.match(planProblem(room,{...plan,id:0}),/different name/);
  assert.match(planProblem(room,{...plan,revision:9}),/changed/);
  assert.match(planProblem({...room,links:[]},plan),/changed/);
  assert.match(planProblem({...room,links:[{...room.links[0],sinceEntry:11}]},plan),/changed/);
  const html=show(room);
  for(const text of ["Subcrews","Launch","Verify checkout","Planned","Grok Build","Check receipts","Mark complete"])assert.ok(html.includes(text),text);
  assert.match(show({...room,subcrews:[{...plan,done:true}]}),/Reopen/);
});

test("linked apps join the chat only after the user turns it on", async () => {
  const {linkedReceipts,waitingFor}=await server.ssrLoadModule("/src/RoomLinks.tsx");
  const {chatIntent}=await server.ssrLoadModule("/src/roomChatWork.ts");
  const {draftKey,draftKeys,recipientSessions}=await server.ssrLoadModule("/src/roomTeam.ts");
  const base={at:Date.now(),delivery:"room",kind:"message",from:"you",to:"both"};
  const room={...fixture(),links:[{app:"devin",code:null,status:"linked",lastSeen:9,sinceEntry:1}],entries:[
    {...base,id:1,text:"Earlier"},
    {...base,id:2,text:"How are you?",fetched_by:["devin"]},
    {...base,id:3,text:"Which test failed?",app:"devin"},
    {...base,id:4,text:"PRIVATE",to:"codex"},
  ]};
  const off=show(room);
  assert.match(off,/Turn on chat for Devin/);
  assert.match(off,/Let Devin read and answer this chat/);
  assert.match(off,/Linked apps see MISSION.md only/);
  assert.doesNotMatch(off.split('aria-label="Recipient"').at(-1),/<option value="devin"/);
  assert.doesNotMatch(off,/Waiting for Devin/);
  const on={...room,links:[{...room.links[0],chatSince:2}]};
  const labels=id=>linkedReceipts(on,on.entries.find(e=>e.id===id)).map(r=>r.label);
  assert.deepEqual([1,2,3,4].map(labels),[[],["Checked"],["Waiting for Devin to check in"],[]]);
  assert.equal(waitingFor(on,"devin"),2);
  const html=show(on);
  assert.match(html.split('aria-label="Recipient"').at(-1),/<option value="devin"/);
  assert.match(html,/Turn off chat for Devin/);
  assert.doesNotMatch(html,/Let Devin read|>Both</);
  assert.match(html,/2 messages are waiting for Devin/);
  assert.match(html,/Visible to paired chats and Devin/);
  const row=html.match(/data-entry="3".+?data-entry="4"/s)[0];
  assert.match(row,/→ Devin/);
  assert.doesNotMatch(row,/Private|Start work from this message|Codex ·/);
  const answered={...on,entries:[...on.entries,{...base,id:5,from:"crew",kind:"linked_reply",app:"devin",reply_to:3,text:"The login test"}]};
  assert.equal(waitingFor(answered,"devin"),1);
  assert.match(show(answered),/<strong>Devin<\/strong>.+The login test/s);
  assert.equal(ui.newActivity(answered,4),1);
  // An older connector lacks task pickup. Its messages stay chat.
  assert.equal(chatIntent(on,"devin","start work on totals"),undefined);
  assert.match(chatIntent(on,"both","/work @devin test").problem,/isn’t in this crew/);
  assert.notEqual(chatIntent({...on,entries:on.entries.slice(0,3)},"both","start work").source?.id,3);
  assert.ok(draftKeys(on).has(draftKey(on,"devin")));
  // Turning chat on again, for example in another window, retires the old draft.
  assert.ok(!draftKeys({...on,links:[{...on.links[0],chatSince:6}]}).has(draftKey(on,"devin")));
  assert.deepEqual(recipientSessions({...on,chatAudience:[["devin","2"]]}).at(-1),["devin","2"]);
  assert.ok(!draftKeys(room).has(draftKey(room,"devin")));
});

test("New crew lists standard clients and separates configuration from invitations", () => {
  const html = renderToStaticMarkup(createElement(ui.Start,{create:async()=>{}}));
  for(const name of ["Codex","Claude Code","Devin","Antigravity","Cursor","Grok Build","Claude Desktop","Gemini CLI","GitHub Copilot"])
    assert.ok(html.includes(name), name);
  assert.match(html,/2 selected/);
  assert.match(html,/Settings → Linked apps/);
  assert.doesNotMatch(html,/Join Agent Crew|mission_link|mcpServers/);
});

test("legacy chat connectors keep their audience and subcrews without unsupported task controls", async () => {
  const {chatIntent}=await server.ssrLoadModule("/src/roomChatWork.ts");
  const {workRows}=await server.ssrLoadModule("/src/workspace.ts");
  const room = {...fixture(),chat_only:true,manager:"you",members:[],conflicts:[],pending:null,entries:[],
    links:["devin","antigravity"].map(app=>({app,status:"linked",chatSince:1,sinceEntry:1,lastSeen:2}))};
  const display = () => renderToStaticMarkup(createElement(ui.Mission,{room,agents:[],send:async()=>{}}));
  assert.equal(ui.roomStatus(room).label,"Chat only");
  assert.equal(chatIntent(room,"both","Start work on this"),undefined);
  const html=display();
  assert.match(html,/Visible to Devin, Antigravity/);
  assert.match(html,/New subcrew/);
  assert.match(html,/Resize work and chat/);
  assert.doesNotMatch(html,/Invite both|Connect your two chats|Roles|Start work|Approvals|Attach screenshot|paired chats|Choose a task/);
  const rows=workRows([room],[],"all");
  assert.deepEqual(rows.map(row=>row.name).sort(),["Antigravity","Devin"]);
  room.links.forEach(l=>l.chatSince=null);
  assert.match(display(),/Turn on chat for a connected app/);
  room.manager="claude";
  room.setup={claude:"solo-code",expiresInSeconds:600};
  assert.match(display(),/Copy for Claude Code/);
  assert.doesNotMatch(display(),/Copy for Codex/);
  delete room.setup;
  room.members=[fixture().members[1]];
  assert.match(display(),/Visible to Claude Code/);
  assert.doesNotMatch(display(),/Choose a task|Approvals|Make .* manager/);
});

test("the internal crew split reserves usable space for both panes", async () => {
  const {chatWidth}=await server.ssrLoadModule("/src/CrewSplit.tsx");
  for(const w of [726,820,1000,1440,2100]) {
    assert.equal(chatWidth(w,0).value,288);
    assert.ok(w-chatWidth(w,1).value-20 >= 380);
    assert.ok(chatWidth(w).value<=380);
    assert.ok(chatWidth(w,1).value>chatWidth(w).value);
  }
  assert.equal(chatWidth(1200,0.4).value,480);
});

function linkedWorkCrew() {
  return {...fixture(),chat_only:true,manager:"you",members:[],conflicts:[],pending:null,entries:[],
    links:["devin","antigravity"].map(app=>({app,status:"linked",chatSince:null,sinceEntry:1,lastSeen:2,
      work:{revision:app+"-live",listening:false,current:null}}))};
}

test("Devin and Antigravity can start individually or together without primary seats or shared chat",async()=>{
  const room=linkedWorkCrew();
  const {StartWork}=await server.ssrLoadModule("/src/RoomStart.tsx");
  const {linkedTargets,startAction}=await server.ssrLoadModule("/src/linkedWork.ts");
  const targets=linkedTargets(room);
  assert.deepEqual(targets,[["devin","devin-live"],["antigravity","antigravity-live"]]);
  const html=show(room,[]);
  assert.match(html,/New task for Devin/);
  assert.match(html,/New task for Antigravity/);
  assert.doesNotMatch(html,/Approvals|Connect your two chats/);
  assert.doesNotMatch(html.split('aria-label="Recipient"').at(-1),/<option value="devin"/);
  const dialog=linked=>renderToStaticMarkup(createElement(StartWork,{room,initial:{target:"",linked,text:"Check totals"}}));
  assert.match(dialog(targets),/Start 2 agents/);
  assert.doesNotMatch(dialog(targets),/Codex|Claude|Both chats/);
  assert.match(dialog([targets[0]]),/Start Devin/);
  assert.match(dialog([targets[1]]),/Start Antigravity/);
  assert.deepEqual(startAction("",targets,"Check totals"),{action:"start_link_work",target:"",linked_targets:targets,text:"Check totals"});
  room.links[0].work.revision="replacement";
  assert.match(dialog(targets),/changed or disconnected/);
});

test("linked starts from chat show the intended recipients, preserve private drafts and reject stale connections",async()=>{
  const {chatIntent,startProblem}=await server.ssrLoadModule("/src/roomChatWork.ts");
  const room=linkedWorkCrew();
  assert.equal(chatIntent(room,"both","Can you start work?"),undefined);
  assert.equal(chatIntent(room,"both","start work").source,undefined);
  assert.deepEqual(chatIntent(room,"both","start work on totals").linked.map(t=>t[0]),["devin","antigravity"]);
  const plan=chatIntent(room,"both","/work @devin Verify totals");
  assert.equal(plan.target,"");
  assert.deepEqual(plan.linked,[["devin","devin-live"]]);
  assert.equal(startProblem(room,plan,false),undefined);
  assert.match(startProblem(room,plan,true),/screenshot/);
  const mixed={...fixture(),links:room.links};
  assert.equal(chatIntent(mixed,"codex","/work @devin private"),undefined);
  assert.equal(chatIntent(mixed,"both","start work on tests").linked,undefined);
  const named=chatIntent(mixed,"both","Start working with Devin and Antigravity on checking totals");
  assert.deepEqual(named.linked.map(([name])=>name),["devin","antigravity"]);
  assert.equal(named.text,"checking totals");
  assert.equal(named.target,"");
  assert.equal(chatIntent(mixed,"both","Start work with Devin and unknown on testing"),undefined);
  mixed.links[0].chatSince=2;
  assert.equal(chatIntent(mixed,"devin","Start work on tests").linked[0][0],"devin");
  assert.match(chatIntent(mixed,"devin","/work @antigravity tests").problem,/recipient/);
  room.links[0].work.current={id:11,text:"Other",picked:false};
  assert.match(startProblem(room,plan,false),/already has/);
  room.links[0].work.revision="new connection";
  assert.match(startProblem(room,plan,false),/changed/);
});

test("linked tasks show independent receipts and dashboard status through completion",async()=>{
  const room=linkedWorkCrew();
  const {workRows}=await server.ssrLoadModule("/src/workspace.ts");
  const row=()=>workRows([room],[],"all").find(r=>r.name==="Devin");
  const task={id:9,text:"Review receipts",picked:false};
  room.links[0].work.current=task;
  room.entries=[{...task,from:"you",app:"devin",to:"both",kind:"linked_work",at:Date.now(),delivery:"pending"}];
  assert.match(show(room,[]),/Awaiting pickup/);
  assert.match(show(room,[]),/Cancel start/);
  assert.equal(row().title,task.text);
  assert.equal(row().state,"idle");
  task.picked=true;
  room.entries[0].delivery="picked";
  assert.match(show(room,[]),/Picked up/);
  assert.match(show(room,[]),/Close task/);
  assert.equal(row().state,"active");
  room.entries[0].delivery="finished";
  room.links[0].work.current=null;
  assert.equal(row().state,"done");
  assert.match(show(room,[]),/Finished/);
});

test("a crew with only automatic agents shows both requests and no manual pickup prompts", () => {
  const links=["devin","antigravity"].map((app,i)=>({app,status:"linked",lastSeen:1,sinceEntry:1,
    automatic:"/private/crew",chatConnected:false,work:{revision:app,
      current:{id:i+1,text:"Test the pickup",picked:true},permission:{token:"hidden-"+i,detail:"printf <"+app+">"}}}));
  const room={...fixture(),chat_only:true,manager:"you",members:[],conflicts:[],entries:[],links};
  assert.deepEqual(ui.roomStatus(room),{label:"Approval needed",tone:"warn"});
  const html=show(room,[]);
  for(const name of ["Devin","Antigravity"]){
    assert.ok(html.includes("Allow "+name+" once"));
    assert.ok(html.includes("Deny "+name+" request"));
    assert.ok(html.includes("printf &lt;"+name.toLowerCase()+"&gt;"));
  }
  assert.doesNotMatch(html,/Copy pickup|Listen for the next|hidden-[01]|Let Devin read|Turn on chat for/);
  assert.doesNotMatch(show({...room,paused:true},[]),/Allow Devin once|printf/);
  assert.match(show({...room,links:[{...links[0],work:{revision:"ready"}}]},[]),/Automatic pickup on/);
});

test("connection guides give each connector a scoped message with one test action", async ()=>{
  const {testMessage,clients,guides,setupMessage,connectionStatus}=await server.ssrLoadModule("/src/connectionGuides.ts");
  const setup={state:"manual",path:"/example/config",sample:{mcpServers:{agent_crew:{command:"/app",args:["--mission-link","devin"]}}}};
  assert.equal(Object.keys(guides).length,10);
  for (const [id,name] of Object.entries(clients)){
    const test=testMessage(id,"TEST-1234");
    assert.ok(test.includes(name));
    assert.equal(test.match(/"action":"test_connection"/g).length,1);
    assert.equal(test.match(/TEST-1234/g).length,1);
    assert.ok(test.includes(["codex","claude"].includes(id) ? "tool mission once" : "tool mission_link once"));
    assert.doesNotMatch(test,/"action":"(?:check|join|invite|assign|pickup)"/);
    assert.match(guides[id].docs,/^https:/);
    const msg=setupMessage(id,setup,"/app");
    assert.match(msg,/Ask before changing settings/);
    if(id==="codex"||id==="claude") {
      assert.ok(msg.includes(id+" mcp add"));
      assert.doesNotMatch(msg,/--mission-link/);
    } else assert.ok(msg.includes("mcpServers"));
  }
  assert.match(testMessage("codex","TEST-1234"),/text\(\(await tools\.mcp__agent_crew__mission/);
  assert.match(setupMessage("grok",{...setup,snippet:"[mcp_servers.agent_crew]"},"/app"),/TOML section/);
  assert.equal(connectionStatus({state:"ready"},undefined,false),"Configured · unverified");
  assert.equal(connectionStatus(setup,{status:"active",age:2,passedAgo:11},false),"Active · test passed 11s ago");
  assert.equal(connectionStatus(setup,{status:"offline",age:2,passedAgo:2},false),"Connector closed");
  assert.equal(connectionStatus(setup,{status:"idle",age:200},false),"Idle · last seen 3m ago");
  assert.equal(connectionStatus(setup,{status:"active",code:"TEST-1234"},false),"Waiting for test");
  assert.equal(connectionStatus(setup,{status:"unknown",expired:true},false),"Test expired");
});

test("a pending GitHub merge protects Delete crew even while the crew is paused", () => {
  const room = {...fixture(), paused:true};
  const pending = show({...room, mergeRequests:[{status:"merging"}]});
  assert.match(pending, /Wait for the merge result before deleting/);
  assert.match(pending, /<button[^>]*disabled=""[^>]*><span[^>]*>Delete crew<\/span><\/button>/);
  const ready = show({...room, mergeRequests:[{status:"ready"}]});
  assert.doesNotMatch(ready, /Wait for the merge result before deleting/);
});

test("Delete crew names one crew, warns that history is lost and waits for a merge", async () => {
  const { DeleteCrew } = await server.ssrLoadModule("/src/DeleteCrew.tsx");
  const dialog = room => renderToStaticMarkup(createElement(DeleteCrew, {room, close:()=>{}, remove:async()=>{}}));
  const room = {...fixture(), id:"82c9b2ab55390001", links:[
    {app:"devin",automatic:"/project",work:{current:{id:3,text:"x",picked:true}}},
    {app:"antigravity",automatic:"/project",work:{current:{id:4,text:"x",picked:false}}}]};
  const html = dialog(room);
  for (const text of ["Delete “Check discounts”?", "/project", "#390001", "chat history", "generated MISSION.md", "You can’t undo this",
    "Devin will stop the current task", "Your code and GitHub stay"]) assert.ok(html.includes(text), text);
  assert.doesNotMatch(html, /disabled=""|Antigravity/);
  const merging = dialog({...room, mergeRequests:[{status:"merging"}]});
  assert.match(merging, /role="alert">Wait for the merge result/);
  assert.match(merging, /<button[^>]*disabled=""[^>]*><span[^>]*>Delete crew<\/span><\/button>/);
  const list = renderToStaticMarkup(createElement(ui.RoomList, {rooms:[room,{...room,id:"82c9b2ab55390002",paused:true}], id:"", open:()=>{}, remove:()=>{}}));
  for (const id of ["#390001","#390002"]) assert.ok(list.includes('aria-label="Delete crew Check discounts '+id+'"'), id);
});

test("crew timeline uses only recognized observations and shared events within the seat's lifetime",async()=>{
  const {laneEvents}=await server.ssrLoadModule("/src/CrewTimeline.tsx");
  const r=fixture();
  r.members[1].since=8;
  r.entries=[
    {id:8,at:120,kind:"joined",to:"both",from:"crew"},
    {id:9,at:140,kind:"update",to:"both",from:"claude",text:"shared report"},
    {id:10,at:150,kind:"reply",to:"you",from:"claude",text:"private"},
  ];
  const a={id:"worker",source:"claude",cwd:"/project",events:[
    {ts:110,name:"Read"},{ts:130,name:"Edit",args:"private path"},{ts:135,name:"unknown"},
    {ts:151,name:"Bash"}]};
  assert.deepEqual(laneEvents(r,[a],"claude",100,150).map(p=>[p.at,p.label]),
    [[130,"Editing files"],[140,"Progress report"]]);
  assert.deepEqual(laneEvents(r,[a,a],"claude",100,139),[]);
  assert.deepEqual(laneEvents({...r,paused:true},[a],"claude",100,150),[]);
  r.links=[{app:"devin",sinceEntry:12,lastSeen:151,status:"linked"}];
  for(const id of [11,12])r.entries.push({id,at:150,from:"crew",kind:"linked_update",to:"both",text:"Devin · checked"});
  assert.equal(laneEvents(r,[],"devin",100,150).length,1);
});

test("Start work has one option per agent and addresses only the selected subset", async () => {
  const { StartWork } = await server.ssrLoadModule("/src/RoomStart.tsx");
  const { selectedStart } = await server.ssrLoadModule("/src/linkedWork.ts");
  const room = fixture();
  const links = [["devin","one"],["antigravity","two"]];
  room.links = links.map(([app,revision])=>({app,status:"linked",work:{revision}}));
  const show = group => renderToStaticMarkup(createElement(StartWork, {
    room, group, initial:{target:"",text:"Check totals"}, busy:false
  }));
  const html = show();
  assert.equal(html.match(/aria-pressed="false"/g).length,4);
  assert.doesNotMatch(html,/Codex \+ Claude Code|aria-pressed="true"/);
  assert.match(html,/disabled=""[^>]*>(?:<[^>]*>)*Start</);
  const ids = ["codex","claude","devin","antigravity"];
  for(let mask=1; mask<16; mask++) {
    const chats = ids.slice(0,2).filter((_,i)=>mask & (1<<i));
    const picked = links.filter((_,i)=>mask & (4<<i));
    const a = selectedStart(room,chats,picked,"Check totals");
    assert.equal(a.action,picked.length?"start_link_work":"start_work");
    assert.equal(a.target,chats.length===2?"both":chats[0]??"");
    assert.deepEqual(a.linked_targets??[],picked);
  }
  room.members.push({...room.members[0],id:"helper",name:"codex-2"});
  const group = {id:1,revision:3,name:"QA",parts:[{name:"codex-2"},{name:"claude"},{name:"devin"}]};
  assert.equal(show(group).match(/aria-pressed="false"/g).length,3);
  assert.doesNotMatch(show(group),/aria-label="Codex"|aria-label="Antigravity"/);
  for (const selected of [[],[links[0]]]) {
    const a = selectedStart(room,["claude","codex-2"],selected,"Review",group);
    assert.deepEqual(a.chat_targets,["claude","codex-2"]);
    assert.equal(a.target,"");
    assert.equal(a.subcrew,group);
    assert.deepEqual(a.linked_targets??[],selected);
  }
});

test("Add agent keeps Grok Bot separate and gives each custom client an unused seat", async()=>{
  const {StartWork}=await server.ssrLoadModule("/src/RoomStart.tsx");
  const {nextConnection}=await server.ssrLoadModule("/src/AddAgent.tsx");
  const {botInvite,botCheck}=await server.ssrLoadModule("/src/BotPrompt.tsx");
  const room=fixture();
  room.links=["grok","grokbot","custom","custom-3"].map(app=>({app,work:{revision:"rev-"+app},status:"linked"}));
  const html=renderToStaticMarkup(createElement(StartWork,{room,send:async()=>{},initial:{target:"",text:""}}));
  assert.match(html,/Add agent/);
  assert.match(html,/Grok Bot/);
  assert.match(html,/Grok Build/);
  assert.equal(nextConnection(room,"custom"),"custom-2");
  assert.equal(nextConnection(room,"codex"),"codex");
  assert.match(botInvite("example"),/--grok-bot join example/);
  assert.doesNotMatch(botInvite("example"),/MISSION.md|sharedReplies/);
  assert.match(botCheck("handle"),/--grok-bot handle check/);
  const {selectedStart}=await server.ssrLoadModule("/src/linkedWork.ts");
  const targets=room.links.map(l=>[l.app,l.work.revision]);
  for(let mask=1;mask<64;mask++){
    const primary=["codex","claude"].filter((_,i)=>mask&(1<<i));
    const links=targets.filter((_,i)=>mask&(4<<i));
    const result=selectedStart(room,primary,links,"Test");
    assert.deepEqual(result.linked_targets??[],links);
    assert.equal(result.target,primary.length===2?"both":primary[0]??"");
  }
});

test("New crew includes Grok Bot independently of Grok Build and custom MCP",async()=>{
  const html=renderToStaticMarkup(createElement(ui.Start,{}));
  for(const name of ["Grok Bot","Grok Build","Custom MCP"])assert.ok(html.includes(name));
  const {crewApps}=await server.ssrLoadModule("/src/appNames.ts");
  assert.equal(new Set(crewApps).size,crewApps.length);
});
test("Grok setup, automatic task delivery and chat have separate states",async()=>{
  const {StartWork}=await server.ssrLoadModule("/src/RoomStart.tsx");
  const {BotPickup,botRoutine}=await server.ssrLoadModule("/src/BotPrompt.tsx");
  const {linkedStatus}=await server.ssrLoadModule("/src/linkedWork.ts");
  const room=fixture();
  const link={app:"grokbot",botAutomatic:true,botHandle:"example",work:{revision:"rev"},status:"linked"};
  room.links=[link];
  const start=()=>renderToStaticMarkup(createElement(StartWork,{room,initial:{target:"",linked:[["grokbot","rev"]],text:"test"}}));
  assert.match(start(),/picks up automatically/);
  assert.doesNotMatch(start(),/Manual pickup|checks in manually/);
  const card=renderToStaticMarkup(createElement(BotPickup,{id:room.id,handle:"example",automatic:true}));
  assert.match(card,/Turn off automatic pickup/);
  assert.doesNotMatch(card,/Webhook key/);
  assert.match(botRoutine("example"),/example pickup ID/);
  assert.doesNotMatch(botRoutine("example"),/ listen| reply/);
  link.work.current={id:7,picked:false};
  assert.equal(linkedStatus(link),"Contacting Grok Bot");
  link.work.current.wake=true;
  assert.equal(linkedStatus(link),"Awaiting pickup");
  link.work.current.wake=false;
  assert.equal(linkedStatus(link),"Check delivery");
  link.work.current.picked=true;
  assert.equal(linkedStatus(link),"Working");
  link.botAutomatic=false;
  delete link.work.current;
  assert.match(start(),/checks in manually/);
});

test("Setup only sends selected seats, names and roles and never keeps a removed lead",async()=>{
  const {toggleAgent,crewChoices,crewPlan}=await server.ssrLoadModule("/src/CrewOnboarding.tsx");
  const ids=["codex","codex-2","devin","devin-2","grokbot","custom"];
  const kept=toggleAgent(toggleAgent(ids,"codex"),"devin");
  assert.deepEqual(kept,["grokbot","custom"]);
  const data=crewChoices(kept,{codex:"Atlas",grokbot:" Developer "},"codex-2");
  assert.deepEqual(data,{primary:[],extras:[],linked:kept,manager:"none",names:{grokbot:"Developer",custom:""}});
  assert.equal(crewChoices(ids,{},"grokbot").manager,"grokbot");
  assert.equal(crewChoices(ids,{},"none").manager,"none");
  assert.deepEqual(crewChoices(ids,{},"auto").extras,["codex-2"]);
  const plan={roles:{codex:{role:"private"},custom:{role:"test"}},stages:[{step:"plan",lead:"devin-2"},{step:"build",lead:"custom"}]};
  assert.deepEqual(crewPlan(plan,kept),{roles:{custom:{role:"test"}},stages:[{step:"plan",lead:"team"},{step:"build",lead:"custom"}]});
  assert.equal(plan.stages[0].lead,"devin-2");
});

test("an existing single-chat crew can invite the missing provider directly", async()=>{
  const {nextConnection}=await server.ssrLoadModule("/src/AddAgent.tsx");
  const room={...fixture(),chat_only:true,members:[fixture().members[0]],links:[]};
  assert.equal(nextConnection(room,"claude"),"claude");
  assert.equal(nextConnection({...room,members:[]},"codex"),"codex");
  assert.equal(nextConnection({...room,members:Array(4).fill({provider:"codex"})},"codex"),undefined);
});
