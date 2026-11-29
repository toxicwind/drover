import { test } from "node:test";
import assert from "node:assert/strict";
import { Store } from "../src/host/store.mjs";
import { AcpHost } from "../src/host/acp-host.mjs";
import { EchoBackend } from "../src/host/backends.mjs";

function mk(allowExtended) {
  const store = new Store(":memory:");
  const host = new AcpHost({ store, backend: new EchoBackend(), send: () => {}, allowExtended });
  let id = 1;
  return { host, call: (method, params) => host.handle({ jsonrpc: "2.0", id: id++, method, params }) };
}

test("conformance: v1 matrix", async () => {
  const { host, call } = mk(false);
  assert.equal((await call("initialize", {})).result.protocolVersion, 1);
  const sid = (await call("session/new", {})).result.sessionId;
  assert.equal((await call("session/prompt", { sessionId: sid, prompt: "x" })).result.stopReason, "end_turn");
  assert.equal((await call("session/resume", { sessionId: sid })).result.sessionId, sid);
  assert.ok((await call("session/list", {})).result.sessions.length === 1);
  await call("session/set_config_option", { sessionId: sid, config: { a: 1 } });
  await call("tool_call/cancel", {});
  await call("terminal/cancel", {});
  await call("session/close", { sessionId: sid });
  assert.ok((await call("bogus", {})).error.code === -32601);
});

test("conformance: extended matrix", async () => {
  const { call } = mk(true);
  const sid = (await call("session/new", {})).result.sessionId;
  assert.ok((await call("session/fork", { sessionId: sid })).result.sessionId.startsWith("sess-fork"));
  await call("session/set_mode", { sessionId: sid, mode: "agent" });
  await call("session/set_title", { sessionId: sid, title: "t" });
  assert.equal((await call("session/status", { sessionId: sid })).result.status, "active");
  assert.ok((await call("session/load", { sessionId: sid })).result.sessionId === sid);
  assert.ok((await call("session/options", { sessionId: sid })).result.options);
  await call("session/unarchive", { sessionId: sid });
  assert.ok((await call("terminal/create", { sessionId: sid })).result.terminalId.startsWith("term-"));
  assert.equal((await call("terminal/output", { sessionId: sid })).result.output, "");
});