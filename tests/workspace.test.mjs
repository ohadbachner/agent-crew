import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let ws, ui, pipeline, rooms, server;
before(async () => {
  globalThis.location = { search: "?mock" };
  server = await createServer({ configFile:false, server:{ middlewareMode:true, hmr:false },
    esbuild:{jsx:"automatic"}, optimizeDeps:{noDiscovery:true} });
  [ws,ui,pipeline,rooms] = await Promise.all(["workspace.ts","WorkList.tsx","pipelineView.ts","Rooms.tsx"]
    .map(file=>server.ssrLoadModule("/src/"+file)));
});
after(async () => { await server?.close(); delete globalThis.location; });

const now=Date.now();
const name="Fix expired discounts";
const agent=(id,source="cursor",status="active",cwd="/a/store")=>({
  id,source,status,cwd,project:"store",title:"Session "+id,files:[],children:[],running:true,
  events:[{name:"Bash",ts:now-800,summary:"SECRET ARGUMENT"}],lastPrompt:"SECRET PROMPT",updatedAt:now-1000
});
function room() {
  const members=["codex","claude"].map((provider,i)=>({provider,id:"id"+i,cwd:"/a/store",connected:true,
    files:[],excluded:[],task:name,progress:"",next:"Review the tests"}));
  return {id:"r1",goal:"Checkout",members,paused:false,manager:"codex",pending:null,conflicts:[],
    team:{state:"active",parts:members.map(m=>({name:m.provider,entry:1,done:false}))},
    entries:[
      {kind:"work",id:1,from:"you",to:"both",text:name,at:now-5000,fetched_by:["codex","claude"]},
      {kind:"update",id:2,from:"codex",to:"both",at:now-1000,text:"Fixed expiry"},
      {kind:"message",id:3,from:"you",to:"claude",text:"PRIVATE MESSAGE",at:now-800},
      {kind:"reply",id:4,from:"claude",to:"you",text:"PRIVATE REPLY",at:now-700}
    ].map(e=>({...e,delivery:"room"})),
    pipeline:{task:1,version:"000aacc",steps:[{step:"test",state:"active",at:now-300,by:"claude"}]}};
}
function render(view,rows){
  return renderToStaticMarkup(createElement(ui.WorkList,{view,rows}));
}
test("Crews leads the navigation and older saved diagram choices still resolve",()=>{
  const html=renderToStaticMarkup(createElement(ui.Navigation,{current:"rooms",conflicts:2}));
  assert.match(html,/aria-current="page".+Crews.+Tasks.+Agents.+Projects.+Timeline.+Conflicts.+2/);
  for(const v of ["board","crew","fleet","lanes","overlaps"]) assert.equal(ws.savedView(v),v);
  for(const v of [null,"room","constructor","__proto__"])assert.equal(ws.savedView(v),"board");
});
test("a shared task appears once, with both agents and its reported stage",()=>{
  const rows=ws.workRows([room()],[agent("id0","codex"),agent("id1","claude")],"open",now);
  assert.equal(rows.length,2);
  assert.equal(ws.groupWork(rows,"taskKey").length,1);
  const html=render("board",rows);
  assert.equal(html.split(name).length-1,1);
  for(const text of ["Codex","Claude Code","Test · In progress"]) assert.ok(html.includes(text));
  assert.ok(rows.every(r=>r.room==="r1"));
});
test("a matching session needs the correct tool, ID and folder, and helper sessions stay reachable",()=>{
  const other=agent("id0","codex","waiting","/b/store");
  other.children=[agent("child","cursor","failed")];
  const rows=ws.workRows([room()],[other,agent("id0","cursor","idle"),agent("id0","codex")],"open",now);
  assert.equal(rows.length,5);
  assert.equal(rows[0].folder,"/b/store");
  assert.equal(rows[1].agent.id,"child");
  assert.equal(rows.find(r=>r.room&&r.source==="codex").status,"Using the terminal");
  assert.equal(ws.groupWork(rows,"folder").length,2);
  assert.match(render("fleet",rows),/\/a\/store/);
  assert.match(render("fleet",rows),/\/b\/store/);
});
test("agent activity uses only shared progress and omits raw inputs and message text",()=>{
  const rows=ws.workRows([room()],[agent("id0","codex"),agent("c")],"open",now);
  assert.doesNotMatch(JSON.stringify(rows),/PRIVATE|SECRET/);
  const html=render("crew",rows);
  for(const text of ["Fixed expiry","Review the tests","Cursor","Session c"]) assert.ok(html.includes(text));
  assert.doesNotMatch(html,/PRIVATE|SECRET/);
});
test("retargeting a member does not copy the old report, action or stage",()=>{
  const r=room();
  r.members[0].task="New work";
  r.members[0].next="";
  r.entries.push({id:5,from:"you",kind:"task",to:"codex",at:now-200,text:"New work"});
  const rows=ws.workRows([r],[agent("id0","codex")],"open",now);
  const first=rows.find(a=>a.source==="codex");
  assert.equal(first.status,"Working");
  assert.equal(first.progress,undefined);
  assert.equal(first.step,undefined);
  assert.equal(ws.groupWork(rows,"taskKey").length,2);
});
test("a pending start hides stale progress until pickup, without claiming the old stage",()=>{
  const r=room();
  r.pendingStarts=[{provider:"codex",entry:5}];
  r.entries.push({kind:"work",from:"you",to:"codex",id:5,text:"Build documentation",at:now-100});
  const row=ws.workRows([r],[],"open",now).find(w=>w.source==="codex");
  assert.equal(row.status,"Awaiting pickup");
  assert.equal(row.title,"Build documentation");
  assert.equal(row.progress,undefined);
  assert.equal(row.step,undefined);
});
test("paused, reconnecting and empty rooms do not claim that work is happening",()=>{
  const r=room();
  r.paused=true;
  const agents=[agent("id0","codex")];
  assert.equal(ws.workRows([r],agents,"working",now).length,0);
  assert.doesNotMatch(render("crew",ws.workRows([r],agents,"open",now)),/Fixed expiry|Review the tests|In progress/);
  r.members[0].connected=false;
  assert.equal(ws.workRows([r],agents,"needs",now)[0].status,"Reconnect");
  assert.equal(ws.workRows([r],agents,"open",now).length,2);
  r.members=[];
  assert.match(render("board",ws.workRows([r],[],"needs",now)),/Invite both chats/);
});
test("agents without rooms stay visible in every matching filter, even below a finished lead",()=>{
  const lead=agent("lead","codex","done");
  lead.children=[agent("child","cursor","waiting")];
  const others=[lead,agent("server","ollama"),agent("model","lmstudio","failed")];
  for(const [filter,ids] of Object.entries({working:["server"],needs:["child"],failed:["model"],open:["child","model","server"],all:["child","model","server","lead"]})){
    assert.deepEqual(ws.workRows([],others,filter,now).map(r=>r.agent.id),ids);
  }
});
test("a picked-up task with no stage reports explains the gap and never claims success",()=>{
  const r=room();
  r.pipeline.steps=[];
  const result=pipeline.pipelineView(r);
  assert.match(result.summary,/Codex and Claude Code picked up the task/);
  assert.ok(result.steps.every(s=>s.state==="waiting"));
  r.team.parts.forEach(m=>m.done=true);
  assert.match(pipeline.pipelineView(r).summary,/Work reported done · No stage reports/);
  r.paused=true;
  assert.equal(pipeline.pipelineView(r).summary,"Sharing paused");
});
test("only outdated task participants are named when reports are missing",()=>{
  const r=room();
  r.members[1].outdated=true;
  assert.match(pipeline.pipelineView(r).summary,/Test in progress/);
  assert.equal(pipeline.pipelineView(r).reconnect,"Claude Code needs to reconnect to report steps");
  r.team.parts[1].done=true;
  assert.equal(pipeline.pipelineView(r).reconnect,"");
  r.team.parts[1].done=false;
  r.pipeline.steps=[];
  assert.equal(pipeline.pipelineView(r).summary,"Claude Code needs to reconnect to report steps");
  assert.equal(pipeline.pipelineView(r).reconnect,"");
  r.members[0].outdated=true;
  assert.equal(pipeline.pipelineView(r).summary,"Codex and Claude Code need to reconnect to report steps");
  r.team.parts.pop();
  assert.equal(pipeline.pipelineView(r).summary,"Codex needs to reconnect to report steps");
  r.members[0].outdated=false;
  assert.match(pipeline.pipelineView(r).summary,/Codex picked up the task/);
});
test("a restart does not send completed work back into Needs you",()=>{
  const r=room();
  r.paused=true;
  for (const m of r.members) { m.done=true; m.connected=false; }
  assert.deepEqual(ws.workRows([r],[],"needs",now),[]);
  assert.deepEqual(ws.workRows([r],[],"open",now).map(w=>w.state),["done","done"]);
  r.members[1].done=false;
  assert.deepEqual(ws.workRows([r],[],"needs",now).map(w=>w.source),["claude"]);
});
test("a helper stays separate and a genuinely ambiguous room session still hides tool activity",()=>{
  const owner=agent("id0","codex");
  const helper=agent("child","codex");
  helper.events[0].name="apply_patch";
  const rows=ws.workRows([room()],[owner,helper],"open",now);
  assert.equal(rows.find(w=>w.room&&w.source==="codex").status,"Using the terminal");
  assert.equal(rows.find(w=>!w.room).status,"Editing files");
  helper.id=owner.id;
  const ambiguous=ws.workRows([room()],[owner,helper],"open",now);
  const row=ambiguous.find(w=>w.source==="codex");
  assert.equal(row.agent,undefined);
  assert.equal(row.status,"Assigned");
});
test("task controls live in the shared composer, outside the room title",()=>{
  const html=renderToStaticMarkup(createElement(rooms.Mission,{room:room(),agents:[]}));
  assert.doesNotMatch(html.split('class="rm-columns"')[0],/>Start work<\/button>/);
  assert.match(html,/>New task</);
  assert.match(html,/aria-label="Mission message"/);
});

test("identical IDs from different tools or folders cannot open the wrong session",()=>{
  const list=[agent("same","codex"),agent("same","codex","active","/other"),agent("same","cursor")];
  const rows=ws.workRows([],list,"open",now);
  assert.equal(ws.findSession(list,"same"),undefined);
  for (const [i,row] of rows.entries()) assert.equal(ws.findSession(list,row.agent),list[i]);
  assert.equal(ws.findSession(list.slice(1),rows[0].agent),undefined);
});
test("only room IDs can be remembered and a closed room never selects another chat",()=>{
  const id="0123456789abcdef";
  assert.equal(rooms.rememberedRoom(id),id);
  for(const v of ["",null,JSON.stringify({id}),"0123456789ABCDEF","a private draft"])assert.equal(rooms.rememberedRoom(v),"");
  assert.equal(rooms.selectedRoom([room()],id),undefined);
});
