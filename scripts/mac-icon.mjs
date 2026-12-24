// Build the Dock icon from the same planet used on agentcrew.space.
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const stage = mkdtempSync(join(tmpdir(), "agent-crew-icon-"));
try {
  const mark = readFileSync("website/assets/mark.svg", "utf8")
    .replace(/^[\s\S]*?<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024" fill="none">
    <defs>
      <linearGradient id="night" x1="0" x2="0" y1="0" y2="1">
        <stop stop-color="#24314e"/><stop offset="1" stop-color="#050914"/>
      </linearGradient>
    </defs>
    <path fill="url(#night)" d="M389 100H635C732 100 789 100 839 133C876 158 894 186 908 229C924 274 924 329 924 389V635C924 732 924 789 891 839C866 876 838 894 795 908C750 924 695 924 635 924H389C292 924 235 924 185 891C148 866 130 838 116 795C100 750 100 695 100 635V389C100 292 100 235 133 185C158 148 186 130 229 116C274 100 329 100 389 100Z"/>
    <g transform="translate(160 160) scale(16)">${mark}</g>
  </svg>`;
  const source = join(stage, "mac.svg");
  writeFileSync(source, svg);
  execFileSync("node_modules/.bin/tauri", ["icon", source, "--output", stage]);
  for (const name of ["32x32.png","64x64.png","128x128.png","128x128@2x.png","icon.png","icon.icns"])
    copyFileSync(join(stage, name), join("src-tauri/icons", name));
  execFileSync("node_modules/.bin/tauri", ["icon", source, "--png", "1024", "--output", stage]);
  copyFileSync(join(stage, "1024x1024.png"), "app-icon.png");
} finally {
  rmSync(stage, { recursive: true, force: true });
}
