import assert from "node:assert/strict";
import { before, after, test } from "node:test";
import { createServer } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

let server, model, Workspace;
before(async () => {
  globalThis.location = { search: "?mock" };
  server = await createServer({
    configFile: false,
    server: { middlewareMode: true, hmr: false },
    esbuild: { jsx: "automatic" },
    optimizeDeps: { noDiscovery: true },
  });
  model = await server.ssrLoadModule("/src/crewWorkspaceModel.ts");
  Workspace = (await server.ssrLoadModule("/src/CrewWorkspace.tsx")).CrewWorkspace;
});
after(async () => {
  delete globalThis.location;
  await server?.close();
});
function fixture(id) {
  return {
    id,
    goal: "Same name",
    manager: "codex",
    members: ["codex", "claude"].map((provider) => ({
      id: id + provider,
      provider,
      cwd: "/a",
      files: [],
      since: 0,
      task: "",
      progress: "",
    })),
    links: [],
    conflicts: [],
    entries: [],
    subcrews: [1, 2].map((n) => ({
      id: n,
      revision: n,
      name: "Plan " + n,
      goal: "Check " + id + n,
      done: false,
      parts: [{ name: "codex", since: 0, task: "Read" }],
    })),
  };
}
function tree(rooms, parents = {}) {
  return model.tree(rooms, [], [], model.layoutFrom(JSON.stringify({ parents })));
}
test("room and group IDs separate identical names and plan numbers", () => {
  const a = fixture("a"),
    b = fixture("b");
  const all = tree([a, b]);
  assert.equal(model.jobs(all).length, 4);
  assert.equal(model.scopes(all).length, 2);
  a.subcrews[0].done = true;
  const updated = tree([a, b]);
  assert.equal(model.jobs(model.subtree(updated, "r/a")).filter((j) => j.state === "Done").length, 1);
  assert.equal(model.jobs(model.subtree(updated, "r/b")).filter((j) => j.state === "Done").length, 0);
  assert.equal(model.subtree(updated, "r/missing").length, 0);
});
test("local groups preserve the selected parent even when a child appears earlier", () => {
  const rooms = [fixture("a"), fixture("b")];
  const nodes = tree(rooms, { "r/a/g/1": "r/a/g/2", "r/b/g/1": "r/a/g/1", "r/b": "r/a" });
  const sub = model.subtree(nodes, "r/a/g/2");
  assert.equal(sub.length, 2);
  assert.equal(model.scopes(sub)[0].key, "r/a/g/2");
  assert.equal(model.scopes(sub)[0].people.length, 1);
  assert.equal(model.subtree(nodes, "r/a").length, 6);
  assert.equal(nodes.find((n) => n.key === "r/b/g/1").parent, "r/b");
  assert.equal(model.subtree(tree([rooms[1]], { "r/b": "r/a" }), "r/b").length, 3);
});
test("broken layouts and circular links cannot hide a room or loop forever", () => {
  assert.deepEqual(model.layoutFrom("{"), model.layoutFrom(null));
  const nodes = tree([fixture("a"), fixture("b")], { "r/a": "r/b", "r/b": "r/a", "r/a/g/2": "r/a/g/2" });
  assert.equal(nodes.filter((n) => !n.parent).length, 1);
  for (const n of nodes) assert.equal(model.lineage(nodes, n.key)[0].parent, "");
  const layout = model.layoutFrom(
    JSON.stringify({
      prerequisites: { "r/a": "r/b", "r/b": "r/c", "r/c": "r/a" },
      positions: { "r/a": [0, "bad"] },
    }),
  );
  assert.equal(model.validDependency(layout, "r/c", "r/a"), false);
  assert.equal(layout.prerequisites["r/c"], undefined);
  assert.deepEqual(layout.positions, {});
});
test("only parent broadcasts and current members’ shared entries appear in a plan", () => {
  const a = fixture("a");
  a.entries = [
    { id: 1, kind: "message", from: "you", to: "both", text: "Public" },
    { id: 2, kind: "message", from: "you", to: "codex", text: "Private" },
    { id: 3, kind: "reply", from: "codex", to: "you", text: "Private answer" },
    { id: 4, kind: "say", from: "codex", to: "claude", text: "Peer" },
    { id: 5, kind: "update", from: "claude", to: "both", text: "Other seat" },
  ].map((e) => ({ ...e, at: e.id }));
  const plan = tree([a])[1];
  assert.deepEqual(model.recipients(plan), ["codex"]);
  assert.deepEqual(
    model.sharedFeed([plan]).map((e) => e.entry.id),
    [1, 4],
  );
  const html = renderToStaticMarkup(createElement(Workspace, { rooms: [a], agents: [] }));
  assert.match(html, /Workspace overview/);
  assert.match(html, /Peer/);
  assert.doesNotMatch(html, /Private answer/);
  a.members[0].since = 6;
  const changed = tree([a])[1];
  assert.deepEqual(model.recipients(changed), []);
  assert.deepEqual(model.sharedFeed([changed]), []);
});
test("reviews, active work and linked chats stay bound to the correct room", () => {
  const a = fixture("a"),
    b = fixture("b");
  a.members[1].task = "Run tests";
  a.links = [
    {
      app: "devin",
      lastSeen: 10,
      chatSince: 1,
      sinceEntry: 1,
      status: "linked",
      work: { permission: { detail: "test" } },
    },
  ];
  a.subcrews[0].parts.push({ name: "devin", since: 1, task: "Verify" });
  const nodes = tree([a, b]);
  const req = { id: "test", provider: "codex", session: "acodex", cwd: "/a" };
  assert.equal(model.tickets(nodes, [req]).length, 2);
  assert.equal(model.tickets(model.subtree(nodes, "r/b"), [req]).length, 0);
  assert.deepEqual(model.recipients(nodes[1]), ["codex"]);
  assert.equal(model.jobs(nodes).filter((j) => j.owner === "claude").length, 1);
  assert.equal(model.jobs([nodes[1]]).length, 1);
});

