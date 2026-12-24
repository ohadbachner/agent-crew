// Stands in for the room connector. Records each call that was allowed to run.
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const inputSchema = { type: "object", required: ["action"], properties: {
  action: { type: "string" }, reply_to: { type: "integer" }, text: { type: "string" } } };
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id == null) continue;
  let result = {};
  if (method === "initialize") {
    result = { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "agent_crew", version: "1" } };
  } else if (method === "tools/list") {
    result = { tools: [{ name: "mission", description: "Start a room task.", inputSchema }] };
  } else if (method === "tools/call") {
    appendFileSync(process.argv[2], JSON.stringify(params.arguments) + "\n");
    result = { content: [{ type: "text", text: "STARTED" }] };
  }
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
}
