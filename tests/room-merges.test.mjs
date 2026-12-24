import { strict as assert } from "node:assert";
import test, { after, before } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let server, RoomMerges, roomStatus;
before(async () => {
  globalThis.location = {search:"?mock"};
  server = await createServer({configFile:false,server:{middlewareMode:true,hmr:false},
    esbuild:{jsx:"automatic"}, optimizeDeps:{noDiscovery:true}});
  ({RoomMerges} = await server.ssrLoadModule("/src/RoomMerges.tsx"));
  ({roomStatus} = await server.ssrLoadModule("/src/Rooms.tsx"));
});
after(async () => {await server?.close();delete globalThis.location;});

const sample = {id:"one",by:"codex",test:true,status:"ready",secondsLeft:289,pull:null,details:null};
const pull = {id:"two",by:"claude",test:false,status:"ready",secondsLeft:222,
  pull:{repo:"team/store",number:7},details:{title:"Add <script> tags",base:"main",branch:"store:fix",sha:"f".repeat(40),account:"octo"}};
function show(...requests) {
  return renderToStaticMarkup(createElement(RoomMerges,{requests,disabled:false,post:()=>assert.fail("Unexpected write")}));
}
test("both chats get separate, explicitly harmless test cards",()=>{
  const html = show(sample,{...sample,id:"second",by:"claude"});
  for (const name of ["Codex","Claude Code"]) assert.ok(html.includes(name+" merge test"));
  assert.equal(html.match(/Approve test/g).length,2);
  assert.equal(html.match(/Reject test/g).length,2);
  assert.doesNotMatch(html,/Approve &amp; merge/);
  assert.match(html,/Neither button changes GitHub/);
});
test("a real review shows the target, account and exact revision with protected controls",()=>{
  const html = show(pull);
  for (const label of ["team/store","main","store:fix",pull.details.sha,"@octo","Approve &amp; merge","trigger a deployment"]) assert.ok(html.includes(label),label);
  assert.doesNotMatch(html,/<script>|Approve test/);
  assert.equal(html.match(/disabled=""/g).length,2);
});
test("no approval button is offered during checking or execution",()=>{
  for (const status of ["checking","merging"]) assert.doesNotMatch(show({...pull,status}),/Approve &amp; merge|Approve test/);
  assert.equal(show(),"");
});
test("a pending decision is visible in the room list and pause takes priority",()=>{
  const room={members:[{provider:"codex"},{provider:"claude"}],mergeRequests:[pull],conflicts:[]};
  assert.equal(roomStatus(room).label,"Merge approval");
  assert.equal(roomStatus({...room,paused:true}).label,"Paused");
});
