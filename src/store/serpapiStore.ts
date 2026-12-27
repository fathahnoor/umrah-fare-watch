// SQLite-backed SerpAPI cache and budget counters for the Express server, so
// a restart neither forgets cached prices nor resets the daily budget.
import type { DatabaseSync } from "node:sqlite";
import type { CachedEntry, SerpapiCacheStore, SerpapiCounterStore } from "../providers/serpapi/serpapiClient.js";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS provider_cache (
  key TEXT PRIMARY KEY,
  payload TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS provider_counters (
  key TEXT PRIMARY KEY,
  value INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
`;

export class SqliteSerpapiCache implements SerpapiCacheStore {
  constructor(private readonly db: DatabaseSync, private readonly clock: () => number = Date.now) {
    db.exec(SCHEMA);
  }

  async get(key: string): Promise<CachedEntry | null> {
    const row = this.db
      .prepare("SELECT payload, fetched_at, expires_at FROM provider_cache WHERE key = ?")
      .get(key) as { payload: string; fetched_at: string; expires_at: number } | undefined;
    if (!row) return null;
    if (row.expires_at <= this.clock()) {
      this.db.prepare("DELETE FROM provider_cache WHERE key = ?").run(key);
      return null;
    }
    return { payload: JSON.parse(row.payload) as unknown, fetchedAt: row.fetched_at };
  }

  async set(key: string, entry: CachedEntry, ttlMs: number): Promise<void> {
    this.db
      .prepare(
        "INSERT INTO provider_cache (key, payload, fetched_at, expires_at) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET payload = excluded.payload, fetched_at = excluded.fetched_at, expires_at = excluded.expires_at",
      )
      .run(key, JSON.stringify(entry.payload), entry.fetchedAt, this.clock() + ttlMs);
    this.db.prepare("DELETE FROM provider_cache WHERE expires_at <= ?").run(this.clock());
  }
}

export class SqliteCounterStore implements SerpapiCounterStore {
  constructor(private readonly db: DatabaseSync, private readonly clock: () => number = Date.now) {
    db.exec(SCHEMA);
  }

  async get(key: string): Promise<number> {
    const row = this.db
      .prepare("SELECT value, expires_at FROM provider_counters WHERE key = ?")
      .get(key) as { value: number; expires_at: number } | undefined;
    if (!row || row.expires_at <= this.clock()) return 0;
    return row.value;
  }

  async increment(key: string, ttlMs: number): Promise<number> {
    const now = this.clock();
    this.db.prepare("DELETE FROM provider_counters WHERE key = ? AND expires_at <= ?").run(key, now);
    this.db
      .prepare(
        "INSERT INTO provider_counters (key, value, expires_at) VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET value = value + 1",
      )
      .run(key, now + ttlMs);
    return this.get(key);
  }
}
