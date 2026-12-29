import posthog from "posthog-js/dist/module.no-external.js";
import "posthog-js/dist/web-vitals.js";
import { webOptions, canMeasure } from "./website-privacy.mjs";

if (canMeasure(location, navigator)) {
  posthog.init(import.meta.env.VITE_POSTHOG_KEY, webOptions(import.meta.env.VITE_POSTHOG_HOST, document.referrer));
  // A blocked script or analytics failure must never interfere with the primary actions.
  window.addEventListener("crew:website", ({ detail }) => {
    const { event, ...properties } = detail;
    posthog.capture(event, properties);
  });
}

// A single page visit only. Leave ordinary cookieless analytics unchanged.
const toggle = document.getElementById("share-replay");
const option = document.getElementById("replay-option");
const status = document.getElementById("replay-status");
if (toggle && option && status && canMeasure(location,navigator)) {
  let recorder;
  toggle.checked = false;
  option.hidden = false;
  const stop = () => {
    toggle.checked = false;
    recorder?.setReplay(false,"website");
    status.textContent = "Replay is off.";
  };
  window.addEventListener("pagehide", stop);
  toggle.addEventListener("change", async () => {
    if (!toggle.checked || !canMeasure(location,navigator)) return stop();
    status.textContent = "Starting replay…";
    try {
      recorder = await import("./replay.js");
      if (!toggle.checked || !canMeasure(location,navigator)) return stop();
      recorder.setReplay(true,"website");
      status.textContent = "Sharing enabled for this page. Uncheck to stop.";
    } catch {
      toggle.checked = false;
      status.textContent = "Couldn’t load replay. It’s off.";
    }
  });
}
