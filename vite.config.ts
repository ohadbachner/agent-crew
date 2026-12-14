import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// dev/mock-crew.json (a --dump snapshot) is served only by the dev server, never bundled.
export default defineConfig({
  publicDir: process.env.TAURI_ENV_PLATFORM ? false : "dev",
  plugins: [react()],
  clearScreen: false,
  server: { port: 1420, strictPort: true },
});
