import { isTauri } from "@tauri-apps/api/core";
import { version } from "../package.json";
import { preferences } from "./personal";

// No browser SDK inside the app. Its windows display private local sessions.
const views = ["board", "crew", "fleet", "lanes", "overlaps", "list", "graph"] as const;
type View = typeof views[number];
type Action = { event: "mac_app_launched" | "mac_usage_enabled" }
  | { event: "mac_view_selected"; surface: "dashboard" | "panel"; view: View };

export function usageClient(host?: string, token?: string) {
  if (!host || !/^https:\/\/(us|eu)\.i\.posthog\.com$/.test(host) || !token || !/^phc_[a-zA-Z0-9]+$/.test(token)) return;
  return async (action: Action) => {
    try {
      // Always read the current setting, including after another window opts out.
      const id = preferences().usageId;
      if (!id) return;
      const properties = { app_version: version, $process_person_profile: false, $geoip_disable: true };
      if (action.event === "mac_view_selected") {
        if (!views.includes(action.view) || !["dashboard", "panel"].includes(action.surface)) return;
        Object.assign(properties, { surface: action.surface, view: action.view });
      } else if (action.event !== "mac_app_launched" && action.event !== "mac_usage_enabled") return;
      await fetch(host + "/i/v0/e/", {
        method: "POST", credentials: "omit", referrerPolicy: "no-referrer", redirect: "error",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ api_key: token, distinct_id: id, event: action.event, properties }),
        signal: AbortSignal.timeout(4000),
      });
    } catch {
      // No retries, offline queue or logging.
    }
  };
}

export const usage = import.meta.env.PROD && isTauri()
  ? usageClient(import.meta.env.VITE_POSTHOG_HOST, import.meta.env.VITE_POSTHOG_KEY)
  : undefined;
