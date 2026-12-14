import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { redact } from "./src/privacy";

// Older --dump snapshots may contain unmasked text. Clean before sending to a browser.
function maskSnapshot(key: string, value: unknown) {
  if (typeof value !== "string") return value;
  const safe = redact(value);
  if (safe === value) return value;
  if (key === "prUrl") return null;
  if (["id", "repo", "branch", "project"].includes(key) || /^\d+$/.test(key)) {
    return safe + "#" + createHash("sha256").update(value).digest("hex").slice(0, 12);
  }
  return safe;
}

export default defineConfig({
  publicDir: false,
  plugins: [
    react(),
    {
      name: "agent-crew-dev-snapshot",
      configureServer(server) {
        server.middlewares.use("/mock-crew.json", async (_req, res) => {
          res.setHeader("Cache-Control", "no-store");
          try {
            const raw = await readFile(join(server.config.root, "dev/mock-crew.json"), "utf8");
            const snapshot = JSON.parse(raw, maskSnapshot);
            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify(snapshot));
          } catch {
            res.writeHead(404).end("Missing or invalid mock snapshot");
          }
        });
      },
    },
  ],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    // Vite replaces the default deny list when specifying extra files.
    fs: { deny: [".env", ".env.*", "*.{crt,pem}", "**/.git/**", "mock-crew.json"] },
  },
});
