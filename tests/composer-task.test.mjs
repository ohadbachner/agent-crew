import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "vite";

test("the composer offers review without submitting a message or starting work",async t=>{
  const vite=await createServer({configFile:false,server:{middlewareMode:true,hmr:false},
    esbuild:{jsx:"automatic"},optimizeDeps:{noDiscovery:true}});
  t.after(()=>vite.close());
  const {ComposerTask}=await vite.ssrLoadModule("/src/ComposerTask.tsx");
  let calls=0;
  const render=props=>ComposerTask({eligible:true,hasDraft:false,disabled:false,onReview:()=>calls++,...props});
  assert.equal(render({eligible:false}),null);
  assert.equal(render({}).props.children,"New task · choose agents");
  assert.equal(render({recipient:"Orbit"}).props.children,"New task for Orbit");
  const blocked=render({disabled:true});
  assert.equal(blocked.props.disabled,true);
  blocked.props.onClick();
  const preview=render({recipient:"Pip",hasDraft:true});
  assert.equal(preview.props.children,"Preview task for Pip");
  assert.equal(preview.props.type,"button");
  assert.equal(calls,0);
  preview.props.onClick();
  assert.equal(calls,1);
});
