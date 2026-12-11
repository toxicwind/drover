// Backends translate ACP session/prompt into a concrete agent runtime.
import { spawn } from "node:child_process";

const RAW_ACTIONS = new Set(["js", "cdp", "serverFetch", "browserFetch"]);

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
    case "gesture": out.status = await ego.showAgentGesture(action.gesture); break;
    case "siteSkills": out.result = await ego.helpers.siteSkillsForUrl(action.url); break;
    case "learn": out.result = await ego.helpers.learnContext(action.ctx); break;
    case "helper": out.result = await ego.helpers[action.name](...(action.args || [])); break;
    case "cdp":
      out.cdp = await new Promise((resolve) => {
        ego.onCDPMessage = (m) => { ego.onCDPMessage = null; resolve(JSON.parse(m)); };
        ego.onSendCDPMessageError = (m, c) => { ego.onSendCDPMessageError = null; resolve({ error: m, error_code: c }); };
        ego.sendCDPMessage(JSON.stringify({ id: 1, method: action.method, params: action.params || {} }));
      });
      break;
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
    if (!this.allowCode && RAW_ACTIONS.has(action.action)) {
      return { ok: false, error: `action '${action.action}' requires --allow-code`, error_code: "EGO_INVALID_ARGUMENT" };
    }
    const res = await runNode(this.bin, ["nodejs"], this.buildScript(session, action));
    if (!res.ok) return { ok: false, error: res.error || `ego-browser exited ${res.code}`, stderr: res.stderr };
    const combined = (res.stdout + res.stderr).trim();
    const line = combined.split("\n").pop();
    try { return JSON.parse(line); } catch { return { ok: false, error: "unparseable ego output", raw: combined }; }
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
    const line = (res.stdout + res.stderr).trim().split("\n").pop();
    try {
      return JSON.parse(line);
    } catch {
      return { ok: false, error: "unparseable ego output" };
    }
  }
}

export class ProprietaryBackend {
  constructor({ runnerPath, node = process.execPath } = {}) {
    this.runnerPath = runnerPath;
    this.node = node;
    this.name = "ego-proprietary";
  }
  async runPrompt(session, prompt) {
    if (!this.runnerPath) return { ok: false, error: "proprietary backend disabled: no runnerPath configured" };
    const child = spawn(this.node, [this.runnerPath], { stdio: ["pipe", "pipe", "pipe"] });
    let out = ""; let err = "";
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (err += c));
    const done = new Promise((resolve) => child.on("close", (code) => resolve(code)));
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "session/prompt", params: { sessionId: session.id, prompt } }) + "\n");
    child.stdin.end();
    const code = await done;
    return { ok: code === 0, result: { raw: out.trim(), code }, stderr: err };
  }
}