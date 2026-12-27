// Validated runtime configuration (03_TECHNICAL_ARCHITECTURE.md section 12).
// Runtime neutral (no node: imports) so the Cloudflare Worker can use it.

export type EnvLike = Record<string, string | undefined>;

export interface AppConfig {
  port: number;
  dbPath: string;
  publicDir: string;
  mockMode: boolean;
  userHorizonDays: number;
  technicalFlightHorizonDays: number;
  mockHotelFrontierDays: number;
  maxFlightsForHotelEnrichmentPerSearch: number;
  maxHotelResultsPerCity: number;
  maxTripPlansReturned: number;
  maxConcurrentProviderRequests: number;
  calendarScanDaysMax: number;
  flightTierAHours: number;
  flightTierBHours: number;
  flightTierCHours: number;
  coverageWorkerIntervalMs: number;
  sessionTtlDays: number;
  alertCooldownHours: number;
  realProvidersEnabled: boolean;
  travelpayoutsToken: string | null;
  travelpayoutsEnabled: boolean;
  duffelToken: string | null;
  duffelStaysEnabled: boolean;
  serpapiKey: string | null;
  fxApiKey: string | null;
  fxApiUrl: string;
  handoffAllowedHosts: string[];
  materialDropPercent: number;
  requestCacheTtlMs: number;
  realProviderVerifyCap: number;
  realProviderCalendarDaysCap: number;
  fxCacheTtlMs: number;
  /** Exact browser origins allowed to call the API cross-origin (GitHub Pages). */
  corsAllowedOrigins: string[];
  /** Real SerpAPI searches allowed per UTC day by this app (0 = no limit). */
  serpapiDailyLimit: number;
  /** Real SerpAPI searches allowed per UTC month by this app (0 = no limit). */
  serpapiMonthlyLimit: number;
  /** How long an identical SerpAPI request is answered from the shared cache. */
  serpapiCacheTtlMs: number;
  /** Abort a SerpAPI call after this long. */
  serpapiTimeoutMs: number;
  /** Live package or calendar searches one visitor may start per UTC day. */
  visitorDailySearchLimit: number;
  /** With a live provider, a saved watchlist is re-checked at most this often. */
  liveWatchlistMinIntervalHours: number;
}

function intFromEnv(env: EnvLike, key: string, fallback: number, min: number, max: number): number {
  const raw = env[key];
  if (raw == null || raw === "") {
    return fallback;
  }
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new Error(`invalid config ${key}: expected integer in [${min}, ${max}]`);
  }
  return value;
}

function parseHostList(raw: string | undefined, fallback: string): string[] {
  if (raw == null || raw.trim() === "") {
    return [fallback];
  }
  return raw
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter((h) => h !== "");
}

/** Parse CORS_ALLOWED_ORIGINS: comma separated exact origins. Only https
 * origins are accepted, plus http://localhost and http://127.0.0.1 for local
 * development. Wildcards, paths, credentials and invalid entries are dropped. */
export function parseOriginList(raw: string | undefined): string[] {
  if (raw == null || raw.trim() === "") {
    return [];
  }
  const out = new Set<string>();
  for (const part of raw.split(",")) {
    const value = part.trim();
    if (value === "" || value.includes("*")) {
      continue;
    }
    try {
      const url = new URL(value);
      const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
      const okProtocol = url.protocol === "https:" || (local && url.protocol === "http:");
      const bare = (url.pathname === "/" || url.pathname === "") && !url.search && !url.hash && !url.username && !url.password;
      if (okProtocol && bare) {
        out.add(url.origin);
      }
    } catch {
      // ignore invalid origin
    }
  }
  return [...out];
}

