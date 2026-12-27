// Search API for Cloudflare Workers (free plan, no own server). It reuses the
// same domain, providers and SearchService as the Express server; only the
// HTTP layer and the storage differ. Endpoints: health, provider status,
// quota, package search and the cheapest-date calendar. Accounts, watchlists,
// coverage calendar and booking handoff stay on the Express server; the
// capabilities endpoint tells the page which features exist here.
import { buildConfig, type AppConfig, type EnvLike } from "../configCore.js";
import { quotaView } from "../api/quotaView.js";
import { createRegistry, type ProviderRegistry } from "../providers/registry.js";
import { SearchService } from "../services/searchService.js";
import { searchUnits, visitorId, VisitorLimiter, visitorLimitMessage } from "../services/visitorLimit.js";
import { KvCacheStore, KvCounterStore, MemoryObservationStore, type KvNamespaceLike } from "./stores.js";

export interface WorkerEnv {
  [name: string]: unknown;
  /** KV namespace binding named UFW_CACHE in wrangler.toml. */
  UFW_CACHE?: KvNamespaceLike;
  /** Secret: set with `wrangler secret put SERPAPI_API_KEY` or the dashboard. */
  SERPAPI_API_KEY?: string;
  /** Optional secret salt for the visitor hash. */
  VISITOR_SALT?: string;
}

export const WORKER_CAPABILITIES = {
  search: true,
  calendar: true,
  accounts: false,
  watchlist: false,
  alerts: false,
  coverageCalendar: false,
  handoff: false,
};

const MAX_BODY_BYTES = 256 * 1024;

interface Runtime {
  config: AppConfig;
  registry: ProviderRegistry;
  search: SearchService;
  limiter: VisitorLimiter | null;
  live: boolean;
}

function runtimeFor(env: WorkerEnv): Runtime {
  const vars: EnvLike = {};
  for (const [k, v] of Object.entries(env)) {
    if (typeof v === "string") vars[k] = v;
  }
  // The Worker exists for live prices: never fall back to demo data.
  vars.REAL_PROVIDERS_ENABLED = "true";
  vars.MOCK_MODE = "false";
  const config = buildConfig(vars);
  const kv = env.UFW_CACHE;
  const registry = createRegistry(
    config,
    kv ? { serpapiCache: new KvCacheStore(kv), serpapiCounters: new KvCounterStore(kv) } : {},
  );
  return {
    config,
    registry,
    search: new SearchService(registry, new MemoryObservationStore(), config),
    limiter: kv ? new VisitorLimiter(new KvCounterStore(kv), config.visitorDailySearchLimit) : null,
    live: Boolean(config.serpapiKey),
  };
}

function baseHeaders(): Headers {
  const h = new Headers();
  h.set("content-type", "application/json; charset=utf-8");
  h.set("x-content-type-options", "nosniff");
  h.set("referrer-policy", "strict-origin-when-cross-origin");
  h.set("cache-control", "no-store");
  h.set("content-security-policy", "default-src 'none'; frame-ancestors 'none'");
  return h;
}

function json(body: unknown, status: number, cors: Headers, extra: Record<string, string> = {}): Response {
  const h = baseHeaders();
  cors.forEach((v, k) => h.set(k, v));
  for (const [k, v] of Object.entries(extra)) h.set(k, v);
  return new Response(JSON.stringify(body), { status, headers: h });
}

function corsHeaders(origin: string | null, allowed: string[]): { headers: Headers; allowed: boolean } {
  const h = new Headers();
  h.set("vary", "Origin");
  const ok = origin != null && allowed.includes(origin);
  if (ok) {
    h.set("access-control-allow-origin", origin);
    h.set("access-control-expose-headers", "Retry-After");
  }
  return { headers: h, allowed: ok };
}

async function readJson(request: Request): Promise<{ ok: true; body: unknown } | { ok: false; status: number; message: string }> {
  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > MAX_BODY_BYTES) return { ok: false, status: 413, message: "Permintaan terlalu besar" };
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) return { ok: false, status: 413, message: "Permintaan terlalu besar" };
  try {
    return { ok: true, body: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, status: 400, message: "Isi permintaan bukan JSON yang valid" };
  }
}

