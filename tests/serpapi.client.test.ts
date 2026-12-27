// Quota protection and network failure handling of the shared SerpAPI client.
// Kind: simulated (local HTTP server), no real SerpAPI call.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  MemoryCacheStore,
  MemoryCounterStore,
  SerpapiClient,
  canonicalParams,
} from "../src/providers/serpapi/serpapiClient.js";
import { ProviderError } from "../src/providers/types.js";
import { closeServer } from "./helpers.js";

type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => void;
const servers: http.Server[] = [];

async function serve(handler: Handler): Promise<{ url: string; hits: () => number }> {
  let hits = 0;
  const server = http.createServer((req, res) => {
    hits += 1;
    handler(req, res);
  });
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}/search.json`, hits: () => hits };
}

afterEach(async () => {
  for (const s of servers.splice(0)) await closeServer(s);
});

const ok: Handler = (_req, res) => {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ best_flights: [{ price: 1 }] }));
};

describe("SerpapiClient quota protection", () => {
  it("never puts the API key in the cache identity", () => {
    expect(canonicalParams({ api_key: "secret", engine: "x", b: 2, a: 1 })).not.toContain("secret");
    expect(canonicalParams({ b: 2, a: 1 })).toBe(canonicalParams({ a: 1, b: 2 }));
  });

  it("answers an identical request from the shared cache with the original fetch time", async () => {
    const s = await serve(ok);
    let t = new Date("2027-01-01T00:00:00Z");
    const client = new SerpapiClient("k", { baseUrl: s.url, now: () => t });
    const first = await client.fetch({ engine: "google_flights", q: "a" });
    t = new Date("2027-01-01T01:00:00Z");
    const second = await client.fetch({ q: "a", engine: "google_flights" });
    expect(s.hits()).toBe(1);
    expect(first.fromCache).toBe(false);
    expect(second.fromCache).toBe(true);
    expect(second.fetchedAt).toBe("2027-01-01T00:00:00.000Z");
    expect((await client.usage()).usedToday).toBe(1);
  });

  it("refuses a cached price older than maxAgeMs (booking re-check)", async () => {
    const s = await serve(ok);
    let t = new Date("2027-01-01T00:00:00Z");
    const client = new SerpapiClient("k", { baseUrl: s.url, now: () => t });
    await client.fetch({ q: "a" });
    t = new Date("2027-01-01T00:30:00Z");
    await client.fetch({ q: "a" }, { maxAgeMs: 15 * 60_000 });
    expect(s.hits()).toBe(2);
  });

  it("merges identical concurrent requests into one real call", async () => {
    const s = await serve((req, res) => setTimeout(() => ok(req, res), 50));
    const client = new SerpapiClient("k", { baseUrl: s.url });
    const results = await Promise.all([1, 2, 3, 4].map(() => client.fetch({ q: "same" })));
    expect(s.hits()).toBe(1);
    expect(results.filter((r) => !r.fromCache)).toHaveLength(1);
  });

  it("stops at the daily budget with a clear message and no call", async () => {
    const s = await serve(ok);
    const counters = new MemoryCounterStore();
    const client = new SerpapiClient("k", { baseUrl: s.url, counters, budget: { dailyLimit: 2, monthlyLimit: 100 } });
    await client.fetch({ q: "1" });
    await client.fetch({ q: "2" });
    const err = await client.fetch({ q: "3" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect((err as ProviderError).category).toBe("QUOTA_EXCEEDED");
    expect((err as ProviderError).quotaScope).toBe("APP_DAILY");
    expect((err as ProviderError).message).toMatch(/hari ini/);
    expect(s.hits()).toBe(2);
    // Cached requests still work after the budget is used up.
    expect((await client.fetch({ q: "1" })).fromCache).toBe(true);
  });

  it("stops at the monthly budget", async () => {
    const s = await serve(ok);
    const client = new SerpapiClient("k", { baseUrl: s.url, budget: { dailyLimit: 0, monthlyLimit: 1 } });
    await client.fetch({ q: "1" });
    await expect(client.fetch({ q: "2" })).rejects.toMatchObject({ category: "QUOTA_EXCEEDED", quotaScope: "APP_MONTHLY" });
  });

  it("a shared cache store serves a second client instance (Worker isolates)", async () => {
    const s = await serve(ok);
    const cache = new MemoryCacheStore();
    const counters = new MemoryCounterStore();
    await new SerpapiClient("k", { baseUrl: s.url, cache, counters }).fetch({ q: "x" });
    const second = await new SerpapiClient("k", { baseUrl: s.url, cache, counters }).fetch({ q: "x" });
    expect(second.fromCache).toBe(true);
    expect(s.hits()).toBe(1);
  });
});

describe("SerpapiClient network failures", () => {
  it("a slow response is aborted after timeoutMs as PROVIDER_UNAVAILABLE (retryable)", async () => {
    const s = await serve((_req, res) => {
      const timer = setTimeout(() => ok(_req, res), 2_000);
      res.on("close", () => clearTimeout(timer));
    });
    const client = new SerpapiClient("k", { baseUrl: s.url, timeoutMs: 200 });
    const started = Date.now();
    const err = (await client.fetch({ q: "slow" }).catch((e: unknown) => e)) as ProviderError;
    expect(Date.now() - started).toBeLessThan(1_500);
    expect(err.category).toBe("PROVIDER_UNAVAILABLE");
    expect(err.retryable).toBe(true);
    expect(err.message).toMatch(/tidak merespons/);
  });

  it("a body that stalls mid-way is aborted too", async () => {
    const s = await serve((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.write('{"best_flights": [');
      // never ends
    });
    const client = new SerpapiClient("k", { baseUrl: s.url, timeoutMs: 200 });
    await expect(client.fetch({ q: "stall" })).rejects.toMatchObject({ category: "PROVIDER_UNAVAILABLE" });
  });

  it("a dropped connection becomes PROVIDER_UNAVAILABLE and is not cached", async () => {
    let drop = true;
    const s = await serve((req, res) => {
      if (drop) {
        req.socket.destroy();
        return;
      }
      ok(req, res);
    });
    const client = new SerpapiClient("k", { baseUrl: s.url, timeoutMs: 2_000 });
    await expect(client.fetch({ q: "drop" })).rejects.toMatchObject({ category: "PROVIDER_UNAVAILABLE" });
    drop = false;
    const retry = await client.fetch({ q: "drop" });
    expect(retry.fromCache).toBe(false);
  });

  it("without a key it never calls the network", async () => {
    const s = await serve(ok);
    await expect(new SerpapiClient(null, { baseUrl: s.url }).fetch({ q: "x" })).rejects.toMatchObject({ category: "ACCESS_NOT_CONFIGURED" });
    expect(s.hits()).toBe(0);
  });
});

describe("SQLite cache and counters (Express)", () => {
  it("survive a new client and expire", async () => {
    const { openDb } = await import("../src/store/db.js");
    const { SqliteCounterStore, SqliteSerpapiCache } = await import("../src/store/serpapiStore.js");
    let t = 1_000;
    const db = openDb(":memory:");
    const cache = new SqliteSerpapiCache(db, () => t);
    const counters = new SqliteCounterStore(db, () => t);
    await cache.set("k", { payload: { a: 1 }, fetchedAt: "2027-01-01T00:00:00.000Z" }, 100);
    expect(await cache.get("k")).toEqual({ payload: { a: 1 }, fetchedAt: "2027-01-01T00:00:00.000Z" });
    expect(await counters.increment("c", 100)).toBe(1);
    expect(await counters.increment("c", 100)).toBe(2);
    t = 2_000;
    expect(await cache.get("k")).toBeNull();
    expect(await counters.get("c")).toBe(0);
    expect(await counters.increment("c", 100)).toBe(1);
  });
});
