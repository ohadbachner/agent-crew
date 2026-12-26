// Settings are provider-wide. A crew can have several independent Devin seats.
export const providers = {
  antigravity:"Antigravity", devin:"Devin", copilot:"GitHub Copilot",
  desktop:"Claude Desktop", cursor:"Cursor", gemini:"Gemini CLI", grok:"Grok Build",
};
export const apps = {...providers, "devin-2":"Devin 2", "devin-3":"Devin 3", "devin-4":"Devin 4"};
export type App = keyof typeof apps;
export const appIds = Object.keys(providers) as (keyof typeof providers)[];
export const appSeats = Object.keys(apps) as App[];
export const appProvider = (id:App): keyof typeof providers => id.startsWith("devin-") ? "devin" : id as keyof typeof providers;
