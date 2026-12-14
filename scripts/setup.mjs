#!/usr/bin/env node
// One-time setup before the first build.
//
// Five views use affectUI Pro components, which are paid and not in this repo:
//   • with a key – AFFECTUI_TOKEN=aui_… npm run setup – they are downloaded (official releases do this);
//   • without one – npm run setup – free fallback views from src/fallback/ (MIT) take their place,
//     so anyone can build and contribute.
// `npm run setup -- --fallback` switches back to the free views even if Pro ones are installed.
//
// Agent logos are read at runtime from the apps installed on each Mac, so no app icons ship either.
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const PRO = ["agent-crew", "agent-board", "agent-overlap-map", "agent-fleet", "agent-lanes"];
const token = process.env.AFFECTUI_TOKEN;
const forceFallback = process.argv.includes("--fallback");

const target = (name) => join(root, "src/affect", `${name}.tsx`);
const fallback = (name) => join(root, "src/fallback", `${name}.tsx`);
const isFallback = (name) => existsSync(target(name)) && readFileSync(target(name), "utf8").includes("Free fallback for the affectUI Pro");

if (forceFallback) {
  for (const name of PRO) copyFileSync(fallback(name), target(name));
  console.log("✓ Using the free fallback views.");
  process.exit(0);
}

// With a key: download every Pro view that is missing or still a fallback
const wanted = PRO.filter((n) => !existsSync(target(n)) || (token && isFallback(n)));
if (token) {
  for (const name of wanted) {
    const res = await fetch(`https://www.affectui.com/r/${name}.json`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) {
      console.error(`affectUI ${name}: HTTP ${res.status} – check your access key.`);
      process.exit(1);
    }
    const item = await res.json();
    for (const f of item.files) {
      writeFileSync(join(root, "src/affect", f.path.split("/").pop()), f.content);
    }
    console.log(`✓ ${name} (affectUI Pro)`);
  }
} else {
  for (const name of wanted) {
    copyFileSync(fallback(name), target(name));
    console.log(`✓ ${name} (free fallback)`);
  }
  if (wanted.length) {
    console.log(
      "\nNo AFFECTUI_TOKEN, so the free fallback views are used. Everything works; the five big views look simpler.\n" +
        "Have an affectUI Pro key? AFFECTUI_TOKEN=aui_… npm run setup",
    );
  }
}
if (!wanted.length) console.log("✓ Views already installed");
console.log("\nReady: npm run tauri dev");
