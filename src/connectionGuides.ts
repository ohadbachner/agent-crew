import {providers} from "./appNames";

export const clients = {codex:"Codex",claude:"Claude Code",...providers};
export type Client = keyof typeof clients;
export const clientIds = Object.keys(clients) as Client[];
export type Setup = {automatic?:boolean; state:"ready"|"empty"|"manual"; path:string; snippet?:string|null; sample:{mcpServers:{agent_crew:object}}};
export type Result = {status:"active"|"idle"|"offline"|"unknown"; age:number|null; passedAgo:number|null; code?:string; secondsLeft?:number; expired?:boolean};
export type Report = {command:string; connectors:Partial<Record<Client,Result>>; grokBotInstalled:boolean};

export const guides: Record<Client|"grokbot",{step:string; docs:string}> = {
  codex:{
    step:"Check for agent_crew with codex mcp list in Terminal. If the old connector persists, reopen Codex once and return to the original chat.",
    docs:"https://developers.openai.com/codex/mcp/",
  },
  claude:{
    step:"Type /mcp → agent_crew → Reconnect. If unavailable, reopen Claude and return to the original Code chat.",
    docs:"https://code.claude.com/docs/en/mcp",
  },
  antigravity:{
    step:"IDE → MCP Store → Manage MCP Servers. CLI → /mcp → agent_crew → Restart.",
    docs:"https://antigravity.google/docs/mcp/",
  },
  devin:{
    step:"Devin Desktop → Customize → MCPs → This computer. Refresh, enable agent_crew and use Devin Local.",
    docs:"https://docs.devin.ai/desktop/devin-local/customizations",
  },
  copilot:{
    step:"In Copilot CLI, check agent_crew with /mcp. VS Code uses separate settings.",
    docs:"https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers",
  },
  desktop:{
    step:"Check agent_crew in Settings → Developer → Edit Config. Quit and reopen Claude Desktop.",
    docs:"https://modelcontextprotocol.io/docs/develop/connect-local-servers",
  },
  cursor:{
    step:"Enable agent_crew in MCP settings. Reload the window if missing. Use a local Agent chat.",
    docs:"https://cursor.com/docs/context/mcp",
  },
  gemini:{
    step:"Run /mcp reload, then /mcp list. Check for agent_crew and mission_link.",
    docs:"https://geminicli.com/docs/cli/tutorials/mcp-setup/",
  },
  grok:{
    step:"Run grok mcp doctor agent_crew in Terminal. Test in Grok Build.",
    docs:"https://docs.grok.com/build/features/mcp-servers",
  },
  grokbot:{
    step:"Start work → Add agent → Grok Bot. Send the invitation to your Bot and review each local command on your Mac. Set up automatic pickup on the crew card for tasks. Chat still needs a check-in.",
    docs:"https://docs.grok.com/grok-bot/settings-and-notifications",
  },
};

export function primaryCommand(id:"codex"|"claude",command:string) {
  return (id==="codex" ? "codex mcp add agent_crew -- " : "claude mcp add --scope user agent_crew -- ")
    + "'" + command.replaceAll("'", "'\\''") + "' --mission-mcp";
}

export function setupMessage(id:Client, setup:Setup, command:string) {
  const primary=id==="codex" || id==="claude";
  const details=primary ? "If missing, propose this Terminal command on its own line.\n"+primaryCommand(id,command)
    : "If missing, propose adding only this "+(setup.snippet ? "TOML section" : "entry under mcpServers")+" in "+setup.path.replace(/^\/Users\/[^/]+\//,"~/")+".\n"
      +(setup.snippet ?? JSON.stringify(setup.sample.mcpServers,null,2).slice(1,-1).trim());
  return "Help me set up the local agent_crew MCP server for "+clients[id]+". Check whether it already exists. Keep other servers and permission prompts intact. Do not print secrets, join a crew or start work. Ask before changing settings. "+details+"\nThen explain how to refresh the connector here.";
}

export function testMessage(id:Client, code:string) {
  const tool=id==="codex"||id==="claude" ? "mission" : "mission_link";
  const args=JSON.stringify({action:"test_connection", code});
  const instruction=id==="codex"
    ? "In code mode use this one direct call with literal arguments.\ntext((await tools.mcp__agent_crew__mission("+args+")).content)"
    : "Use these exact arguments.\n"+args;
  return "Test the "+clients[id]+" connection to Agent Crew. Call the agent_crew MCP tool "+tool+" once. "+instruction+
    "\nReport the actual result. If the tool is missing, say so. Do not use other tools, join a crew, read messages or change settings.";
}

export function age(seconds:number) {
  if(seconds<5) return "just now";
  if(seconds<60) return Math.floor(seconds)+"s ago";
  if(seconds<3600) return Math.floor(seconds/60)+"m ago";
  return Math.floor(seconds/3600)+"h ago";
}

export function connectionStatus(setup:Setup|undefined, result:Result|undefined, error:boolean) {
  if(result?.code) return "Waiting for test";
  if(result?.status==="active") return "Active · "+(result.passedAgo!=null ? "test passed "+age(result.passedAgo) : age(result.age??0));
  if(result?.status==="idle") return "Idle · last seen "+age(result.age??0);
  if(result?.status==="offline") return "Connector closed";
  if(result?.expired) return "Test expired";
  if(error) return "Settings unavailable";
  if(!setup) return "Checking settings…";
  return setup.state==="ready" ? "Configured · unverified" : setup.state==="manual" ? "Check configuration" : "Setup needed";
}
