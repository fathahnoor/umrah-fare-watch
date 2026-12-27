// SerpAPI Google Hotels adapter (M7 replacement for Duffel Stays, which does
// not accept Indonesian registrations). Role: hotel prices for Makkah and
// Madinah from Google Hotels, with links for handoff.
//
// Rules proven against the real response of 27 Dec 2026 (slim-hotels-MADINAH):
// - Distance is a straight line to Masjidil Haram or Masjid Nabawi
//   (domain/geo.ts). A hotel without coordinates has an unknown distance and is
//   never placed at the mosque.
// - Google Hotels has no rooms parameter: a result prices ONE room for the
//   guests sent. The party is split over the rooms (domain/occupancy.ts), each
//   distinct occupancy is searched once and multiplied by its room count.
// - total_rate is the whole stay for one room. When it is missing the nightly
//   rate times nights is only an estimate and never a complete total.
// - Taxes and fees count as included only when the response itself carries
//   extracted_before_taxes_fees. Cancellation is known only from the
//   free_cancellation flag of the matching price entry.
import type { AppConfig } from "../../config.js";
import { addDays, todayLocalDate } from "../../domain/dates.js";
import { distanceToHaramKm } from "../../domain/geo.js";
import { MOCK_HOTEL_FRONTIER_DAYS } from "../../domain/horizons.js";
import { normalizeToIdrMinor } from "../../domain/money.js";
import { splitRooms, type RoomGroup } from "../../domain/occupancy.js";
import { getLiveFxSnapshot, mockFxSnapshot } from "../fx.js";
import type { FxSnapshot } from "../../domain/types.js";
import { ProviderError, type HotelFrontier, type HotelProvider, type HotelSearchInput, type HotelSearchResult, type ProviderHealthSnapshot } from "../types.js";
import type { ErrorCategory, HotelObservation, ProviderMode } from "../../domain/types.js";
import { SerpapiClient, type SerpapiParams } from "./serpapiClient.js";

export const SERPAPI_HOTEL_ADAPTER_VERSION = "serpapi-hotels-v2";
export const SERPAPI_HOTEL_PROVIDER_ID = "serpapi-hotels";
const OFFER_TTL_MS = 6 * 3_600_000;

export { straightLineKm } from "../../domain/geo.js";

interface GoogleRate {
  lowest?: string;
  extracted_lowest?: number;
  before_taxes_fees?: string;
  extracted_before_taxes_fees?: number;
}

export interface GoogleHotelsPriceEntry {
  source?: string;
  num_guests?: number;
  rate_per_night?: GoogleRate;
  total_rate?: GoogleRate;
  free_cancellation?: boolean;
  free_cancellation_until_date?: string;
  free_cancellation_until_time?: string;
  [key: string]: unknown;
}

export interface GoogleHotelsProperty {
  type?: string;
  name?: string;
  property_token?: string;
  gps_coordinates?: { latitude?: number; longitude?: number };
  overall_rating?: number;
  reviews?: number;
  hotel_class?: string;
  extracted_hotel_class?: number;
  total_rate?: GoogleRate;
  rate_per_night?: GoogleRate;
  prices?: GoogleHotelsPriceEntry[];
  link?: string;
  [key: string]: unknown;
}

export interface GoogleHotelsPayload {
  properties?: GoogleHotelsProperty[];
  [key: string]: unknown;
}

/** One search per distinct room occupancy. */
export interface HotelGroupPayload {
  group: RoomGroup;
  payload: GoogleHotelsPayload;
  fetchedAt: string;
}

export interface HotelMappingResult {
  observations: HotelObservation[];
  /** Properties dropped because the response gave no coordinates. */
  unknownDistance: number;
  /** Properties dropped because no price was given. */
  noPrice: number;
  /** Properties dropped because they were outside the radius. */
  outsideRadius: number;
  /** Properties dropped because not every room occupancy had a price. */
  missingForSomeRooms: number;
}