test("focused dashboard binds the headline and roster to the selected room only", async () => {
  const a = fixture("a"), b = fixture("b");
  a.goal = "Market";
  b.goal = "Release";
  b.plan = {outcome:"Ship after review", roles:{claude:{role:"Review copy"}}};
  b.pipeline = {state:"active",task:7,title:"Check the sidebar",people:[],steps:[]};
  const html = renderToStaticMarkup(createElement(Workspace, {rooms:[a,b],selectedId:b.id,agents:[]}));
  assert.match(html, /<h1>Check the sidebar<\/h1>/);
  assert.match(html, /Who’s doing what/);
  assert.match(html, /Review copy/);
  assert.equal((html.match(/class="mc-person"/g) || []).length,2);
  assert.match(html,/aria-label="New mission"/);
  assert.match(html,/aria-label="Toggle crew sidebar"/);
});

test("sub-crews use their own goal and assignments, and old tasks stay out of the active mission", async () => {
  const {missionGoal,responsibility} = await server.ssrLoadModule("/src/missionSummary.ts");
  const room=fixture("a");
  room.plan={outcome:"Release safely"};
  room.members[0].task="Previous task";
  room.team={state:"finished",parts:[{name:"codex",done:true}]};
  room.pipeline={state:"active",title:"Check crew switching",steps:[{step:"review",state:"active",by:"claude"}],people:[{name:"claude"}]};
  const [root, group]=tree([room]);
  assert.equal(missionGoal(room), "Check crew switching");
  assert.equal(missionGoal(room,group.group),"Check a1");
  assert.equal(responsibility(group,group.people[0]),"Read");
  assert.equal(responsibility(root,root.people.find(p=>p.id==="claude")),"Review");
  assert.doesNotMatch(responsibility(root,root.people.find(p=>p.id==="codex")),/Previous/);
  room.pipeline.state="finished";
  assert.equal(missionGoal(room),"Release safely");
});

