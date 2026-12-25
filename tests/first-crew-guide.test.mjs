import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

test("first steps match selected providers and do not start work",async t=>{
  const vite=await createServer({configFile:false,server:{middlewareMode:true,hmr:false},
    esbuild:{jsx:"automatic"},optimizeDeps:{noDiscovery:true}});
  t.after(()=>vite.close());
  const {FirstCrewGuide}=await vite.ssrLoadModule("/src/FirstCrewGuide.tsx");
  const guide=(paired,linked,devin=false)=>renderToStaticMarkup(createElement(FirstCrewGuide,{paired,linked,devin}));
  assert.match(guide(false,false),/Chat only/);
  assert.doesNotMatch(guide(false,false),/New task|Chat listeners/);
  assert.match(guide(true,false),/Codex or Claude Code/);
  assert.doesNotMatch(guide(true,false),/automatic pickup|@devin/);
  assert.match(guide(false,true),/Chat listeners/);
  assert.doesNotMatch(guide(false,true),/Codex|@devin/);
  const both=guide(true,true,true);
  assert.match(both,/Codex.*Chat listeners.*\/work @devin/);
  assert.doesNotMatch(both,/<button|<form|<details open/);
});
