import { cp, readFile, rm, writeFile } from "node:fs/promises";
import { build } from "esbuild";
import { loadEnv } from "vite";

const out = "website-dist";
const env = loadEnv("production", process.cwd());
const host = env.VITE_POSTHOG_HOST;
const key = env.VITE_POSTHOG_KEY;
await rm(out, { recursive: true, force: true });
await cp("website", out, { recursive: true });

// Analytics is optional. Never ship a personal API key or inject untrusted markup.
if (/^phc_[a-zA-Z0-9]+$/.test(key) && /^https:\/\/(us|eu)\.i\.posthog\.com$/.test(host)) {
  const define = { "import.meta.env.VITE_POSTHOG_KEY": JSON.stringify(key), "import.meta.env.VITE_POSTHOG_HOST": JSON.stringify(host) };
  await build({
    entryPoints: ["src/replay.mjs"], outfile: out + "/replay.js",
    bundle: true, minify: true, format: "esm", target: "es2020", define,
  });
  await build({
    entryPoints: ["scripts/website-analytics.mjs"], outfile: out + "/analytics.js",
    bundle: true, minify: true, format: "iife", target: "es2020",
    define, external: ["./replay.js"],
  });
  const html = await readFile(out + "/index.html", "utf8");
  await writeFile(out + "/index.html", html.replace("</head>", '  <script defer src="./analytics.js"></script>\n</head>'));
} else {
  console.info("Building without PostHog. No valid public project configuration.");
}
