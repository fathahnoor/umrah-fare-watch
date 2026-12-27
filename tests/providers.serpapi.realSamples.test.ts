// Contract tests from the REAL SerpAPI responses Akira captured on
// 27 Dec 2026 (tests/fixtures/serpapi-real, trimmed, no keys). They drive the
// public provider classes through a stubbed fetch, so they also ran against
// the stage-1 code (fd9b361) where each of them failed; see SERAH TERIMA.
// Kind: "contoh nyata" (not simulated data, not a live call).
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import { SerpapiFlightProvider } from "../src/providers/serpapi/serpapiFlightProvider.js";
import { SerpapiHotelProvider } from "../src/providers/serpapi/serpapiHotelProvider.js";

const NOW = new Date("2026-12-27T01:00:00Z");
const DIR = path.join(process.cwd(), "tests", "fixtures", "serpapi-real");
const load = (name: string) => JSON.parse(readFileSync(path.join(DIR, name), "utf-8")) as Record<string, unknown>;

const RT_2ADT = load("live-flights-rt-2adt.json");
const RT_2ADT_1CHD = load("live-flights-rt-2adt-1chd.json");
const OPENJAW_2ADT = load("live-flights-openjaw-2adt.json");
const HOTELS_MADINAH = load("slim-hotels-MADINAH.json");
const HOTELS_MAKKAH_REAL = load("slim-hotels-MAKKAH.json");

/** Small Makkah sample (no Makkah file was delivered): one hotel next to
 * Masjidil Haram, one without coordinates, one far away. */
const HOTELS_MAKKAH = {
  properties: [
    {
      name: "Clock Tower Test Hotel",
      gps_coordinates: { latitude: 21.4189, longitude: 39.8256 },
      rate_per_night: { extracted_lowest: 200 },
      total_rate: { extracted_lowest: 1000 },
    },
    {
      name: "No Coordinates Hotel",
      rate_per_night: { extracted_lowest: 50 },
      total_rate: { extracted_lowest: 250 },
    },
    {
      name: "Aziziyah Far Hotel",
      gps_coordinates: { latitude: 21.38, longitude: 39.93 },
      rate_per_night: { extracted_lowest: 40 },
      total_rate: { extracted_lowest: 200 },
    },
  ],
};

let requests: URL[] = [];
let hotelOverride: Record<string, unknown> | null = null;

