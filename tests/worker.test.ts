// Cloudflare Worker search API, run locally in Node with a Map-backed KV and
// a stubbed SerpAPI. Kind: simulated + real samples; no Cloudflare account.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleRequest, type WorkerEnv } from "../src/worker/app.js";
import { MemoryKv } from "../src/worker/stores.js";
import { baseInput } from "./helpers.js";

const NOW = new Date("2026-12-27T01:00:00Z");
const DIR = path.join(process.cwd(), "tests", "fixtures", "serpapi-real");
const RT = JSON.parse(readFileSync(path.join(DIR, "live-flights-rt-2adt.json"), "utf-8")) as unknown;
const MADINAH = JSON.parse(readFileSync(path.join(DIR, "slim-hotels-MADINAH.json"), "utf-8")) as unknown;
const ORIGIN = "https://fathahnoor.github.io";

let serpCalls = 0;
beforeEach(() => {
  serpCalls = 0;
  vi.stubGlobal("fetch", async (input: string | URL | Request) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
    if (url.hostname === "open.er-api.com") return json({ result: "success", base_code: "USD", rates: { USD: 1, IDR: 16000 } });
    serpCalls += 1;
    return json(url.searchParams.get("engine") === "google_flights" ? RT : MADINAH);
  });
});
afterEach(() => vi.unstubAllGlobals());

function env(over: Partial<WorkerEnv> = {}): WorkerEnv {
  return { UFW_CACHE: new MemoryKv(), SERPAPI_API_KEY: "test-key", CORS_ALLOWED_ORIGINS: ORIGIN, ...over };
}

const tripBody = JSON.stringify(baseInput({ departureStart: "2027-02-15", departureEnd: "2027-02-15", adults: 2 }));
const req = (p: string, init: RequestInit = {}) =>
  new Request(`https://ufw.example.workers.dev${p}`, { ...init, headers: { origin: ORIGIN, "content-type": "application/json", ...(init.headers ?? {}) } });

describe("Cloudflare Worker API", () => {
  it("health reports live mode and the reduced feature set", async () => {
    const res = await handleRequest(req("/api/health"), env(), () => NOW);
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    const j = (await res.json()) as { mode: string; capabilities: Record<string, boolean> };
    expect(j.mode).toBe("LIVE");
    expect(j.capabilities.watchlist).toBe(false);
    expect(j.capabilities.search).toBe(true);
  });

  it("without the secret it refuses to search and never shows demo data", async () => {
    const e = env({ SERPAPI_API_KEY: undefined });
    const res = await handleRequest(req("/api/search/trip", { method: "POST", body: tripBody }), e, () => NOW);
    expect(res.status).toBe(503);
    expect(serpCalls).toBe(0);
  });

  it("package search uses the same domain code and caches in KV", async () => {
    const e = env();
    const first = await handleRequest(req("/api/search/trip", { method: "POST", body: tripBody }), e, () => NOW);
    expect(first.status).toBe(200);
    const j = (await first.json()) as { partialResults: Array<{ subtotals: { flight: number | null } }> };
    expect(j.partialResults[0]?.subtotals.flight).toBe(1531 * 16000);
    const calls = serpCalls;
    // A new isolate (new runtime) with the same KV reuses the cache.
    const second = await handleRequest(req("/api/search/trip", { method: "POST", body: tripBody }), e, () => NOW);
    expect(second.status).toBe(200);
    await second.text();
    expect(serpCalls).toBe(calls);
    const quota = (await (await handleRequest(req("/api/quota"), e, () => NOW)).json()) as { today: { used: number } };
    expect(quota.today.used).toBe(calls);
  });

  it("calendar works on the Worker", async () => {
    const body = JSON.stringify({ ...JSON.parse(tripBody), departureEnd: "2027-02-16", days: 2 });
    const res = await handleRequest(req("/api/search/calendar", { method: "POST", body }), env(), () => NOW);
    expect(res.status).toBe(200);
    const j = (await res.json()) as { days: unknown[] };
    expect(j.days.length).toBe(2);
  });

  it("features of the full server answer NOT_AVAILABLE_HERE so the page can adapt", async () => {
    const res = await handleRequest(req("/api/watchlist"), env(), () => NOW);
    expect(res.status).toBe(404);
    expect(((await res.json()) as { code: string }).code).toBe("NOT_AVAILABLE_HERE");
  });

  it("preflight from an unknown origin is refused", async () => {
    const res = await handleRequest(
      new Request("https://ufw.example.workers.dev/api/search/trip", { method: "OPTIONS", headers: { origin: "https://evil.example" } }),
      env(),
      () => NOW,
    );
    expect(res.status).toBe(403);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
    const ok = await handleRequest(new Request("https://ufw.example.workers.dev/api/search/trip", { method: "OPTIONS", headers: { origin: ORIGIN } }), env(), () => NOW);
    expect(ok.status).toBe(204);
  });

  it("visitor allowance applies on the Worker", async () => {
    const e = env({ VISITOR_DAILY_SEARCH_LIMIT: "1" });
    expect((await handleRequest(req("/api/search/trip", { method: "POST", body: tripBody }), e, () => NOW)).status).toBe(200);
    const res = await handleRequest(req("/api/search/trip", { method: "POST", body: tripBody }), e, () => NOW);
    expect(res.status).toBe(429);
    expect(((await res.json()) as { code: string }).code).toBe("VISITOR_LIMIT");
  });

  it("bad JSON and oversized bodies are rejected", async () => {
    expect((await handleRequest(req("/api/search/trip", { method: "POST", body: "{" }), env(), () => NOW)).status).toBe(400);
    const big = "x".repeat(300 * 1024);
    expect((await handleRequest(req("/api/search/trip", { method: "POST", body: big }), env(), () => NOW)).status).toBe(413);
  });

  it("CPU time of a cached search stays small (free plan: 10 ms per request)", async () => {
    const e = env();
    await (await handleRequest(req("/api/search/trip", { method: "POST", body: tripBody }), e, () => NOW)).text();
    const before = process.cpuUsage();
    await (await handleRequest(req("/api/search/trip", { method: "POST", body: tripBody }), e, () => NOW)).text();
    const used = process.cpuUsage(before);
    const ms = (used.user + used.system) / 1000;
    // Node on a test machine is only an indication; record it for the handover.
    console.log(`worker cached search CPU in Node: ${ms.toFixed(1)} ms`);
    expect(ms).toBeLessThan(400);
  });
});

describe("Worker bundle", () => {
  it("builds into one file with no Node-only modules", () => {
    const out = mkdtempSync(path.join(tmpdir(), "ufw-worker-"));
    try {
      execFileSync(process.execPath, ["scripts/build-worker.mjs", out], { stdio: "pipe" });
      const code = readFileSync(path.join(out, "worker.js"), "utf-8");
      expect(code).not.toMatch(/from\s*["']node:/);
      expect(code).toContain("cloudflare-worker");
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });
});
