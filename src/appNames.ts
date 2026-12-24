// Names only, so chat rules can use them without the desktop window.
export const apps = {
  antigravity:"Antigravity", devin:"Devin", copilot:"GitHub Copilot",
  desktop:"Claude Desktop", cursor:"Cursor", gemini:"Gemini CLI", grok:"Grok Build",
};
export type App = keyof typeof apps;
export const appIds = Object.keys(apps) as App[];
