import assert from "node:assert/strict";
import test from "node:test";
import { canMeasure, webOptions } from "../scripts/website-privacy.mjs";

const site = new URL("https://agentcrew.space/?email=private#secret");
const config = webOptions("https://us.i.posthog.com", "https://github.com/private?token=secret");

test("website measurement is cookieless, production only and respects browser signals", () => {
  assert.ok(canMeasure(site, {}));
  for (const url of ["http://localhost:4173/", "https://agentcrew.space.test/", "https://agentcrew.space/private"]) {
    assert.equal(canMeasure(new URL(url), {}), false);
  }
  assert.equal(canMeasure(site, { doNotTrack: "1" }), false);
  assert.equal(canMeasure(site, { globalPrivacyControl: true }), false);
  assert.equal(config.cookieless_mode, "always");
  assert.equal(config.person_profiles, "never");
  assert.ok(config.disable_session_recording && config.disable_external_dependency_loading);
  assert.ok(config.capture_pageview && config.capture_pageleave);
});

test("website analytics preserves cookieless counting but strips URLs, text and identities", () => {
  const raw = {
    $current_url: site.href, $referrer: "https://github.com/private?token=secret",
    distinct_id: "$posthog_cookieless", $cookieless_mode: true, $raw_user_agent: "Test browser",
    $ip: "private", $set: { email: "private" }, $elements: ["private"], $el_text: "private",
    $web_vitals_LCP_value: 25, $web_vitals_LCP_event: { url: site.href }, utm_campaign: "private",
  };
  for (const event of ["$pageview", "$pageleave", "$web_vitals", "$autocapture"]) {
    const result = config.before_send({ event, properties: raw, $set_once: { name: "private" } });
    assert.doesNotMatch(JSON.stringify(result), /private|secret/);
    assert.equal(result.properties.$referring_domain, "github.com");
    assert.equal(result.properties.$current_url, site.origin + "/");
    assert.equal(result.properties.$cookieless_mode, true);
    assert.equal(result.properties.$process_person_profile, false);
    if (event === "$web_vitals") assert.equal(result.properties.$web_vitals_LCP_value, 25);
  }
});

test("install and tour events contain only known choices", () => {
  const filter = (event, properties = {}) => config.before_send({ event, properties });
  assert.equal(filter("$identify"), null);
  assert.equal(filter("$snapshot"), null);
  assert.equal(filter("download_clicked", { architecture: "external-url" }), null);
  assert.equal(filter("install_command_copied", { method: "not a manager" }), null);
  for (const [event, key, value] of [
    ["install_command_copied", "method", "pnpm"], ["install_method_selected", "method", "Homebrew"],
    ["download_clicked", "architecture", "apple_silicon"], ["download_clicked", "architecture", "intel"],
    ["tour_view_selected", "view", "overlaps"],
  ]) {
    const capture = filter(event, { [key]: value, command: "private" });
    assert.equal(capture.properties[key], value);
    assert.doesNotMatch(JSON.stringify(capture), /private/);
  }
});
