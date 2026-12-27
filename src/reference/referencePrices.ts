// Dated reference prices: a scheduled job prices a few popular routes with
// the same SearchService and publishes the result as JSON next to the Pages
// site. The page labels them "Harga acuan, dicek pada ..." and never calls
// them real-time.
import type { AppConfig } from "../configCore.js";
import { addDays } from "../domain/dates.js";
import type { ItineraryPattern, TripPlanSummary } from "../domain/types.js";
import { createRegistry } from "../providers/registry.js";
import { SearchService } from "../services/searchService.js";
import type { ObservationStore } from "../store/repositories.js";

export interface ReferenceScenario {
  id: string;
  label: string;
  origin: string;
  departureOffsetDays?: number;
  departureDate?: string;
  adults: number;
  childrenAges: number[];
  rooms: number;
  makkahNights: number;
  madinahNights: number;
  pattern: ItineraryPattern;
}

export interface ReferenceRoutesFile {
  maxSearches: number;
  scenarios: ReferenceScenario[];
}

export interface ReferenceItem {
  id: string;
  label: string;
  origin: string;
  departureDate: string;
  travellers: { adults: number; children: number; rooms: number };
  nights: { makkah: number; madinah: number };
  pattern: ItineraryPattern;
  checkedAt: string | null;
  status: "LENGKAP" | "SEMENTARA" | "TIDAK_ADA_HARGA";
  totalIdrMinor: number | null;
  perPersonIdrMinor: number | null;
  parts: { flight: number | null; makkah: number | null; madinah: number | null };
  airline: string | null;
  makkahHotel: { name: string; distanceKm: number } | null;
  madinahHotel: { name: string; distanceKm: number } | null;
  notes: string[];
}

export interface ReferenceFile {
  schema: "ufw-reference-v1";
  label: string;
  generatedAt: string;
  source: string;
  searchesUsed: number;
  maxSearches: number;
  items: ReferenceItem[];
}

export const REFERENCE_LABEL = "Harga acuan, dicek pada waktu yang tertulis. Bukan harga real-time.";

class NullStore implements ObservationStore {
  saveFlightObservation(): void {}
  saveHotelObservation(): void {}
  saveTripPlan(): void {}
  getTripPlan(): null {
    return null;
  }
  close(): void {}
}

function itemFrom(s: ReferenceScenario, departureDate: string, plan: TripPlanSummary | undefined, warnings: string[]): ReferenceItem {
  const base = {
    id: s.id,
    label: s.label,
    origin: s.origin,
    departureDate,
    travellers: { adults: s.adults, children: s.childrenAges.length, rooms: s.rooms },
    nights: { makkah: s.makkahNights, madinah: s.madinahNights },
    pattern: s.pattern,
  };
  if (!plan) {
    return {
      ...base,
      checkedAt: null,
      status: "TIDAK_ADA_HARGA",
      totalIdrMinor: null,
      perPersonIdrMinor: null,
      parts: { flight: null, makkah: null, madinah: null },
      airline: null,
      makkahHotel: null,
      madinahHotel: null,
      notes: warnings.slice(0, 3),
    };
  }
  const complete = plan.tripTotalIdrMinor != null;
  const total = plan.tripTotalIdrMinor ?? plan.provisionalTotalIdrMinor;
  const pax = s.adults + s.childrenAges.length;
  return {
    ...base,
    checkedAt: plan.pricesCheckedAt,
    status: complete ? "LENGKAP" : total != null ? "SEMENTARA" : "TIDAK_ADA_HARGA",
    totalIdrMinor: total,
    perPersonIdrMinor: total != null ? Math.round(total / pax) : null,
    parts: { ...plan.subtotals },
    airline: plan.flight.airline,
    makkahHotel: plan.makkahHotel ? { name: plan.makkahHotel.propertyName, distanceKm: plan.makkahHotel.straightLineDistanceKm } : null,
    madinahHotel: plan.madinahHotel ? { name: plan.madinahHotel.propertyName, distanceKm: plan.madinahHotel.straightLineDistanceKm } : null,
    notes: plan.priceNotes,
  };
}

/** Run every scenario within `maxSearches` real SerpAPI searches. */
export async function buildReferencePrices(
  routes: ReferenceRoutesFile,
  config: AppConfig,
  now: Date,
): Promise<ReferenceFile> {
  const max = Math.max(1, Math.min(routes.maxSearches, 30));
  // The job's own budget: a hard stop at maxSearches real calls.
  const registry = createRegistry({ ...config, serpapiDailyLimit: max, serpapiMonthlyLimit: max });
  const search = new SearchService(registry, new NullStore(), { ...config, realProviderVerifyCap: 1 });
  const items: ReferenceItem[] = [];
  for (const s of routes.scenarios) {
    const departureDate = s.departureDate ?? addDays(now.toISOString().slice(0, 10), s.departureOffsetDays ?? 45);
    const out = await search.searchTrip(
      {
        origins: [s.origin],
        departureStart: departureDate,
        departureEnd: departureDate,
        adults: s.adults,
        childrenAges: s.childrenAges,
        rooms: s.rooms,
        makkahNights: s.makkahNights,
        madinahNights: s.madinahNights,
        patterns: [s.pattern],
        cityOrder: "AUTO",
        cabin: "economy",
        makkahRadiusKm: 5,
        madinahRadiusKm: 5,
        freeCancellationOnly: false,
        currency: "IDR",
      },
      now,
    );
    if (!out.ok) {
      items.push(itemFrom(s, departureDate, undefined, out.issues.map((i) => i.message)));
      continue;
    }
    const plan = out.response.results[0] ?? out.response.partialResults.find((p) => p.provisionalTotalIdrMinor != null);
    items.push(itemFrom(s, departureDate, plan, out.response.warnings));
  }
  const usage = registry.serpapi ? await registry.serpapi.usage() : null;
  return {
    schema: "ufw-reference-v1",
    label: REFERENCE_LABEL,
    generatedAt: now.toISOString(),
    source: "Google Flights dan Google Hotels lewat SerpAPI",
    searchesUsed: usage?.usedToday ?? 0,
    maxSearches: max,
    items,
  };
}

/** Shape check used by the Pages build before publishing the file. */
export function isReferenceFile(value: unknown): value is ReferenceFile {
  const v = value as ReferenceFile;
  return (
    v != null &&
    v.schema === "ufw-reference-v1" &&
    typeof v.generatedAt === "string" &&
    Array.isArray(v.items) &&
    v.items.length <= 50 &&
    v.items.every((i) => typeof i.id === "string" && typeof i.departureDate === "string")
  );
}
