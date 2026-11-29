// Lightweight structured logging + counters + health snapshot.
export class Logger {
  constructor(level = "info") {
    this.level = level;
    this.levels = { debug: 10, info: 20, warn: 30, error: 40 };
  }
  log(level, msg, fields = {}) {
    if (this.levels[level] < this.levels[this.level]) return;
    const rec = { ts: new Date().toISOString(), level, msg, ...fields };
    const line = JSON.stringify(rec);
    if (level === "error" || level === "warn") console.error(line);
    else console.log(line);
  }
  debug(m, f) { this.log("debug", m, f); }
  info(m, f) { this.log("info", m, f); }
  warn(m, f) { this.log("warn", m, f); }
  error(m, f) { this.log("error", m, f); }
}

export class Metrics {
  constructor() {
    this.counters = {};
    this.startedAt = Date.now();
  }
  inc(name, n = 1) {
    this.counters[name] = (this.counters[name] || 0) + n;
  }
  snapshot() {
    return { uptimeMs: Date.now() - this.startedAt, counters: { ...this.counters } };
  }
}