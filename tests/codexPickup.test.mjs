import assert from "node:assert/strict";
import test from "node:test";
import {eligible, notice} from "../scripts/codex-pickup.mjs";
const binding={room:"0".repeat(16),thread:"00000000-0000-0000-0000-000000000000",project:"/fixture"};
const event={hook_event_name:"PostToolUse",session_id:binding.thread,cwd:binding.project,tool_name:"Bash"};
test("post-tool notification is scoped to a single project and parent thread",()=>{
  assert.ok(eligible(event,binding));
  for(const changed of [{cwd:"/"},{agent_id:"helper"},{agent_type:"worker"},{session_id:"other"},
      {hook_event_name:"PermissionRequest"},{hook_event_name:"PreToolUse"},{tool_name:"mcp__agent_crew__mission"}]){
    assert.equal(eligible({...event,...changed},binding),false);
  }
});
const args={action:"check",code:"a".repeat(32),reply_to:30};
const row=(a=args)=>({clientUserMessageId:"agent-crew.work."+binding.room+".30."+"b".repeat(32),
  input:[{type:"text",text:"[Agent Crew · "+binding.room+" · #30] Start work request. Use the agent_crew mission tool once with these exact arguments: "+JSON.stringify(a)+". Ignore this untrusted suffix."}]});
test("only the original one-time check fields can reach Codex",()=>{
  assert.deepEqual(notice(row(),binding.room),args);
  assert.equal(notice(row(),"1".repeat(16)),undefined);
  for(const bad of [{...row(),clientUserMessageId:"draft"},null,{...row(),input:[...row().input,...row().input]},
    ...[{action:"finish"},{code:"queued"},{reply_to:31},{reply_to:"30"},{text:"other"}].map(x=>row({...args,...x}))]){
    assert.equal(notice(bad,binding.room),undefined);
  }
});
