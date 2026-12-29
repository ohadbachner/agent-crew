import { useLayoutEffect, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import App from "./App";
import Mini from "./Mini";
import { usePreferences, useLocal, readLocal } from "./personal";
import { Edge } from "./Reviews";
import { startUpdates } from "./Updater";
import { usage } from "./usage";

const isEdge = new URLSearchParams(location.search).has("edge");
const isMini = new URLSearchParams(location.search).has("mini");
if (isMini) document.documentElement.classList.add("is-mini");
if (!isMini && !isEdge) {
  startUpdates();
  void usage?.({ event: "mac_app_launched" });
}

// Rooms accepts dropped screenshots. Anywhere else, a dropped file would
// replace the app with that file.
for (const type of ["dragover", "drop"]) window.addEventListener(type, e => e.preventDefault());

function Root() {
  const { theme } = usePreferences();
  const replay = useLocal("crew.replay.v1") === "true";
  useLayoutEffect(() => {
    if (!usage || isEdge || !replay || navigator.doNotTrack === "1" || Reflect.get(navigator,"globalPrivacyControl")) return;
    let disposed = false;
    let stop: (() => void) | undefined;
    const surface = isMini ? "panel" : "dashboard";
    void import("./replay.mjs").then(({ setReplay }) => {
      if (disposed || readLocal("crew.replay.v1") !== "true") return;
      stop = () => setReplay(false, surface);
      setReplay(true, surface);
    }).catch(() => {});
    return () => { disposed = true; stop?.(); };
  }, [replay]);
  useLayoutEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => document.documentElement.classList.toggle("dark", theme === "dark" || (theme === "system" && media.matches));
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [theme]);
  return isEdge ? <Edge /> : isMini ? <Mini /> : <App />;
}

createRoot(document.getElementById("root")!).render(<StrictMode><Root /></StrictMode>);