/** Fields the adapter reads; everything else is dropped before caching. */
export function slimHotelsPayload(raw: unknown): GoogleHotelsPayload {
  const p = (raw ?? {}) as GoogleHotelsPayload;
  const rate = (r: GoogleRate | undefined): GoogleRate | undefined =>
    r ? { extracted_lowest: r.extracted_lowest, extracted_before_taxes_fees: r.extracted_before_taxes_fees } : undefined;
  return {
    properties: (p.properties ?? []).map((prop) => ({
      type: prop.type,
      name: prop.name,
      property_token: prop.property_token,
      gps_coordinates: prop.gps_coordinates,
      overall_rating: prop.overall_rating,
      extracted_hotel_class: prop.extracted_hotel_class,
      link: prop.link,
      total_rate: rate(prop.total_rate),
      rate_per_night: rate(prop.rate_per_night),
      prices: (prop.prices ?? []).map((e) => ({
        source: e.source,
        rate_per_night: rate(e.rate_per_night),
        free_cancellation: e.free_cancellation,
        free_cancellation_until_date: e.free_cancellation_until_date,
        free_cancellation_until_time: e.free_cancellation_until_time,
      })),
    })),
  };
}

/** Search parameters for one room of the given occupancy. */
export function hotelQueryParams(input: HotelSearchInput, group: RoomGroup): SerpapiParams {
  const params: SerpapiParams = {
    engine: "google_hotels",
    q: input.city === "MAKKAH" ? "Hotels near Masjid al-Haram Makkah" : "Hotels near Masjid an-Nabawi Madinah",
    check_in_date: input.checkIn,
    check_out_date: input.checkOut,
    adults: group.adults,
    currency: "USD",
    gl: "id",
    hl: "en",
  };
  if (group.childrenAges.length > 0) {
    params.children = group.childrenAges.length;
    // Google Hotels accepts ages 1 to 17; a child under 1 counts as 1.
    params.children_ages = group.childrenAges.map((age) => Math.min(17, Math.max(1, age))).join(",");
  }
  if (input.freeCancellationOnly) {
    params.free_cancellation = "true";
  }
  return params;
}

