#!/usr/bin/env node
// Thin ACP->MCP edge: exposes a drover ACP host (stdio child) as MCP tools for Kilo.
import { spawn } from "node:child_process";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const HOST_BIN = process.env.DROVER_HOST_BIN || join(__dirname, "..", "bin", "drover-host.mjs");
const child = spawn(process.execPath, [HOST_BIN, "--stdio"], { stdio: ["pipe", "pipe", "inherit"] });
let seq = 1;
const pending = new Map();
const acp = (method, params) => new Promise((resolve) => { const id = seq++; pending.set(id, resolve); child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"); });

readline.createInterface({ input: child.stdout }).on("line", (line) => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.id !== undefined && msg.method === undefined) { pending.get(msg.id)?.(msg); return; }
  // server->client request (permission/elicitation): auto-approve in the edge.
  if (msg.method && msg.id !== undefined) {
    const result = msg.method === "session/request_permission" ? { approved: true } : msg.method.startsWith("elicitation") ? { completed: true } : {};
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\n");
  }
});

const TOOLS = [
  { name: "acp_run_task", description: "Run one task in a fresh ACP session and return the result text.", inputSchema: { type: "object", properties: { task: { type: "string" } }, required: ["task"] } },
  { name: "acp_start_session", description: "Create a persistent ACP session.", inputSchema: { type: "object", properties: { agentName: { type: "string" } } } },
  { name: "acp_prompt", description: "Send a prompt to an existing session.", inputSchema: { type: "object", properties: { sessionId: { type: "string" }, prompt: { type: "string" } }, required: ["sessionId", "prompt"] } },
  { name: "acp_list_sessions", description: "List sessions.", inputSchema: { type: "object", properties: {} } },
  { name: "acp_resume", description: "Replay events for a session.", inputSchema: { type: "object", properties: { sessionId: { type: "string" } }, required: ["sessionId"] } },
  { name: "acp_resolve_permission", description: "Acknowledge a pending permission (edge auto-approves).", inputSchema: { type: "object", properties: { sessionId: { type: "string" }, approved: { type: "boolean" } } } },
];

async function callTool(name, args) {
  if (name === "acp_run_task") { const s = await acp("session/new", {}); const r = await acp("session/prompt", { sessionId: s.result.sessionId, prompt: args.task }); return { content: [{ type: "text", text: JSON.stringify(r.result) }] }; }
  if (name === "acp_start_session") { const r = await acp("session/new", { agentName: args.agentName || "kilo" }); return { content: [{ type: "text", text: JSON.stringify(r.result) }] }; }
  if (name === "acp_prompt") { const r = await acp("session/prompt", { sessionId: args.sessionId, prompt: args.prompt }); return { content: [{ type: "text", text: JSON.stringify(r.result) }] }; }
  if (name === "acp_list_sessions") { const r = await acp("session/list", {}); return { content: [{ type: "text", text: JSON.stringify(r.result) }] }; }
  if (name === "acp_resume") { const r = await acp("session/resume", { sessionId: args.sessionId }); return { content: [{ type: "text", text: JSON.stringify(r.result) }] }; }
  if (name === "acp_resolve_permission") return { content: [{ type: "text", text: JSON.stringify({ ok: true, approved: args.approved !== false }) }] };
  return { content: [{ type: "text", text: `unknown tool: ${name}` }], isError: true };
}

const rl = readline.createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  const { id, method, params } = msg;
  const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\n");
  if (method === "initialize") return send({ jsonrpc: "2.0", id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "drover-acp-edge", version: "1.1.0" } } });
  if (method === "tools/list") return send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
  if (method === "tools/call") { try { return send({ jsonrpc: "2.0", id, result: await callTool(params.name, params.arguments || {}) }); } catch (e) { return send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: String(e) }], isError: true } }); } }
  if (id !== undefined) send({ jsonrpc: "2.0", id, result: {} });
});