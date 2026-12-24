// A deterministic model endpoint for a fresh CLI profile. Never forward a prompt.
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";

export const command = "/usr/bin/touch ./approval-fixture";

export async function model(t, provider, withCommand = true, codeMode = false) {
  const messages = [];
  const server = createServer(async (req, res) => {
    const path = req.url.split("?")[0];
    if (req.method !== "POST" || path !== (provider === "claude" ? "/v1/messages" : "/v1/responses")) {
      res.writeHead(404).end();
      return;
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    messages.push(JSON.parse(body));
    const step = messages.length;
    const action = typeof withCommand === "function" ? await withCommand(messages.at(-1), step) : null;
    const first = action != null || (withCommand === true && step === 1);
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    function emit(type, fields) {
      res.write("event: " + type + "\ndata: " + JSON.stringify({ type, ...fields }) + "\n\n");
    }
    if (provider === "claude") anthropic(emit, first, action, step);
    else responses(emit, first, action, step, codeMode);
    res.end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { messages, url: "http://127.0.0.1:" + server.address().port };
}

function anthropic(emit, first, action, step) {
  const usage = { input_tokens: 10, output_tokens: 8 };
  const message = {
    type: "message", id: "msg_" + step, role: "assistant",
    model: "claude-sonnet-4-6", content: [], usage, stop_reason: null,
  };
  emit("message_start", { message });
  emit("content_block_start", { index: 0, content_block: first
    ? { type: "tool_use", id: action ? "toolu_" + randomUUID() : "toolu_fixture", name: action ? "mcp__agent_crew__mission" : "Bash", input: {} }
    : { type: "text", text: "" } });
  emit("content_block_delta", { index: 0, delta: first
    ? { type: "input_json_delta", partial_json: JSON.stringify(action ?? { command }) }
    : { type: "text_delta", text: "Fixture complete" } });
  emit("content_block_stop", { index: 0 });
  emit("message_delta", { delta: { stop_reason: first ? "tool_use" : "end_turn" }, usage });
  emit("message_stop", {});
}

function responses(emit, first, action, step, codeMode) {
  const item = action && codeMode ? {
    type: "custom_tool_call", name: "exec", call_id: "call_" + step, id: "ct_" + step,
    input: "const result = await tools.mcp__agent_crew__mission(" + JSON.stringify(action) + "); " + (action.action === "view"
      ? "for (const c of result.content) c.type === 'image' ? image(c) : text(c.text)" : "text(result.content)"),
  } : action ? {
    type: "function_call", namespace: "mcp__agent_crew", name: "mission", call_id: "call_" + step,
    id: "fc_" + step, arguments: JSON.stringify(action),
  } : first ? {
    type: "function_call", name: "exec_command", call_id: "call_fixture", id: "fc_1",
    arguments: JSON.stringify({
      cmd: command, sandbox_permissions: "require_escalated", justification: "Create the test marker?",
    }),
  } : {
    type: "message", id: "msg_2", role: "assistant", status: "completed",
    content: [{ type: "output_text", text: "Fixture complete" }],
  };
  const response = { id: "resp_" + step, model: "gpt-5.4", object: "response", output: [] };
  emit("response.created", { response });
  emit("response.output_item.added", { output_index: 0, item });
  emit("response.output_item.done", { output_index: 0, item });
  emit("response.completed", { response: { ...response, status: "completed", output: [item] } });
}
