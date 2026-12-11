#!/usr/bin/env node
// Thin ACP->MCP edge: exposes a drover ACP host (stdio child) as MCP tools for Kilo.
import { spawn } from "node:child_process";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const HOST_BIN = process.env.DROVER_HOST_BIN || join(__dirname, "..", "..", "bin", "drover-host.mjs");
const child = spawn(process.execPath, [HOST_BIN, "--stdio"], { stdio: ["pipe", "pipe", "inherit"] });
let seq = 1;
const pending = new Map();
// Per-session buffers for session/update notifications. The host emits the
// actual result text as agent_message_chunk notifications (no id); the final
// session/prompt response carries only stopReason. Without this buffer every
// drover result came back empty.
const sessionText = new Map(); // sessionId -> string[]
const sessionEvents = new Map(); // sessionId -> update[]
function drainSession(sessionId) {
  if (!sessionId) return { text: "", events: [] };
  const text = (sessionText.get(sessionId) || []).join("");
  const events = sessionEvents.get(sessionId) || [];
  sessionText.delete(sessionId); sessionEvents.delete(sessionId);
  return { text, events };
}
let hostDead = null;
child.on("close", (code) => { hostDead = new Error(`drover host exited code=${code}`); for (const [, r] of pending) r({ error: { message: hostDead.message } }); pending.clear(); });
child.on("error", (e) => { hostDead = e; for (const [, r] of pending) r({ error: { message: String(e?.message || e) } }); pending.clear(); });
const acp = (method, params, timeoutMs = 190000) => new Promise((resolve) => {
  if (hostDead) return resolve({ error: { message: hostDead.message } });
  const id = seq++; const timer = setTimeout(() => { if (pending.delete(id)) resolve({ error: { message: `timeout after ${timeoutMs}ms awaiting ${method}` } }); }, timeoutMs);
  pending.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
  try { child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"); } catch (e) { clearTimeout(timer); pending.delete(id); resolve({ error: { message: String(e?.message || e) } }); }
});

readline.createInterface({ input: child.stdout }).on("line", (line) => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.id !== undefined && msg.method === undefined) { const r = pending.get(msg.id); if (r) { pending.delete(msg.id); r(msg); } return; }
  if (msg.method === "session/update" && msg.id === undefined) {
    const sid = msg.params?.sessionId;
    const upd = msg.params?.update;
    if (sid && upd) {
      if (!sessionEvents.has(sid)) sessionEvents.set(sid, []);
      sessionEvents.get(sid).push(upd);
      const t = upd.type === "agent_message_chunk" && upd.content?.type === "text" ? upd.content.text : "";
      if (t) { if (!sessionText.has(sid)) sessionText.set(sid, []); sessionText.get(sid).push(t); }
    }
    return;
  }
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

async function promptWithText(sessionId, prompt) {
  const t0 = Date.now();
  const r = await acp("session/prompt", { sessionId, prompt });
  const ms = Date.now() - t0;
  const { text, events } = drainSession(sessionId);
  return { ...(r.result || {}), ...(r.error ? { error: r.error } : {}), text, ms, events: events.filter((e) => e.type !== "agent_message_chunk") };
}
const textResult = (obj) => ({ content: [{ type: "text", text: typeof obj === "string" ? obj : JSON.stringify(obj) }] });

async function callTool(name, args) {
  if (name === "acp_run_task") { const t0 = Date.now(); const s = await acp("session/new", {}); if (!s.result?.sessionId) return { content: [{ type: "text", text: JSON.stringify(s) }], isError: true }; const out = await promptWithText(s.result.sessionId, args.task); return textResult({ ...out, sessionId: s.result.sessionId, totalMs: Date.now() - t0 }); }
  if (name === "acp_start_session") { const r = await acp("session/new", { agentName: args.agentName || "kilo" }); return textResult(r.result); }
  if (name === "acp_prompt") { if (!args.sessionId) return { content: [{ type: "text", text: "sessionId required" }], isError: true }; return textResult(await promptWithText(args.sessionId, args.prompt)); }
  if (name === "acp_list_sessions") { const r = await acp("session/list", {}); return { content: [{ type: "text", text: JSON.stringify(r.result) }] }; }
  if (name === "acp_resume") { const r = await acp("session/resume", { sessionId: args.sessionId }); const { text, events } = drainSession(args.sessionId); return textResult({ ...(r.result || {}), ...(r.error ? { error: r.error } : {}), replayedText: text, replayedEvents: events }); }
  if (name === "acp_resolve_permission") return { content: [{ type: "text", text: JSON.stringify({ ok: true, approved: args.approved !== false }) }] };
  return { content: [{ type: "text", text: `unknown tool: ${name}` }], isError: true };
}

const rl = readline.createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  const { id, method, params } = msg;
  const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\n");
  if (method === "initialize") return send({ jsonrpc: "2.0", id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "drover-acp-edge", version: "1.2.0" } } });
  if (method === "tools/list") return send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
  if (method === "tools/call") { try { return send({ jsonrpc: "2.0", id, result: await callTool(params.name, params.arguments || {}) }); } catch (e) { return send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: String(e) }], isError: true } }); } }
  if (id !== undefined) send({ jsonrpc: "2.0", id, result: {} });
});
// MCP client gone (stdin EOF) -> kill host child so edges never orphan pairs.
rl.on("close", () => { try { child.kill(); } catch {} process.exit(0); });
process.on("SIGINT", () => { try { child.kill(); } catch {} process.exit(0); });
process.on("SIGTERM", () => { try { child.kill(); } catch {} process.exit(0); });