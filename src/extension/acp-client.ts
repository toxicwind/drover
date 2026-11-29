import { spawn } from "node:child_process";
import * as path from "node:path";

/** Minimal ACP client that drives a drover host over stdio. */
export class AcpClient {
  private hostBin: string;
  private egoBin?: string;
  constructor(hostBin = path.join(__dirname, "..", "..", "bin", "drover-host.mjs"), egoBin = process.env.EGO_BROWSER_BIN) {
    this.hostBin = hostBin;
    this.egoBin = egoBin;
  }

  async run(prompt: string, cwd?: string): Promise<string> {
    const child = spawn(process.execPath, [this.hostBin, "--stdio"], {
      stdio: ["pipe", "pipe", "pipe"],
      cwd,
      env: { ...process.env, EGO_BROWSER_BIN: this.egoBin || process.env.EGO_BROWSER_BIN },
    });
    let buf = "";
    let out = "";
    const pending = new Map<number, (m: any) => void>();
    child.stdout.on("data", (c) => {
      buf += c.toString();
      for (let nl; (nl = buf.indexOf("\n")) >= 0; ) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let m: any;
        try { m = JSON.parse(line); } catch { continue; }
        if (m.id !== undefined && pending.has(m.id)) pending.get(m.id)!(m);
      }
    });
    child.stderr.on("data", (c) => (out += c.toString()));
    let id = 1;
    const call = (method: string, params: any) =>
      new Promise<any>((res) => {
        const i = id++;
        pending.set(i, res);
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: i, method, params }) + "\n");
      });
    try {
      await call("initialize", {});
      const s = await call("session/new", { agentName: "vscode" });
      const p = await call("session/prompt", { sessionId: s.result.sessionId, prompt });
      return p.result?.stopReason === "end_turn" ? "done" : `error: ${p.result?.stopReason}`;
    } finally {
      child.kill();
    }
  }
}