import type { ReactNode } from "react";
import {
  siFigma,
  siGit,
  siGithub,
  siGmail,
  siGnubash,
  siGooglecalendar,
  siGooglechrome,
  siGoogledrive,
  siLinear,
  siLmstudio,
  siNotion,
  siOllama,
  siPosthog,
  siPostgresql,
  siShopify,
  siVercel,
  type SimpleIcon,
} from "simple-icons";
import { useEffect, useState } from "react";
import { siClaude, siCursor } from "simple-icons";
import { call, isMock } from "./api";
import type { Agent } from "./types";

/** A simple-icons brand mark; near-black brands follow the text color so they show in dark mode. */
export function Brand({ icon, size = 16 }: { icon: SimpleIcon; size?: number }) {
  const dark = parseInt(icon.hex.slice(0, 2), 16) + parseInt(icon.hex.slice(2, 4), 16) + parseInt(icon.hex.slice(4, 6), 16) < 120;
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill={dark ? "currentColor" : `#${icon.hex}`} role="img" aria-label={icon.title}>
      <path d={icon.path} />
    </svg>
  );
}

// App icons come from the apps installed on this Mac, read once by the app.
const icons = new Map<string, Promise<string | null>>();
function iconOf(app: string) {
  if (!icons.has(app)) icons.set(app, isMock ? Promise.resolve(null) : call<string | null>("app_icon", { app }).catch(() => null));
  return icons.get(app)!;
}

export function AppIcon({ app, alt, size = 18, fallback }: { app: string; alt: string; size?: number; fallback: ReactNode }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    iconOf(app).then((s) => live && setSrc(s));
    return () => {
      live = false;
    };
  }, [app]);
  if (!src) return <>{fallback}</>;
  return <img src={src} alt={alt} width={size} height={size} style={{ display: "block", borderRadius: size * 0.22 }} />;
}

export function Tile({ letter, bg, size }: { letter: string; bg: string; size: number }) {
  return (
    <span style={{ display: "grid", placeItems: "center", width: size, height: size, borderRadius: size * 0.22, background: bg, color: "#fff", fontSize: size * 0.5, fontWeight: 700 }}>
      {letter}
    </span>
  );
}

export type Harness = Agent["source"];

export const HARNESS: Record<Harness, { name: string; tone: "orange" | "blue" | "purple" | "teal" | "green" }> = {
  claude: { name: "Claude Code", tone: "orange" },
  codex: { name: "Codex", tone: "blue" },
  cursor: { name: "Cursor", tone: "purple" },
  ollama: { name: "Ollama", tone: "teal" },
  lmstudio: { name: "LM Studio", tone: "green" },
};

export function harnessLogo(h: Harness, size = 18): ReactNode {
  switch (h) {
    case "claude":
      return <AppIcon app="Claude" alt="Claude" size={size} fallback={<Brand icon={siClaude} size={size} />} />;
    case "codex":
      return <AppIcon app="ChatGPT" alt="ChatGPT Codex" size={size} fallback={<Tile letter="C" bg="#10a37f" size={size} />} />;
    case "cursor":
      return <AppIcon app="Cursor" alt="Cursor" size={size} fallback={<Brand icon={siCursor} size={size} />} />;
    case "ollama":
      return <Brand icon={siOllama} size={size} />;
    case "lmstudio":
      return <Brand icon={siLmstudio} size={size} />;
  }
}

function Glyph({ d, size = 16 }: { d: string; size?: number }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}
const FILE = "M4 1.5h5l3 3v10H4zM9 1.5v3h3";
const PEN = "M10.5 2.5l3 3-8 8H2.5v-3z";
const SEARCH = "M7 12a5 5 0 1 0 0-10 5 5 0 0 0 0 10zM14 14l-3.5-3.5";
const TERMINAL = "M2 3h12v10H2zM4.5 6l2 2-2 2M8 10h3";
const AGENT = "M8 1.5l1.6 3.4 3.7.5-2.7 2.6.7 3.7L8 9.9l-3.3 1.8.7-3.7L2.7 5.4l3.7-.5z";
const CHECK = "M2.5 8.5l3.5 3.5 7.5-8";

/** A logo for a tool an agent called – the service's brand when there is one. */
export function toolLogo(name: string, size = 14): ReactNode {
  const n = name.toLowerCase();
  if (n.includes("linear")) return <Brand icon={siLinear} size={size} />;
  if (n.includes("github") || n === "gh") return <Brand icon={siGithub} size={size} />;
  if (n.includes("shopify")) return <Brand icon={siShopify} size={size} />;
  if (n.includes("posthog")) return <Brand icon={siPosthog} size={size} />;
  if (n.includes("notion")) return <Brand icon={siNotion} size={size} />;
  if (n.includes("gmail")) return <Brand icon={siGmail} size={size} />;
  if (n.includes("calendar")) return <Brand icon={siGooglecalendar} size={size} />;
  if (n.includes("drive") || n.includes("sheets") || n.includes("docs")) return <Brand icon={siGoogledrive} size={size} />;
  if (n.includes("figma")) return <Brand icon={siFigma} size={size} />;
  if (n.includes("vercel")) return <Brand icon={siVercel} size={size} />;
  if (n.includes("sql") || n.includes("postgres")) return <Brand icon={siPostgresql} size={size} />;
  if (n.includes("browser") || n.includes("chrome") || n.startsWith("web")) return <Brand icon={siGooglechrome} size={size} />;
  if (n === "bash" || n === "exec" || n.includes("shell") || n.includes("terminal") || n === "exec_command") return <Brand icon={siGnubash} size={size} />;
  if (n.includes("patch") || n.includes("git")) return <Brand icon={siGit} size={size} />;
  if (n === "edit" || n === "write" || n === "multiedit" || n === "notebookedit") return <Glyph d={PEN} size={size} />;
  if (n === "read") return <Glyph d={FILE} size={size} />;
  if (n === "grep" || n === "glob" || n.includes("search") || n.includes("find")) return <Glyph d={SEARCH} size={size} />;
  if (n === "agent" || n === "task" || n.includes("subagent")) return <Glyph d={AGENT} size={size} />;
  if (n.includes("plan") || n.includes("todo") || n.includes("wrap_up")) return <Glyph d={CHECK} size={size} />;
  return <Glyph d={TERMINAL} size={size} />;
}

export const githubLogo = (size = 16) => <Brand icon={siGithub} size={size} />;
export const linearLogo = (size = 16) => <Brand icon={siLinear} size={size} />;
export const gitLogo = (size = 16) => <Brand icon={siGit} size={size} />;
