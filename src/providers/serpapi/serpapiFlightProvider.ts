// SerpAPI Google Flights adapter.
//
// Rules proven against the real responses of 27 Dec 2026 (live-flights-*.json):
// - Each pattern is its own search: round trip JED or MED uses type 1 with the
//   right arrival airport; open jaw (in JED out MED, or the reverse) uses
//   type 3 with multi_city_json. One JED round trip is never reused as the
//   price of another pattern (US$1,531 round trip vs US$1,562 open jaw).
// - Every traveller is sent: children 2 to 11 as children, under 2 as lap
//   infants, 12 and over as adults. The returned price covers the whole party
//   (2 adults US$1,531, 2 adults + 1 child US$2,273).
// - The return date is the real arrival date in Saudi Arabia plus the nights
//   in both cities, never the end of the departure range or a fixed 10 days.
//   A flight that lands the next day needs its own search with a later return
//   date; identical searches are served from the shared cache.
// - Verification re-prices the same outbound flight (flight numbers and
//   departure time). Another flight is never substituted.
// - Google states its prices include standard taxes and fees
//   (https://support.google.com/faqs/answer/2736504); bags may cost extra.
import type { AppConfig } from "../../config.js";
import { addDays } from "../../domain/dates.js";
import { patternAirports } from "../../domain/itinerary.js";
import { normalizeToIdrMinor } from "../../domain/money.js";
import { flightPassengers, type FlightPassengers } from "../../domain/occupancy.js";
import { getLiveFxSnapshot, mockFxSnapshot } from "../fx.js";
import type { FxSnapshot, ItineraryPattern } from "../../domain/types.js";
import { ProviderError, type FlightDiscoveryInput, type FlightDiscoveryResult, type FlightProvider, type FlightVerificationInput, type FlightVerificationResult, type ProviderHealthSnapshot } from "../types.js";
import type { ErrorCategory, FlightCandidate, FlightObservation, ProviderMode } from "../../domain/types.js";
import { SerpapiClient, type SerpapiParams } from "./serpapiClient.js";

export const SERPAPI_FLIGHT_ADAPTER_VERSION = "serpapi-flights-v2";
export const SERPAPI_FLIGHT_PROVIDER_ID = "serpapi-flights";

const OFFER_TTL_MS = 6 * 3_600_000;

const CABIN_CODES: Record<string, string> = {
  economy: "1",
  premium_economy: "2",
  business: "3",
  first: "4",
};

/** SerpAPI times are airport-local wall time, e.g. "2026-09-15 19:15". Convert
 * to ISO by treating them as UTC: the app then derives Saudi dates with a
 * +180 minute offset, which lands on the correct calendar date except for
 * flights within ~3h of midnight (documented approximation). */
export function serpapiLocalToIso(time: string): string {
  const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})$/.exec(time);
  return m ? `${m[1]}T${m[2]}:00Z` : new Date(time).toISOString();
}

/** Return date for a stay: arrival date in Saudi Arabia plus all nights. */
export function returnDateForStay(arrivalSaudiDate: string, stayNights: number): string {
  if (!Number.isInteger(stayNights) || stayNights < 1) {
    throw new Error("stayNights must be a positive integer");
  }
  return addDays(arrivalSaudiDate, stayNights);
}

export interface GoogleFlightsRow {
  flights: Array<{
    departure_airport?: { id?: string; time?: string };
    arrival_airport?: { id?: string; time?: string };
    duration?: number;
    airline?: string;
    flight_number?: string;
  }>;
  total_duration?: number;
  price?: number;
  type?: string;
  deep_link?: string;
  booking_token?: string;
  departure_token?: string;
  layovers?: Array<{ duration?: number; name?: string; id?: string }>;
  [key: string]: unknown;
}

export interface GoogleFlightsPayload {
  search_metadata?: { google_url?: string; id?: string };
  best_flights?: GoogleFlightsRow[];
  other_flights?: GoogleFlightsRow[];
  price_insights?: { lowest_price?: number; typical_price_range?: number[] };
  [key: string]: unknown;
}

export interface FlightQuery {
  origin: string;
  pattern: ItineraryPattern;
  outboundDate: string;
  returnDate: string;
  passengers: FlightPassengers;
  cabin: string;
  maxStops?: number;
}