test("flow positions give each named seat a separate location", async () => {
  const {flowPositions}=await server.ssrLoadModule("/src/missionSummary.ts");
  for (let count=1;count<=5;count++) {
    const points=flowPositions(count);
    assert.equal(new Set(points.map(p=>p.join())).size,count);
    assert(points.flat().every(n=>n>0 && n<100));
  }
});

test("an existing crew can invite another agent without opening a mission", async () => {
  const room = fixture("existing");
  const html = renderToStaticMarkup(createElement(Workspace, {rooms:[room],selectedId:room.id,agents:[]}));
  assert.match(html, /aria-label="Add agent"/);
  assert.match(html, /<option>Manage</);
  const {Manage} = await server.ssrLoadModule("/src/Manage.tsx");
  const branch = tree([room])[0];
  const render = b=>renderToStaticMarkup(createElement(Manage, {branch:b,childrenOfCrew:[],busy:false}));
  const root = render(branch);
  assert.match(root, /Manage crew/);
  assert.match(root, /Add agent/);
  assert.match(root, /Automatic/);
  assert.doesNotMatch(root, /Delete crew/);
  const group = render(tree([room])[1]);
  assert.match(group, /Manage sub-crew/);
  assert.doesNotMatch(group, /No manager/);
  assert.match(render({...branch,room:{...room,paused:true}}), /Resume the crew to add agents/);
});

test("mission evidence stays with its subcrew, parent and selected workspace", async () => {
  const { MissionRecord, Coordination, WorkspaceChat } = await server.ssrLoadModule("/src/Coordination.tsx");
  const room = fixture("m");
  room.lead = "claude";
  for (const member of room.members) member.connected = true;
  const nodes = tree([room, fixture("other")]);
  const [parent, group, sibling, unrelated] = nodes;
  const render = (component, branch) =>
    renderToStaticMarkup(createElement(component, { branch, disabled: false }));
  const form = render(Coordination, parent);
  assert.match(form, /Claude Code coordinates and reviews/);
  assert.match(form, /Codex<small>\/a<\/small><\/span><select aria-label="Codex start"/);
  assert.doesNotMatch(form, /Claude Code start|Claude Code<small>\/a/);
  assert.match(form, /Allow edit assignments/);
  assert.match(
    renderToStaticMarkup(createElement(WorkspaceChat, { member: room.members[0] })),
    /View conversation/,
  );
  const task = {
    id: 18,
    group: 1,
    owner: "codex",
    stage: "Test",
    goal: "Verify subtotal",
    state: "received",
    dependencies: [],
    revision: 22,
    acceptance: "42",
  };
  room.mission = {
    id: 7,
    state: "active",
    manager: "claude",
    people: { codex: { received: true }, claude: { received: true } },
    goal: "Reconcile",
    tasks: [task],
  };
  const summary = await server.ssrLoadModule("/src/missionSummary.ts");
  const rows = () => model.jobs(nodes).filter((j) => j.title === task.goal);
  assert.equal(summary.missionGoal(room), "Reconcile");
  assert.equal(summary.responsibility(parent, { id: "codex" }), task.goal);
  assert.equal(summary.responsibility(parent, { id: "claude" }), "Coordinate and review");
  room.team = { state: "limit" };
  assert.equal(rows()[0].state, "Paused");
  room.team = { state: "active" };
  assert.equal(rows().length, 1);
  assert.equal(rows()[0].branch.key, group.key);
  assert.equal(rows()[0].state, "Running");
  assert.match(render(MissionRecord, group), /Received/);
  assert.equal(render(MissionRecord, sibling), "");
  assert.equal(render(MissionRecord, unrelated), "");
  task.state = "owner";
  task.review = "Gross or net?";
  assert.equal(model.tickets(nodes, []).length, 1);
  assert.equal(model.tickets([sibling], []).length, 0);
  assert.match(render(Coordination, parent), /Send clarification/);
  task.evidence = "verified subtotal";
  task.state = "accepted";
  assert.equal(model.tickets(nodes, []).length, 0);
  assert.equal(rows()[0].state, "Done");
  for (const branch of [parent, group]) assert.match(render(MissionRecord, branch), /verified subtotal/);
});

