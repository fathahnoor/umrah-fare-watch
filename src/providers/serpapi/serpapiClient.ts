// SerpAPI client (04_PROVIDER_AND_DATA_STRATEGY.md replacement for Duffel:
// Duffel does not accept Indonesian registrations, Amadeus self-service is
// shutting down, Kiwi is invite-only, Hotellook is closed. SerpAPI serves
// Google Flights/Hotels results with booking links, no country restriction,
// and a free tier of 250 searches per month.)
//
// Quota protection lives here so every caller (Express API, Cloudflare Worker,
// reference price job, live test) shares the same rules:
// - shared cache per identical request (keyed by a hash of the parameters,
//   never the key), with the time the price was really fetched;
// - in-flight de-duplication of identical concurrent requests;
// - configurable daily and monthly budgets counted before each real call;
// - a hard timeout so a slow or broken connection never hangs a request.
import { ProviderError } from "../types.js";

export const SERPAPI_BASE = "https://serpapi.com/search.json";

export interface SerpapiErrorPayload {
  error?: string;
  [key: string]: unknown;
}

export type SerpapiParams = Record<string, string | number | undefined>;

export interface CachedEntry {
  payload: unknown;
  /** When SerpAPI actually answered (ISO). Shown to users as the price age. */
  fetchedAt: string;
}

/** Shared cache. Memory in a single Node process, KV in the Worker. */
export interface SerpapiCacheStore {
  get(key: string): Promise<CachedEntry | null>;
  set(key: string, entry: CachedEntry, ttlMs: number): Promise<void>;
}

/** Budget counters. Memory or SQLite in Node, KV in the Worker. */
export interface SerpapiCounterStore {
  get(key: string): Promise<number>;
  increment(key: string, ttlMs: number): Promise<number>;
}

export interface SerpapiBudget {
  /** Maximum real SerpAPI searches per UTC day (0 = no daily limit). */
  dailyLimit: number;
  /** Maximum real SerpAPI searches per UTC month (0 = no monthly limit). */
  monthlyLimit: number;
}

export interface SerpapiClientOptions {
  baseUrl?: string;
  cache?: SerpapiCacheStore;
  counters?: SerpapiCounterStore;
  budget?: SerpapiBudget;
  /** How long an identical request is answered from cache. */
  cacheTtlMs?: number;
  /** Abort a SerpAPI call after this many milliseconds. */
  timeoutMs?: number;
  /** Injected clock for tests. */
  now?: () => Date;
}

export interface SerpapiResult {
  payload: unknown;
  fetchedAt: string;
  fromCache: boolean;
}

export interface SerpapiUsage {
  day: string;
  month: string;
  usedToday: number;
  usedThisMonth: number;
  dailyLimit: number;
  monthlyLimit: number;
  cacheTtlMs: number;
  liveCalls: number;
  cacheHits: number;
  sharedInFlight: number;
}

export const DEFAULT_SERPAPI_BUDGET: SerpapiBudget = { dailyLimit: 20, monthlyLimit: 190 };
export const DEFAULT_SERPAPI_CACHE_TTL_MS = 6 * 3_600_000;
export const DEFAULT_SERPAPI_TIMEOUT_MS = 25_000;

const DAY_MS = 86_400_000;

function retryAfterAt(raw: string | null): string | null {
  if (!raw) return null;
  const seconds = Number.parseInt(raw, 10);
  if (Number.isFinite(seconds) && seconds >= 0 && /^\d+$/.test(raw.trim())) {
    return new Date(Date.now() + seconds * 1000).toISOString();
  }
  const timestamp = Date.parse(raw);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}

function isQuotaMessage(message: string): boolean {
  return /run out of searches|no searches remaining|quota (?:is )?(?:exhausted|exceeded)|credits? (?:are )?(?:exhausted|depleted)|searches left\s*[:=]\s*0/i.test(
    message,
  );
}

/** Stable request identity: sorted parameters without the API key. */
export function canonicalParams(params: SerpapiParams): string {
  const entries = Object.entries(params)
    .filter(([key, value]) => value !== undefined && key !== "api_key")
    .map(([key, value]) => [key, String(value)] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return JSON.stringify(entries);
}

export async function cacheKeyFor(params: SerpapiParams): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalParams(params));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `serp:v1:${hex}`;
}

export class MemoryCacheStore implements SerpapiCacheStore {
  private readonly entries = new Map<string, { entry: CachedEntry; expiresAt: number }>();
  constructor(private readonly maxEntries = 500, private readonly clock: () => number = Date.now) {}

  async get(key: string): Promise<CachedEntry | null> {
    const hit = this.entries.get(key);
    if (!hit) return null;
    if (hit.expiresAt <= this.clock()) {
      this.entries.delete(key);
      return null;
    }
    return hit.entry;
  }

  async set(key: string, entry: CachedEntry, ttlMs: number): Promise<void> {
    if (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    this.entries.set(key, { entry, expiresAt: this.clock() + ttlMs });
  }
}

export class MemoryCounterStore implements SerpapiCounterStore {
  private readonly counts = new Map<string, { value: number; expiresAt: number }>();
  constructor(private readonly clock: () => number = Date.now) {}

