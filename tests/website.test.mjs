import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import test from "node:test";
import { webOptions } from "../scripts/website-privacy.mjs";

const read = path => readFileSync(path, "utf8");
const html = read("website/index.html");
const readme = read("README.md");
const { version } = JSON.parse(read("installer/package.json"));
const matches = (content, regex) => Array.from(content.matchAll(regex), m => m[1]);

test("the app, README, site and installers agree on the public domain", () => {
  const url = "https://agentcrew.space/";
  for (const file of ["package.json", "installer/package.json"]) assert.equal(JSON.parse(read(file)).homepage, url);
  for (const file of ["README.md", "installer/README.md", "docs/development.md", "docs/guide.md", "src-tauri/Cargo.toml", "Casks/agent-crew.rb"]) {
    assert.ok(read(file).includes(url), file);
    assert.ok(!read(file).includes("ohadbachner.github.io/agent-crew"), file);
  }
  assert.ok(read("src/Settings.tsx").includes("openUrl(homepage)"));
  assert.ok(html.includes(`rel="canonical" href="${url}"`));
  for (const anchor of matches(readme, /https:\/\/agentcrew\.space\/#([\w-]+)/g)) {
    assert.ok(html.includes('id="' + anchor + '"'), anchor);
  }
  assert.match(html, /data-architecture="apple_silicon".+_aarch64\.dmg/);
  assert.match(html, /data-architecture="intel".+_x64\.dmg/);
  assert.match(html, /Drag Agent Crew to Applications/);
});

test("website explains ownership of saved crews and how to update", () => {
  assert.match(html, /Saved crews and sub-crews stay on your Mac until you delete them/);
  assert.ok(html.includes("Install " + version));
  assert.match(html, /update banner stays in your dashboard and panel until you restart on the new version/);
  assert.doesNotMatch(html, /expire after (seven|7) days/i);
});

test("website offers both Mac downloads and the verified README commands", () => {
  const release = "https://github.com/ohadbachner/agent-crew/releases/";
  const links = matches(html, /href="([^"]+)"/g);
  assert.ok(links.includes(release + "tag/v" + version));
  for (const arch of ["aarch64", "x64"]) {
    const url = release + "download/v" + version + "/Agent.Crew_" + version + "_" + arch + ".dmg";
    assert.ok(links.includes(url) && readme.includes(url), url);
  }

  const labels = matches(html, /data-method="([^"]+)"/g);
  const commands = matches(html, /<code>([^<]+)<\/code>/g);
  const prefixes = { Homebrew: "brew tap ", npm: "npx --yes ", pnpm: "pnpm dlx ", Yarn: "yarn dlx ", Bun: "bunx " };
  assert.deepEqual(labels, Object.keys(prefixes));
  assert.equal(commands.length, labels.length);
  commands.forEach((command, index) => {
    assert.ok(command.startsWith(prefixes[labels[index]]));
    assert.ok(readme.includes("\n" + command + "\n"), labels[index]);
  });
});

test("website links, icons and dialog controls have unique targets", () => {
  const ids = matches(html, /\bid="([^"]+)"/g);
  const targets = new Set(ids);
  assert.equal(ids.length, targets.size);
  for (const id of matches(html, /(?:href="#|aria-labelledby="|aria-controls=")([^"]+)"/g)) {
    assert.ok(targets.has(id), id);
  }
});

test("all website resources, including every screenshot, ship in the static folder", () => {
  const files = [
    ...matches(html, /(?:src|href)="(\.\/[^"]+)"/g),
    ...matches(read("website/site.css"), /url\("([^"]+)"\)/g),
    ...matches(html, /data-view="([^"]+)"/g).map(view => "./assets/" + view + ".webp"),
  ];
  for (const file of files) {
    assert.ok(file.startsWith("./") && !file.includes(".."), file);
    assert.ok(statSync("website/" + file).size > 0, file);
  }
  assert.doesNotMatch(html, /(?:src|href)="\//);
});

