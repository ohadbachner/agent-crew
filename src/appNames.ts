// Settings are provider-wide. A crew can have several independent Devin seats.
export const providers = {
  antigravity:"Antigravity", devin:"Devin", copilot:"GitHub Copilot",
  desktop:"Claude Desktop", cursor:"Cursor", gemini:"Gemini CLI", grok:"Grok Build",
};
export const apps = {...providers, grokbot:"Grok Bot", custom:"Custom MCP", "custom-2":"Custom MCP 2", "custom-3":"Custom MCP 3", "custom-4":"Custom MCP 4", "devin-2":"Devin 2", "devin-3":"Devin 3", "devin-4":"Devin 4"};
export type App = keyof typeof apps;
export const appIds = Object.keys(providers) as (keyof typeof providers)[];
export const crewApps:App[] = [...appIds,"grokbot","custom"];
export const appSeats = Object.keys(apps) as App[];
export const appProvider = (id:App) => id.startsWith("devin-") ? "devin" : id.startsWith("custom-") ? "custom" : id as keyof typeof providers|"grokbot"|"custom";
