#!/usr/bin/env node
// ego CDP tunnel — multi-routive. Races redundant routes to ego's real CDP
// on snackyslaptop, first-valid-wins, auto-failover, drover helper-cdp shim
// as last resort so consumers always get an answer.
//
// Routes (probed /json/version, must return a Browser field):
//   ssh-forward  ssh -N -L <fluid>:127.0.0.1:9223 snackyslaptop
//   lan          10.0.0.178:9222   (Windows portproxy -> 127.0.0.1:9223)
//   tailnet      100.90.189.115:9223 (portproxy -> 127.0.0.1:9223)
//   drover-shim  synthesized /json/version + /json/list via drover ACP
//                helper-cdp Target.getTargets (no raw WS; use drover)
//
// Listens 127.0.0.1:25223 (canonical) and 127.0.0.1:9223 (the ws:// URL
// /json/version advertises). GET /healthz or /routes on either = status.
import net from "node:net";
import http from "node:http";
import { spawn } from "node:child_process";
import readline from "node:readline";

const LOCAL_PORTS = (process.env.EGO_CDP_LOCAL || "25223,9223").split(",").map(Number);
const SSH_FWD_PORT = Number(process.env.EGO_CDP_SSH_FWD || 25323);
const PROBE_MS = 5000;
const ROUTES = [
  { name: "ssh-forward", host: "127.0.0.1", port: SSH_FWD_PORT },
  { name: "lan-portproxy", host: process.env.EGO_LAN || "10.0.0.178", port: 9222 },
  { name: "tailnet-portproxy", host: process.env.EGO_TAILNET || "100.90.189.115", port: 9223 },
];
let active = null; // route object or "drover-shim"
const routeState = new Map(ROUTES.map(r => [r.name, { ok: false, ms: null, err: "unprobed", at: 0 }]));

function log(...a) { console.log(new Date().toISOString(), ...a); }

function probe(route) {
  return new Promise(resolve => {
    const t0 = Date.now();
    const req = http.get({ host: route.host, port: route.port, path: "/json/version", timeout: 2500 }, res => {
      let body = "";
      res.on("data", c => body += c);
      res.on("end", () => {
        let ok = false;
        try { ok = !!JSON.parse(body).Browser; } catch {}
        resolve({ ok, ms: Date.now() - t0, err: ok ? null : `http ${res.statusCode} no Browser` });
      });
    });
    req.on("timeout", () => { req.destroy(); resolve({ ok: false, ms: Date.now() - t0, err: "probe deadline" }); });
    req.on("error", e => resolve({ ok: false, ms: Date.now() - t0, err: e.code || e.message }));
  });
}

async function reprobe() {
  const results = await Promise.all(ROUTES.map(async r => [r, await probe(r)]));
  for (const [r, s] of results) routeState.set(r.name, { ...s, at: Date.now() });
  const winner = results.find(([, s]) => s.ok)?.[0] || null;
  const next = winner || "drover-shim";
  const curName = active === "drover-shim" ? "drover-shim" : active?.name;
  const nextName = next === "drover-shim" ? "drover-shim" : next.name;
  if (curName !== nextName) log(`route ${curName || "none"} -> ${nextName}`,
    results.map(([r, s]) => `${r.name}:${s.ok ? s.ms + "ms" : s.err}`).join(" "));
  active = next;
}

// --- ssh forward route keeper ---
let sshChild = null;
function keepSshForward() {
  if (sshChild && !sshChild.killed) return;
  sshChild = spawn("ssh", ["-N",
    "-o", "ExitOnForwardFailure=yes", "-o", "ServerAliveInterval=30",
    "-o", "ServerAliveCountMax=3", "-o", "StrictHostKeyChecking=accept-new",
    "-o", "ConnectTimeout=10", "-o", "BatchMode=yes",
    "-L", `${SSH_FWD_PORT}:127.0.0.1:9223`, "snackyslaptop"],
    { stdio: ["ignore", "ignore", "pipe"] });
  sshChild.stderr.on("data", c => log("ssh-forward:", String(c).trim().slice(0, 200)));
  sshChild.on("exit", (code) => { log("ssh-forward exited", code); sshChild = null; setTimeout(keepSshForward, 3000); });
}