test("a linked correction keeps one row and shows notification separately from pickup", async () => {
  const { Coordination } = await server.ssrLoadModule("/src/Coordination.tsx");
  const room = fixture("return");
  room.lead = "claude";
  const link = { app: "grokbot", status: "linked", botAutomatic: true, botHandle: "test", lastSeen: 1, work: { revision: "one" } };
  room.links = [link];
  const nodes = tree([room]);
  const view = () => renderToStaticMarkup(createElement(Coordination, { branch: nodes[0], disabled: false }));
  assert.match(view(), /Manager checks \(optional\)/);
  assert.match(view(), /Automatic pickup/);
  assert.doesNotMatch(view(), /You send the draft/);
  link.work.current = { id: 34, text: "New delivery", picked: false, wake: true };
  room.mission = {
    id: 9, state: "active", manager: "claude", people: { codex: {}, claude: {} }, goal: "Verify",
    tasks: [{ id: 12, revision: 34, linked: true, owner: "grokbot", goal: "Sum", state: "pending",
      dependencies: [], correction: { delivery: 34, previous: "Old calculation", feedback: "Show proof" } }],
  };
  assert.equal(model.jobs(nodes).filter(j => j.owner === "grokbot").length, 1);
  assert.match(view(), /notified · awaiting pickup/);
  assert.match(view(), /Old calculation/);
  assert.match(view(), /Show proof/);
  link.work.current.wake = false;
  assert.match(view(), /delivery unconfirmed/);
  link.work.current.picked = true;
  assert.doesNotMatch(view(), /Manual fallback|delivery unconfirmed/);
  link.work.current.pickupSeconds = 3;
  link.work.current.workingSeconds = 59;
  assert.match(view(), /picked up in 3s · Waiting for report/);
  assert.doesNotMatch(view(), /Report delayed/);
  link.work.current.workingSeconds = 60;
  assert.match(view(), /Report delayed/);
  link.work.current.id = 12;
  assert.doesNotMatch(view(), /Report delayed/);
});

test("successive corrections keep the original and revised evidence under one task", async () => {
  const { MissionRecord } = await server.ssrLoadModule("/src/Coordination.tsx");
  const room = fixture("rounds");
  room.mission = {
    id: 1, state: "active", manager: "claude", people: {}, goal: "Check totals",
    allow_corrections: true, repeat_corrections: true,
    tasks: [{ id: 4, revision: 12, owner: "devin", linked: true, dependencies: [], state: "review",
      goal: "Compute", earlier_corrections: [{ delivery: 8, previous: "Draft A", feedback: "Show calculation" }],
      correction: { delivery: 12, previous: "Draft B", feedback: "Add verification" }, evidence: "Verified C" }],
  };
  const nodes = tree([room]);
  const html = renderToStaticMarkup(createElement(MissionRecord, { branch: nodes[0] }));
  assert.match(html, /Corrections until goal met/);
  assert.match(html, /Draft A.*Correction 1.*Show calculation.*Draft B.*Correction 2.*Add verification.*Verified C/);
  assert.equal(model.jobs(nodes).filter(row => row.owner === "devin").length, 1);
});

test("collapsed mission rows preserve state and show each task's correction count", async () => {
  const { MissionRecord } = await server.ssrLoadModule("/src/Coordination.tsx");
  const room = fixture("labels");
  const states = {
    pending: "Awaiting receipt", received: "Received", blocked: "Blocked",
    owner: "Needs you", review: "Needs review", accepted: "Accepted",
  };
  const tasks = [];
  const expected = [];
  for (const [state, label] of Object.entries(states)) {
    for (const count of [0, 1, 2, 5]) {
      const rounds = Array.from({ length: count }, (_, i) => ({
        delivery: 100 + i, previous: "Original", feedback: "Revise",
      }));
      const id = tasks.length + 1;
      tasks.push({
        id, revision: 200, owner: count === 2 ? "codex" : "devin",
        linked: count !== 2, dependencies: [], state, goal: "Check " + id,
        correction: rounds.pop(), earlier_corrections: rounds.length ? rounds : undefined,
      });
      expected.push(!count ? label
        : state === "pending" || state === "received" ? "Correction " + count + " requested"
        : label + " · " + count + (count === 1 ? " correction" : " corrections"));
    }
  }
  room.mission = { id: 1, state: "active", manager: "claude", people: {}, goal: "Check", tasks };
  const html = renderToStaticMarkup(createElement(MissionRecord, { branch: tree([room])[0] }));
  const labels = [...html.matchAll(/<summary><span>[^<]+<\/span><small>([^<]+)<\/small><\/summary>/g)];
  assert.deepEqual(labels.map(match => match[1]), expected);
});

