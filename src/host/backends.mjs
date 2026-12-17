// Backends translate ACP session/prompt into a concrete agent runtime.
import { spawn } from "node:child_process";

// Gated actions require explicit allowCode opt-in (--allow-code /
// DROVER_ALLOW_CODE=1): raw code/CDP/fetch, destructive deleteSpaces,
// and navigate (drives the real browser to an arbitrary URL).
const GATED_ACTIONS = new Set(["js", "cdp", "serverFetch", "browserFetch", "helper", "deleteSpaces", "navigate"]);
const RAW_ACTIONS = GATED_ACTIONS;

function parseLastJson(combined) {
  const lines = (combined || "").trim().split("\n").filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const out = JSON.parse(lines[i]);
      if (out && typeof out === "object") return out;
    } catch {}
  }
  return null;
}

function runNode(bin, args, input, timeoutMs = 120000) {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, timeoutMs);
    child.stdout.on("data", (c) => (stdout += c));
    child.stderr.on("data", (c) => (stderr += c));
    child.on("error", (err) => { clearTimeout(timer); resolve({ ok: false, error: `spawn failed: ${err.message}`, stdout, stderr }); });
    child.on("close", (code) => { clearTimeout(timer); resolve({ ok: code === 0 && !timedOut, code, timedOut, stdout, stderr }); });
    child.stdin.end(input);
  });
}