// --- drover helper-cdp fallback shim ---
const DROVER = new URL("./drover-host.mjs", import.meta.url).pathname;
const EGO_SSH = new URL("./ego-ssh", import.meta.url).pathname;
let shimCache = { at: 0, targets: null };
let shimInflight = null;
const SHIM_FRESH_MS = 10000, SHIM_STALE_MS = 180000;
function droverTargets() {
  const age = Date.now() - shimCache.at;
  if (shimCache.targets && age < SHIM_FRESH_MS) return Promise.resolve(shimCache.targets);
  if (shimCache.targets && age < SHIM_STALE_MS) { refreshTargets(); return Promise.resolve(shimCache.targets); }
  return refreshTargets();
}
function refreshTargets() {
  if (shimInflight) return shimInflight;
  shimInflight = new Promise(resolve => {
    const sid = "sess-cdp-shim-" + Date.now().toString(36);
    const child = spawn("node", [DROVER, "--stdio"],
      { stdio: ["pipe", "pipe", "ignore"], env: { ...process.env, EGO_BROWSER_BIN: EGO_SSH, DROVER_ALLOW_CODE: process.env.DROVER_ALLOW_CODE || "1" } });
    let seq = 1, updates = [], done = false;
    const finish = targets => { if (!done) { done = true; shimInflight = null; if (targets.length || !shimCache.targets) shimCache = { at: Date.now(), targets }; child.kill(); resolve(shimCache.targets || targets); } };
    const timer = setTimeout(() => finish([]), 30000);
    readline.createInterface({ input: child.stdout }).on("line", line => {
      let m; try { m = JSON.parse(line); } catch { return; }
      if (m.method === "session/update") { updates.push(m.params?.update?.content?.text ?? ""); return; }
      if (m.id === 1) send("session/new", { sessionId: sid, agentName: "cdp-shim" });
      else if (m.id === 2) send("session/prompt", { sessionId: sid, prompt: JSON.stringify({ action: "helper", name: "cdp", args: ["Target.getTargets", {}] }) });
      else if (m.id === 3) {
        clearTimeout(timer);
        try {
          const parsed = JSON.parse(updates.join(""));
          const infos = parsed?.result?.targetInfos || [];
          finish(infos.map(t => ({ id: t.targetId, type: t.type, title: t.title, url: t.url })));
        } catch { finish([]); }
      }
    });
    const send = (method, params) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: seq++, method, params }) + "\n");
    send("initialize", {});
  });
  return shimInflight;
}
const isExtension = t => (t.url || "").startsWith("chrome-extension://");
async function extensionProof() {
  const targets = await droverTargets();
  const ext = targets.filter(isExtension);
  const named = n => ext.filter(t => ((t.title||"")+" "+(t.url||"")).toLowerCase().includes(n));
  return { active: active === "drover-shim" ? "drover-shim" : active?.name || null,
    totalTargets: targets.length, byType: Object.fromEntries([...new Set(targets.map(t=>t.type))].map(k=>[k,targets.filter(t=>t.type===k).length])),
    extensionTargets: ext, loggy: named("loggy"), tampermonkey: named("tampermonkey"),
    note: ext.length ? "extension targets visible" : "no chrome-extension targets in this target space (task-space/helper view: page+browser_ui only); loggy/tampermonkey need ego desktop real CDP route up" };
}

async function handleShim(socket, head) {
  const path = head.split(" ")[1] || "/";
  const send = (code, obj) => {
    const body = JSON.stringify(obj);
    socket.end(`HTTP/1.1 ${code} OK\r\ncontent-type: application/json\r\ncontent-length: ${Buffer.byteLength(body)}\r\nconnection: close\r\n\r\n${body}`);
  };
  if (path.startsWith("/json/version")) return send(200, {
    Browser: "ego-helper-cdp-shim", "Protocol-Version": "1.3",
    note: "real CDP unreachable on all routes; targets via drover helper-cdp, no raw websocket — drive via drover ACP",
  });
  if (path.startsWith("/extensions")) return send(200, await extensionProof());
  if (path.startsWith("/json/list") || path === "/json") return send(200, await droverTargets()); // /json/new etc fall to 501
  return send(501, { error: "drover-shim: only /json/version and /json/list; use drover ACP helper-cdp for CDP methods" });
}

function status() {
  return {
    ok: active !== "drover-shim" && !!active, shim: active === "drover-shim",
    shimCacheAgeMs: shimCache.at ? Date.now() - shimCache.at : null,
    shimTargets: shimCache.targets?.length ?? null,
    active: active === "drover-shim" ? "drover-shim" : active?.name || null,
    routes: ROUTES.map(r => ({ name: r.name, host: r.host, port: r.port, ...routeState.get(r.name) })),
    localPorts: LOCAL_PORTS,
  };
}

function onConnection(socket) {
  socket.once("data", first => {
    const head = first.toString("latin1", 0, Math.min(first.length, 512));
    if (/^GET \/extensions\b/.test(head) && (!active || active === "drover-shim")) return handleShim(socket, head);
    if (/^GET \/(healthz|routes)\b/.test(head)) {
      const body = JSON.stringify(status(), null, 1);
      return socket.end(`HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: ${Buffer.byteLength(body)}\r\nconnection: close\r\n\r\n${body}`);
    }
    if (!active || active === "drover-shim") return handleShim(socket, head);
    const upstream = net.connect(active.port, active.host, () => {
      upstream.write(first);
      socket.pipe(upstream); upstream.pipe(socket);
    });
    upstream.on("error", e => { log("upstream error", active?.name, e.code); socket.destroy(); reprobe(); });
    socket.on("error", () => upstream.destroy());
  });
  socket.on("error", () => {});
}

keepSshForward();
await reprobe();
setInterval(reprobe, PROBE_MS);
for (const port of LOCAL_PORTS) {
  const server = net.createServer(onConnection);
  server.on("error", e => log(`listen ${port} failed`, e.code, "(fluid port: set EGO_CDP_LOCAL)"));
  server.listen(port, "127.0.0.1", () => log(`ego-cdp multi-routive listening 127.0.0.1:${port} active=${active === "drover-shim" ? active : active?.name}`));
}
