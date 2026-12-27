// Live test for the owner or Akira (Duet has no key). One command, at most
// 6 real SerpAPI searches, prints time, source, amounts and a recomputed
// total. The key is read from SERPAPI_API_KEY and is never printed.
// Usage: SERPAPI_API_KEY=... npm run live-test   (Windows: set SERPAPI_API_KEY=... lalu npm run live-test)
import { buildConfig } from "../src/configCore.js";
import { addDays } from "../src/domain/dates.js";
import { createRegistry } from "../src/providers/registry.js";
import { SearchService } from "../src/services/searchService.js";
import type { ObservationStore } from "../src/store/repositories.js";

const MAX_SEARCHES = 6;
const key = (process.env.SERPAPI_API_KEY ?? "").trim();
if (key === "") {
  console.error("SERPAPI_API_KEY belum diisi. Uji live tidak dijalankan.");
  process.exit(2);
}
const departure = process.env.UFW_LIVE_DATE ?? addDays(new Date().toISOString().slice(0, 10), 50);
const config = buildConfig({
  SERPAPI_API_KEY: key,
  REAL_PROVIDERS_ENABLED: "true",
  MOCK_MODE: "false",
  FX_API_KEY: process.env.FX_API_KEY,
  SERPAPI_DAILY_LIMIT: String(MAX_SEARCHES),
  SERPAPI_MONTHLY_LIMIT: "0",
  REAL_PROVIDER_VERIFY_CAP: "1",
});
const store: ObservationStore = {
  saveFlightObservation() {},
  saveHotelObservation() {},
  saveTripPlan() {},
  getTripPlan: () => null,
  close() {},
};
const registry = createRegistry(config);
const service = new SearchService(registry, store, config);
const rupiah = (minor: number | null) => (minor == null ? "-" : `Rp${minor.toLocaleString("id-ID")}`);
const mask = (text: string) => text.split(key).join("[kunci disembunyikan]");

async function run(label: string, patterns: Array<"ROUNDTRIP_JED" | "OPENJAW_JED_MED">, childrenAges: number[]) {
  const started = new Date();
  const out = await service.searchTrip(
    {
      origins: ["CGK"],
      departureStart: departure,
      departureEnd: departure,
      adults: 2,
      childrenAges,
      rooms: 1,
      makkahNights: 5,
      madinahNights: 4,
      patterns,
      cityOrder: "AUTO",
      cabin: "economy",
      makkahRadiusKm: 5,
      madinahRadiusKm: 5,
      freeCancellationOnly: false,
      currency: "IDR",
    },
    started,
  );
  console.log(`\n== ${label} (mulai ${started.toISOString()}) ==`);
  if (!out.ok) {
    console.log("Input ditolak:", out.issues.map((i) => i.message).join("; "));
    return;
  }
  const r = out.response;
  for (const w of r.warnings) console.log(`catatan: ${mask(w)}`);
  const plan = r.results[0] ?? r.partialResults[0];
  if (!plan) {
    console.log("Tidak ada kombinasi.");
    return;
  }
  const { flight, makkah, madinah } = plan.subtotals;
  const recomputed = [flight, makkah, madinah].every((v) => v != null) ? (flight ?? 0) + (makkah ?? 0) + (madinah ?? 0) : null;
  const shown = plan.tripTotalIdrMinor ?? plan.provisionalTotalIdrMinor;
  console.log(`sumber: ${plan.flight.providerId} + ${plan.makkahHotel?.providerId ?? "-"} (Google Flights/Hotels lewat SerpAPI)`);
  console.log(`harga dicek: ${plan.pricesCheckedAt}`);
  console.log(`pola: ${plan.pattern}, maskapai: ${plan.flight.airline}, pulang dari ${plan.flight.airports.returnAirport}`);
  console.log(`tanggal: Makkah ${plan.dates.makkahCheckIn} s/d ${plan.dates.makkahCheckOut}, Madinah ${plan.dates.madinahCheckIn} s/d ${plan.dates.madinahCheckOut}`);
  console.log(`tiket: ${rupiah(flight)}`);
  console.log(`hotel Makkah: ${rupiah(makkah)} ${plan.makkahHotel ? `(${plan.makkahHotel.propertyName}, ${plan.makkahHotel.straightLineDistanceKm} km garis lurus)` : ""}`);
  console.log(`hotel Madinah: ${rupiah(madinah)} ${plan.madinahHotel ? `(${plan.madinahHotel.propertyName}, ${plan.madinahHotel.straightLineDistanceKm} km garis lurus)` : ""}`);
  console.log(`total ditampilkan: ${rupiah(shown)} (${plan.tripTotalIdrMinor != null ? "lengkap" : "sementara"})`);
  console.log(
    recomputed == null
      ? "hitung ulang: tidak bisa, ada bagian tanpa harga (tidak ada total)"
      : `hitung ulang tiket + Makkah + Madinah: ${rupiah(recomputed)} -> ${recomputed === shown ? "COCOK" : "TIDAK COCOK"}`,
  );
  for (const n of plan.priceNotes) console.log(`kenapa belum lengkap: ${n}`);
}

try {
  // Same party and dates in both runs, so the hotel searches of run 2 come
  // from the cache: about 4 + 2 searches.
  await run("Uji 1: CGK pulang-pergi JED, 2 dewasa + 1 anak 7 tahun", ["ROUNDTRIP_JED"], [7]);
  await run("Uji 2: CGK masuk JED pulang MED, 2 dewasa + 1 anak 7 tahun", ["OPENJAW_JED_MED"], [7]);
} catch (error) {
  console.error("Uji live berhenti:", mask(error instanceof Error ? error.message : String(error)));
}
const usage = registry.serpapi ? await registry.serpapi.usage() : null;
console.log(`\npencarian SerpAPI terpakai: ${usage?.usedToday ?? 0} dari maksimal ${MAX_SEARCHES} (dari cache: ${usage?.cacheHits ?? 0})`);
