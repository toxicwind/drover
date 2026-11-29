// Durable session store: SQLite (node:sqlite) with an append-only event journal.
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export class Store {
  constructor(dbPath = ":memory:") {
    if (dbPath !== ":memory:") mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        agent_name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        config TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        payload TEXT NOT NULL,
        ts INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_events_session ON events(session_id, seq);
    `);
  }

  createSession(id, agentName, config = {}) {
    const now = Date.now();
    this.db
      .prepare("INSERT INTO sessions (id, agent_name, status, config, created_at, updated_at) VALUES (?, ?, 'active', ?, ?, ?)")
      .run(id, agentName, JSON.stringify(config), now, now);
    return this.getSession(id);
  }

  getSession(id) {
    const row = this.db.prepare("SELECT * FROM sessions WHERE id = ?").get(id);
    if (!row) return undefined;
    return { id: row.id, agentName: row.agent_name, status: row.status, config: JSON.parse(row.config), createdAt: row.created_at, updatedAt: row.updated_at };
  }

  listSessions() {
    return this.db.prepare("SELECT * FROM sessions ORDER BY created_at DESC").all().map((row) => ({
      id: row.id,
      agentName: row.agent_name,
      status: row.status,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  }

  setStatus(id, status) {
    this.db.prepare("UPDATE sessions SET status = ?, updated_at = ? WHERE id = ?").run(status, Date.now(), id);
  }

  appendEvent(sessionId, kind, payload) {
    this.db.prepare("INSERT INTO events (session_id, kind, payload, ts) VALUES (?, ?, ?, ?)").run(sessionId, kind, JSON.stringify(payload), Date.now());
  }

  eventsFor(sessionId, afterSeq = 0) {
    return this.db.prepare("SELECT seq, kind, payload, ts FROM events WHERE session_id = ? AND seq > ? ORDER BY seq ASC").all(sessionId, afterSeq).map((row) => ({
      seq: row.seq,
      kind: row.kind,
      payload: JSON.parse(row.payload),
      ts: row.ts,
    }));
  }

  close() {
    this.db.close();
  }
}