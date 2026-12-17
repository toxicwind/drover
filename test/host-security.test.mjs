import { test } from "node:test";
import assert from "node:assert/strict";
import { EgoBackend } from "../src/host/backends.mjs";
import { parseArgs, tokenOk, main } from "../src/host/server.mjs";

test("allowCode is opt-in only", () => {
  delete process.env.DROVER_ALLOW_CODE;
  assert.equal(parseArgs([]).allowCode, false);
  process.env.DROVER_ALLOW_CODE = "0";
  assert.equal(parseArgs([]).allowCode, false);
  process.env.DROVER_ALLOW_CODE = "1";
  assert.equal(parseArgs([]).allowCode, true);
  delete process.env.DROVER_ALLOW_CODE;
  assert.equal(parseArgs(["--allow-code"]).allowCode, true);
  assert.equal(parseArgs(["--allow-code", "--no-allow-code"]).allowCode, false);
});

test("--token argv refused", () => {
  assert.throws(() => parseArgs(["--token", "x"]), /kryptos/);
});

test("tokenOk fail-closed + timing-safe path", () => {
  const req = (h, url = "/") => ({ headers: h, url });
  assert.equal(tokenOk(req({}), ""), false);
  assert.equal(tokenOk(req({ authorization: "Bearer abc" }), ""), false);
  assert.equal(tokenOk(req({ authorization: "Bearer abc" }), "abc"), true);
  assert.equal(tokenOk(req({ authorization: "Bearer abd" }), "abc"), false);
  assert.equal(tokenOk(req({ authorization: "Bearer abcdefghij" }), "abc"), false);
  assert.equal(tokenOk(req({}, "/?token=abc"), "abc"), true);
  assert.equal(tokenOk(req({}), "abc"), false);
});

test("WS without token refuses to start", async () => {
  delete process.env.DROVER_TOKEN; delete process.env.DROVER_ALLOW_ANON;
  await assert.rejects(() => main(["--ws", "--port", "0"]), /without DROVER_TOKEN/);
});

test("deleteSpaces and navigate gated without allowCode", async () => {
  const be = new EgoBackend({ bin: "ego-browser", allowCode: false });
  for (const a of [{ action: "deleteSpaces" }, { action: "navigate", url: "https://example.com" }, { action: "serverFetch", url: "https://example.com" }, { action: "browserFetch", url: "https://example.com" }]) {
    const r = await be.runPrompt({ id: "x" }, JSON.stringify(a), {});
    assert.equal(r.ok, false, a.action);
    assert.match(r.error, /allow-code/);
  }
});

test("navigate/fetch scheme validation with allowCode", async () => {
  const be = new EgoBackend({ bin: "ego-browser", allowCode: true });
  const r = await be.runPrompt({ id: "x" }, JSON.stringify({ action: "navigate", url: "file:///etc/passwd" }), {});
  assert.equal(r.ok, false); assert.match(r.error, /http\/https/);
  const r2 = await be.runPrompt({ id: "x" }, JSON.stringify({ action: "serverFetch", url: "https://user:pw@example.com" }), {});
  assert.equal(r2.ok, false); assert.match(r2.error, /credentials/);
});

test("serverFetch implemented (loopback healthz shape via data-free target)", async () => {
  const be = new EgoBackend({ bin: "ego-browser", allowCode: true });
  const r = await be.runPrompt({ id: "x" }, JSON.stringify({ action: "serverFetch", url: "http://127.0.0.1:25222/healthz" }), {});
  // drover may or may not be up during tests; either a real HTTP result or a fetch error, never NOT_IMPLEMENTED
  assert.notEqual(r.error_code, "EGO_NOT_IMPLEMENTED");
  if (r.ok) assert.equal(typeof r.result.status, "number");
});
