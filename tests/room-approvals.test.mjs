import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServer } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

let server, rooms, reviews;
before(async () => {
  globalThis.location = { search: "?mock" };
  server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false },
    esbuild: { jsx: "automatic" }, optimizeDeps: { noDiscovery: true } });
  rooms = await server.ssrLoadModule("/src/Rooms.tsx");
  reviews = await server.ssrLoadModule("/src/Reviews.tsx");
});
after(async () => { delete globalThis.location; await server?.close(); });

test("a room claims only requests from its own two chats", () => {
  const room = { members: [{ cwd: "/project", provider: "codex", id: "a" }, { cwd: "/project", provider: "claude", id: "b" }] };
  assert.equal(rooms.inRoom(room, { cwd: "/project", provider: "codex", session: "a" }), true);
  assert.equal(rooms.inRoom(room, { cwd: "/project", provider: "claude", session: "b" }), true);
  // The same ID from the other tool is a different chat.
  assert.ok(!rooms.inRoom(room, { cwd: "/project", provider: "claude", session: "a" }));
  assert.ok(!rooms.inRoom(room, { cwd: "/project", provider: "codex", session: "other" }));
  assert.ok(!rooms.inRoom(undefined, { cwd: "/project", provider: "codex", session: "a" }));
  assert.ok(!rooms.inRoom({ members: room.members.slice(0, 1) }, { cwd: "/project", provider: "codex", session: "a" }));
  assert.ok(!rooms.inRoom(room, { provider: "codex", session: "a", cwd: "/elsewhere" }));
  room.members[0].connected = false;
  assert.ok(!rooms.inRoom(room, { provider: "codex", session: "a", cwd: "/project" }));
});

test("a room shows the command, and offers a decision only after opening it", () => {
  const request = { id: "r", provider: "claude", session: "b-123456", cwd: "/project", command: "git push <origin>", remainingMs: 9000 };
  const show = room => renderToStaticMarkup(createElement(reviews.ReviewLine, { request, room, title: "Checkout" }));
  assert.match(show(true), /Claude Code wants to run <code dir="ltr">git push &lt;origin&gt;<\/code>/);
  assert.match(show(true), /Review command/);
  assert.doesNotMatch(show(true), /Approve/);
  assert.match(show(false), /Checkout · 123456/);
  assert.doesNotMatch(show(false), /git push/);
});

test("full review includes the deadline, lines, timeout and one-time choice", () => {
  const request={id:"r",provider:"claude",session:"a",cwd:"/project",command:"npm test\n\tprintf 'café <a>'",kind:"shell",timeoutMs:120000,remainingMs:30501};
  const summary = renderToStaticMarkup(createElement(reviews.ReviewLine,{request,room:true}));
  assert.match(summary,/31s/);
  assert.doesNotMatch(summary,/Approve once/);
  const detail=renderToStaticMarkup(createElement(reviews.Review,{request}));
  for(const s of ["Command timeout · 120 seconds","npm test\n","⇥","caf<mark", "U+00E9", "é</mark> &lt;a&gt;","Approve once","Reject","Use original tool"]) assert.ok(detail.includes(s),s);
});

test("file review identifies replacement scope and empty or destructive writes",()=>{
  const request={id:"r",provider:"claude",session:"a",cwd:"/project",command:"",path:"/project/demo.md",original:"Remove <all>",kind:"edit",replaceAll:true,remainingMs:13000};
  const detail = r=>renderToStaticMarkup(createElement(reviews.Review,{request:r}));
  const line = renderToStaticMarkup(createElement(reviews.ReviewLine,{request,room:true}));
  assert.match(line,/Review changes/);
  assert.match(line,/demo.md/);
  assert.doesNotMatch(line,/Approve once|Remove/);
  const edit=detail(request);
  for(const s of ["Replace every match?","Original","Replacement","Remove &lt;all&gt;","Empty text"]) assert.ok(edit.includes(s),s);
  assert.match(detail({...request,kind:"write"}),/replacing any existing contents/);
  const patch=detail({...request,provider:"codex",kind:"patch",command:"*** Delete File: example"});
  assert.match(patch,/Apply these file changes once/);
  assert.doesNotMatch(patch,/shell command/);
  assert.equal(JSON.parse(reviews.hookConfig("fixture",true)).hooks.PermissionRequest[0].matcher,"Bash|Edit|Write|apply_patch");
  assert.equal(JSON.parse(reviews.hookConfig("fixture")).hooks.PermissionRequest[0].matcher,"Bash");
});

test("mixed direction paths and commands mark non-ASCII text in the original order",()=>{
  const request={id:"r",provider:"claude",session:"a",cwd:"/project/שלום",command:"cp א 1 ב 2 /tmp/x",remainingMs:13000};
  for (const component of [reviews.ReviewLine,reviews.Review]) {
    const html=renderToStaticMarkup(createElement(component,{request,room:true}));
    assert.match(html,/dir="ltr" title="U\+05D0">א<\/mark> 1 <mark dir="ltr" title="U\+05D1">ב<\/mark> 2/);
  }
});
