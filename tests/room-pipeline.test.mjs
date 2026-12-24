import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let server, rooms, work, reviews, pipeline, chat;
before(async () => {
  globalThis.location = {search:"?mock"};
  server = await createServer({configFile:false, server:{middlewareMode:true, hmr:false},
    esbuild:{jsx:"automatic"}, optimizeDeps:{noDiscovery:true}});
  [rooms, work, reviews, pipeline, chat] = await Promise.all([
    "/src/Rooms.tsx", "/src/roomWork.ts", "/src/Reviews.tsx", "/src/pipelineView.ts", "/src/roomChatWork.ts",
  ].map(m => server.ssrLoadModule(m)));
});
after(async () => { delete globalThis.location; await server?.close(); });

const now = Date.now();
function fixture(n = 2) {
  const members = ["codex","claude","claude-2","claude-3","claude-4"].slice(0,n).map((name,i)=>({
    id:"test-"+i, name, provider:i ? "claude" : "codex", cwd:"/project", connected:true, task:"", files:[], excluded:[],
  }));
  return {id:"room",goal:"Check checkout",manager:"codex",members,paused:false,conflicts:[],pending:null,
    entries:[], pendingStarts:[], pipeline:null};
}
const activity = (room,agents=[]) => renderToStaticMarkup(createElement(rooms.Mission,{room,agents}))
  .split('aria-label="Recent activity"')[1].split("</section>")[0];
const agent = (member, events) => ({id:member.id,source:member.provider,cwd:member.cwd,status:"active",events,files:[]});
const update = (from, text, id=1, at=now-1000) => ({id, from, to:"both", kind:"update", at, text, delivery:"room"});
const report = (step, state, by="codex") => ({step,state,by,version:"bc9a0d0",note:"Checked",at:now-500});

test("one busy worker cannot push the other four out of Recent activity", () => {
  const room = fixture(5);
  const agents = room.members.map((m,i) => agent(m,i === 1
    ? Array.from({length:18},(_,j)=>({name:j%2?"Bash":"Read",ts:now-10000+j*400}))
    : [{name:"exec",ts:now-50000}]));
  const rows = work.activityByChat(room,agents,now);
  assert.deepEqual(rows.map(s=>s.provider),room.members.map(m=>m.name));
  assert.equal(rows[0].label,"Running a step");
  assert.equal(rows[1].label,"Using the terminal");
  assert.equal(rows[1].earlier.length,5);
  const markup = activity(room,agents);
  for (const name of ["Codex","Claude Code","Claude 2","Claude 3","Claude 4","Show history"]) assert.ok(markup.includes(name));
});

test("consecutive checks collapse even minutes apart and raw tool data stays local", () => {
  const room = fixture();
  const agents = [agent(room.members[0], ["js","write_stdin","view_image","apply_patch","exec_command"].map((name,i) => ({
    name,ts:now-5000+i,summary:"sensitive raw tool data"
  }))), agent(room.members[1],[1,5,20,44].map(min=>({name:"mcp__agent_crew__mission",ts:now-min*60000})))];
  const rows = work.activityByChat(room,agents,now);
  assert.equal(rows[1].earlier.length,0);
  assert.equal(rows[1].at,now-60000);
  assert.deepEqual(rows[0].earlier.map(s=>s.label),["Editing files","Inspecting an image","Using the terminal","Running a step"]);
  assert.doesNotMatch(JSON.stringify(rows),/sensitive/);
});

test("shared progress remains visible without local logs and opens its own update", () => {
  const room = fixture();
  room.entries.push(update("codex","Checking both clients"), update("claude","Running UI tests",2),
    {...update("codex","PRIVATE",3),kind:"reply",to:"you"}, {...update("claude","PRIVATE",4),to:"codex"});
  const html = activity(room);
  assert.match(html,/Checking both clients/);
  assert.match(html,/Running UI tests/);
  assert.doesNotMatch(html,/PRIVATE/);
  assert.equal(work.activityByChat(room,[],now)[0].report.id,1);
  assert.match(activity({...room,paused:true}),/Sharing paused/);
  assert.doesNotMatch(activity({...room,paused:true}),/Running UI tests|Checking both clients/);
});

test("a review reply leaves the last shared progress in activity and the review on the chat card", () => {
  const room = fixture();
  room.entries.push(update("claude","Verifying the package",1),
    {...update("codex","Check it",2),kind:"review",to:"claude"},
    {...update("claude","Rechecked the fix",3),kind:"reply",to:"codex",reply_to:2});
  const html = activity(room);
  assert.match(html,/Verifying the package/);
  assert.doesNotMatch(html,/Rechecked the fix/);
  const summary = renderToStaticMarkup(createElement(rooms.Mission,{room,agents:[]})).split('class="rm-thread')[0];
  assert.match(summary,/Last review reply/);
  assert.match(summary,/Rechecked the fix/);
});

test("do not attribute pre-join activity or an earlier assignment to today's session", () => {
  const room = fixture(3);
  room.members[2].since = 5;
  room.entries.push(update("claude-2","Old seat",1),update("codex","Old task",2),
    {...update("you","Task",3),kind:"task",to:"codex"}, {...update("crew","Join",5),kind:"joined"});
  const agents = room.members.map(m => agent(m,[{name:"apply_patch",ts:now-5000}]));
  const rows = work.activityByChat(room,agents,now);
  assert.equal(rows[0].at,undefined);
  assert.equal(rows[2].at,undefined);
  assert.doesNotMatch(activity(room,agents),/Old seat|Old task/);
  room.members[1].connected=false;
  assert.doesNotMatch(activity(room,agents),/Editing files/);
});