test("each linked delivery shows its own pickup and work time, old tasks stay untimed", async () => {
  const { MissionRecord } = await server.ssrLoadModule("/src/Coordination.tsx");
  const room = fixture("timing");
  const task = { id: 48, owner: "grokbot", state: "accepted", linked: true, revision: 57,
    goal: "Verify", dependencies: [], correction: { delivery: 55, previous: "First", feedback: "Retry" } };
  room.mission = { id: 45, state: "done", manager: "claude", people: {}, goal: "Test", tasks: [task] };
  const render = () => renderToStaticMarkup(createElement(MissionRecord, { branch: tree([room])[0] }));
  room.entries = [{ id: 48, kind: "linked_work" }];
  assert.doesNotMatch(render(), /Pickup /);
  room.entries[0].pickup_ms = 12010;
  room.entries[0].work_ms = 70892;
  room.entries.push({id: 55, kind: "linked_work", pickup_ms: 450, work_ms: 1200});
  assert.match(render(), /Pickup 12s · Work 71s/);
  assert.match(render(), /Pickup &lt;1s · Work 1s/);
});

test("mission correction totals follow the selected subcrew", async () => {
  const { MissionRecord } = await server.ssrLoadModule("/src/Coordination.tsx");
  const room = fixture("scoped-counts");
  const rows = [1, 2, 4].map((count, index) => {
    const rounds = Array.from({ length: count }, (_, n) => ({
      delivery: 50 + index * 10 + n, previous: "Draft", feedback: "Check again",
    }));
    return {
      id: 10 + index, owner: "codex", goal: "Check", dependencies: [],
      ...(index < 2 ? { group: index + 1 } : {}),
      revision: 90 + index, state: index ? "review" : "accepted",
      correction: rounds.pop(), earlier_corrections: rounds,
    };
  });
  room.mission = { id: 3, manager: "claude", goal: "Review", people: {}, state: "active", tasks: rows };
  const [parent, first, second] = tree([room]);
  const summary = branch => renderToStaticMarkup(createElement(MissionRecord, { branch })).split("<details>")[0];
  assert.match(summary(parent), /1\/3 accepted · 7 corrections/);
  assert.match(summary(first), /1\/1 accepted · 1 correction</);
  assert.match(summary(second), /0\/1 accepted · 2 corrections/);
  rows[0].correction = undefined;
  assert.doesNotMatch(summary(first), /correction/);
  assert.match(summary(parent), /1\/3 accepted · 6 corrections/);
});

test("Manage offers standby only for paired chats and fresh reviews only for local runners", async () => {
  const { Coordination } = await server.ssrLoadModule("/src/Coordination.tsx");
  const room = fixture("standby");
  room.coordinator = "claude";
  room.members.forEach(m => m.connected = true);
  room.members.push({...room.members[0], id: "second", name: "codex-2", since: 11});
  room.links = ["devin", "antigravity", "devin-2", "grokbot", "cursor"].map(app => ({
    app, status: "linked", automatic: ["devin","devin-2","antigravity"].includes(app),
    botAutomatic: app === "grokbot", work: { revision: app }
  }));
  const view = () => renderToStaticMarkup(createElement(Coordination, {branch:{room}}));
  const html = view();
  assert.equal(html.match(/When needed/g)?.length, 2);
  assert.equal(html.match(/As needed/g)?.length, 3);
  assert.equal(html.match(/selected="">Off/g)?.length, 7);
  assert.doesNotMatch(html, /Claude Code start/);
  room.mission = {
    id: 1, state: "active", manager: "claude", people: {codex:{received:true},claude:{received:true}},
    goal: "Verify", tasks: [], onDemand: {chats:["codex-2"], reviews:["devin"]}
  };
  assert.match(view(), /On standby · Start Codex 2 now/);
  assert.match(view(), /Fresh reviews · Devin/);
  delete room.mission.onDemand;
  assert.doesNotMatch(view(), /On standby|Fresh reviews/);
});