export async function handleRequest(request: Request, env: WorkerEnv, now: () => Date = () => new Date()): Promise<Response> {
  const rt = runtimeFor(env);
  const url = new URL(request.url);
  const origin = request.headers.get("origin");
  const cors = corsHeaders(origin, rt.config.corsAllowedOrigins);

  if (request.method === "OPTIONS") {
    if (!cors.allowed) {
      return json({ code: "ORIGIN_NOT_ALLOWED", message: "Origin tidak diizinkan", retryable: false }, 403, new Headers());
    }
    const h = new Headers(cors.headers);
    h.set("access-control-allow-methods", "GET, POST, OPTIONS");
    h.set("access-control-allow-headers", "Content-Type");
    h.set("access-control-max-age", "600");
    return new Response(null, { status: 204, headers: h });
  }

  const route = `${request.method} ${url.pathname.replace(/\/+$/, "")}`;
  try {
    switch (route) {
      case "GET /api/health":
        return json(
          {
            ok: true,
            mode: rt.live ? "LIVE" : "NOT_CONFIGURED",
            runtime: "cloudflare-worker",
            time: now().toISOString(),
            capabilities: WORKER_CAPABILITIES,
          },
          200,
          cors.headers,
        );
      case "GET /api/capabilities":
        return json({ runtime: "cloudflare-worker", capabilities: WORKER_CAPABILITIES }, 200, cors.headers);
      case "GET /api/providers/health": {
        const providers = rt.live ? await rt.search.providerHealth() : [];
        return json({ providers, live: rt.live }, 200, cors.headers);
      }
      case "GET /api/quota": {
        const usage = rt.registry.serpapi ? await rt.registry.serpapi.usage() : null;
        return json(quotaView(usage, rt.live, rt.config.visitorDailySearchLimit), 200, cors.headers);
      }
      case "POST /api/search/trip":
      case "POST /api/search/calendar": {
        if (!rt.live) {
          return json(
            {
              code: "ACCESS_NOT_CONFIGURED",
              message: "API ini belum diisi kunci SerpAPI oleh pengelola. Data demo tidak dipakai sebagai pengganti.",
              retryable: false,
            },
            503,
            cors.headers,
          );
        }
        const kind = route.endsWith("trip") ? "trip" : "calendar";
        if (rt.limiter) {
          const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
          const id = await visitorId(ip, env.VISITOR_SALT ?? "ufw");
          const check = await rt.limiter.reserve(id, searchUnits(kind, rt.config.realProviderCalendarDaysCap), now());
          if (!check.ok) {
            const retry = Math.max(1, Math.ceil((new Date(check.resetAt).getTime() - now().getTime()) / 1000));
            return json(
              { code: "VISITOR_LIMIT", message: visitorLimitMessage(check), retryable: false, used: check.used, limit: check.limit, resetAt: check.resetAt },
              429,
              cors.headers,
              { "retry-after": String(retry) },
            );
          }
        }
        const parsed = await readJson(request);
        if (!parsed.ok) {
          return json({ code: "VALIDATION_ERROR", message: parsed.message, retryable: false }, parsed.status, cors.headers);
        }
        const outcome =
          kind === "trip" ? await rt.search.searchTrip(parsed.body, now()) : await rt.search.searchCalendar(parsed.body, now());
        if (!outcome.ok) {
          return json({ code: "VALIDATION_ERROR", errors: outcome.issues, retryable: false }, 400, cors.headers);
        }
        return json(outcome.response, 200, cors.headers);
      }
      default:
        if (url.pathname.startsWith("/api/")) {
          return json(
            {
              code: "NOT_AVAILABLE_HERE",
              message: "Fitur ini hanya ada di server lengkap (akun, pantauan harga, dan lanjut pesan). API ini hanya untuk pencarian harga.",
              retryable: false,
              capabilities: WORKER_CAPABILITIES,
            },
            404,
            cors.headers,
          );
        }
        return json({ code: "NOT_FOUND", message: "Tidak ditemukan" }, 404, cors.headers);
    }
  } catch {
    // Never echo internals or keys.
    return json({ code: "INTERNAL_ERROR", message: "Terjadi kesalahan internal", retryable: true }, 500, cors.headers);
  }
}
