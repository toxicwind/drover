// Drover ACP host: stdio + WebSocket transports, auth, health, graceful shutdown.
import http from "node:http";
import readline from "node:readline";
import { Store } from "./store.mjs";
import { AcpHost } from "./acp-host.mjs";
import { EgoBackend, ProprietaryBackend, EchoBackend } from "./backends.mjs";
import { attachWebSocket } from "./ws.mjs";
import { parseLine, encode } from "./jsonrpc.mjs";
import { Logger, Metrics } from "./obs.mjs";

export function parseArgs(argv) {
  const out = { transport: "stdio", host: "127.0.0.1", port: 25222, token: process.env.DROVER_TOKEN || "", backend: "ego", db: process.env.DROVER_DB || "", autoApprove: false, allowCode: false, allowExtended: false, runnerPath: process.env.DROVER_ACP_RUNNER || "", maxPrompt: 100000, promptTimeout: 180000, logLevel: process.env.DROVER_LOG_LEVEL || "info" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]; const next = () => argv[++i];
    if (a === "--stdio") out.transport = "stdio";
    else if (a === "--ws" || a === "--listen") out.transport = "ws";
    else if (a === "--host") out.host = next();
    else if (a === "--port") out.port = Number(next());
    else if (a === "--token") out.token = next();
    else if (a === "--backend") out.backend = next();
    else if (a === "--db") out.db = next();
    else if (a === "--ego-bin") out.egoBin = next();
    else if (a === "--runner") out.runnerPath = next();
    else if (a === "--auto-approve") out.autoApprove = true;
    else if (a === "--allow-code") out.allowCode = true;
    else if (a === "--allow-extended") out.allowExtended = true;
    else if (a === "--max-prompt") out.maxPrompt = Number(next());
    else if (a === "--prompt-timeout") out.promptTimeout = Number(next());
    else if (a === "--log-level") out.logLevel = next();
  }
  return out;
}

export function makeBackend(opts) {
  if (opts.backend === "echo") return new EchoBackend();
  if (opts.backend === "ego-proprietary") return new ProprietaryBackend({ runnerPath: opts.runnerPath });
  return new EgoBackend({ bin: opts.egoBin, allowCode: opts.allowCode });
}

export function makeHost(store, backend, send, opts, logger, metrics) {
  return new AcpHost({ store, backend, send, autoApprove: opts.autoApprove, allowExtended: opts.allowExtended, maxPromptChars: opts.maxPrompt, promptTimeoutMs: opts.promptTimeout, logger, metrics });
}

function tokenOk(req, token) {
  if (!token) return true;
  const auth = req.headers["authorization"] || "";
  if (auth.startsWith("Bearer ")) return auth.slice(7) === token;
  try { return new URL(req.url, "http://x").searchParams.get("token") === token; } catch { return false; }
}

function serveStdio(store, backend, opts, logger, metrics) {
  const host = makeHost(store, backend, (msg) => process.stdout.write(encode(msg)), opts, logger, metrics);
  const rl = readline.createInterface({ input: process.stdin });
  rl.on("line", async (line) => {
    const msg = parseLine(line); if (!msg) return;
    const res = await host.handle(msg); if (res) process.stdout.write(encode(res));
  });
}

function serveWs(store, backend, opts, logger, metrics) {
  const server = http.createServer((req, res) => {
    if (req.url.startsWith("/healthz")) {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ ok: true, uptimeMs: metrics.snapshot().uptimeMs, counters: metrics.snapshot().counters, backend: backend.name }));
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, service: "drover-acp", transport: "ws" }));
  });
  attachWebSocket(server, (conn, initial) => {
    if (initial === null) {
      if (!tokenOk(conn.req, opts.token)) { logger.warn("ws-auth-rejected"); conn.close(); return; }
      conn._host = makeHost(store, backend, (msg) => conn.send(encode(msg)), opts, logger, metrics);
      metrics.inc("ws.connect");
      return;
    }
    if (conn._host) conn._host.handle(parseLine(initial)).then((res) => res && conn.send(encode(res)));
  }, (req) => tokenOk(req, opts.token), (req, socket) => {
    if (req.url.startsWith("/healthz")) {
      const body = JSON.stringify({ ok: true, uptimeMs: metrics.snapshot().uptimeMs, counters: metrics.snapshot().counters, backend: backend.name });
      socket.end(`HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
      return;
    }
    const body = JSON.stringify({ error: "upgrade-required" });
    socket.end(`HTTP/1.1 426 Upgrade Required\r\ncontent-type: application/json\r\ncontent-length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
  });
  server.listen(opts.port, opts.host, () => logger.info("listening", { url: `ws://${opts.host}:${opts.port}`, backend: backend.name }));
  return server;
}

export async function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  const logger = new Logger(opts.logLevel);
  const metrics = new Metrics();
  const store = new Store(opts.db || ":memory:");
  const backend = makeBackend(opts);
  const server = opts.transport === "ws" ? serveWs(store, backend, opts, logger, metrics) : serveStdio(store, backend, opts, logger, metrics);
  const shutdown = () => { logger.info("shutdown"); try { store.close(); } catch {} process.exit(0); };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  return server;
}