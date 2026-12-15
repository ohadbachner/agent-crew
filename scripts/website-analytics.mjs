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