/** SerpAPI parameters for one pattern. Exported for contract tests. */
export function flightQueryParams(q: FlightQuery): SerpapiParams {
  const { outboundAirport, returnAirport } = patternAirports(q.pattern);
  const params: SerpapiParams = {
    engine: "google_flights",
    currency: "USD",
    hl: "en",
    gl: "ID",
    adults: q.passengers.adults,
    travel_class: CABIN_CODES[q.cabin] ?? "1",
  };
  if (q.passengers.children > 0) params.children = q.passengers.children;
  if (q.passengers.infantsOnLap > 0) params.infants_on_lap = q.passengers.infantsOnLap;
  if (q.passengers.infantsInSeat > 0) params.infants_in_seat = q.passengers.infantsInSeat;
  if (q.maxStops !== undefined) {
    // SerpAPI stops: 1 = nonstop, 2 = 1 stop or fewer, 3 = 2 stops or fewer.
    params.stops = q.maxStops === 0 ? 1 : q.maxStops === 1 ? 2 : q.maxStops === 2 ? 3 : undefined;
  }
  if (outboundAirport === returnAirport) {
    params.type = "1";
    params.departure_id = q.origin;
    params.arrival_id = outboundAirport;
    params.outbound_date = q.outboundDate;
    params.return_date = q.returnDate;
  } else {
    params.type = "3";
    params.multi_city_json = JSON.stringify([
      { departure_id: q.origin, arrival_id: outboundAirport, date: q.outboundDate },
      { departure_id: returnAirport, arrival_id: q.origin, date: q.returnDate },
    ]);
  }
  return params;
}

/** Exact outbound flight identity used to verify the same flight. */
export function rowRef(row: GoogleFlightsRow): string | null {
  const segs = row.flights ?? [];
  if (segs.length === 0) return null;
  const numbers = segs.map((s) => (s.flight_number ?? "?").replace(/\s+/g, ""));
  return `${segs[0]?.departure_airport?.time ?? "?"}|${numbers.join("+")}`;
}

/** Same identity rebuilt from stored segments (booking handoff). */
export function refFromSegments(segments: Array<{ departureLocal: string; flightNumber: string }>): string | null {
  if (segments.length === 0) return null;
  return `${segments[0]?.departureLocal ?? "?"}|${segments.map((s) => s.flightNumber.replace(/\s+/g, "")).join("+")}`;
}

/** Saudi-local arrival date of the outbound journey (last segment). */
export function rowArrivalDate(row: GoogleFlightsRow): string | null {
  const segs = row.flights ?? [];
  const t = segs[segs.length - 1]?.arrival_airport?.time;
  return t && /^\d{4}-\d{2}-\d{2}/.test(t) ? t.slice(0, 10) : null;
}

/** Fields the adapter reads; everything else is dropped before caching. */
export function slimFlightsPayload(raw: unknown): GoogleFlightsPayload {
  const p = (raw ?? {}) as GoogleFlightsPayload;
  const row = (r: GoogleFlightsRow): GoogleFlightsRow => ({
    price: r.price,
    total_duration: r.total_duration,
    type: r.type,
    deep_link: r.deep_link,
    booking_token: r.booking_token,
    departure_token: r.departure_token,
    layovers: (r.layovers ?? []).map((l) => ({ duration: l.duration, id: l.id })),
    flights: (r.flights ?? []).map((f) => ({
      departure_airport: { id: f.departure_airport?.id, time: f.departure_airport?.time },
      arrival_airport: { id: f.arrival_airport?.id, time: f.arrival_airport?.time },
      duration: f.duration,
      airline: f.airline,
      flight_number: f.flight_number,
    })),
  });
  return {
    search_metadata: p.search_metadata?.google_url ? { google_url: p.search_metadata.google_url } : undefined,
    best_flights: (p.best_flights ?? []).map(row),
    other_flights: (p.other_flights ?? []).map(row),
  };
}

function maxLayover(row: GoogleFlightsRow): number {
  return Math.max(0, ...(row.layovers ?? []).map((l) => l.duration ?? 0));
}

function allRows(payload: GoogleFlightsPayload): GoogleFlightsRow[] {
  return [...(payload.best_flights ?? []), ...(payload.other_flights ?? [])];
}

/**
 * Pure mapping of one pattern's search into candidates. `queryReturnDate` is
 * the return date the search used; each candidate carries the return date its
 * own arrival needs.
 */
