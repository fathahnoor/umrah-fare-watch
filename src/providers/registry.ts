import type { AppConfig } from "../config.js";
import { MOCK_HOTEL_FRONTIER_DAYS } from "../domain/horizons.js";
import { DuffelFlightProvider } from "./duffel/duffelFlightProvider.js";
import { DuffelHotelProvider } from "./duffel/duffelHotelProvider.js";
import { MockFlightProvider } from "./mock/mockFlightProvider.js";
import { MockHotelProvider } from "./mock/mockHotelProvider.js";
import { SerpapiClient, type SerpapiCacheStore, type SerpapiCounterStore } from "./serpapi/serpapiClient.js";
import { SerpapiFlightProvider } from "./serpapi/serpapiFlightProvider.js";
import { SerpapiHotelProvider } from "./serpapi/serpapiHotelProvider.js";
import { TravelpayoutsFlightProvider } from "./travelpayouts/travelpayoutsFlightProvider.js";
import type { FlightProvider, HotelProvider, ProviderHealthSnapshot } from "./types.js";

export interface ProviderRegistry {
  flightProviders: FlightProvider[];
  hotelProviders: HotelProvider[];
  /** Shared SerpAPI client (cache + budget) when a SerpAPI key is set. */
  serpapi?: SerpapiClient;
}

export interface RegistryStores {
  serpapiCache?: SerpapiCacheStore;
  serpapiCounters?: SerpapiCounterStore;
}

/** One client for flights and hotels so cache and budget are shared. */
export function createSerpapiClient(config: AppConfig, stores: RegistryStores = {}): SerpapiClient {
  return new SerpapiClient(config.serpapiKey, {
    cache: stores.serpapiCache,
    counters: stores.serpapiCounters,
    budget: { dailyLimit: config.serpapiDailyLimit, monthlyLimit: config.serpapiMonthlyLimit },
    cacheTtlMs: config.serpapiCacheTtlMs,
    timeoutMs: config.serpapiTimeoutMs,
  });
}

export function createMockRegistry(hotelFrontierDays: number = MOCK_HOTEL_FRONTIER_DAYS): ProviderRegistry {
  return {
    flightProviders: [new MockFlightProvider()],
    hotelProviders: [new MockHotelProvider(hotelFrontierDays)],
  };
}

/**
 * Production registry: mock adapters always present but yield (become
 * disabled) once the activation gate opens, so active*Provider() naturally
 * picks a real adapter. Real adapters stay disabled until REAL_PROVIDERS_ENABLED
 * and any per-provider access flag are set; while disabled the app keeps using
 * mock and calling a real adapter throws ACCESS_NOT_CONFIGURED.
 */
export function createRegistry(config: AppConfig, stores: RegistryStores = {}): ProviderRegistry {
  const realFlightActive =
    config.realProvidersEnabled &&
    (config.travelpayoutsToken != null || config.duffelToken != null || config.serpapiKey != null);
  const mockEnabled = !realFlightActive;
  const flightProviders: FlightProvider[] = [new MockFlightProvider(mockEnabled)];
  const hotelProviders: HotelProvider[] = [new MockHotelProvider(config.mockHotelFrontierDays, mockEnabled)];
  if (config.travelpayoutsToken) {
    flightProviders.push(new TravelpayoutsFlightProvider(config));
  }
  if (config.duffelToken) {
    flightProviders.push(new DuffelFlightProvider(config));
    hotelProviders.push(new DuffelHotelProvider(config));
  }
  let serpapi: SerpapiClient | undefined;
  if (config.serpapiKey) {
    serpapi = createSerpapiClient(config, stores);
    flightProviders.push(new SerpapiFlightProvider(config, serpapi));
    hotelProviders.push(new SerpapiHotelProvider(config, serpapi));
  }
  return serpapi ? { flightProviders, hotelProviders, serpapi } : { flightProviders, hotelProviders };
}

/** First enabled provider, falling back to the mock adapter at index 0. */
export function activeFlightProvider(registry: ProviderRegistry): FlightProvider {
  return registry.flightProviders.find((p) => p.enabled) ?? (registry.flightProviders[0] as FlightProvider);
}

export function activeHotelProvider(registry: ProviderRegistry): HotelProvider {
  return registry.hotelProviders.find((p) => p.enabled) ?? (registry.hotelProviders[0] as HotelProvider);
}

export async function collectHealth(registry: ProviderRegistry): Promise<ProviderHealthSnapshot[]> {
  const flights = await Promise.all(registry.flightProviders.map((p) => p.health()));
  const hotels = await Promise.all(registry.hotelProviders.map((p) => p.health()));
  return [...flights, ...hotels];
}
