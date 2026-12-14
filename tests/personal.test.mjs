import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const records = new Map();
let server, names, pace, report, linear, messages;
before(async () => {
  globalThis.location = { search: "?mock" };
  server = await createServer({ configFile: false, server: { middlewareMode: true },
    esbuild: { jsx: "automatic" }, optimizeDeps: { noDiscovery: true } });
  names = await server.ssrLoadModule("/src/personal.ts");
  pace = await server.ssrLoadModule("/src/Pace.tsx");
  report = await server.ssrLoadModule("/src/DailyReport.tsx");
  linear = await server.ssrLoadModule("/src/issueMatch.ts");
  messages = await server.ssrLoadModule("/src/Messages.tsx");
  globalThis.window = new EventTarget();
  globalThis.localStorage = {
    getItem: key => records.get(key) ?? null,
    setItem: (k, v) => records.set(k, v),
    removeItem: key => records.delete(key),
  };
});
beforeEach(() => records.clear());
after(async () => {
  delete globalThis.location;
  delete globalThis.window;
  delete globalThis.localStorage;
  await server?.close();
});

const a = { source: "claude", title: "Could you please check the checkout page?", id: "a",
  project: "my-store", cwd: "/shop/my-store", children: [] };

test("preferences survive reloads and safely default malformed fields", () => {
  const defaults = { theme: "system", names: "task", branches: false, breaks: 60, quick: true, autoUpdate: false, usageId: null, aliases: {} };
  assert.deepEqual(names.preferences(), defaults);
  assert.deepEqual(names.preferences("{bad"), defaults);
  assert.deepEqual(names.preferences('{"theme":1,"names":"bad","aliases":{"x":"y"},"breaks":-1}'), defaults);
  assert.ok(names.changePreferences({ theme: "dark", quick: false, breaks: 0 }));
  assert.ok(names.changePreferences({ branches: true }));
  assert.deepEqual(names.preferences(), { ...defaults, theme: "dark", quick: false, breaks: 0, branches: true });
});

test("readable titles remove boilerplate and recover context for nameless sessions", () => {
  const prefs = names.preferences();
  assert.equal(names.displayName(a, prefs), "Check the checkout page");
  assert.equal(names.displayName(a, { ...prefs, names: "project" }), "my store · Check the checkout page");
  assert.equal(names.displayName(a, { ...prefs, names: "original" }), a.title);
  assert.equal(names.readable("https://github.com/example/site/pull/12"), "site PR #12");
  assert.equal(names.readable("https://example.com/long-url"), "");
  for (const title of ["11223344-1111-4444-abcd-112233445566", "Yes", "<tool_result>", "Codex session", "agent-191acefc"]) {
    assert.equal(names.displayName({ ...a, title }, prefs), "my store");
  }
  assert.equal(names.displayName({ ...a, title: "OK", lastPrompt: "Review OHA-42" }, prefs), "Review OHA-42");
});

test("Mac usage needs opt-in, ignores unknown fields and stops after a reset", async t => {
  const { usageClient, usage } = await server.ssrLoadModule("/src/usage.ts");
  assert.equal(usage, undefined, "mock and dev sessions never send events");
  const host = "https://us.i.posthog.com";
  const key = "phc_test";
  assert.equal(usageClient(), undefined);
  assert.equal(usageClient(host, "phx_personal"), undefined);
  assert.equal(usageClient(host + ".example.org", key), undefined);
  const send = usageClient(host, key);
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    requests.push({ url, options });
    throw Error("offline");
  });
  const launch = { event: "mac_app_launched" };
  await send(launch);
  names.changePreferences({ usageId: "invalid" });
  await send(launch);
  assert.equal(requests.length, 0);
  const id = crypto.randomUUID();
  names.changePreferences({ usageId: id, aliases: { "claude:id": "private session" } });
  await send({ event: "private session" });
  await send({ event: "mac_view_selected", view: "/private", surface: "dashboard" });
  await send({ event: "mac_view_selected", view: "crew", surface: "secret" });
  assert.equal(requests.length, 0);
  await send({ event: "mac_view_selected", view: "graph", surface: "panel", message: "private message" });
  assert.equal(requests.length, 1);
  const { url, options } = requests[0];
  assert.equal(url, host + "/i/v0/e/");
  assert.equal(options.credentials, "omit");
  assert.equal(options.referrerPolicy, "no-referrer");
  const payload = JSON.parse(options.body);
  assert.match(payload.properties.app_version, /^\d+\.\d+\.\d+/);
  assert.deepEqual(payload, {
    event: "mac_view_selected", distinct_id: id, api_key: key,
    properties: { view: "graph", surface: "panel", app_version: payload.properties.app_version,
      $process_person_profile: false, $geoip_disable: true },
  });
  names.changePreferences({ usageId: null });
  await send(launch);
  assert.equal(requests.length, 1);
  names.changePreferences({ usageId: crypto.randomUUID() });
  await send(launch);
  assert.notEqual(JSON.parse(requests[1].options.body).distinct_id, id);
  names.changePreferences(names.preferences(null));
  await send(launch);
  assert.equal(requests.length, 2);
});