export function mapGoogleFlightsPayload(
  payload: GoogleFlightsPayload,
  input: FlightDiscoveryInput,
  pattern: ItineraryPattern,
  fetchedAt: string,
): FlightCandidate[] {
  const candidates: FlightCandidate[] = [];
  const { outboundAirport, returnAirport } = patternAirports(pattern);
  const seen = new Set<string>();
  allRows(payload).forEach((row) => {
    if (row.price == null || !Number.isFinite(row.price)) return;
    const ref = rowRef(row);
    const arrival = rowArrivalDate(row);
    if (ref == null || arrival == null) return;
    const segs = row.flights ?? [];
    const lastArrival = segs[segs.length - 1]?.arrival_airport?.id;
    if (lastArrival && lastArrival !== outboundAirport) return;
    const stops = row.layovers?.length ?? Math.max(0, segs.length - 1);
    if (input.maxStops !== undefined && stops > input.maxStops) return;
    if (input.maxLayoverMinutes !== undefined && maxLayover(row) > input.maxLayoverMinutes) return;
    if (input.maxTripDurationMinutes !== undefined && (row.total_duration ?? 0) > input.maxTripDurationMinutes) return;
    if (seen.has(ref)) return;
    seen.add(ref);
    const departureLocalDate = segs[0]?.departure_airport?.time?.slice(0, 10) ?? input.departureStart;
    if (input.stayNights == null) return;
    const returnLocalDate = returnDateForStay(arrival, input.stayNights);
    candidates.push({
      id: `serpapi|${input.origin}|${pattern}|${departureLocalDate}|${returnLocalDate}|${ref}`,
      providerId: SERPAPI_FLIGHT_PROVIDER_ID,
      origin: input.origin,
      outboundAirport,
      returnAirport,
      departureLocalDate,
      returnLocalDate,
      pattern,
      stopCount: stops,
      durationMinutes: row.total_duration ?? 0,
      indicativeTotalMinor: Math.round(row.price * 100),
      currency: "USD",
      observedAt: fetchedAt,
      expiresAt: new Date(new Date(fetchedAt).getTime() + OFFER_TTL_MS).toISOString(),
      verificationStatus: "INDICATIVE",
      canonicalKey: `serpapi|${input.origin}|${pattern}|${departureLocalDate}|${returnLocalDate}|${ref}`,
      providerRef: ref,
      arrivalSaudiDate: arrival,
    });
  });
  return candidates;
}

function passengerLabel(p: FlightPassengers): string {
  const parts = [`${p.adults} dewasa`];
  if (p.children > 0) parts.push(`${p.children} anak`);
  if (p.infantsOnLap + p.infantsInSeat > 0) parts.push(`${p.infantsOnLap + p.infantsInSeat} bayi`);
  return parts.join(", ");
}

/** Map a verified row into an observation, attaching the allowlisted deep link. */
export function mapGoogleFlightsObservation(
  row: GoogleFlightsRow,
  candidate: FlightCandidate,
  input: FlightVerificationInput,
  observedAt: string,
  fx: FxSnapshot | null = mockFxSnapshot("USD", observedAt),
): FlightObservation {
  const currency = "USD" as const;
  const totalMinor = Math.round((row.price ?? 0) * 100);
  const returnDate = candidate.returnLocalDate;
  const segments = (row.flights ?? []).map((seg) => ({
    carrier: seg.airline ?? "Maskapai tidak disebut",
    flightNumber: seg.flight_number ?? "0",
    fromAirport: seg.departure_airport?.id ?? candidate.origin,
    toAirport: seg.arrival_airport?.id ?? candidate.outboundAirport,
    departureLocal: seg.departure_airport?.time ?? candidate.departureLocalDate,
    departureOffsetMinutes: 0,
    arrivalLocal: seg.arrival_airport?.time ?? candidate.departureLocalDate,
    arrivalOffsetMinutes: 0,
    departureUtcInstant: seg.departure_airport?.time ? serpapiLocalToIso(seg.departure_airport.time) : `${candidate.departureLocalDate}T00:00:00Z`,
    arrivalUtcInstant: seg.arrival_airport?.time ? serpapiLocalToIso(seg.arrival_airport.time) : `${candidate.departureLocalDate}T00:00:00Z`,
  }));
  const last = segments[segments.length - 1];
  const passengers = flightPassengers(input.adults, input.childrenAges);
  return {
    id: `${candidate.id}-obs-${observedAt}`,
    providerId: SERPAPI_FLIGHT_PROVIDER_ID,
    providerOfferId: row.booking_token ?? row.departure_token ?? row.deep_link ?? candidate.id,
    candidateId: candidate.id,
    observedAt,
    expiresAt: new Date(new Date(observedAt).getTime() + OFFER_TTL_MS).toISOString(),
    adults: input.adults,
    childrenAges: input.childrenAges,
    cabin: input.cabin as FlightObservation["cabin"],
    segments,
    stopCount: row.layovers?.length ?? Math.max(0, segments.length - 1),
    durationMinutes: row.total_duration ?? candidate.durationMinutes,
    outboundArrivalUtcInstant: last?.arrivalUtcInstant ?? `${candidate.departureLocalDate}T00:00:00Z`,
    outboundArrivalOffsetMinutes: 180,
    outboundArrivalSaudiDate: rowArrivalDate(row) ?? candidate.departureLocalDate,
    // Return-leg times are not in this response: the date is the one searched
    // (09:00 UTC marker keeps the Saudi calendar date with the +180 offset).
    returnDepartureUtcInstant: `${returnDate}T09:00:00Z`,
    returnDepartureOffsetMinutes: 180,
    returnDepartureSaudiDate: returnDate,
    outboundAirport: candidate.outboundAirport,
    returnAirport: candidate.returnAirport,
    origin: candidate.origin,
    departureLocalDate: candidate.departureLocalDate,
    returnLocalDate: returnDate,
    pattern: candidate.pattern,
    originalAmountMinor: totalMinor,
    originalCurrency: currency,
    taxAmountMinor: null,
    mandatoryFeeAmountMinor: null,
    dueNowAmountMinor: null,
    normalizedIdrAmountMinor: fx ? normalizeToIdrMinor(totalMinor, currency, fx.rateIdrPerMajor) : null,
    fxRate: fx?.rateIdrPerMajor ?? null,
    fxObservedAt: fx?.observedAt ?? null,
    priceCompleteness: fx ? "COMPLETE" : "PARTIAL_FX_MISSING",
    verificationStatus: "LIVE_VERIFIED",
    bookingUrl: row.deep_link ?? null,
    conditions: [
      `Harga untuk ${passengerLabel(passengers)}, pergi dan pulang, dari Google Flights`,
      "Google menyatakan harganya sudah termasuk pajak dan biaya standar; bagasi bisa dikenai biaya tambahan",
      `Pulang ${returnDate} dari ${candidate.returnAirport}, jam pasti terlihat di halaman pemesanan`,
    ],
    baggage: [],
    schemaVersion: "serpapi-flights-v2",
    feesIncludedInTotal: true,
  };
}

