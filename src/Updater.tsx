import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { useEffect, useState } from "react";
import { Button } from "./affect/button";
import { Tooltip } from "./affect/tooltip";
import { isMock } from "./api";
import { redact } from "./privacy";

const EVERY = 6 * 60 * 60_000;

/** Checks GitHub Releases for a newer signed version; one click installs it and restarts. */
export function UpdateButton() {
  const [update, setUpdate] = useState<Update | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (isMock) return;
    const run = () =>
      check()
        .then((u) => setUpdate(u))
        .catch(() => {});
    run();
    const t = setInterval(run, EVERY);
    return () => clearInterval(t);
  }, []);

  if (!update) return null;

  const install = async () => {
    try {
      let total = 0;
      let got = 0;
      setBusy("Downloading…");
      await update.downloadAndInstall((e) => {
        if (e.event === "Started") total = e.data.contentLength ?? 0;
        if (e.event === "Progress") {
          got += e.data.chunkLength;
          if (total) setBusy(`Downloading ${Math.round((got / total) * 100)}%`);
        }
        if (e.event === "Finished") setBusy("Restarting…");
      });
      await relaunch();
    } catch (e) {
      setBusy(null);
      alert(redact(`Update failed: ${e}`));
    }
  };

  return (
    <Tooltip content={update.body ? redact(update.body).slice(0, 200) : `Version ${update.version} is out`}>
      <Button size="sm" variant="primary" loading={!!busy} onClick={install}>
        {busy ?? `Update to ${update.version}`}
      </Button>
    </Tooltip>
  );
}
