// ACP v1 (+ extended) host: dispatch, session manager, server->client requests.
import { result, error, METHOD_NOT_FOUND, INVALID_PARAMS, INTERNAL_ERROR } from "./jsonrpc.mjs";

const PROTOCOL_VERSION = 1;
let idCounter = 1;

export class AcpHost {
  constructor({ store, backend, send, autoApprove = false, events = true, allowExtended = false, maxPromptChars = 100000, promptTimeoutMs = 180000, logger, metrics } = {}) {
    this.store = store;
    this.backend = backend;
    this.send = send || (() => {});
    this.autoApprove = autoApprove;
    this.events = events;
    this.allowExtended = allowExtended;
    this.maxPromptChars = maxPromptChars;
    this.promptTimeoutMs = promptTimeoutMs;
    this.logger = logger;
    this.metrics = metrics;
    this.pending = new Map();
  }

  notify(method, params) { this.send({ jsonrpc: "2.0", method, params }); }

  request(method, params) {
    const id = `srv-${idCounter++}`;
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }

  async handle(msg) {
    if (msg && msg.id !== undefined && msg.method === undefined) {
      const resolve = this.pending.get(String(msg.id));
      if (resolve) { this.pending.delete(String(msg.id)); resolve(msg.result !== undefined ? { ok: true, result: msg.result } : { ok: false, error: msg.error }); }
      return null;
    }
    if (!msg || msg.method === undefined) return null;
    const { id, method, params = {} } = msg;
    const started = Date.now();
    try {
      const value = await this.dispatch(method, params);
      if (this.metrics) this.metrics.inc(`method.${method}`, 1);
      if (this.logger) this.logger.debug("method", { method, ms: Date.now() - started });
      return id === undefined ? null : result(id, value);
    } catch (e) {
      if (this.metrics) this.metrics.inc(`error.${method}`, 1);
      if (this.logger) this.logger.warn("method-error", { method, msg: String(e && e.message ? e.message : e) });
      if (e && e.rpcCode) return id === undefined ? null : error(id, e.rpcCode, e.message);
      return id === undefined ? null : error(id, INTERNAL_ERROR, String(e && e.message ? e.message : e));
    }
  }

  async dispatch(method, params) {
    switch (method) {
      case "initialize":
        return {
          protocolVersion: PROTOCOL_VERSION,
          agentCapabilities: { mcpCapabilities: { acp: true }, loadSession: true, promptCapabilities: { image: false, audio: false, embeddedContext: true }, extended: this.allowExtended },
          agentInfo: { name: "drover", version: "1.1.0" },
        };
      case "session/new": return this.sessionNew(params);
      case "session/prompt": return this.sessionPrompt(params);
      case "session/resume": return this.sessionResume(params);
      case "session/list": return this.sessionList();
      case "session/close": this.store.setStatus(params.sessionId, "closed"); return { closed: true };
      case "session/delete": this.store.setStatus(params.sessionId, "deleted"); return { deleted: true };
      case "session/set_config_option": return this.sessionSetConfig(params);
      case "tool_call/cancel": return { cancelled: true };
      case "terminal/cancel": return { cancelled: true };
      case "elicitation/complete": return { completed: true };
      case "session/fork": return this.sessionFork(params);
      case "session/load": return this.sessionLoad(params);
      case "session/options": return { options: this.store.getSession(params.sessionId)?.config || {} };
      case "session/set_mode": return this.sessionSetMode(params);
      case "session/set_title": return this.sessionSetTitle(params);
      case "session/status": return { status: this.store.getSession(params.sessionId)?.status || "unknown" };
      case "session/unarchive": this.store.setStatus(params.sessionId, "active"); return { unarchived: true };
      case "terminal/create": return { terminalId: `term-${idCounter++}` };
      case "terminal/output": return { output: "" };
      case "terminal/wait": return { status: "exited", code: 0 };
      case "terminal/kill": case "terminal/release": return { ok: true };
      default:
        if (this.allowExtended) throw Object.assign(new Error(`Method not found: ${method}`), { rpcCode: METHOD_NOT_FOUND });
        throw Object.assign(new Error(`Method not found: ${method}`), { rpcCode: METHOD_NOT_FOUND });
    }
  }

  sessionNew(params) {
    const id = params.sessionId || `sess-${Date.now().toString(36)}-${idCounter++}`;
    if (this.store.getSession(id)) return { sessionId: id };
    this.store.createSession(id, params.agentName || "drover", params.config || {});
    this.notify("session/update", { sessionId: id, update: { type: "session_created", sessionId: id } });
    if (this.metrics) this.metrics.inc("session.new", 1);
    return { sessionId: id };
  }

  // session/list merges drover ACP sessions with the live ego surface.
  async sessionList() {
    const sessions = this.store.listSessions();
    const surface = this.backend && this.backend.listSurface ? await this.backend.listSurface() : null;
    if (!surface) return { sessions };
    if (surface.ok === false) return { sessions, surfaceError: surface.error || "ego surface unavailable" };
    return { sessions, taskSpaces: surface.taskSpaces || [], tabs: surface.tabs || [] };
  }

