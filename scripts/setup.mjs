#!/usr/bin/env node
// One-time setup before the first build:
//  1. Downloads the affectUI Pro components the views use (needs your own access key).
// They are not in the repo because they are paid. (Agent logos are read at runtime
// from the apps installed on each Mac, so no app icons ship with Agent Crew either.)
//
//   AFFECTUI_TOKEN=aui_… npm run setup
import { existsSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const PRO = ["agent-crew", "agent-board", "agent-overlap-map", "agent-fleet", "agent-lanes"];

// --- 1. affectUI Pro components ------------------------------------------------
const token = process.env.AFFECTUI_TOKEN;
const missing = PRO.filter((n) => !existsSync(join(root, "src/affect", `${n}.tsx`)));
if (missing.length) {
  if (!token) {
    console.error(
      `\nMissing affectUI Pro components: ${missing.join(", ")}.\n` +
        "Get your access key at https://www.affectui.com/account/downloads, then run:\n\n" +
        "  AFFECTUI_TOKEN=aui_… npm run setup\n",
    );
    process.exit(1);
  }
  for (const name of missing) {
    const res = await fetch(`https://www.affectui.com/r/${name}.json`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) {
      console.error(`affectUI ${name}: HTTP ${res.status} – check your access key.`);
      process.exit(1);
    }
    const item = await res.json();
    for (const f of item.files) {
      const out = join(root, "src/affect", f.path.split("/").pop());
      writeFileSync(out, f.content);
      console.log(`✓ ${name} → ${out.replace(root + "/", "")}`);
    }
  }
} else {
  console.log("✓ affectUI Pro components already there");
}

console.log("\nReady: npm run tauri dev");