/** Runtime-neutral config (no filesystem): shared by Node and the Worker. */
export function buildConfig(env: EnvLike, paths: { dbPath: string; publicDir: string } = { dbPath: ":memory:", publicDir: "" }): AppConfig {
  return {
    port: intFromEnv(env, "PORT", 3000, 1, 65535),
    dbPath: paths.dbPath,
    publicDir: paths.publicDir,
    // mockMode defaults to the inverse of the real-provider gate so /health is
    // honest: once REAL_PROVIDERS_ENABLED=true, the app reports LIVE, not MOCK.
    // MOCK_MODE can still force it explicitly (tests rely on MOCK_MODE=true).
    mockMode:
      env.MOCK_MODE !== undefined
        ? env.MOCK_MODE.toLowerCase() !== "false"
        : (env.REAL_PROVIDERS_ENABLED ?? "false").toLowerCase() !== "true",
    userHorizonDays: intFromEnv(env, "USER_HORIZON_DAYS", 365, 30, 730),
    technicalFlightHorizonDays: intFromEnv(env, "TECHNICAL_FLIGHT_HORIZON_DAYS", 370, 31, 800),
    mockHotelFrontierDays: intFromEnv(env, "MOCK_HOTEL_FRONTIER_DAYS", 330, 30, 730),
    maxFlightsForHotelEnrichmentPerSearch: intFromEnv(
      env,
      "MAX_FLIGHTS_FOR_HOTEL_ENRICHMENT_PER_SEARCH",
      5,
      1,
      20,
    ),
    maxHotelResultsPerCity: intFromEnv(env, "MAX_HOTEL_RESULTS_PER_CITY", 10, 1, 50),
    maxTripPlansReturned: intFromEnv(env, "MAX_TRIP_PLANS_RETURNED", 20, 1, 100),
    maxConcurrentProviderRequests: intFromEnv(env, "MAX_CONCURRENT_PROVIDER_REQUESTS", 3, 1, 10),
    calendarScanDaysMax: intFromEnv(env, "CALENDAR_SCAN_DAYS_MAX", 30, 1, 60),
    flightTierAHours: intFromEnv(env, "FLIGHT_TIER_A_HOURS", 24, 1, 168),
    flightTierBHours: intFromEnv(env, "FLIGHT_TIER_B_HOURS", 48, 1, 336),
    flightTierCHours: intFromEnv(env, "FLIGHT_TIER_C_HOURS", 84, 1, 504),
    coverageWorkerIntervalMs: intFromEnv(env, "COVERAGE_WORKER_INTERVAL_MS", 600_000, 10_000, 3_600_000),
    sessionTtlDays: intFromEnv(env, "SESSION_TTL_DAYS", 30, 1, 365),
    alertCooldownHours: intFromEnv(env, "ALERT_COOLDOWN_HOURS", 24, 1, 720),
    realProvidersEnabled: (env.REAL_PROVIDERS_ENABLED ?? "false").toLowerCase() === "true",
    travelpayoutsToken: env.TRAVELPAYOUTS_TOKEN ?? null,
    // Travelpayouts needs its own opt-in: the route-aware smoke test (2026-08-12)
    // showed the free tier only serves RU-market cache, empty for CGK->JED. It
    // stays disabled until a route test passes (e.g. paid tier with ID coverage).
    travelpayoutsEnabled: (env.TRAVELPAYOUTS_ENABLED ?? "false").toLowerCase() === "true",
    duffelToken: env.DUFFEL_TOKEN ?? null,
    duffelStaysEnabled: (env.DUFFEL_STAYS_ENABLED ?? "false").toLowerCase() === "true",
    serpapiKey: env.SERPAPI_API_KEY ?? null,
    fxApiKey: env.FX_API_KEY ?? null,
    fxApiUrl: env.FX_API_URL ?? "https://api.exchangerate.host/live",
    handoffAllowedHosts: parseHostList(env.HANDOFF_ALLOWED_HOSTS, "mock.example"),
    materialDropPercent: intFromEnv(env, "MATERIAL_DROP_PERCENT", 3, 1, 50),
    requestCacheTtlMs: intFromEnv(env, "REQUEST_CACHE_TTL_MS", 15 * 60_000, 1_000, 86_400_000),
    realProviderVerifyCap: intFromEnv(env, "REAL_PROVIDER_VERIFY_CAP", 2, 1, 10),
    realProviderCalendarDaysCap: intFromEnv(env, "REAL_PROVIDER_CALENDAR_DAYS_CAP", 5, 1, 14),
    fxCacheTtlMs: intFromEnv(env, "FX_CACHE_TTL_MS", 3_600_000, 60_000, 86_400_000),
    corsAllowedOrigins: parseOriginList(env.CORS_ALLOWED_ORIGINS),
    // Free SerpAPI account: 250 searches/month and about 3 per package search.
    serpapiDailyLimit: intFromEnv(env, "SERPAPI_DAILY_LIMIT", 20, 0, 10_000),
    serpapiMonthlyLimit: intFromEnv(env, "SERPAPI_MONTHLY_LIMIT", 190, 0, 1_000_000),
    serpapiCacheTtlMs: intFromEnv(env, "SERPAPI_CACHE_TTL_MS", 6 * 3_600_000, 60_000, 7 * 86_400_000),
    serpapiTimeoutMs: intFromEnv(env, "SERPAPI_TIMEOUT_MS", 25_000, 1_000, 120_000),
    visitorDailySearchLimit: intFromEnv(env, "VISITOR_DAILY_SEARCH_LIMIT", 10, 0, 1000),
    liveWatchlistMinIntervalHours: intFromEnv(env, "LIVE_WATCHLIST_MIN_INTERVAL_HOURS", 24, 1, 720),
  };
}