  sessionFork(params) {
    const src = this.store.getSession(params.sessionId);
    if (!src) throw Object.assign(new Error(`unknown session: ${params.sessionId}`), { rpcCode: INVALID_PARAMS });
    const id = `sess-fork-${idCounter++}`;
    this.store.createSession(id, src.agentName, src.config);
    return { sessionId: id };
  }

  sessionLoad(params) {
    const s = this.store.getSession(params.sessionId);
    if (!s) throw Object.assign(new Error(`unknown session: ${params.sessionId}`), { rpcCode: INVALID_PARAMS });
    return { sessionId: s.id, status: s.status, config: s.config };
  }

  sessionSetMode(params) {
    const s = this.store.getSession(params.sessionId);
    if (!s) throw Object.assign(new Error(`unknown session: ${params.sessionId}`), { rpcCode: INVALID_PARAMS });
    const config = { ...s.config, mode: params.mode };
    this.store.db.prepare("UPDATE sessions SET config = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(config), Date.now(), params.sessionId);
    return { mode: params.mode };
  }

  sessionSetTitle(params) {
    const s = this.store.getSession(params.sessionId);
    if (!s) throw Object.assign(new Error(`unknown session: ${params.sessionId}`), { rpcCode: INVALID_PARAMS });
    const config = { ...s.config, title: params.title };
    this.store.db.prepare("UPDATE sessions SET config = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(config), Date.now(), params.sessionId);
    return { title: params.title };
  }

  async sessionPrompt(params) {
    const id = params.sessionId;
    const session = this.store.getSession(id);
    if (!session) throw Object.assign(new Error(`unknown session: ${id}`), { rpcCode: INVALID_PARAMS });
    const prompt = extractPrompt(params.prompt);
    if (prompt.length > this.maxPromptChars) throw Object.assign(new Error(`prompt exceeds ${this.maxPromptChars} chars`), { rpcCode: INVALID_PARAMS });
    this.store.setStatus(id, "active");
    this.store.appendEvent(id, "prompt", { prompt });
    this.notify("session/update", { sessionId: id, update: { type: "agent_message_chunk", content: { type: "text", text: "" } } });
    if (this.metrics) this.metrics.inc("prompt", 1);

    const ctx = {
      emit: (update) => { this.store.appendEvent(id, "update", update); this.notify("session/update", { sessionId: id, update }); },
      requestPermission: (permission) => this.requestPermission(id, permission),
      requestElicitation: (el) => this.requestElicitation(id, el),
    };

    let outcome;
    try {
      outcome = await this.withTimeout(this.backend.runPrompt(session, prompt, ctx), this.promptTimeoutMs);
    } catch (e) {
      outcome = { ok: false, error: String(e && e.message ? e.message : e) };
    }
    if (outcome && outcome.ok) {
      const text = outcome.result && outcome.result.snapshot ? snapshotToText(outcome.result) : JSON.stringify(outcome.result);
      ctx.emit({ type: "agent_message_chunk", content: { type: "text", text } });
      this.store.appendEvent(id, "result", { text });
      return { stopReason: "end_turn" };
    }
    ctx.emit({ type: "agent_message_chunk", content: { type: "text", text: `error: ${outcome.error}` } });
    if (this.metrics) this.metrics.inc("prompt.error", 1);
    return { stopReason: "error" };
  }

  withTimeout(promise, ms) {
    return Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error("prompt timeout")), ms))]);
  }

  sessionResume(params) {
    const id = params.sessionId;
    const session = this.store.getSession(id);
    if (!session) throw Object.assign(new Error(`unknown session: ${id}`), { rpcCode: INVALID_PARAMS });
    const events = this.store.eventsFor(id, params.afterSeq || 0);
    for (const ev of events) if (ev.kind === "update") this.notify("session/update", { sessionId: id, update: ev.payload });
    return { sessionId: id, replayed: events.length };
  }

  sessionSetConfig(params) {
    const session = this.store.getSession(params.sessionId);
    if (!session) throw Object.assign(new Error(`unknown session: ${params.sessionId}`), { rpcCode: INVALID_PARAMS });
    const config = { ...session.config, ...(params.config || {}) };
    this.store.db.prepare("UPDATE sessions SET config = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(config), Date.now(), params.sessionId);
    return { config };
  }

  async requestPermission(sessionId, permission) {
    if (this.autoApprove) return { approved: true };
    const res = await this.request("session/request_permission", { sessionId, permission });
    return res.ok ? res.result : { approved: false };
  }
  async requestElicitation(sessionId, elicitation) {
    const res = await this.request("elicitation/create", { sessionId, elicitation });
    return res.ok ? res.result : null;
  }
}

function extractPrompt(prompt) {
  if (typeof prompt === "string") return prompt;
  if (prompt && typeof prompt === "object") {
    if (typeof prompt.text === "string") return prompt.text;
    if (Array.isArray(prompt.content)) return prompt.content.map((c) => c.text || "").join("");
  }
  return "";
}
function snapshotToText(result) { return result.snapshot ? String(result.snapshot) : JSON.stringify(result); }