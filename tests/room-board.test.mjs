import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServer } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

let server, ui, work, team, start, reviews;
before(async () => {
  globalThis.location = { search: "?mock" };
  server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false },
    esbuild: { jsx: "automatic" }, optimizeDeps: { noDiscovery: true } });
  [ui, work, team, start, reviews] = await Promise.all(["Rooms.tsx","roomWork.ts","roomTeam.ts","RoomStart.tsx","Reviews.tsx"]
    .map(name => server.ssrLoadModule("/src/" + name)));
});
after(async () => { delete globalThis.location; await server?.close(); });

const task = "Verify the cart";
function fixture(n = 3) {
  const members = ["codex","claude","claude-2","claude-3","claude-4"].slice(0,n).map((name,i)=>({
    id: "session-" + i, name, provider:i ? "claude":"codex", cwd:"/project", task, files:[], excluded:[], connected:true,
  }));
  const names = members.map(m=>m.name);
  return { id:"demo", goal:"Shop", manager:"codex", members, pending:null, requests:[], conflicts:[], paused:false,
    team:{state:"active",messagesLeft:55,parts:names.map(name=>({name,entry:10,done:false}))},
    entries:[{from:"you",to:"both",text:task,id:10,kind:"work",delivery:"room",at:100,fetched_by:names}] };
}
const show = (room, agents=[]) => renderToStaticMarkup(createElement(ui.Mission, {room,agents,send:async()=>{}}));
const dialog = (room,target) => renderToStaticMarkup(createElement(start.StartWork, {room,initial:{target,text:task}}));
const board = room => show(room).split('<aside class="rm-thread"')[0];

test("work comes first, a shared start appears once, and sharing a task requires matching pickup", () => {
  const room = fixture();
  assert.equal(board(room).split(task).length - 1, 1);
  assert.match(show(room), /aria-controls="room-chat"/);
  assert.match(show(room), /<aside class="rm-thread" id="room-chat"/);
  assert.match(board(room), /Working together/);
  room.entries[0].fetched_by=["codex"];
  assert.equal(work.sharedAssignment(room), undefined);
  room.entries[0].fetched_by.push("claude","claude-2");
  room.members.push(fixture(4).members.at(-1));
  room.members[3].task="";
  room.entries.push({...room.entries[0],id:11,kind:"assign",to:"claude-2",from:"codex",text:"Review taxes"});
  room.members[2].task="Review taxes";
  assert.equal(work.sharedAssignment(room).id,10);
  assert.equal(board(room).split(task).length - 1, 1);
  assert.match(board(room),/Review taxes/);
  assert.match(board(room),/No task assigned/);
  room.team=null;
  room.entries[0].fetched_by=["codex"];
  assert.equal(work.sharedAssignment(room),undefined);
});

test("all five sessions have unique tasks, recipients, handoffs, approvals and start choices", () => {
  const room = fixture(5);
  room.conflicts = ["src/cart.ts"];
  const html = show(room);
  assert.doesNotMatch(html, /Add Claude/);
  for (const m of room.members) {
    const label = team.names[m.name];
    assert.ok(html.includes('aria-label="Change task for ' + label + '"'));
    assert.ok(html.includes('value="' + m.name + '"'));
    assert.ok(dialog(room,m.name).includes('Start ' + label));
    assert.equal(ui.approvalName(room,{provider:m.provider,session:m.id,cwd:m.cwd}),label);
  }
  assert.match(dialog(room,"both"),/Start all chats/);
  const m=room.members.at(-1);
  const request={provider:m.provider,session:m.id,cwd:m.cwd};
  assert.ok(!ui.inRoom(room,{...request,cwd:"/different"}));
  m.connected=false;
  assert.ok(!ui.inRoom(room,request));
  assert.match(dialog(room,"both"),/Reconnect all chats/);
  assert.match(show(room), /Open the same Claude 4 chat/);
});