/** Google Flights prices at most 9 travellers per search. A bigger party has
 * no honest per-search price, so it gets no flight total at all. */
export const GOOGLE_FLIGHTS_MAX_TRAVELLERS = 9;

function assertPriceableParty(p: FlightPassengers, fail: (e: ProviderError) => never): void {
  const total = p.adults + p.children + p.infantsOnLap + p.infantsInSeat;
  if (total > GOOGLE_FLIGHTS_MAX_TRAVELLERS) {
    fail(
      new ProviderError(
        "VALIDATION_ERROR",
        `Google Flights hanya menghargai sampai ${GOOGLE_FLIGHTS_MAX_TRAVELLERS} penumpang sekali cari. Untuk ${total} orang, tanyakan harga grup ke maskapai atau travel; total lengkap tidak ditampilkan.`,
        { retryable: false },
      ),
    );
  }
}

export class SerpapiFlightProvider implements FlightProvider {
  readonly id = SERPAPI_FLIGHT_PROVIDER_ID;
  readonly mode: ProviderMode = "LIVE";
  readonly enabled: boolean;
  private readonly config: AppConfig;
  private readonly client: SerpapiClient;
  private calls = 0;
  private failures = 0;
  private lastSuccessAt: string | null = null;
  private lastFailureCategory: ErrorCategory | null = null;

  constructor(config: AppConfig, client?: SerpapiClient) {
    this.config = config;
    this.enabled = config.realProvidersEnabled && config.serpapiKey != null;
    this.client = client ?? new SerpapiClient(config.serpapiKey);
  }

  private fail(error: unknown): never {
    this.failures += 1;
    this.lastFailureCategory = error instanceof ProviderError ? error.category : "PROVIDER_UNAVAILABLE";
    throw error;
  }

  private assertEnabled(): void {
    if (!this.enabled) {
      this.failures += 1;
      this.lastFailureCategory = "ACCESS_NOT_CONFIGURED";
      throw new ProviderError(
        "ACCESS_NOT_CONFIGURED",
        "SerpAPI Google Flights menunggu akses resmi dan API key (SERPAPI_API_KEY + REAL_PROVIDERS_ENABLED)",
        { retryable: false },
      );
    }
  }