test("mission work counts each assigned seat and linked reviewer once, not corrections or unused grants", async () => {
  const { missionWork, responsibility } = await server.ssrLoadModule("/src/missionSummary.ts");
  const { MissionRecord } = await server.ssrLoadModule("/src/Coordination.tsx");
  const room = fixture("allocation");
  room.aliases = { grokbot: "Developer" };
  const tasks = ["codex", "devin", "grokbot", "antigravity", "codex"].map((owner, i) => ({
    owner, id: i+1, linked: owner !== "codex", write: i === 0, state: i ? "accepted" : "received",
    group: i < 2 ? 1 : 2, goal: "Assignment " + i, dependencies: [], revision: 8,
  }));
  tasks[1].correction = { delivery: 4, feedback: "Fix units", previous: "First report" };
  const m = room.mission = { id: 31, state: "active", manager: "claude", goal: "Build",
    people: { claude: {received:true}, codex:{received:true} }, tasks,
    helpers:{devin:3, antigravity:4, grokbot:5, cursor:6}, onDemand:{chats:["codex-2"],reviews:[]} };
  const [parent,first,second] = tree([room]);
  const view = b => renderToStaticMarkup(createElement(MissionRecord,{branch:b}));
  assert.deepEqual(missionWork(m).agents.map(a => [a.id,a.owned.length,a.edits]), [
    ["claude",0,0], ["codex",2,1], ["devin",1,0], ["grokbot",1,0], ["antigravity",1,0]
  ]);
  assert.match(view(parent),/5 agents/);
  assert.match(view(parent),/3 linked · 5 tasks/);
  assert.match(view(parent),/Developer · Grok Bot/);
  assert.match(view(parent),/One assigned editor/);
  assert.match(view(parent),/2\/5 tasks/);
  assert.doesNotMatch(view(first),/Assignment 2|Developer|Antigravity|Cursor/);
  assert.match(view(second),/No edit assignments/);
  assert.equal(responsibility(first,{id:"devin"}),"Accepted · Assignment 1");
  tasks[4].state = "received";
  assert.equal(responsibility(parent,{id:"codex"}),"Assignment 0 · Assignment 4");
  tasks[4].state = tasks[0].state = "accepted";
  m.state="done";
  assert.match(view(parent),/Review complete/);
  assert.match(view(parent),/5\/5 accepted/);
  m.tasks=[];
  assert.doesNotMatch(view(parent),/NaN|Infinity|\/0 tasks|Developer/);
});

test("Home counts all crews once and only a selected crew expands its tabs", () => {
  const rooms = [fixture("a"), fixture("b")];
  rooms[0].goal = "Stock";
  rooms[1].goal = "Shipping";
  rooms[1].subcrews[0].done = true;
  const render = selectedId => renderToStaticMarkup(createElement(Workspace, {rooms, selectedId, agents:[]}));
  const home = render();
  assert.match(home, /All crew statistics/);
  assert.match(home, />2<\/b><small>Crews/);
  assert.match(home, />4<\/b><small>Agents/);
  assert.match(home, />4<\/b><small>Work items/);
  assert.match(home, />1<\/b><small>Done/);
  assert.doesNotMatch(home, /class="crew-pages"|class="scope"[^>]*aria-pressed="true"/);
  const selected = render("b");
  assert.match(selected, /aria-label="Shipping tabs"/);
  assert.doesNotMatch(selected, /All crew statistics|Stock tabs/);
  assert.match(selected, /aria-pressed="true"[^>]*><svg[^]*?Overview<\/button>/);
});