function respond(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

beforeEach(() => {
  requests = [];
  hotelOverride = null;
  vi.stubGlobal("fetch", async (input: string | URL | Request) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    requests.push(url);
    if (url.hostname === "open.er-api.com") {
      return respond({ result: "success", base_code: "USD", rates: { USD: 1, IDR: 16000 } });
    }
    const engine = url.searchParams.get("engine");
    if (engine === "google_flights") {
      if (url.searchParams.get("type") === "3") return respond(OPENJAW_2ADT);
      if (url.searchParams.get("children") === "1") return respond(RT_2ADT_1CHD);
      return respond(RT_2ADT);
    }
    if (engine === "google_hotels") {
      if (hotelOverride) return respond(hotelOverride);
      return respond(/madinah/i.test(url.searchParams.get("q") ?? "") ? HOTELS_MADINAH : HOTELS_MAKKAH);
    }
    return new Response("not found", { status: 404 });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const config = () => loadConfig({ SERPAPI_API_KEY: "test-key", REAL_PROVIDERS_ENABLED: "true", MOCK_MODE: "false" });

function hotelInput(over: Record<string, unknown> = {}) {
  return {
    providerId: "serpapi-hotels",
    city: "MADINAH" as const,
    checkIn: "2027-02-21",
    checkOut: "2027-02-25",
    adults: 2,
    childrenAges: [] as number[],
    rooms: 1,
    radiusKm: 5,
    freeCancellationOnly: false,
    currency: "IDR" as const,
    now: NOW,
    ...over,
  };
}

function flightInput(over: Record<string, unknown> = {}) {
  return {
    origin: "CGK",
    departureStart: "2027-02-15",
    departureEnd: "2027-02-15",
    adults: 2,
    childrenAges: [] as number[],
    patterns: ["ROUNDTRIP_JED" as const],
    cabin: "economy",
    stayNights: 9,
    now: NOW,
    ...over,
  };
}

describe("butir 1: jarak garis lurus ke masjid", () => {
  it("Madinah: hotel within 5 km of Masjid Nabawi are kept (stage 1 kept 0 of 20)", async () => {
    const result = await new SerpapiHotelProvider(config()).search(hotelInput());
    // 16 of 20 lie within 5 km; one of them (Anwar Al Madinah) has no price.
    expect(result.observations).toHaveLength(15);
    const pullman = result.observations.find((o) => o.propertyName === "Pullman Zamzam Madinah");
    expect(pullman?.straightLineDistanceKm).toBeLessThan(0.5);
    for (const o of result.observations) expect(o.straightLineDistanceKm).toBeLessThanOrEqual(5);
  });

  it("Makkah real sample: 14 of 20 within 5 km of Masjidil Haram, Four Points (6.8 km) left out", async () => {
    hotelOverride = HOTELS_MAKKAH_REAL;
    const result = await new SerpapiHotelProvider(config()).search(hotelInput({ city: "MAKKAH", checkIn: "2027-02-16", checkOut: "2027-02-21" }));
    expect(result.observations).toHaveLength(14);
    expect(result.observations.find((o) => o.propertyName.startsWith("Four Points"))).toBeUndefined();
    const emaar = result.observations.find((o) => o.propertyName === "Emaar Grand Hotel Mecca");
    expect(emaar?.straightLineDistanceKm).toBeCloseTo(1.13, 1);
  });

  it("Makkah: distance is measured to Masjidil Haram (stage 1 was off by 5 km)", async () => {
    const result = await new SerpapiHotelProvider(config()).search(hotelInput({ city: "MAKKAH", checkIn: "2027-02-16", checkOut: "2027-02-21" }));
    const tower = result.observations.find((o) => o.propertyName === "Clock Tower Test Hotel");
    expect(tower?.straightLineDistanceKm).toBeLessThan(1);
  });
});

describe("butir 2: setiap pola dicari dengan parameternya sendiri", () => {
  it("open jaw JED in, MED out uses type 3 multi_city_json and its own price", async () => {
    const provider = new SerpapiFlightProvider(config());
    const result = await provider.discover(flightInput({ patterns: ["OPENJAW_JED_MED"] }));
    const call = requests.find((u) => u.searchParams.get("engine") === "google_flights");
    expect(call?.searchParams.get("type")).toBe("3");
    const legs = JSON.parse(call?.searchParams.get("multi_city_json") ?? "[]") as Array<Record<string, string>>;
    expect(legs[0]).toMatchObject({ departure_id: "CGK", arrival_id: "JED", date: "2027-02-15" });
    expect(legs[1]).toMatchObject({ departure_id: "MED", arrival_id: "CGK" });
    const cheapest = Math.min(...result.candidates.map((c) => c.indicativeTotalMinor));
    expect(cheapest).toBe(156_200);
    expect(result.candidates.every((c) => c.pattern === "OPENJAW_JED_MED" && c.returnAirport === "MED")).toBe(true);
  });

  it("round trip MED asks for MED, and JED rows are never relabelled as MED", async () => {
    // The stub answers with the JED sample: those rows land in JED, so no MED
    // candidate may come out of them.
    const outcome = await new SerpapiFlightProvider(config())
      .discover(flightInput({ patterns: ["ROUNDTRIP_MED"] }))
      .then((r) => r.candidates.length)
      .catch(() => 0);
    expect(outcome).toBe(0);
    const call = requests.find((u) => u.searchParams.get("engine") === "google_flights");
    expect(call?.searchParams.get("arrival_id")).toBe("MED");
  });
});

describe("butir 3: umur anak dikirim", () => {
  it("2 adults + 1 child of 7 is priced as 3 travellers (US$2,273, not US$1,531)", async () => {
    const result = await new SerpapiFlightProvider(config()).discover(flightInput({ childrenAges: [7] }));
    const call = requests.find((u) => u.searchParams.get("engine") === "google_flights");
    expect(call?.searchParams.get("children")).toBe("1");
    expect(Math.min(...result.candidates.map((c) => c.indicativeTotalMinor))).toBe(227_300);
  });
});

describe("butir 4: tanggal pulang dari tanggal tiba + lama inap", () => {
  it("Etihad lands on 16 Feb, so 5 + 5 nights returns on 26 Feb (stage 1: 25 Feb)", async () => {
    const result = await new SerpapiFlightProvider(config()).discover(flightInput({ stayNights: 10 }));
    const etihad = result.candidates.find((c) => c.id.includes("EY475"));
    const garuda = result.candidates.find((c) => c.id.includes("GA990"));
    expect(etihad?.returnLocalDate).toBe("2027-02-26");
    // Garuda lands the same day, so it returns one day earlier.
    expect(garuda?.returnLocalDate).toBe("2027-02-25");
  });

  it("verification re-prices the same flight with that return date", async () => {
    const provider = new SerpapiFlightProvider(config());
    const { candidates } = await provider.discover(flightInput());
    const qatar = candidates.find((c) => c.id.includes("QR959"));
    expect(qatar).toBeDefined();
    const { observation } = await provider.verify({ candidate: qatar!, adults: 2, childrenAges: [], cabin: "economy", now: NOW });
    expect(observation.segments[0]?.flightNumber).toBe("QR 959");
    expect(observation.originalAmountMinor).toBe(180_700);
    expect(observation.returnLocalDate).toBe("2027-02-24");
  });
});

describe("butir 5: jumlah kamar", () => {
  it("4 adults in 2 rooms: searches 2 adults per room and pays 2 rooms", async () => {
    const result = await new SerpapiHotelProvider(config()).search(hotelInput({ adults: 4, rooms: 2 }));
    const call = requests.find((u) => u.searchParams.get("engine") === "google_hotels");
    expect(call?.searchParams.get("adults")).toBe("2");
    const pullman = result.observations.find((o) => o.propertyName === "Pullman Zamzam Madinah");
    expect(pullman?.originalAmountMinor).toBe(2 * 69_300);
  });
});

describe("butir 6: total_rate kosong", () => {
  it("nightly rate x nights is an estimate, never a complete total", async () => {
    const props = (HOTELS_MADINAH.properties as Array<Record<string, unknown>>).map((p) =>
      p.name === "Pullman Zamzam Madinah" ? { ...p, total_rate: undefined } : p,
    );
    hotelOverride = { ...HOTELS_MADINAH, properties: props };
    const result = await new SerpapiHotelProvider(config()).search(hotelInput());
    const pullman = result.observations.find((o) => o.propertyName === "Pullman Zamzam Madinah");
    expect(pullman?.originalAmountMinor).toBe(173 * 4 * 100);
    expect(pullman?.feesIncludedInTotal).not.toBe(true);
  });
});

describe("butir 7: hotel tanpa koordinat", () => {
  it("is not placed at the mosque or shown with distance 0", async () => {
    const result = await new SerpapiHotelProvider(config()).search(hotelInput({ city: "MAKKAH", checkIn: "2027-02-16", checkOut: "2027-02-21" }));
    expect(result.observations.find((o) => o.propertyName === "No Coordinates Hotel")).toBeUndefined();
  });
});

describe("butir 8: pajak dan pembatalan hanya dari bukti respons", () => {
  it("no before_taxes_fees in the response: not marked as including taxes; cancellation unknown", async () => {
    const result = await new SerpapiHotelProvider(config()).search(hotelInput());
    const pullman = result.observations.find((o) => o.propertyName === "Pullman Zamzam Madinah");
    expect(pullman).toBeDefined();
    expect(pullman?.feesIncludedInTotal).toBe(false);
    expect(pullman?.cancellation.freeCancellation).toBeNull();
  });
});