  async get(key: string): Promise<number> {
    const hit = this.counts.get(key);
    if (!hit || hit.expiresAt <= this.clock()) return 0;
    return hit.value;
  }

  async increment(key: string, ttlMs: number): Promise<number> {
    const current = await this.get(key);
    const next = current + 1;
    const existing = this.counts.get(key);
    const expiresAt = existing && existing.expiresAt > this.clock() ? existing.expiresAt : this.clock() + ttlMs;
    this.counts.set(key, { value: next, expiresAt });
    return next;
  }
}

function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

function utcMonth(now: Date): string {
  return now.toISOString().slice(0, 7);
}

function nextUtcMidnight(now: Date): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  return d.toISOString();
}

function nextUtcMonth(now: Date): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return d.toISOString();
}

export class SerpapiClient {
  private readonly baseUrl: string;
  private readonly cache: SerpapiCacheStore;
  private readonly counters: SerpapiCounterStore;
  private readonly budget: SerpapiBudget;
  private readonly cacheTtlMs: number;
  private readonly timeoutMs: number;
  private readonly clock: () => Date;
  private readonly inFlight = new Map<string, Promise<SerpapiResult>>();
  private liveCalls = 0;
  private cacheHits = 0;
  private sharedInFlight = 0;

  constructor(
    private readonly apiKey: string | null,
    options: SerpapiClientOptions | string = {},
  ) {
    const opts: SerpapiClientOptions = typeof options === "string" ? { baseUrl: options } : options;
    this.baseUrl = opts.baseUrl ?? SERPAPI_BASE;
    this.cache = opts.cache ?? new MemoryCacheStore();
    this.counters = opts.counters ?? new MemoryCounterStore();
    this.budget = opts.budget ?? DEFAULT_SERPAPI_BUDGET;
    this.cacheTtlMs = opts.cacheTtlMs ?? DEFAULT_SERPAPI_CACHE_TTL_MS;
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_SERPAPI_TIMEOUT_MS;
    this.clock = opts.now ?? (() => new Date());
  }

  get hasKey(): boolean {
    return this.apiKey != null && this.apiKey !== "";
  }

  async usage(): Promise<SerpapiUsage> {
    const now = this.clock();
    const day = utcDay(now);
    const month = utcMonth(now);
    return {
      day,
      month,
      usedToday: await this.counters.get(`budget:day:${day}`),
      usedThisMonth: await this.counters.get(`budget:month:${month}`),
      dailyLimit: this.budget.dailyLimit,
      monthlyLimit: this.budget.monthlyLimit,
      cacheTtlMs: this.cacheTtlMs,
      liveCalls: this.liveCalls,
      cacheHits: this.cacheHits,
      sharedInFlight: this.sharedInFlight,
    };
  }

  /** Backwards compatible: payload only. */
  async get(params: SerpapiParams): Promise<unknown> {
    return (await this.fetch(params)).payload;
  }

  /**
   * Fetch one SerpAPI engine result through cache, in-flight sharing and the
   * budget. Throws ProviderError with an availability category so callers can
   * isolate provider failures. Errors are never cached.
   */
  async fetch(
    params: SerpapiParams,
    options: { maxAgeMs?: number; slim?: (payload: unknown) => unknown } = {},
  ): Promise<SerpapiResult> {
    const key = await cacheKeyFor(params);
    const cached = await this.cache.get(key);
    const fresh =
      cached != null &&
      (options.maxAgeMs == null || this.clock().getTime() - new Date(cached.fetchedAt).getTime() <= options.maxAgeMs);
    if (cached && fresh) {
      this.cacheHits += 1;
      return { payload: cached.payload, fetchedAt: cached.fetchedAt, fromCache: true };
    }
    const pending = this.inFlight.get(key);
    if (pending) {
      this.sharedInFlight += 1;
      const shared = await pending;
      return { ...shared, fromCache: true };
    }
    const job = this.liveFetch(key, params, options.slim);
    this.inFlight.set(key, job);
    try {
      return await job;
    } finally {
      this.inFlight.delete(key);
    }
  }

  private async reserveBudget(): Promise<void> {
    const now = this.clock();
    const dayKey = `budget:day:${utcDay(now)}`;
    const monthKey = `budget:month:${utcMonth(now)}`;
    const usedMonth = await this.counters.get(monthKey);
    if (this.budget.monthlyLimit > 0 && usedMonth >= this.budget.monthlyLimit) {
      throw new ProviderError(
        "QUOTA_EXCEEDED",
        `Jatah pencarian harga live bulan ini sudah terpakai (${usedMonth} dari ${this.budget.monthlyLimit}). Harga dari cache dan harga acuan tetap bisa dilihat.`,
        { retryable: false, nextEligibleAt: nextUtcMonth(now), quotaScope: "APP_MONTHLY" },
      );
    }
    const usedDay = await this.counters.get(dayKey);
    if (this.budget.dailyLimit > 0 && usedDay >= this.budget.dailyLimit) {
      throw new ProviderError(
        "QUOTA_EXCEEDED",
        `Jatah pencarian harga live hari ini sudah terpakai (${usedDay} dari ${this.budget.dailyLimit}). Coba lagi besok, atau lihat harga acuan.`,
        { retryable: false, nextEligibleAt: nextUtcMidnight(now), quotaScope: "APP_DAILY" },
      );
    }
    await this.counters.increment(monthKey, 32 * DAY_MS);
    await this.counters.increment(dayKey, 2 * DAY_MS);
  }

