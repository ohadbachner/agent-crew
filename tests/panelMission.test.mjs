import assert from "node:assert/strict";
import {after,before,test} from "node:test";
import {createServer} from "vite";

let server, model, audience;
before(async()=>{
  globalThis.location={search:"?mock"};
  server=await createServer({configFile:false,server:{middlewareMode:true,hmr:false},
    esbuild:{jsx:"automatic"},optimizeDeps:{noDiscovery:true}});
  model=await server.ssrLoadModule("/src/panelMission.ts");
  audience=(await server.ssrLoadModule("/src/activityModel.ts")).panelAudience;
});
after(async()=>{delete globalThis.location;await server?.close()});

function sample(){
  const room={id:"r",entries:[],members:["codex","claude"].map(provider=>({id:provider,provider,since:1})),
    links:[{app:"devin",sinceEntry:4,status:"linked",lastSeen:123,work:{revision:"v1"}}]};
  const parts=model.missionCandidates(room).map(p=>({...p,task:"Check "+p.name}));
  const group={id:8,revision:12,name:"Testing",parts:[parts[0],parts[2]],done:false};
  room.subcrews=[group];
  return {room,group,parts,original:audience(room)};
}
test("only current sub-crew seats are eligible and each gets its own task",()=>{
  const {room,group,parts,original}=sample();
  assert.deepEqual(model.missionCandidates(room,group).map(p=>p.name),["codex","devin"]);
  const action=model.prepareMission(room,group," Release "," Check totals ",group.parts);
  assert.deepEqual(action.linked_targets,[["devin","v1"]]);
  assert.equal(model.missionProblem(room,original,action),undefined);
  assert.equal(model.taskText(group,action.subcrew.name,action.subcrew.goal,parts[0].task),"[Testing] Release · Check totals · Check codex");
  action.subcrew.parts.push(parts[1]);
  assert.ok(model.missionProblem(room,original,action));
});
test("review freezes scope, recipients, and connection revisions",()=>{
  for(const change of [
    r=>r.id="other", r=>r.members[0].id="other", r=>r.members[1].connected=false,
    r=>r.subcrews[0].revision++,r=>r.subcrews[0].done=true,r=>r.links[0].work.revision="changed",
    r=>r.links[0].work.current={id:3}, r=>r.links[0].sinceEntry++,r=>r.paused=true,
    r=>r.pendingStarts=[{provider:"codex",entry:8}],
  ]){
    const {room,group,original}=sample();
    const action=model.prepareMission(room,group,"Report","Check totals",group.parts);
    change(room);
    assert.ok(model.missionProblem(room,original,action),String(change));
  }
});
test("a serial review starts just the first part and no implicit linked targets",()=>{
  const {room,parts,original}=sample();
  const action=model.prepareMission(room,undefined,"Report","Check totals",parts.slice(0,1));
  assert.deepEqual(action.linked_targets,[]);
  assert.equal(action.subcrew.parts.length,1);
  assert.equal(model.missionProblem(room,original,action),undefined);
  for(const text of ["","a\nb","🙂".repeat(61)]) {
    action.subcrew.parts[0].task=text;
    assert.ok(model.missionProblem(room,original,action));
  }
});
test("linked-only crew can request work while a solo paired chat stays chat-only",()=>{
  const {room,parts}=sample();
  room.members=[];room.chat_only=true;
  const action=model.prepareMission(room,undefined,"Verify","Check totals",[parts[2]]);
  assert.equal(model.missionProblem(room,audience(room),action),undefined);
  assert.equal(model.unavailable(room,"claude"),"Chat only");
});