export function parseAction(prompt) {
  const text = (prompt || "").trim();
  if (text.startsWith("{")) {
    try { return JSON.parse(text); } catch {}
  }
  if (/^https?:\/\//i.test(text)) return { action: "navigate", url: text, snapshot: true };
  return { action: "snapshot" };
}

export class EchoBackend {
  constructor() { this.name = "echo"; }
  async runPrompt(session, prompt) {
    return { ok: true, result: { echo: prompt, sessionId: session.id } };
  }
}

export class EgoBackend {
  constructor({ bin = process.env.EGO_BROWSER_BIN || "ego-browser", allowCode = false } = {}) {
    this.bin = bin;
    this.allowCode = allowCode;
    this.name = "ego";
    this._gestureAt = new Map();
  }

  buildScript(session, action) {
    return `const ego = globalThis.ego;
const session = ${JSON.stringify({ id: session.id })};
const action = ${JSON.stringify(action)};
const out = { ok: true };
try {
  let spaces = await ego.listTaskSpaces();
  let t = spaces.taskSpaces.find((s) => String(s.id) === String(session.id) || s.name === String(session.id));
  if (!t) {
    t = await ego.createTaskSpace(String(session.id));
    if (t && t.error && t.error_code === "EGO_TASK_SPACE_NAME_IN_USE") {
      spaces = await ego.listTaskSpaces();
      t = spaces.taskSpaces.find((s) => s.name === String(session.id));
    }
    if (t && t.error) { console.log(JSON.stringify({ ok: false, error: t.error, error_code: t.error_code })); process.exit(0); }
  }
  ego.useTaskSpace(t.id);
  out.task = { id: t.id, name: t.name };
  switch (action.action) {
    case "profiles": out.profiles = (await ego.listProfiles()).profiles; break;
    case "listTabs": out.tabs = (await ego.listTabs()).tabs; break;
    case "handOff": out.status = await ego.handOffTaskSpace(); break;
    case "takeOver": out.status = await ego.takeOverTaskSpace(); break;
    case "setState": out.status = await ego.setAgentTaskState(String(action.state || "")); break;
    case "highlight": out.status = await ego.animationHighlightMouseToPosition(Number(action.x), Number(action.y)); break;
    case "markError": out.status = await ego.markTaskSpaceError(String(action.message || "")); break;
    case "deleteSpaces": out.status = await ego.deleteSpaces(action.options || { scope: "task" }); break;
    case "gesture": out.status = typeof ego.showAgentGesture === "function" ? await ego.showAgentGesture(action.gesture) : await ego.animationHighlightMouseToPosition(Number(action.gesture?.x || 0), Number(action.gesture?.y || 0)); break;
    case "siteSkills": out.result = await ego.helpers.siteSkillsForUrl(action.url); break;
    case "learn": out.result = await ego.helpers.learnContext(action.ctx); break;
    case "helper": out.result = await ego.helpers[action.name](...(action.args || [])); break;
    case "cdp":
      out.cdp = await new Promise((resolve) => {
        const timer = setTimeout(() => { ego.onCDPMessage = null; ego.onSendCDPMessageError = null; resolve({ error: "cdp timeout after 10000ms", error_code: "EGO_CDP_TIMEOUT" }); }, 10000);
        ego.onCDPMessage = (m) => { clearTimeout(timer); ego.onCDPMessage = null; ego.onSendCDPMessageError = null; try { resolve(JSON.parse(m)); } catch { resolve({ error: "unparseable cdp message", raw: String(m) }); } };
        ego.onSendCDPMessageError = (m, c) => { clearTimeout(timer); ego.onCDPMessage = null; ego.onSendCDPMessageError = null; resolve({ error: m, error_code: c }); };
        ego.sendCDPMessage(JSON.stringify({ id: 1, method: action.method, params: action.params || {} }));
      });
      break;
    case "js": {
      const r = await (async () => { return await eval(action.code); })();
      out.result = r === undefined ? null : r;
      break;
    }
    case "browserFetch": {
      const res = await fetch(action.url, { method: action.method || "GET", headers: action.headers || {}, body: action.body });
      out.fetch = { status: res.status, url: res.url, text: (await res.text()).slice(0, action.maxResultLength || 8000) };
      break;
    }
    case "navigate":
      out.tab = await ego.createTab(action.url);
      out.tabs = (await ego.listTabs()).tabs;
      if (action.snapshot !== false) {
        const snap = await ego.snapshot({ scope: action.scope || "only_within_viewport", includeActionMarks: true, interactiveOnly: !!action.interactiveOnly, includeStableLocator: true, maxResultLength: action.maxResultLength || 8000 });
        out.snapshot = snap.content; out.refs = snap.refs;
      }
      break;
    case "snapshot":
    default: {
      const snap = await ego.snapshot({ scope: action.scope || "full_page", includeActionMarks: true, interactiveOnly: !!action.interactiveOnly, includeStableLocator: true, maxResultLength: action.maxResultLength || 8000 });
      out.snapshot = snap.content; out.refs = snap.refs; out.tabs = (await ego.listTabs()).tabs;
    }
  }
  out.browser = await ego.getBrowserVersion();
} catch (e) { out.ok = false; out.error = e.message; out.error_code = e.error_code; }
console.log(JSON.stringify(out));
`;
  }

  async runPrompt(session, prompt, ctx) {
    const action = parseAction(prompt);
    if (!this.allowCode && GATED_ACTIONS.has(action.action)) {
      return { ok: false, error: `action '${action.action}' requires --allow-code (DROVER_ALLOW_CODE=1)`, error_code: "EGO_INVALID_ARGUMENT" };
    }
    if (action.action === "navigate" || action.action === "serverFetch" || action.action === "browserFetch") {
      let u; try { u = new URL(action.url); } catch { return { ok: false, error: `action '${action.action}' needs a valid url`, error_code: "EGO_INVALID_ARGUMENT" }; }
      if (u.protocol !== "http:" && u.protocol !== "https:") return { ok: false, error: `action '${action.action}' only allows http/https urls`, error_code: "EGO_INVALID_ARGUMENT" };
      if (u.username || u.password) return { ok: false, error: "urls with embedded credentials are refused", error_code: "EGO_INVALID_ARGUMENT" };
    }
    if (action.action === "serverFetch") {
      // Host-side fetch (pens network position), gated by allowCode above.
      try {
        const res = await fetch(action.url, { method: action.method || "GET", headers: action.headers || {}, body: action.body, signal: AbortSignal.timeout(action.timeoutMs || 15000), redirect: "follow" });
        const text = (await res.text()).slice(0, action.maxResultLength || 8000);
        return { ok: res.ok, result: { status: res.status, url: res.url, text } };
      } catch (e) { return { ok: false, error: String(e?.message || e), error_code: "EGO_FETCH_ERROR" }; }
    }
    if (action.action === "gesture" || action.action === "highlight") {
      const gx = action.action === "gesture" ? action.gesture?.x : action.x;
      const gy = action.action === "gesture" ? action.gesture?.y : action.y;
      if ((gx !== undefined && !Number.isFinite(Number(gx))) || (gy !== undefined && !Number.isFinite(Number(gy)))) {
        return { ok: false, error: "gesture/highlight coordinates must be finite numbers", error_code: "EGO_INVALID_ARGUMENT" };
      }
      const now = Date.now();
      const last = this._gestureAt.get(session.id) || 0;
      if (now - last < 100) return { ok: true, result: { throttled: true, retryAfterMs: 100 - (now - last) } };
      this._gestureAt.set(session.id, now);
      // Bound the throttle map: evict oldest entries past 1000 sessions.
      while (this._gestureAt.size > 1000) {
        const oldest = this._gestureAt.keys().next().value;
        if (oldest === undefined) break;
        this._gestureAt.delete(oldest);
      }
    }
    const res = await runNode(this.bin, ["nodejs"], this.buildScript(session, action));
    if (!res.ok) return { ok: false, error: res.error || `ego-browser exited ${res.code}`, stderr: res.stderr };
    const combined = (res.stdout + res.stderr).trim();
    const out = parseLastJson(combined);
    if (out) return { ok: out.ok !== false, result: out, error: out.error };
    return { ok: false, error: "unparseable ego output", raw: combined };
  }

  // Read-only ego surface: task spaces + open tabs (no task space created).
  async listSurface() {
    const script = `const ego = globalThis.ego;
const out = { ok: true };
try {
  const spaces = await ego.listTaskSpaces();
  const tabs = await ego.listTabs();
  out.taskSpaces = (spaces && spaces.taskSpaces) || [];
  out.tabs = (tabs && tabs.tabs) || [];
} catch (e) { out.ok = false; out.error = e.message; out.error_code = e.error_code; }
console.log(JSON.stringify(out));`;
    const res = await runNode(this.bin, ["nodejs"], script, 30000);
    if (!res.ok) return { ok: false, error: res.error || `ego-browser exited ${res.code}`, stderr: res.stderr };
    const out = parseLastJson(res.stdout + res.stderr);
    if (out) return out;
    return { ok: false, error: "unparseable ego output" };
  }
}

// BlackbirdBackend: GitHub search verbs (peck/nest/forage/...) over the
// blackbird MCP surface (:25112/mcp), session-cached so each prompt is a
// single tools/call round-trip. Prompt is JSON {tool, arguments} or
// {action:"peck", query:"..."}; plain text defaults to peck.
export class BlackbirdBackend {
  constructor({ url = process.env.BLACKBIRD_MCP_URL || "http://10.0.0.218:25112/mcp", timeoutMs = 90000 } = {}) {
    this.url = url;
    this.timeoutMs = timeoutMs;
    this.name = "blackbird";
    this._sid = null;
    this._init = null;
  }
  async _post(payload, timeoutMs = this.timeoutMs) {
    const headers = { "content-type": "application/json", accept: "application/json, text/event-stream" };
    if (this._sid) headers["Mcp-Session-Id"] = this._sid;
    const res = await fetch(this.url, { method: "POST", headers, body: JSON.stringify(payload), signal: AbortSignal.timeout(timeoutMs) });
    const sid = res.headers.get("mcp-session-id");
    if (sid) this._sid = sid;
    return res.text();
  }
  _parse(body) {
    const t = (body || "").trim();
    if (!t.startsWith("event:")) { try { return JSON.parse(t); } catch { return null; } }
    let best = null;
    for (const line of t.split(/\r?\n/)) {
      if (!line.startsWith("data:")) continue;
      try { const o = JSON.parse(line.slice(5).trim()); if (o && "result" in o) best = o; else best ??= o; } catch {}
    }
    return best;
  }
  async _ensure() {
    if (this._init) return this._init;
    this._init = (async () => {
      await this._post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "drover-blackbird", version: "1.0" } } }, 15000);
      await this._post({ jsonrpc: "2.0", method: "notifications/initialized" }, 15000);
    })();
    return this._init;
  }
  async runPrompt(session, prompt) {
    let tool = "peck";
    let args = {};
    const text = (prompt || "").trim();
    try {
      const j = JSON.parse(text);
      tool = j.tool || j.action || "peck";
      args = j.arguments || j.args || {};
      if (j.query && !args.query) args.query = j.query;
    } catch {
      args = { query: text };
    }
    const t0 = Date.now();
    try {
      await this._ensure();
      const body = await this._post({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: tool, arguments: args } });
      const obj = this._parse(body);
      const result = obj?.result ?? obj;
      const content = result?.content;
      const textOut = Array.isArray(content) ? content.filter((c) => c && typeof c === "object" && "text" in c).map((c) => c.text).join("\n") : JSON.stringify(result);
      return { ok: !(result?.isError), result: { text: textOut, tool, ms: Date.now() - t0 } };
    } catch (e) {
      return { ok: false, error: String(e?.message || e), error_code: "BLACKBIRD_ERROR" };
    }
  }
}

export class ProprietaryBackend {
  constructor({ runnerPath, node = process.execPath, timeoutMs = 120000 } = {}) {
    this.runnerPath = runnerPath;
    this.node = node;
    this.timeoutMs = timeoutMs;
    this.name = "ego-proprietary";
  }
  async runPrompt(session, prompt) {
    if (!this.runnerPath) return { ok: false, error: "proprietary backend disabled: no runnerPath configured" };
    const child = spawn(this.node, [this.runnerPath], { stdio: ["pipe", "pipe", "pipe"] });
    let out = ""; let err = "";
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (err += c));
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, this.timeoutMs);
    const done = new Promise((resolve) => child.on("close", (code) => resolve(code)));
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "session/prompt", params: { sessionId: session.id, prompt } }) + "\n");
    child.stdin.end();
    const code = await done;
    clearTimeout(timer);
    if (timedOut) return { ok: false, error: `proprietary runner timed out after ${this.timeoutMs}ms`, timedOut: true, result: { raw: out.trim(), code }, stderr: err };
    return { ok: code === 0, result: { raw: out.trim(), code }, stderr: err };
  }
}