function nightsBetween(checkIn: string, checkOut: string): number {
  return Math.max(
    1,
    Math.round(
      (new Date(`${checkOut}T00:00:00Z`).getTime() - new Date(`${checkIn}T00:00:00Z`).getTime()) / 86_400_000,
    ),
  );
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

interface RoomPrice {
  /** Whole stay for one room, USD major units. */
  stayUsd: number;
  basis: "TOTAL_STAY" | "NIGHTLY_TIMES_NIGHTS";
  /** Stay price before taxes and fees when the response states it. */
  beforeTaxesUsd: number | null;
  freeCancellation: boolean | null;
  cancellationText: string | null;
}

function roomPrice(prop: GoogleHotelsProperty, nights: number): RoomPrice | null {
  const total = finiteNumber(prop.total_rate?.extracted_lowest);
  const nightly = finiteNumber(prop.rate_per_night?.extracted_lowest);
  let stayUsd: number;
  let basis: RoomPrice["basis"];
  let beforeTaxesUsd: number | null = null;
  if (total != null) {
    stayUsd = total;
    basis = "TOTAL_STAY";
    beforeTaxesUsd = finiteNumber(prop.total_rate?.extracted_before_taxes_fees);
  } else if (nightly != null) {
    stayUsd = nightly * nights;
    basis = "NIGHTLY_TIMES_NIGHTS";
    const nightlyBefore = finiteNumber(prop.rate_per_night?.extracted_before_taxes_fees);
    beforeTaxesUsd = nightlyBefore != null ? nightlyBefore * nights : null;
  } else {
    return null;
  }
  if (beforeTaxesUsd != null && beforeTaxesUsd > stayUsd) {
    beforeTaxesUsd = null; // inconsistent: no evidence
  }
  // Cancellation: only the price entry that matches the lowest rate counts.
  let freeCancellation: boolean | null = null;
  let cancellationText: string | null = null;
  const lowestNightly = nightly;
  const match = (prop.prices ?? []).find(
    (p) => lowestNightly != null && finiteNumber(p.rate_per_night?.extracted_lowest) === lowestNightly,
  );
  if (match && typeof match.free_cancellation === "boolean") {
    freeCancellation = match.free_cancellation;
    if (match.free_cancellation) {
      const until = [match.free_cancellation_until_date, match.free_cancellation_until_time].filter(Boolean).join(" ");
      cancellationText = until !== "" ? `Bisa batal gratis sampai ${until} (menurut ${match.source ?? "sumber"})` : `Bisa batal gratis (menurut ${match.source ?? "sumber"})`;
    } else {
      cancellationText = `Tidak bisa batal gratis (menurut ${match.source ?? "sumber"})`;
    }
  }
  return { stayUsd, basis, beforeTaxesUsd, freeCancellation, cancellationText };
}

function propertyKey(prop: GoogleHotelsProperty): string | null {
  if (prop.property_token && prop.property_token.trim() !== "") return `t:${prop.property_token}`;
  if (prop.name && prop.name.trim() !== "") return `n:${prop.name.trim().toLowerCase()}`;
  return null;
}

/**
 * Pure mapping of one or more room-occupancy searches into hotel observations
 * for the whole party. Contract tests run it offline on real samples.
 */
export function mapGoogleHotelsGroups(
  groups: HotelGroupPayload[],
  input: HotelSearchInput,
  fx: FxSnapshot | null = mockFxSnapshot("USD", input.now.toISOString()),
): HotelMappingResult {
  const result: HotelMappingResult = { observations: [], unknownDistance: 0, noPrice: 0, outsideRadius: 0, missingForSomeRooms: 0 };
  if (groups.length === 0) return result;
  const nights = nightsBetween(input.checkIn, input.checkOut);
  // Oldest fetch time is the honest age of a combined price.
  const fetchedAt = groups.map((g) => g.fetchedAt).sort()[0] as string;
  const perGroup = groups.map((g) => {
    const byKey = new Map<string, { prop: GoogleHotelsProperty; price: RoomPrice | null }>();
    for (const prop of g.payload.properties ?? []) {
      const key = propertyKey(prop);
      if (key == null || byKey.has(key)) continue;
      byKey.set(key, { prop, price: roomPrice(prop, nights) });
    }
    return byKey;
  });
  const first = perGroup[0] as Map<string, { prop: GoogleHotelsProperty; price: RoomPrice | null }>;
  for (const [key, { prop }] of first) {
    const parts = groups.map((g, i) => ({ group: g.group, hit: perGroup[i]?.get(key) }));
    if (parts.some((p) => p.hit == null)) {
      result.missingForSomeRooms += 1;
      continue;
    }
    if (parts.some((p) => p.hit?.price == null)) {
      result.noPrice += 1;
      continue;
    }
    const distance = distanceToHaramKm(input.city, prop.gps_coordinates?.latitude, prop.gps_coordinates?.longitude);
    if (distance == null) {
      result.unknownDistance += 1;
      continue;
    }
    if (distance > input.radiusKm) {
      result.outsideRadius += 1;
      continue;
    }
    let totalUsd = 0;
    let beforeUsd: number | null = 0;
    let derived = false;
    let freeCancellation: boolean | null = true;
    const cancellationTexts: string[] = [];
    for (const part of parts) {
      const price = part.hit?.price as RoomPrice;
      totalUsd += price.stayUsd * part.group.count;
      beforeUsd = beforeUsd != null && price.beforeTaxesUsd != null ? beforeUsd + price.beforeTaxesUsd * part.group.count : null;
      derived = derived || price.basis === "NIGHTLY_TIMES_NIGHTS";
      if (price.freeCancellation === false) freeCancellation = false;
      else if (price.freeCancellation == null && freeCancellation !== false) freeCancellation = null;
      if (price.cancellationText) cancellationTexts.push(price.cancellationText);
    }
    const feesKnown = beforeUsd != null && !derived;
    const totalMinor = Math.round(totalUsd * 100);
    const taxMinor = feesKnown ? Math.round((totalUsd - (beforeUsd as number)) * 100) : null;
    const roomText = groups
      .map((g) => `${g.group.count} kamar untuk ${g.group.adults} dewasa${g.group.childrenAges.length > 0 ? ` dan ${g.group.childrenAges.length} anak` : ""}`)
      .join(", ");
    const token = prop.property_token ?? prop.name ?? "unknown";
    result.observations.push({
      id: `serpapi-hotels|${input.city}|${token}|${input.checkIn}|${input.checkOut}|${input.rooms}|${fetchedAt}`,
      providerId: SERPAPI_HOTEL_PROVIDER_ID,
      providerOfferId: token,
      propertyId: token,
      propertyName: prop.name && prop.name.trim() !== "" ? prop.name : "Hotel (Google Hotels)",
      city: input.city,
      checkInLocalDate: input.checkIn,
      checkOutLocalDate: input.checkOut,
      nights,
      adults: input.adults,
      childrenAges: input.childrenAges,
      rooms: input.rooms,
      radiusKm: input.radiusKm,
      freeCancellationOnly: input.freeCancellationOnly,
      roomName: roomText,
      rateName: derived
        ? `Perkiraan: harga per malam x ${nights} malam (sumber tidak memberi total menginap)`
        : `Harga menginap ${nights} malam dari Google Hotels`,
      boardType: "Belum diketahui",
      originalAmountMinor: totalMinor,
      originalCurrency: "USD",
      taxAmountMinor: taxMinor,
      mandatoryFeeAmountMinor: taxMinor,
      dueNowAmountMinor: null,
      // Payment terms are unknown for Google Hotels results; never guess.
      dueAtPropertyAmountMinor: null,
      normalizedIdrAmountMinor: fx ? normalizeToIdrMinor(totalMinor, "USD", fx.rateIdrPerMajor) : null,
      fxRate: fx?.rateIdrPerMajor ?? null,
      fxObservedAt: fx?.observedAt ?? null,
      priceCompleteness: !feesKnown ? "PARTIAL_FEES_UNKNOWN" : fx ? "COMPLETE" : "PARTIAL_FX_MISSING",
      verificationStatus: "LIVE_VERIFIED",
      availabilityState: "HAS_RESULT",
      straightLineDistanceKm: Math.round(distance * 100) / 100,
      observedAt: fetchedAt,
      expiresAt: new Date(new Date(fetchedAt).getTime() + OFFER_TTL_MS).toISOString(),
      cancellation: {
        freeCancellation,
        deadlineLocalDate: null,
        description: cancellationTexts.length > 0 ? cancellationTexts.join("; ") : "Belum diketahui, cek di situs pemesanan",
      },
      payment: { dueNow: false, dueAtProperty: false, description: "Cara bayar belum diketahui, cek di situs pemesanan" },
      bookingUrl: prop.link ?? null,
      feesIncludedInTotal: feesKnown,
    });
  }
  result.observations.sort((a, b) => a.originalAmountMinor - b.originalAmountMinor);
  return result;
}

/** Single-search mapping kept for callers with one room occupancy. */
export function mapGoogleHotelsPayload(
  payload: GoogleHotelsPayload,
  input: HotelSearchInput,
  now: Date,
  fx: FxSnapshot = mockFxSnapshot("USD", now.toISOString()),
): HotelObservation[] {
  const groups = splitRooms(input.adults, input.childrenAges, input.rooms);
  if (groups.length !== 1) {
    throw new Error("mapGoogleHotelsPayload needs one room occupancy; use mapGoogleHotelsGroups");
  }
  return mapGoogleHotelsGroups(
    [{ group: groups[0] as RoomGroup, payload, fetchedAt: now.toISOString() }],
    { ...input, now },
    fx,
  ).observations;
}

export class SerpapiHotelProvider implements HotelProvider {
  readonly id = SERPAPI_HOTEL_PROVIDER_ID;
  readonly mode: ProviderMode = "LIVE";
  readonly enabled: boolean;
  private readonly config: AppConfig;
  private readonly client: SerpapiClient;
  private readonly frontierDays: number;
  private calls = 0;
  private failures = 0;
  private lastSuccessAt: string | null = null;
  private lastFailureCategory: ErrorCategory | null = null;

  constructor(config: AppConfig, client?: SerpapiClient) {
    this.config = config;
    this.enabled = config.realProvidersEnabled && config.serpapiKey != null;
    this.client = client ?? new SerpapiClient(config.serpapiKey);
    this.frontierDays = config.mockHotelFrontierDays ?? MOCK_HOTEL_FRONTIER_DAYS;
  }

  private fail(error: unknown): never {
    this.failures += 1;
    this.lastFailureCategory = error instanceof ProviderError ? error.category : "PROVIDER_UNAVAILABLE";
    throw error;
  }

  async getFrontier(now: Date): Promise<HotelFrontier> {
    return {
      providerId: this.id,
      checkInFrontierDate: addDays(todayLocalDate(now), this.frontierDays),
      observedAt: now.toISOString(),
    };
  }

  async search(input: HotelSearchInput): Promise<HotelSearchResult> {
    this.calls += 1;
    if (!this.enabled) {
      this.failures += 1;
      this.lastFailureCategory = "ACCESS_NOT_CONFIGURED";
      throw new ProviderError(
        "ACCESS_NOT_CONFIGURED",
        "SerpAPI Google Hotels menunggu akses resmi dan API key (SERPAPI_API_KEY + REAL_PROVIDERS_ENABLED)",
        { retryable: false },
      );
    }
    const frontier = await this.getFrontier(input.now);
    if (input.checkIn > frontier.checkInFrontierDate) {
      return {
        state: "NOT_YET_SEARCHABLE",
        observations: [],
        frontierDate: frontier.checkInFrontierDate,
        observedAt: input.now.toISOString(),
      };
    }
    let roomGroups: RoomGroup[];
    try {
      roomGroups = splitRooms(input.adults, input.childrenAges, input.rooms);
    } catch {
      this.fail(new ProviderError("VALIDATION_ERROR", "Komposisi kamar tidak valid: setiap kamar perlu minimal satu dewasa", { retryable: false }));
    }
    const groups: HotelGroupPayload[] = [];
    for (const group of roomGroups) {
      try {
        const res = await this.client.fetch(hotelQueryParams(input, group), { maxAgeMs: input.maxPriceAgeMs, slim: slimHotelsPayload });
        groups.push({ group, payload: res.payload as GoogleHotelsPayload, fetchedAt: res.fetchedAt });
      } catch (error) {
        this.fail(error);
      }
    }
    let fx: FxSnapshot | null;
    try {
      fx = await getLiveFxSnapshot("USD", input.now, this.config);
    } catch (error) {
      this.fail(error);
    }
    const mapped = mapGoogleHotelsGroups(groups, input, fx);
    const observations = mapped.observations.slice(0, 50);
    const observedAt = groups.map((g) => g.fetchedAt).sort()[0] ?? input.now.toISOString();
    this.lastSuccessAt = input.now.toISOString();
    this.lastFailureCategory = null;
    const notes: string[] = [];
    if (mapped.unknownDistance > 0) {
      notes.push(`${mapped.unknownDistance} hotel tidak ditampilkan karena lokasinya tidak diberikan sumber, jadi jaraknya tidak diketahui`);
    }
    if (mapped.missingForSomeRooms > 0) {
      notes.push(`${mapped.missingForSomeRooms} hotel tidak punya harga untuk semua jenis kamar rombongan ini`);
    }
    return {
      state: observations.length > 0 ? "HAS_RESULT" : "NO_RESULT",
      observations,
      frontierDate: frontier.checkInFrontierDate,
      observedAt,
      notes,
    };
  }

  async health(): Promise<ProviderHealthSnapshot> {
    return {
      id: this.id,
      mode: this.mode,
      enabled: this.enabled,
      enabledReason: this.enabled ? "Akses SerpAPI dikonfirmasi dan API key tersedia" : null,
      disabledReason: this.enabled
        ? null
        : "SerpAPI Google Hotels menunggu akses resmi dan API key (SERPAPI_API_KEY + REAL_PROVIDERS_ENABLED)",
      adapterVersion: SERPAPI_HOTEL_ADAPTER_VERSION,
      lastSuccessAt: this.lastSuccessAt,
      lastFailureCategory: this.lastFailureCategory,
      frontier: await this.getFrontier(new Date()).then((f) => f.checkInFrontierDate),
      calls: this.calls,
      failures: this.failures,
      cacheHits: (await this.client.usage()).cacheHits,
    };
  }
}
