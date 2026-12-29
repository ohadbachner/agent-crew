// This bundle is loaded only after an explicit opt-in. It never shares
// identity or configuration with the ordinary, cookieless website counters.
import posthog from "posthog-js/dist/module.no-external.js";
import "posthog-js/dist/posthog-recorder.js";

let client;
let enabled = false;
export function setReplay(active, surface) {
  enabled = active && navigator.doNotTrack !== "1" && !navigator.globalPrivacyControl;
  if (!enabled) {
    client?.stopSessionRecording();
    return;
  }
  if (client) {
    client.startSessionRecording();
    return;
  }
  const url = surface === "website" ? "https://agentcrew.space/" : "https://agentcrew.space/mac/" + surface;
  client = posthog.init(import.meta.env.VITE_POSTHOG_KEY, {
    api_host: import.meta.env.VITE_POSTHOG_HOST,
    defaults: "2026-08-30", persistence: "memory", person_profiles: "never",
    disable_external_dependency_loading: true, advanced_disable_feature_flags: true,
    capture_pageview: false, capture_pageleave: false, autocapture: false,
    capture_performance: false, capture_exceptions: false, disable_surveys: true,
    enable_recording_console_log: false, disable_compression: true,
    mask_all_text: true, mask_all_element_attributes: true,
    session_recording: {
      maskAllInputs: true, maskTextSelector: "*", maskAllElementAttributes: true,
      blockSelector: "input,textarea,select,[contenteditable],iframe,video,canvas,img,pre,code,.messages,.ap-conversation,.rm-thread,.md-feed,.review-line,.rm-auto-approval,[role=log],.message-box,.reviews,.rm-auto-approvals,.ph-no-capture",
      recordHeaders: false, recordBody: false, recordCrossOriginIframes: false,
      maskCapturedNetworkRequestFn: () => ({ url }),
      compress_events: false,
    },
    before_send(event) {
      if (!enabled || !event || !["$snapshot","$pageview"].includes(event.event)) return null;
      const properties = { $current_url: url, $process_person_profile: false, $geoip_disable: true, surface };
      for (const key of ["token","distinct_id","$session_id","$window_id","$lib","$lib_version","$snapshot_data","$snapshot_bytes"]) {
        if (event.properties[key] != null) properties[key] = event.properties[key];
      }
      // Drop console, plugin and diagnostic records even when enabled remotely.
      if (event.event === "$snapshot") {
        if (!Array.isArray(properties.$snapshot_data)) return null;
        properties.$snapshot_data = properties.$snapshot_data.filter(item =>
          item.type === 2 || item.type === 4 ||
          (item.type === 3 && [0,1,2,3,4,6].includes(item.data?.source)));
        if (!properties.$snapshot_data.length) return null;
        for (const item of properties.$snapshot_data) {
          if (item.type === 4) item.data.href = url;
        }
      }
      return { event: event.event, properties, timestamp: event.timestamp, uuid: event.uuid };
    },
  }, "crewReplay");
  client.capture("$pageview");
}
