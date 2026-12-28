const origin = "https://agentcrew.space";
const actions = new Map([
  ["download_options_opened", null],
  ["download_clicked", ["architecture", ["apple_silicon", "intel"]]],
  ["install_method_selected", ["method", ["Homebrew", "npm", "pnpm", "Yarn", "Bun"]]],
  ["install_command_copied", ["method", ["Homebrew", "npm", "pnpm", "Yarn", "Bun"]]],
  ["tour_view_selected", ["view", ["home", "rooms", "board", "crew", "fleet", "lanes", "overlaps"]]],
]);

export function canMeasure(location, navigator) {
  return location.origin === origin && location.pathname === "/" &&
    navigator.doNotTrack !== "1" && navigator.globalPrivacyControl !== true;
}

export function webOptions(host, referrer) {
  let source = "$direct";
  try {
    const url = new URL(referrer);
    if (["https:", "http:"].includes(url.protocol)) source = url.hostname;
  } catch { /* No referring site. */ }
  return {
    api_host: host, defaults: "2026-08-30",
    cookieless_mode: "always", person_profiles: "never", respect_dnt: true,
    capture_pageview: true, capture_pageleave: true, capture_performance: { web_vitals: true },
    disable_session_recording: true, disable_surveys: true, disable_external_dependency_loading: true,
    disable_remote_config: true, advanced_disable_flags: true, capture_exceptions: false,
    autocapture: { element_allowlist: ["summary"], dom_event_allowlist: ["click"] },
    mask_all_text: true, mask_all_element_attributes: true,
    before_send(payload) {
      if (!payload) return null;
      const { event, properties: raw } = payload;
      if (!actions.has(event) && !["$pageview", "$pageleave", "$web_vitals", "$autocapture"].includes(event)) return null;
      const properties = {
        $current_url: origin + "/", $host: "agentcrew.space", $pathname: "/",
        $referring_domain: source, $referrer: source === "$direct" ? source : "https://" + source + "/",
        $process_person_profile: false,
      };
      // Keep SDK counting fields, never whole URLs, text, attributes or user profiles.
      for (const key of ["token", "distinct_id", "$cookieless_mode", "$session_id", "$window_id", "$pageview_id",
        "$lib", "$lib_version", "$browser", "$os", "$device_type", "$raw_user_agent", "$prev_pageview_duration", "$event_type"]) {
        if (raw[key] != null) properties[key] = raw[key];
      }
      if (event === "$web_vitals") {
        for (const [key, value] of Object.entries(raw)) {
          if (/^\$web_vitals_(CLS|INP|LCP|FCP|TTFB)_value$/.test(key) && Number.isFinite(value)) properties[key] = value;
        }
      }
      const field = actions.get(event);
      if (field) {
        const [key, values] = field;
        if (!values.includes(raw[key])) return null;
        properties[key] = raw[key];
      }
      return { event, properties, timestamp: payload.timestamp, uuid: payload.uuid };
    },
  };
}