test("first launch warning precedes Mac downloads and includes Apple’s instructions", () => {
  const dialog = html.slice(html.indexOf('<dialog id="download"')).split("</dialog>")[0];
  assert.match(dialog, /hasn’t notarized[^]*?data-architecture=/);
  assert.match(dialog, /https:\/\/support\.apple\.com\/en-us\/102445/);
  assert.ok(html.includes('id="first-launch"'));
  for (const page of [dialog, readme]) {
    assert.match(page, /Privacy .* Security → Open Anyway/);
    assert.match(page, /trust/);
  }
});

test("the tour opens on Home and shows how to switch crews", () => {
  const views = matches(html, /data-view="([^"]+)"/g);
  assert.deepEqual(views.slice(0, 2), ["home", "rooms"]);
  assert.deepEqual(matches(html, /aria-pressed="true" data-view="([^"]+)"/g), ["home"]);
  assert.ok(html.includes('src="./assets/home.webp"'));
  assert.match(html, /Both sidebars follow/);
  assert.ok(html.includes("Install " + version));
  for (const page of [html, readme]) {
    assert.match(page, /working together/);
    assert.match(page, /up to four agents each from Codex, Claude Code and Devin/);
    assert.match(page, /choose a manager, automatic selection or no manager/);
    assert.match(page, /never counts? as your approval/);
  }
});

test("the example separates pickup and work, and explains the Grok Bot boundary", () => {
  assert.match(html, /Example mission/);
  assert.match(html, /Pickup <b>.*Work <b>/s);
  assert.match(html, /webhook receives only a task ID/);
  assert.match(html, /usual permissions/);
  assert.doesNotMatch(html, /Grok Bot runs in the cloud and cannot use the local connection/i);
});

test("website analytics accepts every view in the tour", () => {
  const { before_send } = webOptions("https://eu.i.posthog.com", "");
  for (const view of matches(html, /data-view="([^"]+)"/g)) {
    assert.ok(before_send({ event: "tour_view_selected", properties: { view } })?.properties.view === view, view);
  }
});

test("released crew downloads match the verified installer everywhere", () => {
  assert.doesNotMatch(html + readme, /class="upcoming"|has the earlier dashboard|arrive in the next version/);
  for (const page of [html, readme]) {
    const urls = matches(page, /releases\/(?:download|tag)\/v([0-9.]+)/g);
    assert.ok(urls.length >= 3);
    assert.deepEqual([...new Set(urls)], [version]);
  }
});

test("the tour explains subcrews, connected apps and opting in to Linear",()=>{
  for(const page of [html, readme]){
    for(const text of ["subcrews","Grok Build","Devin Local","Antigravity","MISSION.md","Linear"])assert.ok(page.includes(text),text);
  }
  assert.match(html,/data-view="rooms"[^>]*>Crews</);
  assert.match(html,/With tracking enabled for a crew/);
});

test("update guidance names the temporary data, original chats and separate replay opt-in",()=>{
  assert.match(html,/copy private messages and unsent drafts before restarting/);
  assert.match(html,/approval settings stay in place/);
  assert.match(html,/Reconnect agents/);
  assert.match(html,/Resume crew/);
  assert.match(html,/@claude Any blockers/);
  assert.match(html,/id="replay-option" hidden/);
  assert.doesNotMatch(html,/id="share-replay"[^>]* checked/);
  assert.match(html,/Recording is off by default/);
});

test("the release explains session shortcuts and review delivery without implying approval", () => {
  for (const page of [html, readme]) {
    assert.match(page, /Follow active chat/);
    assert.match(page, /Forget Codex sidebar shortcuts/);
    assert.match(page, /until Agent Crew restarts or Codex replaces the sidebar row/);
    assert.match(page, /Queued.*Picked up.*Answered/);
    assert.match(page, /Temporary delegation ends at restart/);
  }
});
