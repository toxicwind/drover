// Runnable example: spawn the host over stdio and run one task.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
const __dirname = dirname(fileURLToPath(import.meta.url));
const host = spawn(process.execPath, [join(__dirname, "..", "bin", "drover-host.mjs"), "--stdio"], { stdio: ["pipe", "pipe", "inherit"] });
let buf = ""; const pending = new Map();
host.stdout.on("data", (c) => { buf += c; for (let nl; (nl = buf.indexOf("\n")) >= 0; ) { const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1); if (!line) continue; let m; try { m = JSON.parse(line); } catch { continue; } pending.get(m.id)?.(m); } });
let id = 1;
const call = (method, params) => new Promise((res) => { const i = id++; pending.set(i, res); host.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: i, method, params }) + "\n"); });
await call("initialize", {});
const s = await call("session/new", { agentName: "example" });
const p = await call("session/prompt", { sessionId: s.result.sessionId, prompt: process.argv[2] || "https://example.com" });
console.log(JSON.stringify(p.result));
host.kill();