test("only the named helper waits for pickup and a replacement inherits no draft, receipt or report", () => {
  const room=fixture();
  const helper=room.members.at(-1);
  room.pendingStarts=[{entry:11,name:"claude-2",provider:"claude",secondsLeft:200}];
  assert.match(show(room),/Cancel start for Claude 2/);
  assert.doesNotMatch(show(room),/Cancel start for Claude Code/);
  assert.match(dialog(room,"claude-2"),/pending start/);
  assert.doesNotMatch(dialog(room,"claude"),/pending start/);
  room.entries.push({id:12,from:"claude-2",to:"both",kind:"update",text:"Old report",at:150,delivery:"room"});
  assert.match(board(room),/Old report/);
  const key=team.audience(room), sessions=team.recipientSessions(room);
  helper.since=13;
  helper.id="new-session";
  helper.task="";
  assert.notEqual(key,team.audience(room));
  assert.notDeepEqual(sessions,team.recipientSessions(room));
  assert.doesNotMatch(board(room),/Old report/);
  assert.doesNotMatch(show(room),/Claude 2 · Picked up/);
});

test("the work pane keeps shared results, next steps and tests separate from private conversation", () => {
  const room=fixture();
  Object.assign(room.members[2],{next:"Check sales",tests:"4 passed"});
  room.entries.push({id:11,at:200,from:"claude-2",to:"both",kind:"update",text:"Tested prices",delivery:"room"},
    {id:12,at:201,from:"you",to:"claude-2",kind:"message",text:"Private question",delivery:"room"},
    {id:13,at:202,from:"claude-2",to:"you",kind:"reply",reply_to:12,text:"Private answer",delivery:"room"});
  const html=board(room);
  for(const t of ["Check sales","4 passed","Tested prices"]) assert.ok(html.includes(t));
  assert.doesNotMatch(html,/Private question|Private answer/);
  assert.match(show(room),/Claude 2 · Replied/);
  room.members[2].done=true;
  assert.match(board(room),/Reported done/);
  assert.doesNotMatch(board(room),/Check sales/);
});

test("local activity excludes old, future, unrecognized and unrelated session events and all raw text", () => {
  const room=fixture(), m=room.members[2];
  const agent={source:m.provider,id:m.id,cwd:m.cwd,events:[
    {ts:1,name:"Read"}, {ts:101,name:"Bash",summary:"SECRET"}, {ts:103,name:"Bash"}, {ts:104,name:"SECRET"},
    {ts:109,name:"Write"}, {ts:120,name:"Read"}]};
  assert.deepEqual(work.recentSteps(room,[agent],110), [
    {at:109,provider:m.name,label:"Editing files"}, {at:103,provider:m.name,label:"Using the terminal"}]);
  for (const other of [{id:"unrelated"},{cwd:"/different"},{source:"codex"}])
    assert.deepEqual(work.recentSteps(room,[{...agent,...other}],110),[]);
  assert.deepEqual(work.recentSteps(room,[agent,agent],110),[]);
  assert.deepEqual(work.recentSteps({...room,paused:true},[agent],110),[]);
});

