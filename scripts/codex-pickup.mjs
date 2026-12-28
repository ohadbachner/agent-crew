// PostToolUse notification only. No approvals, task acceptance or queue edits.
// Run as a standalone script copied beside an owner-only binding.json.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, lstatSync, constants } from "node:fs";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

const codex = "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex";
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

export function eligible(event, binding) {
  return event.hook_event_name === "PostToolUse" && !event.agent_id && !event.agent_type &&
    event.session_id === binding.thread && uuid.test(binding.thread) &&
    typeof event.cwd === "string" && event.cwd === binding.project &&
    /^[0-9a-f]{16}$/.test(binding.room) &&
    !String(event.tool_name).includes("agent_crew");
}

export function notice(row, room) {
  const mark = /^agent-crew\.work\.([0-9a-f]{16})\.([1-9]\d*)\.[a-f0-9]{32}$/.exec(row?.clientUserMessageId);
  if (!mark || mark[1] !== room || row.input?.length !== 1 || row.input[0]?.type !== "text") return;
  const text = row.input[0].text;
  const prefix = "[Agent Crew · " + room + " · #" + mark[2] +
    "] Start work request. Use the agent_crew mission tool once with these exact arguments: ";
  if (typeof text !== "string" || text.length > 4096 || !text.startsWith(prefix)) return;
  const literal = text.slice(prefix.length).match(/^(\{[^{}]{1,160}\})\. /)?.[1];
  if (!literal) return;
  let args;
  try { args = JSON.parse(literal); } catch { return; }
  if (Object.keys(args).length !== 3 || args.action !== "check" ||
      typeof args.code !== "string" || !/^[a-f0-9]{32}$/.test(args.code) ||
      !Number.isSafeInteger(args.reply_to) || String(args.reply_to) !== mark[2]) return;
  // Reconstruct the three typed fields. Never forward queue prose or tool output.
  return { action: "check", code: args.code, reply_to: args.reply_to };
}

async function list(threadId) {
  const child = spawn(codex, ["app-server", "--stdio"], {
    cwd: process.env.HOME, stdio: ["pipe", "pipe", "ignore"],
    timeout: 1200, killSignal: "SIGKILL",
  });
  child.on("error", () => {});
  child.stdin.on("error", () => {});
  const send = value => child.stdin.write(JSON.stringify(value) + "\n");
  let bytes = 0;
  try {
    send({id: 1, method: "initialize", params: {
      clientInfo: {name: "agent_crew", version: "0.4.1"},
      capabilities: {experimentalApi: true},
    }});
    for await (const line of createInterface({input: child.stdout})) {
      if ((bytes += line.length) > 2_000_000) break;
      const msg = JSON.parse(line);
      if (msg.method) continue;
      if (msg.error) break;
      if (msg.id === 1) {
        send({method: "initialized", params: {}});
        send({id: 2, method: "thread/queue/list", params: {threadId, limit: 100}});
      } else if (msg.id === 2 && Array.isArray(msg.result?.data)) return msg.result.data;
    }
  } finally { child.stdin.end(); }
  return [];
}

async function run() {
  const base = new URL("./", import.meta.url);
  const config = new URL("binding.json", base);
  for (const file of [base, config]) {
    const meta = lstatSync(file);
    if (meta.isSymbolicLink() || meta.uid !== process.getuid() || (meta.mode & 0o077)) return;
  }
  const binding = JSON.parse(readFileSync(config, "utf8"));
  let input = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) {
    input += chunk;
    if (input.length > 4_000_000) return;
  }
  if (!eligible(JSON.parse(input), binding)) return;
  const rows = await list(binding.thread);
  for (const row of rows.reverse()) {
    const args = notice(row, binding.room);
    if (!args) continue;
    // Suppress repeat hints while the original notice is being handled.
    // No transcript, receipt, tool input or task text is recorded.
    const hash = createHash("sha256").update(row.clientUserMessageId).digest("hex");
    const last = new URL("last-notice", base);
    try {
      const stat = lstatSync(last);
      if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid()) return;
      if (readFileSync(last, "utf8") === hash) return;
    } catch (error) { if (error.code !== "ENOENT") return; }
    writeFileSync(last, hash, {mode: 0o600, flag: constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW});
    const additionalContext = "Agent Crew queued notice. Use one literal mission call now: " +
      JSON.stringify(args) + ". In code mode use a direct literal call. Only a matching userTask confirms work. " +
      "If missing or refused, do not start. Keep all normal approvals.";
    process.stdout.write(JSON.stringify({hookSpecificOutput: {hookEventName: "PostToolUse", additionalContext}}) + "\n");
    return;
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  // A notification problem must never stop the tool or the user's turn.
  run().catch(() => {});
}