test("names stay scoped to one provider and preserve search, Linear matching and delivery identity", () => {
  const original = { ...a, title: "Fix OHA-105", children: [{ ...a, source: "codex" }] };
  assert.ok(names.saveName(names.aliasKey(a), "Investigate OHA-444"));
  const [renamed] = names.withNames([original], names.preferences());
  assert.equal(renamed.title, "Investigate OHA-444");
  assert.equal(renamed.children[0].title, "Check the checkout page");
  assert.equal(renamed.id, original.id);
  assert.equal(renamed.cwd, original.cwd);
  assert.equal(linear.issueIdOf(renamed), "OHA-105");
  for (const term of ["OHA-105", "OHA-444"]) {
    assert.equal(messages.filterSessions([{ ...renamed, provider: "claude" }], term).length, 1);
  }
  assert.ok(names.saveName(names.aliasKey(a), ""));
  assert.equal(names.displayName(renamed, names.preferences()), original.title);
  assert.equal(names.saveName("claude:a", "token=sample-value"), false);
  assert.equal(names.saveName("claude:a", "x".repeat(81)), false);
  assert.doesNotMatch(JSON.stringify([...records]), /sample-value/);
});

test("only three quick approvals within one minute trigger a reminder", () => {
  const t = Date.now() - 61_000;
  const recent = at => pace.quickTimes(names.readLocal(pace.QUICK_KEY), at);
  for (const delta of [0, 10_000, 20_000]) pace.recordDecision(true, 2999, t + delta);
  assert.equal(recent(t + 59_999).length, 3);
  assert.equal(recent(t + 60_000).length, 2);
  pace.recordDecision(true, 3000, t + 60_000);
  assert.deepEqual(recent(t + 60_000), []);
  pace.recordDecision(true, 100, t + 60_100);
  pace.recordDecision(false, 200, t + 60_200);
  assert.deepEqual(recent(t + 60_200), []);
  names.changePreferences({ quick: false });
  pace.recordDecision(true, 100, t + 60_300);
  assert.deepEqual(recent(t + 60_300), []);
});

test("break reminders respect fresh input, inactivity, snoozes and opt-out", () => {
  const now = Date.now(), minute = 60_000;
  const current = () => pace.stretch(names.readLocal(pace.BREAK_KEY), now);
  pace.recordInput(now - 3 * minute);
  assert.equal(current().start, 0);
  pace.recordInput(now - 100);
  assert.equal(current().start, now - 100);
  const recent = { start: now - 60 * minute, last: now, until: 0 };
  assert.equal(pace.isDue(recent, 60, now), true);
  assert.equal(pace.isDue(recent, 90, now), false);
  assert.equal(pace.isDue(recent, 0, now), false);
  assert.equal(pace.isDue({ ...recent, until: now + 10 * minute }, 60, now), false);
  assert.equal(pace.isDue(recent, 60, now + 15 * minute), false);
  names.writeLocal(pace.BREAK_KEY, { ...recent, last: now - 15 * minute });
  assert.equal(current().start, 0);
  names.changePreferences({ breaks: 0 });
  pace.recordInput(now);
  assert.equal(current().start, 0);
});

test("daily report groups sessions, masks excerpts and labels empty days", () => {
  const render = rows => renderToStaticMarkup(createElement(report.DayEntries, { rows }));
  assert.match(render([]), /No Claude Code or Codex activity/);
  const row = { ...a, summary: "Reviewed <script> API_KEY=sample-token", earlier: ["Old token=example-value"],
    lastAt: Date.now(), prompts: 1, tools: 2 };
  const single = render([row]);
  assert.match(single, /<b>1<\/b>Session</);
  assert.match(single, /Earlier updates \(1\)/);
  assert.match(single, /Check the checkout page/);
  assert.match(single, /&lt;script&gt;/);
  assert.doesNotMatch(single, /<script>|sample-token|example-value/);
  const both = render([row, { ...row, source: "codex", prompts: 3 }]);
  assert.match(both, /<b>1<\/b>Project</);
  assert.match(both, /<b>2<\/b>Sessions</);
  assert.match(both, /<b>4<\/b>Requests</);
});