  private async liveFetch(
    key: string,
    params: SerpapiParams,
    slim: ((payload: unknown) => unknown) | undefined,
  ): Promise<SerpapiResult> {
    if (!this.hasKey) {
      throw new ProviderError("ACCESS_NOT_CONFIGURED", "Kunci SerpAPI belum diisi di server", { retryable: false });
    }
    await this.reserveBudget();
    this.liveCalls += 1;
    const url = new URL(this.baseUrl);
    url.searchParams.set("api_key", this.apiKey ?? "");
    for (const [name, value] of Object.entries(params)) {
      if (value !== undefined) {
        url.searchParams.set(name, String(value));
      }
    }
    const signal = AbortSignal.timeout(this.timeoutMs);
    let res: Response;
    try {
      res = await fetch(url, { signal });
    } catch (error) {
      throw timeoutOrUnreachable(error, this.timeoutMs);
    }
    let payload: SerpapiErrorPayload = {};
    let bodyOk = true;
    try {
      payload = (await res.json()) as SerpapiErrorPayload;
    } catch (error) {
      bodyOk = false;
      if (isAbort(error)) {
        throw timeoutOrUnreachable(error, this.timeoutMs);
      }
      // Status HTTP tetap menjadi sumber klasifikasi bila body bukan JSON.
    }
    const providerMessage = typeof payload.error === "string" ? payload.error : "";
    if (res.status === 429) {
      if (isQuotaMessage(providerMessage)) {
        throw new ProviderError("QUOTA_EXCEEDED", "Kuota pencarian akun SerpAPI telah habis", {
          retryable: false,
          nextEligibleAt: retryAfterAt(res.headers.get("retry-after")),
          quotaScope: "PROVIDER",
        });
      }
      throw new ProviderError("RATE_LIMITED", "Batas permintaan SerpAPI per jam tercapai", {
        retryable: true,
        nextEligibleAt: retryAfterAt(res.headers.get("retry-after")),
      });
    }
    if (res.status === 401 || res.status === 403) {
      throw new ProviderError("AUTH_REQUIRED", "Akses SerpAPI ditolak", { retryable: false });
    }
    if (!res.ok) {
      throw new ProviderError("PROVIDER_UNAVAILABLE", `SerpAPI HTTP ${res.status}`, { retryable: res.status >= 500 });
    }
    if (!bodyOk) {
      throw new ProviderError("INVALID_PROVIDER_RESPONSE", "SerpAPI mengembalikan respons yang tidak dapat diproses", {
        retryable: true,
      });
    }
    if (providerMessage !== "") {
      // "Google hasn't returned any results" is a valid empty answer.
      if (/hasn't returned any results|no results/i.test(providerMessage)) {
        const fetchedAt = this.clock().toISOString();
        const empty = { ...payload, error: undefined };
        await this.cache.set(key, { payload: empty, fetchedAt }, this.cacheTtlMs);
        return { payload: empty, fetchedAt, fromCache: false };
      }
      const category =
        /invalid api|unauthorized|authentication/i.test(providerMessage)
          ? "AUTH_REQUIRED"
          : isQuotaMessage(providerMessage)
            ? "QUOTA_EXCEEDED"
            : "INVALID_PROVIDER_RESPONSE";
      const message =
        category === "AUTH_REQUIRED"
          ? "Akses SerpAPI ditolak"
          : category === "QUOTA_EXCEEDED"
            ? "Kuota pencarian akun SerpAPI telah habis"
            : "SerpAPI mengembalikan respons yang tidak dapat diproses";
      throw new ProviderError(category, message, {
        retryable: false,
        ...(category === "QUOTA_EXCEEDED" ? { quotaScope: "PROVIDER" as const } : {}),
      });
    }
    const fetchedAt = this.clock().toISOString();
    // Keep only the fields the adapters read: smaller cache entries and less
    // parsing (the Worker free plan allows 10 ms CPU per request).
    const stored = slim ? slim(payload) : payload;
    await this.cache.set(key, { payload: stored, fetchedAt }, this.cacheTtlMs);
    return { payload: stored, fetchedAt, fromCache: false };
  }
}

function isAbort(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "AbortError" || error.name === "TimeoutError")
  );
}

function timeoutOrUnreachable(error: unknown, timeoutMs: number): ProviderError {
  if (isAbort(error)) {
    return new ProviderError(
      "PROVIDER_UNAVAILABLE",
      `SerpAPI tidak merespons dalam ${Math.round(timeoutMs / 1000)} detik`,
      { retryable: true },
    );
  }
  return new ProviderError("PROVIDER_UNAVAILABLE", "SerpAPI tidak dapat dijangkau atau koneksi terputus", {
    retryable: true,
  });
}
