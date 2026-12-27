// Perbandingan skenario jamaah dan travel (src/ui/public/compare.js).
// Fungsi murni dimuat lewat vm, input berasal dari respons mock deterministik.
import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import type { TripSearchResponse } from "../src/domain/types.js";
import { TEST_NOW, baseInput, createTestContext } from "./helpers.js";

type Compare = Record<string, any>;
let C: Compare;

function loadCompare(): Compare {
  const ctx: Record<string, unknown> = {};
  vm.createContext(ctx);
  vm.runInContext(readFileSync(path.resolve("src/ui/public/compare.js"), "utf8"), ctx);
  return ctx.UFWCompare as Compare;
}

async function search(overrides = {}): Promise<TripSearchResponse> {
  const { service } = createTestContext();
  const out = await service.searchTrip(baseInput(overrides), TEST_NOW);
  if (!out.ok) throw new Error(JSON.stringify(out.issues));
  return out.response;
}

beforeAll(() => {
  C = loadCompare();
});

describe("skenario dari hasil pencarian", () => {
  it("menyalin angka tanpa penghitungan ganda dan menandai demo", async () => {
    const res = await search({ adults: 2, rooms: 1 });
    const plan = res.results[0]!;
    const s = C.scenarioFromPlan(res, plan, TEST_NOW.toISOString());
    expect(s.dataKind).toBe("DEMO");
    expect(s.pax).toBe(2);
    expect(s.makkahNights).toBe(5);
    expect(s.madinahNights).toBe(4);
    expect(s.flightIdrMinor + s.makkahIdrMinor + s.madinahIdrMinor).toBe(s.totalIdrMinor);
    expect(s.perPersonIdrMinor).toBe(plan.perPersonEquivalentIdrMinor);
    expect(s.complete).toBe(true);
    expect(JSON.stringify(s)).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}|email|password|token/i);
  });

  it("rombongan besar dan kamar padat diberi catatan, bukan jaminan grup", async () => {
    const res = await search({ adults: 12, rooms: 2 });
    const plan = res.results[0] ?? res.partialResults[0];
    expect(plan).toBeTruthy();
    const s = C.scenarioFromPlan(res, plan, TEST_NOW.toISOString());
    expect(s.caveats.join(" ")).toMatch(/harga per kursi tidak menjamin ketersediaan grup/);
    expect(s.caveats.join(" ")).toMatch(/orang per kamar/);
  });

  it("harga yang sudah lewat masa berlaku ditandai perlu cek ulang", async () => {
    const res = await search();
    const later = new Date(TEST_NOW.getTime() + 30 * 86400000).toISOString();
    const s = C.scenarioFromPlan(res, res.results[0], later);
    expect(s.caveats.join(" ")).toMatch(/cek ulang/);
  });

  it("jenis data: LIVE, ESTIMASI, DEMO, TIDAK_TERSEDIA", () => {
    expect(C.dataKindFromProviders([{ id: "a", mode: "LIVE", enabled: true }, { id: "m", mode: "MOCK", enabled: true }])).toBe("LIVE");
    expect(C.dataKindFromProviders([{ id: "a", mode: "INDICATIVE", enabled: true }])).toBe("ESTIMASI");
    expect(C.dataKindFromProviders([{ id: "a", mode: "LIVE", enabled: false }])).toBe("TIDAK_TERSEDIA");
    expect(C.dataKindFromProviders([{ id: "m", mode: "MOCK", enabled: true }])).toBe("DEMO");
  });
});

describe("peringkat dan harga parsial", () => {
  it("skenario belum lengkap tidak pernah diurutkan sebagai termurah", () => {
    const partial = { id: "p", complete: false, totalIdrMinor: null, perPersonIdrMinor: null, flightIdrMinor: 1 };
    const a = { id: "a", complete: true, totalIdrMinor: 40_000_000, perPersonIdrMinor: 20_000_000 };
    const b = { id: "b", complete: true, totalIdrMinor: 90_000_000, perPersonIdrMinor: 18_000_000 };
    const ranked = C.rankScenarios([partial, a, b]);
    expect(ranked.map((s: { id: string }) => s.id)).toEqual(["b", "a", "p"]);
    expect(ranked[0].rank).toBe(1);
    expect(ranked[1].deltaPerPersonIdrMinor).toBe(2_000_000);
    expect(ranked[2].rank).toBeNull();
  });

  it("addScenario mengganti duplikat dan membatasi jumlah", () => {
    let list: unknown[] = [];
    for (let i = 0; i < 20; i += 1) list = C.addScenario(list, { id: `s${i}` });
    list = C.addScenario(list, { id: "s19" });
    expect(list.length).toBe(C.MAX_SCENARIOS);
    expect((list as Array<{ id: string }>).filter((s) => s.id === "s19").length).toBe(1);
  });
});

describe("geser tanggal: hemat setelah biaya hotel", () => {
  it("membandingkan total lengkap, bukan hanya tiket", () => {
    const base = { complete: true, adults: 2, children: 0, rooms: 1, makkahNights: 5, madinahNights: 4, pax: 2 };
    const insights = C.dateShiftInsights([
      { ...base, id: "x", departureDate: "2029-12-01", totalIdrMinor: 50_000_000, flightIdrMinor: 20_000_000, makkahIdrMinor: 18_000_000, madinahIdrMinor: 12_000_000 },
      { ...base, id: "y", departureDate: "2029-12-05", totalIdrMinor: 47_000_000, flightIdrMinor: 22_000_000, makkahIdrMinor: 15_000_000, madinahIdrMinor: 10_000_000 },
    ]);
    expect(insights).toHaveLength(1);
    expect(insights[0].cheapestDate).toBe("2029-12-05");
    expect(insights[0].totalSavingIdrMinor).toBe(3_000_000);
    expect(insights[0].flightDeltaIdrMinor).toBe(-2_000_000);
    expect(insights[0].hotelDeltaIdrMinor).toBe(5_000_000);
  });

  it("komposisi berbeda tidak dibandingkan sebagai geser tanggal", () => {
    const one = { complete: true, adults: 2, children: 0, rooms: 1, makkahNights: 5, madinahNights: 4, departureDate: "2029-12-01", totalIdrMinor: 1 };
    const two = { ...one, rooms: 2, departureDate: "2029-12-02" };
    expect(C.dateShiftInsights([one, two])).toHaveLength(0);
  });
});

describe("ekspor tanpa data pribadi", () => {
  it("CSV memiliki header tetap dan menahan injeksi formula", () => {
    const csv: string = C.toCsv([
      { id: "a", complete: true, totalIdrMinor: 1000, perPersonIdrMinor: 500, airline: "=HYPERLINK(1)", caveats: ["a, b"] },
    ]);
    const [header, row] = csv.trim().split("\n");
    expect(header!.split(",")[0]).toBe("peringkat");
    expect(header).toContain("per_orang_idr");
    expect(row).toContain("'=HYPERLINK(1)");
    expect(row).toContain('"a, b"');
  });

  it("JSON bertanda format dan catatan batas grup", () => {
    const json = JSON.parse(C.toJson([]));
    expect(json.format).toBe("umrah-fare-watch/perbandingan@1");
    expect(json.catatan).toMatch(/bukan jaminan ketersediaan grup/);
  });
});
