import { strict as assert } from "node:assert";
import test, { after, before } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let server, RoomMerges, roomStatus, reviewUI, peopleUI;
before(async () => {
  globalThis.location = {search:"?mock"};
  server = await createServer({configFile:false,server:{middlewareMode:true,hmr:false},
    esbuild:{jsx:"automatic"}, optimizeDeps:{noDiscovery:true}});
  ({RoomMerges} = await server.ssrLoadModule("/src/RoomMerges.tsx"));
  peopleUI = await server.ssrLoadModule("/src/ReviewPeople.tsx");
  reviewUI = await server.ssrLoadModule("/src/RoomReview.tsx");
  ({roomStatus} = await server.ssrLoadModule("/src/Rooms.tsx"));
});
after(async () => {await server?.close();delete globalThis.location;});

const scope={id:"room",audience:[["codex","first"],["claude","second"]]};
const sample = {id:"one",by:"codex",test:true,status:"ready",secondsLeft:289,pull:null,details:null};
const pull = {id:"two",by:"claude",test:false,status:"ready",secondsLeft:222,
  pull:{repo:"team/store",number:7},details:{title:"Add <script> tags",base:"main",branch:"store:fix",sha:"f".repeat(40),account:"octo",github_state:"clean",user_exception:null}};
function show(...requests) {
  return renderToStaticMarkup(createElement(RoomMerges,{requests,scope,disabled:false,post:()=>assert.fail("Unexpected write")}));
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
test("a restricted branch identifies the account and requires an explicit exception decision",()=>{
  const html = show({...pull,details:{...pull.details,github_state:"blocked",user_exception:12}});
  assert.match(html,/blocked. @octo has an exception/);
  assert.match(html,/Use exception &amp; merge/);
  assert.doesNotMatch(html,/Approve &amp; merge/);
});
test("blocked or unresolved PRs only offer rejection",()=>{
  for (const github_state of ["blocked","unknown","behind","unstable",undefined]) {
    const html = show({...pull,details:{...pull.details,github_state}});
    assert.match(html,/Check the pull request on GitHub/);
    assert.match(html,/>Reject</);
    assert.doesNotMatch(html,/&amp; merge/);
  }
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

const file={path:"src/cart total.ts",previous:"src/basket.ts",status:"renamed",additions:1,deletions:1,note:null,lines:[
  {kind:"hunk",old:null,new:null,text:"@@ -2,2 +2,2 @@"},
  {kind:"same",old:2,new:2,text:"  same"},
  {kind:"del",old:3,new:null,text:"return 0;"},
  {kind:"add",old:null,new:3,text:"return '<script>alert(1)</script>';"},
]};
const data={sha:pull.details.sha,files:[file],more:0,checks:[],comments:[]};
function display(initial,patch={},context={}) {
  return renderToStaticMarkup(createElement(reviewUI.ReviewContent,{review:{...data,...patch},pull:pull.pull,initial,...context}));
}
test("only live real cards offer review, including blocked PRs",()=>{
  for (const github_state of ["clean","blocked","unstable"]) {
    assert.match(show({...pull,details:{...pull.details,github_state}}),/>Review changes</);
  }
  for (const other of [sample,{...pull,secondsLeft:0},{...pull,status:"merging"},{...pull,status:"checking"},{...pull,details:null}])
    assert.doesNotMatch(show(other),/Review changes/);
});
test("review uses the selected audience and commit and never submits a decision",async()=>{
  const request={...scope,request:pull.id,sha:data.sha};
  const calls=[];
  assert.equal(await reviewUI.readReview(request,async (...args)=>{calls.push(args);return data;}),data);
  assert.deepEqual(calls,[["mission_merge_review",request]]);
  await assert.rejects(reviewUI.readReview(request,async()=>({...data,sha:"a".repeat(40)})),/pull request changed/);
  await assert.rejects(reviewUI.readReview(request,async()=>{throw Error("expired");}),/expired/);
});
test("diff keeps renamed paths, both line numbers and literal code, with no merge action",()=>{
  const html = display("Files");
  for(const label of ["src/basket.ts","src/cart total.ts","renamed","+1","−1","@@ -2,2 +2,2 @@","&lt;script&gt;","  same"]) assert.ok(html.includes(label),label);
  assert.match(html,/data-kind="add"><td><\/td><td>3<\/td>/);
  assert.match(html,/data-kind="del"><td>3<\/td><td><\/td>/);
  assert.doesNotMatch(html,/<script>|Approve|Reject|decide_merge/);
});
test("binary files, omitted files and shortened lines have explicit fallbacks",()=>{
  const binary={...file,path:"icons/a #?.png",lines:null,note:"No preview for this file."};
  const html=display("Files",{more:17,files:[binary]});
  assert.match(html,/17 more files on GitHub/);
  assert.match(html,/No preview for this file/);
  assert.match(html,/Open file on GitHub/);
  assert.match(display("Files",{more:null}),/may be incomplete/);
  assert.match(display("Files",{files:[{...file,lines:[{kind:"add",new:1,text:"short … 28 more characters"}]}]}),/lines are shortened/);
  assert.equal(reviewUI.fileUrl(pull.pull,data.sha,binary),"https://github.com/team/store/blob/"+data.sha+"/icons/a%20%23%3F.png");
  for(const f of [{...file,status:"removed"},{...file,path:"../foo"},{...file,path:"⟨U+202E⟩"}])
    assert.equal(reviewUI.fileUrl(pull.pull,data.sha,f),"https://github.com/team/store/pull/7/files");
});
test("failed loads and empty results remain distinct, and review text is inert",()=>{
  assert.match(display("Checks",{checks:null}),/checks are unavailable/);
  assert.match(display("Checks"),/No checks reported/);
  assert.match(display("Comments",{comments:null}),/comments are unavailable/);
  assert.match(display("Comments"),/No open review comments/);
  const checks=display("Checks",{checks:["failed","passed","running","skipped"].map(state=>({name:"<b>CI</b>",state}))});
  for(const status of ["failed","passed","running","skipped"]) assert.ok(checks.includes(status));
  assert.doesNotMatch(checks,/<b>CI/);
  const html=display("Comments",{comments:[{by:"lee",path:"src/app.ts",line:13,text:"<img src=x>\nkeep this"}]});
  assert.match(html,/@lee/);
  assert.match(html,/src\/app.ts#L13/);
  assert.match(html,/&lt;img src=x&gt;\nkeep this/);
  assert.doesNotMatch(html,/<img |Approve|Reject/);
});

test("review summaries hide bot metadata and offer original text without rendering remote HTML",()=>{
  const body="<!-- bot revision -->\n<details open><summary>2 findings</summary>\nSee `<div>` and ```html\n<p>code</p>\n```</details>";
  const summary=reviewUI.commentSummary(body);
  assert.doesNotMatch(summary,/bot revision|details|summary/);
  assert.match(summary,/2 findings/);
  assert.match(summary,/`<div>`/);
  assert.match(summary,/<p>code<\/p>/);
  const html=display("Comments",{comments:[{by:"bot",text:body,path:null,line:null}]});
  assert.match(html,/Show original/);
  assert.match(html,/View on GitHub/);
  assert.doesNotMatch(html,/bot revision|<details open>/);
});

const commit={sha:data.sha,title:"Change <script> total",files:[0],authors:["@sam","@claude"],signature:"unsigned",signer:null};
const people={opened:"@tom",commits:[commit],earlier:false,reviewers:[{by:"@rory",state:"APPROVED",current:false}]};
const note={id:5,from:"codex",to:"both",kind:"update",text:"I authored ffffffffffff, aaaaaaaaaaaa. Updated cart."};
const members=[{provider:"codex",connected:true,since:4},{provider:"claude",connected:true}];

test("file credits include only matched commits and explicit room reports",()=>{
  const context=peopleUI.reviewContext({entries:[note],members});
  const other={...commit,files:[1],authors:["@other"],sha:"a".repeat(40)};
  const html=display("Files",{people:{...people,commits:[commit,other]}},context);
  assert.match(html,/Reported by <bdi>Codex/);
  assert.match(html,/@sam, @claude/);
  assert.match(html,/1 commit →/);
  assert.doesNotMatch(html,/@other|@tom|@rory|verified|approve/i);
});
test("private messages, previous chats, general updates and partial IDs cannot give credit",()=>{
  for(const patch of [{to:"you"},{kind:"reply"},{kind:"message"},{from:"crew"},{from:"you"},{id:3},
    {text:"Reviewed ffffffffffff."},{text:"I authored ffffff."},{text:"I authored ffffffffffff maybe."}]) {
    assert.deepEqual(peopleUI.reviewContext({entries:[{...note,...patch}],members}).credits,[]);
  }
  const {credits}=peopleUI.reviewContext({entries:[note],members});
  const duplicate={...commit,sha:"f".repeat(12)+"e".repeat(28)};
  for(const data of [{...people,earlier:true},{...people,commits:[commit,duplicate]}])
    assert.ok(peopleUI.contributions(data,credits).every(c=>!c.reports.length));
});
test("People distinguishes connected agents, PR opener, requester, Git authors, reports, reviewer and signer",()=>{
  const context=peopleUI.reviewContext({entries:[note],members:[...members,{provider:"claude",name:"claude-2",connected:false}]});
  const html=display("People",{people},{...context,requester:"Claude Code"});
  for(const label of ["Codex, Claude Code","Merge requested by","@tom","@rory","Other or unknown commit","@sam","@claude","Unsigned","Reported by Codex #5","&lt;script&gt;"]) assert.ok(html.includes(label),label);
  assert.doesNotMatch(html,/Claude 2|GitHub verified|<script>|Approve &amp; merge|Reject|decide_merge/);
  assert.ok(html.indexOf("Git credits <bdi>@sam, @claude")>=0 && html.indexOf("@claude")<html.indexOf("<article"));
  for(const [signature,label] of [["verified","GitHub verified"],["unverified","Signature unverified"],["unknown","Signature unavailable"]]){
    const signed=display("People",{people:{...people,commits:[{...commit,signature,signer:"@alex"}]}});
    assert.ok(signed.includes(label));
    assert.equal(signed.includes("@alex"),signature==="verified");
  }
});
test("missing and partial credits are explicit and never inferred from the requester",()=>{
  const html=display("Files",{people:{...people,commits:[{...commit,files:null}]}},{requester:"Codex"});
  assert.match(html,/File credits unavailable/);
  assert.match(html,/Partial/);
  assert.doesNotMatch(html,/Reported by|Codex|@claude/);
  assert.match(display("People"),/GitHub credits unavailable/);
  assert.match(display("People",{people:{...people,earlier:true,reviewers:null}}),/latest 100 commits/);
});
