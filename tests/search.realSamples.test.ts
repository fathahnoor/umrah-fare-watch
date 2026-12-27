// Whole package search over the real samples (stubbed fetch, no key).
// Kind: "contoh nyata". Checks the sum, the quota used and the honesty labels.
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import { createRegistry } from "../src/providers/registry.js";
import { SearchService } from "../src/services/searchService.js";
import { openDb } from "../src/store/db.js";
import { SqliteStore } from "../src/store/repositories.js";
import { baseInput } from "./helpers.js";

const NOW = new Date("2026-12-27T01:00:00Z");
const DIR = path.join(process.cwd(), "tests", "fixtures", "serpapi-real");
const load = (name: string) => JSON.parse(readFileSync(path.join(DIR, name), "utf-8")) as Record<string, unknown>;
const RT = load("live-flights-rt-2adt.json");
const MADINAH = load("slim-hotels-MADINAH.json");
const MAKKAH = {
  properties: [
    {
      name: "Makkah Test Hotel",
      gps_coordinates: { latitude: 21.4189, longitude: 39.8256 },
      rate_per_night: { extracted_lowest: 100, extracted_before_taxes_fees: 85 },
      total_rate: { extracted_lowest: 500, extracted_before_taxes_fees: 425 },
    },
  ],
};

let hotelCalls: URL[] = [];
let flightCalls: URL[] = [];
let withTaxEvidence = false;

beforeEach(() => {
  hotelCalls = [];
  flightCalls = [];
  withTaxEvidence = false;
  vi.stubGlobal("fetch", async (input: string | URL | Request) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
    if (url.hostname === "open.er-api.com") return json({ result: "success", base_code: "USD", rates: { USD: 1, IDR: 16000 } });
    if (url.searchParams.get("engine") === "google_flights") {
      flightCalls.push(url);
      return json(RT);
    }
    hotelCalls.push(url);
    if (/madinah/i.test(url.searchParams.get("q") ?? "")) {
      if (!withTaxEvidence) return json(MADINAH);
      const props = (MADINAH.properties as Array<Record<string, any>>).map((p) =>
        p.total_rate ? { ...p, total_rate: { ...p.total_rate, extracted_before_taxes_fees: Math.round(p.total_rate.extracted_lowest * 0.85) } } : p,
      );
      return json({ ...MADINAH, properties: props });
    }
    return json(MAKKAH);
  });
});
afterEach(() => vi.unstubAllGlobals());

function service() {
  const config = loadConfig({
    SERPAPI_API_KEY: "test-key",
    REAL_PROVIDERS_ENABLED: "true",
    MOCK_MODE: "false",
    DB_PATH: ":memory:",
  });
  const registry = createRegistry(config);
  return { svc: new SearchService(registry, new SqliteStore(openDb(":memory:")), config), registry };
}

const input = baseInput({
  departureStart: "2027-02-15",
  departureEnd: "2027-02-15",
  adults: 2,
  makkahNights: 5,
  madinahNights: 4,
});

describe("package search on the real samples", () => {
  it("without tax evidence: no complete total, but an honest provisional sum", async () => {
    const { svc, registry } = service();
    const out = await svc.searchTrip(input, NOW);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const r = out.response;
    expect(r.results).toHaveLength(0);
    const best = r.partialResults[0];
    expect(best).toBeDefined();
    const sum = (best?.subtotals.flight ?? 0) + (best?.subtotals.makkah ?? 0) + (best?.subtotals.madinah ?? 0);
    expect(best?.provisionalTotalIdrMinor).toBe(sum);
    expect(best?.subtotals.flight).toBe(1531 * 16000);
    expect(best?.priceNotes.join(" ")).toMatch(/pajak/);
    // Etihad lands on 16 Feb: Makkah 16-21, Madinah 21-25, flight home 25 Feb.
    expect(best?.dates).toEqual({
      makkahCheckIn: "2027-02-16",
      makkahCheckOut: "2027-02-21",
      madinahCheckIn: "2027-02-21",
      madinahCheckOut: "2027-02-25",
    });
    // Quota: 1 discovery + 1 re-search for the next-day arrival + 2 hotels.
    const usage = await registry.serpapi?.usage();
    expect(usage?.usedToday).toBe(4);
    expect(flightCalls.some((u) => u.searchParams.get("return_date") === "2027-02-25")).toBe(true);
  });

  it("with tax evidence on both hotels the total is complete and adds up", async () => {
    withTaxEvidence = true;
    const { svc } = service();
    const out = await svc.searchTrip(input, NOW);
    if (!out.ok) throw new Error("search failed");
    const best = out.response.results[0];
    expect(best).toBeDefined();
    expect(best?.tripTotalIdrMinor).toBe(
      (best?.subtotals.flight ?? 0) + (best?.subtotals.makkah ?? 0) + (best?.subtotals.madinah ?? 0),
    );
    expect(best?.priceNotes).toEqual([]);
  });

  it("a second identical search costs no quota (shared cache)", async () => {
    const { svc, registry } = service();
    await svc.searchTrip(input, NOW);
    const before = (await registry.serpapi?.usage())?.usedToday;
    const again = await svc.searchTrip(input, NOW);
    expect(again.ok).toBe(true);
    expect((await registry.serpapi?.usage())?.usedToday).toBe(before);
  });

  it("10 travellers get no flight total and a plain explanation", async () => {
    const { svc } = service();
    const out = await svc.searchTrip({ ...input, adults: 10, rooms: 3 }, NOW);
    if (!out.ok) throw new Error("search failed");
    expect(out.response.results).toHaveLength(0);
    expect(out.response.warnings.join(" ")).toMatch(/9 penumpang/);
    expect(flightCalls).toHaveLength(0);
  });
});
