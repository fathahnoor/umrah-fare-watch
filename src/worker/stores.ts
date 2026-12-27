// Storage for the Cloudflare Worker: Workers KV for the shared SerpAPI cache,
// the budget counters and the visitor allowance, and an in-memory observation
// store (the Worker keeps no database; it only answers searches).
//
// KV is eventually consistent (a write can take up to about 60 seconds to be
// seen in other locations), so the daily budget is a soft limit there.
import type { FlightObservation, HotelObservation, TripPlan } from "../domain/types.js";
import type { CachedEntry, SerpapiCacheStore, SerpapiCounterStore } from "../providers/serpapi/serpapiClient.js";
import type { ObservationStore } from "../store/repositories.js";

/** The part of the KV binding this Worker uses. */
export interface KvNamespaceLike {
  get(key: string, type: "json"): Promise<unknown>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

/** KV rejects expirationTtl below 60 seconds. */
function ttlSeconds(ttlMs: number): number {
  return Math.max(60, Math.ceil(ttlMs / 1000));
}

export class KvCacheStore implements SerpapiCacheStore {
  constructor(private readonly kv: KvNamespaceLike) {}

  async get(key: string): Promise<CachedEntry | null> {
    const value = (await this.kv.get(key, "json")) as CachedEntry | null;
    return value && typeof value === "object" && typeof value.fetchedAt === "string" ? value : null;
  }

  async set(key: string, entry: CachedEntry, ttlMs: number): Promise<void> {
    await this.kv.put(key, JSON.stringify(entry), { expirationTtl: ttlSeconds(ttlMs) });
  }
}

export class KvCounterStore implements SerpapiCounterStore {
  constructor(private readonly kv: KvNamespaceLike) {}

  async get(key: string): Promise<number> {
    const value = (await this.kv.get(key, "json")) as { n?: number } | null;
    return value && typeof value.n === "number" ? value.n : 0;
  }

  async increment(key: string, ttlMs: number): Promise<number> {
    const next = (await this.get(key)) + 1;
    await this.kv.put(key, JSON.stringify({ n: next }), { expirationTtl: ttlSeconds(ttlMs) });
    return next;
  }
}

/** Observations live only for the request; plans are kept briefly in memory
 * so the same isolate can answer follow-up reads. */
export class MemoryObservationStore implements ObservationStore {
  private readonly plans = new Map<string, TripPlan>();

  saveFlightObservation(_obs: FlightObservation): void {}

  saveHotelObservation(_obs: HotelObservation): void {}

  saveTripPlan(plan: TripPlan): void {
    if (this.plans.size > 500) this.plans.clear();
    this.plans.set(plan.id, plan);
  }

  getTripPlan(id: string): TripPlan | null {
    return this.plans.get(id) ?? null;
  }

  close(): void {
    this.plans.clear();
  }
}

/** Plain Map-backed KV for local tests and `npm run worker:local`. */
export class MemoryKv implements KvNamespaceLike {
  readonly data = new Map<string, { value: string; expiresAt: number }>();
  puts = 0;
  constructor(private readonly clock: () => number = Date.now) {}

  async get(key: string, _type: "json"): Promise<unknown> {
    const hit = this.data.get(key);
    if (!hit || hit.expiresAt <= this.clock()) return null;
    return JSON.parse(hit.value) as unknown;
  }

  async put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void> {
    this.puts += 1;
    this.data.set(key, { value, expiresAt: this.clock() + (options?.expirationTtl ?? 86_400) * 1000 });
  }
}
