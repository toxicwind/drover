import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { Store } from "../src/host/store.mjs";
import { AcpHost } from "../src/host/acp-host.mjs";
import { EchoBackend, EgoBackend } from "../src/host/backends.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const HOST_BIN = join(__dirname, "..", "bin", "drover-host.mjs");

test("AcpHost: full v1 lifecycle with echo backend", async () => {
  const store = new Store(":memory:");
  const sent = [];
  const host = new AcpHost({ store, backend: new EchoBackend(), send: (m) => sent.push(m) });
  const init = await host.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
  assert.equal(init.result.protocolVersion, 1);
  const created = await host.handle({ jsonrpc: "2.0", id: 2, method: "session/new", params: {} });
  const sid = created.result.sessionId;
  const prompt = await host.handle({ jsonrpc: "2.0", id: 3, method: "session/prompt", params: { sessionId: sid, prompt: "hello" } });
  assert.equal(prompt.result.stopReason, "end_turn");
  const resumed = await host.handle({ jsonrpc: "2.0", id: 4, method: "session/resume", params: { sessionId: sid } });
  assert.ok(resumed.result.replayed >= 1);
  const unknown = await host.handle({ jsonrpc: "2.0", id: 5, method: "bogus/method", params: {} });
  assert.equal(unknown.error.code, -32601);
});

test("extended ACP methods behind allowExtended", async () => {
  const store = new Store(":memory:");
  const host = new AcpHost({ store, backend: new EchoBackend(), send: () => {}, allowExtended: true });
  const s = await host.handle({ jsonrpc: "2.0", id: 1, method: "session/new", params: {} });
  const sid = s.result.sessionId;
  const fork = await host.handle({ jsonrpc: "2.0", id: 2, method: "session/fork", params: { sessionId: sid } });
  assert.ok(fork.result.sessionId.startsWith("sess-fork"));
  await host.handle({ jsonrpc: "2.0", id: 3, method: "session/set_mode", params: { sessionId: sid, mode: "agent" } });
  const status = await host.handle({ jsonrpc: "2.0", id: 4, method: "session/status", params: { sessionId: sid } });
  assert.equal(status.result.status, "active");
  const term = await host.handle({ jsonrpc: "2.0", id: 5, method: "terminal/create", params: { sessionId: sid } });
  assert.ok(term.result.terminalId.startsWith("term-"));
});

test("raw code denied without allowCode", async () => {
  const be = new EgoBackend({ bin: "ego-browser", allowCode: false });
  const r = await be.runPrompt({ id: "x" }, JSON.stringify({ action: "js", code: "1+1" }), {});
  assert.equal(r.ok, false);
  assert.match(r.error, /allow-code/);
});

test("stdio host with echo backend", async () => {
  const child = spawn(process.execPath, [HOST_BIN, "--stdio", "--backend", "echo"], { stdio: ["pipe", "pipe", "inherit"] });
  let buf = "";
  const pending = new Map();
  child.stdout.on("data", (c) => {
    buf += c;
    for (let nl; (nl = buf.indexOf("\n")) >= 0; ) {
      const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
      if (!line) continue;
      let m; try { m = JSON.parse(line); } catch { continue; }
      pending.get(m.id)?.(m);
    }
  });
  let id = 1;
  const call = (method, params) => new Promise((res) => { const i = id++; pending.set(i, res); child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: i, method, params }) + "\n"); });
  const init = await call("initialize", {});
  assert.equal(init.result.protocolVersion, 1);
  const s = await call("session/new", {});
  const p = await call("session/prompt", { sessionId: s.result.sessionId, prompt: "hi" });
  assert.equal(p.result.stopReason, "end_turn");
  child.kill();
});