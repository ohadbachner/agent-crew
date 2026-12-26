import assert from "node:assert/strict";
import {after,before,test} from "node:test";
import {createServer} from "vite";

let server, model;
before(async () => {
  globalThis.location={search:"?mock"};
  server=await createServer({configFile:false,server:{middlewareMode:true,hmr:false},
    esbuild:{jsx:"automatic"},optimizeDeps:{noDiscovery:true}});
  model=await server.ssrLoadModule("/src/activityModel.ts");
});
after(async()=>{delete globalThis.location;await server?.close();});

function sample() {
  return {id:"id",members:["codex","claude"].map(provider=>({provider,id:provider,cwd:"/work",since:4})),
    manager:"claude",entries:[],links:[{app:"devin",lastSeen:1,status:"linked",chatSince:5,sinceEntry:1,
      automatic:"/work",work:{revision:"v1",current:{picked:true,id:7}}}]};
}

test("right, folded and top follow native panel dimensions",()=>{
  for (const [w,h,top,folded] of [[56,780,false,true],[160,320,false,false],[388,890,false,false],
    [420,44,true,true],[560,112,true,false],[1600,112,true,false],[500,600,false,false]]) {
    assert.deepEqual(model.panelLayout(w,h),{top,folded});
  }
});

test("Chat includes peer exchanges, and keeps private threads separate even for the same agent",()=>{
  const r=sample();
  r.entries=[
    ["you","codex","message"],["you","both","message","devin"],["codex","claude","ask"],
    ["claude","codex","reply"],["claude","codex","review"],["you","codex","message"],
    ["codex","you","reply"],["you","both","message","devin"],["crew","both","linked_reply","devin"],
    ["you","codex","work"],["claude","both","say"],["you","both","message"],["you","claude","message"],
    ["codex","claude","assign"]
  ].map(([from,to,kind,app],i)=>({from,to,kind,app,id:i+1}));
  const ids=t=>model.panelThread(r,t).map(e=>e.id);
  assert.deepEqual(ids("both"),[2,3,4,5,8,9,10,11,12,14]);
  assert.deepEqual(ids("codex"),[6,7]);
  assert.deepEqual(ids("claude"),[13]);
  assert.deepEqual(ids("devin"),[8,9]);
  r.links[0].chatSince=null;
  assert.deepEqual(ids("devin"),[]);
  r.members[0].since=12;
  assert.deepEqual(ids("codex"),[]);
});

test("public draft identity binds chat audience and private drafts bind the actual session",()=>{
  const r=sample(), key=t=>model.chatKey(r,t);
  const shared=key("both"), direct=key("claude"), linked=key("devin");
  r.links[0].chatSince=10;
  assert.notEqual(key("both"),shared);
  assert.notEqual(key("devin"),linked);
  assert.equal(key("claude"),direct);
  r.members[1].id="new";
  assert.notEqual(key("claude"),direct);
  assert.match(model.chatLabel(r,"claude"),/Private/);
  assert.match(model.chatLabel(r,"devin"),/Shared/);
});

test("Activity follows leadership and only labels verified requests Review",()=>{
  const r=sample();
  const requests=[{provider:"claude",session:"claude",cwd:"/wrong"}];
  const rows=()=>model.activityRows(r,[],requests);
  assert.deepEqual(rows().map(x=>x.id),["claude","codex","devin"]);
  assert.equal(rows()[0].lead,true);
  assert.equal(rows()[0].tone,"quiet");
  assert.equal(rows()[2].tone,"working");
  requests[0].cwd="/work";
  r.links[0].work.permission={token:"checked"};
  assert.deepEqual(rows().map(x=>x.tone),["review","quiet","review"]);
  r.members[1].connected=false;
  assert.equal(rows()[0].tone,"warn");
  r.coordinator=null;
  assert.ok(rows().every(x=>!x.lead));
  r.paused=true;
  assert.ok(rows().every(x=>x.tone==="quiet" && x.label==="Paused"));
});

test("Follow active chat overrides manual selection without a fallback for unknown chats", async()=>{
  const {selectedRoom}=await server.ssrLoadModule("/src/Rooms.tsx");
  const a=sample(), b={...sample(),id:"other"};
  const rooms=[a,b];
  assert.equal(selectedRoom(rooms,a.id,{id:b.id}),b);
  assert.equal(selectedRoom(rooms,b.id,{id:a.id}),a);
  assert.equal(selectedRoom(rooms,a.id,{}),undefined);
  assert.equal(selectedRoom(rooms,"",{id:"removed"}),undefined);
  assert.equal(selectedRoom(rooms,a.id),a);
  assert.notEqual(model.panelAudience(a),model.panelAudience(b));
});