test("an open review for each pair stays addressable even after more than eight entries", () => {
  const room=fixture();
  const review={id:11,from:"codex",to:"claude",kind:"review",at:110,text:"Check pricing",delivery:"room"};
  room.entries.push(review,{...review,id:12,to:"claude-2"},...Array.from({length:12},(_,i)=>({...review,id:i+13,kind:"say"})));
  room.requests=[11,12];
  room.pending=11;
  assert.deepEqual(team.openRequests(room).map(e=>e.id),[11,12]);
  assert.deepEqual(ui.visibleEntries(room,false,"").slice(0,2).map(e=>e.id),[11,12]);
  assert.equal(show(room).match(/>Close request</g)?.length,2);
  assert.match(board(room),/View request #12 · Claude 2/);
});

test("invites, stop and continue controls reflect the room's state", () => {
  const room=fixture();
  assert.match(board(room),/Add Claude/);
  assert.match(board(room),/Stop work/);
  room.helperInvite={code:"HELLO",expiresInSeconds:61};
  assert.match(board(room),/Join Agent Crew HELLO/);
  assert.match(board(room),/2 min left/);
  for (const state of ["stopped","limit"]) {
    room.team.state=state;
    assert.match(board(room),/Continue work/);
  }
  room.team.state="finished";
  assert.doesNotMatch(board(room),/Continue work|Stop work/);
});

test("one live room request opens directly but a second request cannot replace a decision in progress", () => {
  const open=reviews.initialRoomReview;
  const one={id:"one"}, two={id:"two"};
  assert.equal(open([one],false,"",""),"one");
  assert.equal(open([one,two],false,"",""),"");
  assert.equal(open([two],true,"one",""),"");
  assert.equal(open([two],true,"","one"),"");
  assert.equal(open([one],false,"","one"),"");
  const request={...one, provider:"claude",session:"demo",cwd:"/repo",command:"npm test",remainingMs:9000};
  const html=renderToStaticMarkup(createElement(reviews.Review,{request,queueSize:1,name:"Claude 3"}));
  for(const t of ["Claude 3","Needs approval","npm test","Approve once","Reject","Use original tool"]) assert.ok(html.includes(t));
});

test("joins keep outstanding messages and pictures, removals discard only departed recipients", async () => {
  const {createDrafts} = await server.ssrLoadModule("/src/roomDrafts.ts");
  const {createAttachments} = await server.ssrLoadModule("/src/RoomImages.tsx");
  const drafts=createDrafts(), shots=createAttachments(), room=fixture();
  const keep=()=>{
    const active=new Set([room.id]), recipients=new Map([[room.id,team.draftKeys(room)]]);
    drafts.retain(active,recipients,"both");
    shots.retain(active,recipients);
  };
  const helper=team.draftKey(room,"claude-2"), original=team.draftKey(room,"claude");
  for(const key of ["both",original,helper]) {
    drafts.edit(room.id,key,"Draft " + key);
    shots.set(room.id,key,{data:"Photo " + key});
  }
  room.members.push(fixture(4).members[3]);
  keep();
  assert.equal(drafts.read(room.id).target,helper);
  assert.equal(shots.get(room.id,helper).data,"Photo " + helper);
  room.members[2].id="new";
  keep();
  assert.equal(drafts.read(room.id).values[helper],undefined);
  assert.equal(drafts.read(room.id).target,"both");
  assert.equal(shots.get(room.id,helper),undefined);
  assert.equal(drafts.read(room.id).values[team.draftKey(room,"claude-2")],undefined);
  for(const key of ["both",original]) {
    assert.equal(drafts.read(room.id).values[key].text,"Draft " + key);
    assert.equal(shots.get(room.id,key).data,"Photo " + key);
  }
});

test("automatic room approvals never grab focus and initially disable the decision buttons", () => {
  const request={id:"demo",provider:"codex",session:"demo",cwd:"/repo",command:"npm test",remainingMs:20000};
  const html=renderToStaticMarkup(createElement(reviews.Review,{request,queueSize:1,automatic:true}));
  const actions=html.split('class="review-actions"')[1];
  assert.equal(actions.match(/<button[^>]*disabled/g)?.length,3);
  assert.doesNotMatch(html,/autofocus/i);
});

test("named people stay identifiable in manager, review, board, pickup, and handoff views",async()=>{
  const room=fixture(2);
  const helper={...room.members[0],id:"extra",name:"codex-2",since:11};
  room.members.push(helper);
  room.aliases={"codex-2":"Nova",claude:"Iris",codex:"Atlas"};
  room.coordinator="codex-2";
  room.lead="codex-2";
  room.conflicts=["cart.ts"];
  room.entries.push({id:12,at:Date.now(),from:"codex-2",to:"both",kind:"update",delivery:"room",text:"I authored abcdef012345. Ready"});
  const {reviewContext}=await server.ssrLoadModule("/src/ReviewPeople.tsx");
  const {workRows}=await server.ssrLoadModule("/src/workspace.ts");
  const html=show(room);
  assert.match(html,/Manager · Nova · Codex 2/);
  assert.match(html,/Change task for Nova · Codex 2/);
  assert.match(html,/Visible to paired chats \(Atlas · Codex, Iris · Claude Code, Nova · Codex 2\)/);
  assert.match(dialog(room,helper.name),/Start Nova · Codex 2/);
  assert.equal(team.providerOf(helper.name),"codex");
  assert.equal(ui.approvalName(room,{session:helper.id,cwd:helper.cwd,provider:"codex"}),"Nova · Codex 2");
  assert.equal(reviewContext(room).credits[0].by,"Nova · Codex 2");
  assert.ok(workRows([room],[],"all").some(r=>r.name==="Nova · Codex 2"));
  helper.since=14;
  room.aliases["codex-2"]="Reed";
  assert.equal(team.entryName(room,"codex-2",12),"Codex 2");
  assert.equal(reviewContext(room).credits.length,0);
});

test("editable names route explicit work to one named session and invalidate stale drafts",async()=>{
  const {chatIntent,startProblem}=await server.ssrLoadModule("/src/roomChatWork.ts");
  const room={...fixture(3),aliases:{"claude-2":"Ari Lee","devin-2":"June"},
    links:[{app:"devin-2",sinceEntry:3,lastSeen:1,work:{revision:"fresh"},status:"linked"}]};
  const plan=chatIntent(room,"both",'/work @"Ari Lee" Check taxes');
  assert.equal(plan.target,"claude-2");
  assert.equal(plan.text,"Check taxes");
  assert.equal(chatIntent(room,"claude-2","/work @June private"),undefined);
  assert.equal(chatIntent(room,"both","June, can you check taxes?"),undefined);
  assert.deepEqual(chatIntent(room,"both","/work @june Check").linked,[["devin-2","fresh"]]);
  room.aliases["claude-2"]="Kai";
  assert.match(startProblem(room,plan,false),/team changed/);
});

test("new crew names, roles, lead choices and listening are separate from assignment",()=>{
  const html=renderToStaticMarkup(createElement(ui.Start,{create:async()=>{}}));
  for(const label of ["Automatic","No manager","Atlas","Iris","Roles and skills","Add Codex","Add Claude Code"]) assert.ok(html.includes(label),label);
  const room={...fixture(),links:[{app:"devin",chatConnected:true,chatSince:3,lastSeen:1,status:"linked",work:{chatListening:true}}]};
  assert.match(show(room),/Chat listeners · Devin · Listening/);
  room.paused=true;
  assert.doesNotMatch(show(room),/Copy chat-only instructions/);
});

test("named runner approvals, optional chat and external drafts stay separate",()=>{
  const room={...fixture(2),automaticApps:["antigravity","devin"],aliases:{"devin-2":"June"},
    links:[{app:"devin-2",status:"linked",automatic:"/sandbox",lastSeen:2,sinceEntry:1,
      work:{revision:"abc",current:{id:23,text:"Test save",picked:true},permission:{secondsLeft:31,token:"no-display",detail:"Write file"}}},
      {app:"antigravity",status:"invited",code:"test",sinceEntry:2,lastSeen:0}]};
  const html=show(room);
  for(const label of ["Open &amp; connect Antigravity","Allow June · Devin 2 once","Deny June · Devin 2 request",
    "31s left","Draft for Grok Bot","You send the draft there"]) assert.ok(html.includes(label),label);
  assert.doesNotMatch(html,/no-display|<option[^>]*>[^<]*Grok Bot/);
  room.paused=true;
  assert.doesNotMatch(show(room),/Allow June · Devin 2 once/);
});

test("changing either primary identity invalidates the current confirmation",()=>{
  const room=fixture(2);
  const before=team.audience(room);
  room.members[1].id="replacement";
  assert.notEqual(before,team.audience(room));
});

test("chat controls follow the new chat even when the automatic runner is unchanged",async()=>{
  const {linkCardRevision}=await server.ssrLoadModule("/src/RoomLinks.tsx");
  const runner={app:"devin",status:"linked",automatic:"/project",lastSeen:2,code:null,
    sinceEntry:1,cardRevision:12,work:{revision:"runner"}};
  assert.deepEqual(linkCardRevision(runner),[12,null,"runner"]);
  assert.deepEqual(linkCardRevision({...runner,cardRevision:16}),[16,null,"runner"]);
  assert.equal(linkCardRevision(undefined),null);
  const room={...fixture(2),links:[runner]};
  assert.doesNotMatch(show(room),/leadership reset/);
  room.links=[{...runner,automatic:null,status:"offline"}];
  assert.match(show(room),/name, personal role, skills and leadership reset/);
});

test("chat status follows selected recipients and separates task pickup from listening",()=>{
  const room={...fixture(),aliases:{"devin-2":"Pip"},links:[
    {app:"devin-2",chatSince:1,lastSeen:4,chatConnected:true,status:"linked",automatic:"/test",work:{revision:"one"}},
    {app:"antigravity",chatSince:2,lastSeen:5,chatConnected:true,status:"linked",work:{listening:true}}
  ]};
  const listeners=target=>renderToStaticMarkup(createElement(ui.ChatListeners,{room,target}));
  assert.match(listeners("both"),/1 of 2 listening/);
  assert.match(listeners("devin-2"),/Pip · Devin 2 · Chat idle/);
  assert.doesNotMatch(listeners("devin-2"),/Antigravity/);
  assert.match(listeners("antigravity"),/Antigravity · Listening/);
  assert.equal(listeners("claude"),"");
  room.links[0].work.chatListening=true;
  assert.match(listeners("both"),/2 of 2 listening/);
  room.links[0].chatConnected=false;
  assert.match(listeners("devin-2"),/Chat offline/);
  assert.doesNotMatch(listeners("devin-2"),/Copy chat-only/);
  room.links[0].work.current={id:12,text:"Work",picked:true};
  room.links[0].work.permission={token:"private",detail:"test"};
  const now=renderToStaticMarkup(createElement(start.Now,{room,agents:[]}));
  assert.match(now,/Approval needed/);
  assert.doesNotMatch(now,/Chat offline/);
  room.links[0].chatSince=null;
  assert.equal(listeners("devin-2"),"");
});

test("closed tasks keep their approval history out of current status",()=>{
  const room={...fixture(),links:[{app:"devin",status:"linked",lastSeen:2,sinceEntry:1,automatic:"/test",work:{revision:"one"}}]};
  const item={at:Date.now(),to:"both",app:"devin"};
  const task={...item,id:11,kind:"linked_work",from:"you",text:"Check names",delivery:"closed"};
  const report={...item,id:12,kind:"linked_update",from:"crew",text:"Devin · Waiting for your approval in the crew.",reply_to:11,delivery:"room"};
  room.entries.push(task,report);
  for (const state of ["closed","expired","interrupted"]) {
    task.delivery=state;
    assert.doesNotMatch(board(room),/Waiting for your approval/);
    assert.match(show(room),/Waiting for your approval/);
    const now=renderToStaticMarkup(createElement(start.Now,{room,agents:[]}));
    assert.ok(now.includes(state[0].toUpperCase()+state.slice(1)));
  }
  task.delivery="finished";
  report.text="Devin · Checked three names.";
  assert.match(board(room),/Checked three names/);
});
