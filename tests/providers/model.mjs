// A deterministic model endpoint for a fresh CLI profile. Never forward a prompt.
import { createServer } from "node:http";
import { once } from "node:events";

export const command = "/usr/bin/touch ./approval-fixture";

export async function model(t, provider, withCommand = true) {
  const messages = [];
  const server = createServer(async (req, res) => {
    const path = req.url.split("?")[0];
    if (req.method !== "POST" || path !== (provider === "claude" ? "/v1/messages" : "/v1/responses")) {
      res.writeHead(404).end();
      return;
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    const first = withCommand && messages.length === 0;
    messages.push(JSON.parse(body));
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    function emit(type, fields) {
      res.write("event: " + type + "\ndata: " + JSON.stringify({ type, ...fields }) + "\n\n");
    }
    if (provider === "claude") anthropic(emit, first);
    else responses(emit, first);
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

function anthropic(emit, first) {
  const usage = { input_tokens: 10, output_tokens: 8 };
  const message = {
    type: "message", id: first ? "msg_1" : "msg_2", role: "assistant",
    model: "claude-sonnet-4-6", content: [], usage, stop_reason: null,
  };
  emit("message_start", { message });
  emit("content_block_start", { index: 0, content_block: first
    ? { type: "tool_use", id: "toolu_fixture", name: "Bash", input: {} }
    : { type: "text", text: "" } });
  emit("content_block_delta", { index: 0, delta: first
    ? { type: "input_json_delta", partial_json: JSON.stringify({ command }) }
    : { type: "text_delta", text: "Fixture complete" } });
  emit("content_block_stop", { index: 0 });
  emit("message_delta", { delta: { stop_reason: first ? "tool_use" : "end_turn" }, usage });
  emit("message_stop", {});
}

function responses(emit, first) {
  const item = first ? {
    type: "function_call", name: "exec_command", call_id: "call_fixture", id: "fc_1",
    arguments: JSON.stringify({
      cmd: command, sandbox_permissions: "require_escalated", justification: "Create the test marker?",
    }),
  } : {
    type: "message", id: "msg_2", role: "assistant", status: "completed",
    content: [{ type: "output_text", text: "Fixture complete" }],
  };
  const response = { id: first ? "resp_1" : "resp_2", model: "gpt-5.4", object: "response", output: [] };
  emit("response.created", { response });
  emit("response.output_item.added", { output_index: 0, item });
  emit("response.output_item.done", { output_index: 0, item });
  emit("response.completed", { response: { ...response, status: "completed", output: [item] } });
}