test("only recent reports are promoted and an empty row claims no unseen activity", () => {
  const room = fixture();
  room.entries.push(update("codex","Long ago",1,now-3600001),update("claude","Future",2,now+120000));
  const rows = work.activityByChat(room,[],now);
  assert.ok(rows.every(r=>r.report===undefined && r.at===undefined && r.label==="No recent steps recorded"));
});

test("waiting stages are visible on old rooms and cannot issue a command", () => {
  const room=fixture();
  const {steps,summary}=pipeline.pipelineView(room);
  assert.deepEqual(steps.map(s=>s.step),["plan","build","test","review","preview","merge","install"]);
  assert.ok(steps.every(s=>s.state==="waiting"));
  assert.equal(summary,"No task reports yet");
  const html=renderToStaticMarkup(createElement(rooms.Mission,{room,agents:[]}))
    .split('aria-label="Task pipeline"')[1].split("</section>")[0];
  assert.equal(html.match(/aria-expanded="false"/g).length,7);
  assert.doesNotMatch(html,/Approve once|Install now|Merge now/);
});

test("failure, active work and stale reports take precedence over success", () => {
  const room = fixture();
  const steps = [report("build","passed"),report("review","stale","claude")];
  room.pipeline={task:5,version:"bc9a0d0",steps};
  assert.match(pipeline.pipelineView(room).summary,/Review needs a new report · Claude Code/);
  steps.push(report("test","active"));
  assert.match(pipeline.pipelineView(room).summary,/Test in progress/);
  steps.push(report("preview","failed"));
  assert.match(pipeline.pipelineView(room).summary,/Preview failed/);
  room.team={state:"stopped"};
  assert.equal(pipeline.pipelineView(room).summary,"Work stopped");
  room.paused=true;
  assert.equal(pipeline.pipelineView(room).summary,"Sharing paused");
});

test("no checked stage without evidence and a new start or stopped team supersedes old status", () => {
  const room=fixture();
  room.pipeline={task:9,version:"bc9a0d0",steps:pipeline.stages.map(step=>report(step,"passed"))};
  assert.equal(pipeline.pipelineView(room).summary,"All steps reported complete");
  room.pipeline.steps.pop();
  assert.equal(pipeline.pipelineView(room).steps.at(-1).state,"waiting");
  assert.doesNotMatch(pipeline.pipelineView(room).summary,/All steps/);
  room.pendingStarts=[{entry:10,name:"codex"}];
  assert.equal(pipeline.pipelineView(room).summary,"Waiting for pickup");
});

test("a live approval separates the reason from the actual change and warns about effects", () => {
  const request={provider:"claude",id:"1",session:"chat",cwd:"/repo",remainingMs:32000,
    kind:"patch",summary:"Change 26 files",command:"*** Delete File: docs/example.md",reason:"Clear <old> notes",
    flags:["deletes","network","publishes","admin"],files:["docs/example.md"],fileCount:26};
  const show = req => renderToStaticMarkup(createElement(reviews.Review,{request:req,queueSize:1,name:"Claude 2",automatic:true}));
  const html=show(request);
  for(const text of ["Claude 2 says","Clear &lt;old&gt; notes","*** Delete File: docs/example.md","Change 26 files",
    "25 more","May delete files","May use the network","May publish changes","May use administrator privileges"])
    assert.ok(html.includes(text),text);
  assert.doesNotMatch(show({...request,reason:null,flags:[]}),/safe|low risk|says|May delete/i);
  assert.equal(html.split('class="review-actions"')[1].match(/disabled/g).length,3);
});

test("an explicit paired start names the partner without silently adding helpers", () => {
  const text="Start work with Claude on the visuals, approvals and the full pipeline.";
  assert.equal(chat.chatIntent(fixture(),"both",text).text,text);
  assert.equal(chat.chatIntent(fixture(3),"both",text),undefined);
  assert.equal(chat.chatIntent(fixture(),"both",text+"?"),undefined);
  assert.equal(chat.chatIntent(fixture(),"claude",text),undefined);
});

test("dashboard and room decisions both show effects and the exact operation, once", () => {
  const request={provider:"claude",session:"room",remainingMs:15000,cwd:"/repo",kind:"shell",
    command:"git clean -fd && git push",reason:"Remove build files",flags:["deletes","publishes"]};
  for(const queueSize of [undefined,1]) {
    const detail = r => renderToStaticMarkup(createElement(reviews.Review,{request:r,queueSize}));
    const shell = detail(request);
    for(const word of ["May delete files","May publish changes","Remove build files","git clean -fd &amp;&amp; git push"])
      assert.ok(shell.includes(word),word);
    const edit = detail({...request,kind:"edit",flags:[],path:"/repo/docs/example.md",files:["docs/example.md"],
      summary:"Edit 1 file",fileCount:1,command:"replacement",original:"original"});
    assert.equal(edit.split("docs/example.md").length-1,1);
    assert.match(edit,/Edit 1 file/);
    assert.match(edit,/\/repo\/docs\/example.md/);
  }
});
