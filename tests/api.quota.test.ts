// Per-visitor allowance, public quota view and the message when the app's own
// daily budget is used up. Kind: simulated live source (stubbed fetch).
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/api/server.js";
import { loadConfig } from "../src/config.js";
import { createRegistry } from "../src/providers/registry.js";
import { SqliteAuthRepo } from "../src/store/auth.js";
import { SqliteCoverageRepo } from "../src/store/coverage.js";
import { openDb } from "../src/store/db.js";
import { SqliteStore } from "../src/store/repositories.js";
import { SqliteWatchlistRepo } from "../src/store/watchlist.js";
import { baseInput, closeServer } from "./helpers.js";

const NOW = new Date("2026-12-27T01:00:00Z");
const DIR = path.join(process.cwd(), "tests", "fixtures", "serpapi-real");
const RT = JSON.parse(readFileSync(path.join(DIR, "live-flights-rt-2adt.json"), "utf-8")) as unknown;
const MADINAH = JSON.parse(readFileSync(path.join(DIR, "slim-hotels-MADINAH.json"), "utf-8")) as unknown;

const realFetch = globalThis.fetch;
beforeEach(() => {
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.hostname === "127.0.0.1") return realFetch(input, init);
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
    if (url.hostname === "open.er-api.com") return json({ result: "success", base_code: "USD", rates: { USD: 1, IDR: 16000 } });
    if (url.searchParams.get("engine") === "google_flights") return json(RT);
    return json(MADINAH);
  });
});
afterEach(() => vi.unstubAllGlobals());

async function withLiveServer(env: Record<string, string>, fn: (base: string) => Promise<void>) {
  const config = loadConfig({ SERPAPI_API_KEY: "test-key", REAL_PROVIDERS_ENABLED: "true", MOCK_MODE: "false", DB_PATH: ":memory:", ...env });
  const db = openDb(":memory:");
  const app = createApp({
    registry: createRegistry(config),
    store: new SqliteStore(db),
    watchlistRepo: new SqliteWatchlistRepo(db),
    coverageRepo: new SqliteCoverageRepo(db),
    authRepo: new SqliteAuthRepo(db),
    config,
    now: () => NOW,
  });
  const server = app.listen(0);
  await new Promise<void>((r) => server.once("listening", () => r()));
  try {
    await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    await closeServer(server);
  }
}

const body = JSON.stringify(baseInput({ departureStart: "2027-02-15", departureEnd: "2027-02-15", adults: 2 }));
const post = (base: string, p: string, b = body) => fetch(`${base}${p}`, { method: "POST", headers: { "content-type": "application/json" }, body: b });

describe("live search allowance", () => {
  it("one visitor gets at most VISITOR_DAILY_SEARCH_LIMIT searches a day", async () => {
    await withLiveServer({ VISITOR_DAILY_SEARCH_LIMIT: "2" }, async (base) => {
      expect((await post(base, "/api/search/trip")).status).toBe(200);
      expect((await post(base, "/api/search/trip")).status).toBe(200);
      const third = await post(base, "/api/search/trip");
      expect(third.status).toBe(429);
      const j = (await third.json()) as { code: string; message: string };
      expect(j.code).toBe("VISITOR_LIMIT");
      expect(j.message).toMatch(/jatah pencarian harga live hari ini/);
    });
  });

  it("the quota endpoint shows usage and never the key", async () => {
    await withLiveServer({}, async (base) => {
      await (await post(base, "/api/search/trip")).json();
      const res = await fetch(`${base}/api/quota`);
      const text = await res.text();
      expect(text).not.toContain("test-key");
      const q = JSON.parse(text) as { live: boolean; today: { used: number; limit: number } };
      expect(q.live).toBe(true);
      expect(q.today.used).toBeGreaterThan(0);
      expect(q.today.limit).toBe(20);
      expect((q as unknown as { month: { limit: number } }).month.limit).toBe(190);
    });
  });

  it("when the app's daily budget is used up the search says so plainly", async () => {
    await withLiveServer({ SERPAPI_DAILY_LIMIT: "1" }, async (base) => {
      const res = await post(base, "/api/search/trip");
      expect(res.status).toBe(200);
      const j = (await res.json()) as { warnings: string[]; results: unknown[] };
      expect(j.warnings.join(" ")).toMatch(/Jatah pencarian harga live hari ini sudah terpakai/);
    });
  });
});