  async discover(input: FlightDiscoveryInput): Promise<FlightDiscoveryResult> {
    this.calls += 1;
    this.assertEnabled();
    const stayNights = input.stayNights;
    if (stayNights == null) {
      this.fail(
        new ProviderError("VALIDATION_ERROR", "Lama inap (malam Makkah + Madinah) diperlukan untuk menghitung tanggal pulang", {
          retryable: false,
        }),
      );
    }
    const passengers = flightPassengers(input.adults, input.childrenAges);
    assertPriceableParty(passengers, (e) => this.fail(e));
    const candidates: FlightCandidate[] = [];
    let lastError: unknown = null;
    for (const pattern of input.patterns) {
      try {
        const res = await this.client.fetch(
          flightQueryParams({
            origin: input.origin,
            pattern,
            outboundDate: input.departureStart,
            // First guess: same-day arrival. Overnight flights get their own
            // search with the later return date during verification.
            returnDate: returnDateForStay(input.departureStart, stayNights),
            passengers,
            cabin: input.cabin,
            maxStops: input.maxStops,
          }),
          { slim: slimFlightsPayload },
        );
        candidates.push(...mapGoogleFlightsPayload(res.payload as GoogleFlightsPayload, input, pattern, res.fetchedAt));
      } catch (error) {
        if (error instanceof ProviderError && (error.category === "QUOTA_EXCEEDED" || error.category === "RATE_LIMITED")) {
          if (candidates.length === 0) this.fail(error);
          break;
        }
        lastError = error;
      }
    }
    if (candidates.length === 0) {
      if (lastError) this.fail(lastError);
      this.failures += 1;
      this.lastFailureCategory = "NOT_FOUND";
      throw new ProviderError("NOT_FOUND", "Google Flights tanpa hasil", { retryable: false });
    }
    this.lastSuccessAt = input.now.toISOString();
    this.lastFailureCategory = null;
    return { candidates, observedAt: input.now.toISOString() };
  }

  async verify(input: FlightVerificationInput): Promise<FlightVerificationResult> {
    this.calls += 1;
    this.assertEnabled();
    const { candidate } = input;
    assertPriceableParty(flightPassengers(input.adults, input.childrenAges), (e) => this.fail(e));
    let res: Awaited<ReturnType<SerpapiClient["fetch"]>>;
    try {
      res = await this.client.fetch(
        flightQueryParams({
          origin: candidate.origin,
          pattern: candidate.pattern,
          outboundDate: candidate.departureLocalDate,
          returnDate: candidate.returnLocalDate,
          passengers: flightPassengers(input.adults, input.childrenAges),
          cabin: input.cabin,
        }),
        { maxAgeMs: input.maxPriceAgeMs, slim: slimFlightsPayload },
      );
    } catch (error) {
      this.fail(error);
    }
    const payload = res.payload as GoogleFlightsPayload;
    const rows = allRows(payload).filter((r) => r.price != null);
    const row = candidate.providerRef
      ? rows.find((r) => rowRef(r) === candidate.providerRef)
      : rows[0];
    if (!row) {
      this.failures += 1;
      this.lastFailureCategory = "NOT_FOUND";
      throw new ProviderError("NOT_FOUND", "Penerbangan yang sama tidak ditemukan lagi untuk tanggal pulang ini", { retryable: false });
    }
    const arrival = rowArrivalDate(row);
    if (arrival && candidate.arrivalSaudiDate && arrival !== candidate.arrivalSaudiDate) {
      this.failures += 1;
      this.lastFailureCategory = "QUOTE_CHANGED";
      throw new ProviderError("QUOTE_CHANGED", "Jadwal tiba berubah sehingga tanggal pulang perlu dihitung ulang", { retryable: false });
    }
    let fx: FxSnapshot | null;
    try {
      fx = await getLiveFxSnapshot("USD", input.now, this.config);
    } catch (error) {
      this.fail(error);
    }
    this.lastSuccessAt = input.now.toISOString();
    this.lastFailureCategory = null;
    return { observation: mapGoogleFlightsObservation(row, candidate, input, res.fetchedAt, fx) };
  }

  async health(): Promise<ProviderHealthSnapshot> {
    return {
      id: this.id,
      mode: this.mode,
      enabled: this.enabled,
      enabledReason: this.enabled ? "Akses SerpAPI dikonfirmasi dan API key tersedia" : null,
      disabledReason: this.enabled
        ? null
        : "SerpAPI Google Flights menunggu akses resmi dan API key (SERPAPI_API_KEY + REAL_PROVIDERS_ENABLED)",
      adapterVersion: SERPAPI_FLIGHT_ADAPTER_VERSION,
      lastSuccessAt: this.lastSuccessAt,
      lastFailureCategory: this.lastFailureCategory,
      frontier: null,
      calls: this.calls,
      failures: this.failures,
      cacheHits: (await this.client.usage()).cacheHits,
    };
  }
}

/** Small helper re-exported so callers can compute horizons without the provider. */
export function serpapiFlightFrontierDate(now: Date, technicalHorizonDays: number): string {
  return addDays(now.toISOString().slice(0, 10), technicalHorizonDays);
}
