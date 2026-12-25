import {providers} from "./appNames";

export const clients = {codex:"Codex",claude:"Claude Code",...providers};
export type Client = keyof typeof clients;
export const clientIds = Object.keys(clients) as Client[];
export type Setup = {automatic?:boolean; state:"ready"|"empty"|"manual"; path:string; snippet?:string|null; sample:{mcpServers:{agent_crew:object}}};
export type Result = {status:"active"|"idle"|"offline"|"unknown"; age:number|null; passedAgo:number|null; code?:string; secondsLeft?:number; expired?:boolean};
export type Report = {command:string; connectors:Partial<Record<Client,Result>>; grokBotInstalled:boolean};

export const guides: Record<Client|"grokbot",{step:string; docs:string}> = {
  codex:{
    step:"Run codex mcp list in Terminal and look for agent_crew. Return to your original Codex chat. If an older connector is still loaded, quit and reopen the desktop app once.",
    docs:"https://developers.openai.com/codex/mcp/",
  },
  claude:{
    step:"In Claude Code, type /mcp, select agent_crew and choose Reconnect. If that menu is unavailable, reopen Claude and return to your original Code chat.",
    docs:"https://code.claude.com/docs/en/mcp",
  },
  antigravity:{
    step:"In the IDE, open the MCP Store and choose Manage MCP Servers. In the CLI, type /mcp and choose Restart for agent_crew.",
    docs:"https://antigravity.google/docs/mcp/",
  },
  devin:{
    step:"Open Devin Desktop → Customize → MCPs → This computer. Refresh the list, enable agent_crew and use a Devin Local chat.",
    docs:"https://docs.devin.ai/desktop/devin-local/customizations",
  },
  copilot:{
    step:"In GitHub Copilot CLI, type /mcp and check that agent_crew is enabled. This setup targets the CLI. VS Code has separate MCP settings.",
    docs:"https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers",
  },
  desktop:{
    step:"In Claude Desktop → Settings → Developer → Edit Config, check agent_crew. Fully quit and reopen Claude Desktop, then use a desktop chat.",
    docs:"https://modelcontextprotocol.io/docs/develop/connect-local-servers",
  },
  cursor:{
    step:"In Cursor, open MCP settings and enable agent_crew. If it is missing, reload the window. Use a local Agent chat.",
    docs:"https://cursor.com/docs/context/mcp",
  },
  gemini:{
    step:"In Gemini CLI, run /mcp reload, then /mcp list. Look for agent_crew and its mission_link tool.",
    docs:"https://geminicli.com/docs/cli/tutorials/mcp-setup/",
  },
  grok:{
    step:"In Terminal, run grok mcp doctor agent_crew to check the connector. Open Grok Build in the terminal to test it.",
    docs:"https://docs.grok.com/build/features/mcp-servers",
  },
  grokbot:{
    step:"Install Grok Bot in Applications, sign in and select a primary Bot. In a crew, choose External draft, review your text and send it yourself. Grok Bot runs in the cloud and cannot connect to this Mac’s local server.",
    docs:"https://docs.grok.com/grok-bot/mcp",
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
