import { test, after } from "node:test";
import assert from "node:assert/strict";
import {createServer} from "vite";
const server = await createServer({configFile:false,server:{middlewareMode:true},optimizeDeps:{noDiscovery:true}});
after(()=>server.close());
const {mention}=await server.ssrLoadModule("/src/mention.ts");
const {chatIntent}=await server.ssrLoadModule("/src/roomChatWork.ts");
const room={members:[{provider:"codex"},{provider:"claude"}],aliases:{"codex-2":"Atlas",grokbot:"Developer"},links:[]};
const options=["both","codex","codex-2","claude","devin","grokbot"];
const route=(text,to="both")=>mention(room,options,to,text);
test("one mention targets one available chat and keeps the message out of work pickup",()=>{
  for (const [text,to] of [["@claude please check","claude"],["Ask @Claude Code, ok?","claude"],["@codex-2 hi","codex-2"],["@Atlas: hello","codex-2"],["@Grok Bot hi","grokbot"],["@developer ping","grokbot"],["@devin status?","devin"],["@codex /work build","codex"]]){
    assert.equal(route(text).to,to);
    assert.equal(route(text).error,undefined);
    assert.equal(chatIntent(room,"both",text),undefined);
  }
  assert.match(route("@devin status?").hint,/Shared/);
  assert.match(route("@claude status?").hint,/Private/);
});
test("unknown, multiple and conflicting mentions never fall back to Everyone",()=>{
  for(const text of ["@","@missing hi","@codex @claude hi","@Claude","@codex-3 hi","@devin2 hi","@Codex 3 hi"])assert.ok(route(text).error,text);
  assert.ok(route("@devin hello","claude").error);
  assert.ok(mention({...room,aliases:{codex:"Claude"}},options,"both","@claude hi").error);
  assert.ok(mention(room,["codex"],"codex","@Atlas hi").error);
  assert.deepEqual(route("test@example.com"),{to:"both"});
  assert.deepEqual(route("Normal message","claude"),{to:"claude"});
});
