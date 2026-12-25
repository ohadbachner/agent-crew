import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "vite";
import { Children, isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

test("stop targets only the selected automatic task and never submits a permission", async t => {
  const server = await createServer({configFile:false, server:{middlewareMode:true,hmr:false},
    esbuild:{jsx:"automatic"}, optimizeDeps:{noDiscovery:true}});
  globalThis.location = {search:"?mock"};
  t.after(() => { delete globalThis.location; return server.close(); });
  const {AutomaticApprovals} = await server.ssrLoadModule("/src/AutomaticTasks.tsx");
  const links = ["devin", "devin-2"].map((app,i) => ({
    app, automatic:"/test/"+app, work:{
      current:{picked:true, id:41+i, text:i ? "A long task ".repeat(20) : "Short task"},
      permission:{token:"secret-"+i, detail:"echo "+app}
    }
  }));
  const room = {links, aliases:{"devin-2":"Pip"}};
  const sent = [];
  const panel = (disabled=false) => AutomaticApprovals({room, disabled, post:async a=>sent.push(a)});
  const html = renderToStaticMarkup(panel());
  assert.match(html, /Stop task #42 for Pip · Devin 2/);
  assert.match(html, /<p>Short task<\/p>/);
  assert.match(html, /<details><summary>Task details<\/summary>/);
  assert.match(html, /<\/details><pre[^>]*>echo devin-2<\/pre>/);
  assert.match(html, /\/test\/devin-2/);
  assert.doesNotMatch(html, /secret-/);
  assert.equal((renderToStaticMarkup(panel(true)).match(/ disabled=""/g) ?? []).length, 8);
  function click(node, label) {
    if (!isValidElement(node)) return;
    if (node.props.children === label) node.props.onClick();
    else Children.forEach(node.props.children, c => click(c, label));
  }
  const card = Children.toArray(panel().props.children)[1];
  for (const label of ["Stop task","Deny","Allow once"]) click(card,label);
  assert.deepEqual(sent, [
    {action:"close_link_work",target:"devin-2",reply_to:42},
    {action:"deny_link_once",target:"devin-2",reply_to:42,code:"secret-1"},
    {action:"allow_link_once",target:"devin-2",reply_to:42,code:"secret-1"}
  ]);
  assert.equal(AutomaticApprovals({room:{...room,paused:true}}),null);
});
