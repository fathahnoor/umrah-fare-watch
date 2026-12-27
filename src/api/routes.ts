// Application API routes. Query contracts follow 05_DATA_MODEL_AND_BACKEND.md.
import { Router } from "express";
import type { Request, Response } from "express";
import type { AppConfig } from "../config.js";
import { addDays, todayLocalDate } from "../domain/dates.js";
import { createRateLimiter } from "./rateLimit.js";
import type { AuthService } from "../services/authService.js";
import type { CoverageService } from "../services/coverageService.js";
import type { HandoffService } from "../services/handoffService.js";
import type { SearchService } from "../services/searchService.js";
import type { WatchlistService } from "../services/watchlistService.js";
import type { SerpapiCounterStore, SerpapiUsage } from "../providers/serpapi/serpapiClient.js";
import { quotaView } from "./quotaView.js";
import { searchUnits, visitorId, VisitorLimiter, visitorLimitMessage } from "../services/visitorLimit.js";

export interface RouteDeps {
  searchService: SearchService;
  watchlistService: WatchlistService;
  coverageService: CoverageService;
  authService: AuthService;
  handoffService: HandoffService;
  config: AppConfig;
  now: () => Date;
  visitorCounters?: SerpapiCounterStore;
  quotaUsage?: () => Promise<SerpapiUsage | null>;
  /** True when the active flight source is a paid live provider. */
  isLive?: () => boolean;
}

function calendarWindow(
  startRaw: string | null,
  endRaw: string | null,
  months: number,
  now: Date,
): { start: string; end: string } {
  const today = todayLocalDate(now);
  const start = startRaw && /^\d{4}-\d{2}-\d{2}$/.test(startRaw) ? startRaw : today;
  const end =
    endRaw && /^\d{4}-\d{2}-\d{2}$/.test(endRaw)
      ? endRaw
      : addDays(start, months * 31 - 1);
  return { start, end };
}

function sessionToken(req: Request): string | null {
  const token = req.headers["x-session-token"];
  return typeof token === "string" && token.trim() !== "" ? token.trim() : null;
}

/** Resolve the session to a user id; writes 401 when missing or expired. */
function requireUser(deps: RouteDeps, req: Request, res: Response): string | null {
  const token = sessionToken(req);
  const userId = deps.authService.authenticate(token, deps.now());
  if (userId == null) {
    res.status(401).json({
      code: "AUTH_REQUIRED",
      message: "Sesi tidak valid atau sudah kedaluwarsa",
      retryable: false,
      correlationId: res.locals.correlationId,
    });
    return null;
  }
  return userId;
}

export function createRoutes(deps: RouteDeps): Router {
  const router = Router();

  // Brute-force protection: credential attempts share one per-IP bucket.
  const authLimiter = createRateLimiter({ windowMs: 10 * 60_000, max: 20, scope: "auth" });
  // Provider-backed endpoints: each request can fan out to several provider
  // calls, so keep a separate, tighter bucket than the general API.
  const searchLimiter = createRateLimiter({ windowMs: 5 * 60_000, max: 60, scope: "search" });

  router.get("/health", (_req: Request, res: Response) => {
    res.json({
      ok: true,
      mode: deps.config.mockMode ? "MOCK" : "LIVE",
      time: deps.now().toISOString(),
      horizons: {
        userDays: deps.config.userHorizonDays,
        technicalFlightDays: deps.config.technicalFlightHorizonDays,
        mockHotelFrontierDays: deps.config.mockHotelFrontierDays,
      },
    });
  });

  const visitorLimiter = deps.visitorCounters
    ? new VisitorLimiter(deps.visitorCounters, deps.config.visitorDailySearchLimit)
    : null;
  // Salt per process: the hash only groups one visitor's requests for a day.
  const visitorSalt = Math.random().toString(36).slice(2);

  /** Per-visitor allowance for live sources. Writes 429 and returns false
   * when the visitor has used up today's share. */
  async function allowVisitor(req: Request, res: Response, units: number): Promise<boolean> {
    if (!visitorLimiter || !(deps.isLive?.() ?? false)) return true;
    const id = await visitorId(req.ip ?? "unknown", visitorSalt);
    const check = await visitorLimiter.reserve(id, units, deps.now());
    if (check.ok) return true;
    const retryAfterSec = Math.max(1, Math.ceil((new Date(check.resetAt).getTime() - deps.now().getTime()) / 1000));
    res.status(429).set("Retry-After", String(retryAfterSec)).json({
      code: "VISITOR_LIMIT",
      message: visitorLimitMessage(check),
      retryable: false,
      used: check.used,
      limit: check.limit,
      resetAt: check.resetAt,
      correlationId: res.locals.correlationId,
    });
    return false;
  }

  router.get("/quota", async (_req: Request, res: Response) => {
    const usage = deps.quotaUsage ? await deps.quotaUsage() : null;
    res.json(quotaView(usage, deps.isLive?.() ?? false, deps.config.visitorDailySearchLimit));
  });

  router.post("/search/trip", searchLimiter, async (req: Request, res: Response) => {
    if (!(await allowVisitor(req, res, searchUnits("trip", 0)))) return;
    const outcome = await deps.searchService.searchTrip(req.body, deps.now());
    if (!outcome.ok) {
      res.status(400).json({
        code: "VALIDATION_ERROR",
        errors: outcome.issues,
        retryable: false,
        correlationId: res.locals.correlationId,
      });
      return;
    }
    res.json(outcome.response);
  });

  router.post("/search/calendar", searchLimiter, async (req: Request, res: Response) => {
    if (!(await allowVisitor(req, res, searchUnits("calendar", deps.config.realProviderCalendarDaysCap)))) return;
    const outcome = await deps.searchService.searchCalendar(req.body, deps.now());
    if (!outcome.ok) {
      res.status(400).json({
        code: "VALIDATION_ERROR",
        errors: outcome.issues,
        retryable: false,
        correlationId: res.locals.correlationId,
      });
      return;
    }
    res.json(outcome.response);
  });

  router.post("/auth/register", authLimiter, (req: Request, res: Response) => {
    const outcome = deps.authService.register(req.body?.email, req.body?.password, deps.now());
    if (!outcome.ok) {
      const conflict = outcome.issues.some((i) => i.code === "CONFLICT");
      res.status(conflict ? 409 : 400).json({
        code: conflict ? "CONFLICT" : "VALIDATION_ERROR",
        errors: outcome.issues,
        retryable: false,
        correlationId: res.locals.correlationId,
      });
      return;
    }
    res.status(201).json(outcome.data);
  });

  router.post("/auth/login", authLimiter, (req: Request, res: Response) => {
    const outcome = deps.authService.login(req.body?.email, req.body?.password, deps.now());
    if (!outcome.ok) {
      res.status(401).json({
        code: "INVALID_CREDENTIALS",
        errors: outcome.issues,
        retryable: false,
        correlationId: res.locals.correlationId,
      });
      return;
    }
    res.json(outcome.data);
  });

  router.post("/auth/logout", (req: Request, res: Response) => {
    deps.authService.logout(sessionToken(req));
    res.json({ ok: true });
  });

  router.get("/auth/me", (req: Request, res: Response) => {
    const me = deps.authService.me(sessionToken(req), deps.now());
    if (!me) {
      res.status(401).json({ code: "AUTH_REQUIRED", message: "Belum masuk", retryable: false, correlationId: res.locals.correlationId });
      return;
    }
    res.json({ user: me });
  });

  router.post("/watchlist", async (req: Request, res: Response) => {
    const userId = requireUser(deps, req, res);
    if (userId == null) return;
    const outcome = await deps.watchlistService.create(userId, req.body, deps.now());
    if (!outcome.ok) {
      res.status(outcome.issues.some((i) => i.code === "NOT_FOUND") ? 404 : 400).json({
        code: outcome.issues.some((i) => i.code === "NOT_FOUND") ? "NOT_FOUND" : "VALIDATION_ERROR",
        errors: outcome.issues,
        retryable: false,
        correlationId: res.locals.correlationId,
      });
      return;
    }
    res.status(201).json(outcome.data);
  });

  router.get("/watchlist", (req: Request, res: Response) => {
    const userId = requireUser(deps, req, res);
    if (userId == null) return;
    res.json({ watchlists: deps.watchlistService.list(userId) });
  });

  router.delete("/watchlist/:id", (req: Request, res: Response) => {
    const userId = requireUser(deps, req, res);
    if (userId == null) return;
    const removed = deps.watchlistService.remove(userId, req.params.id as string);
    if (!removed) {
      res.status(404).json({
        code: "NOT_FOUND",
        message: "Pantauan tidak ditemukan",
        retryable: false,
        correlationId: res.locals.correlationId,
      });
      return;
    }
    res.json({ ok: true });
  });

  router.post("/watchlist/:id/check", async (req: Request, res: Response) => {
    const userId = requireUser(deps, req, res);
    if (userId == null) return;
    const outcome = await deps.watchlistService.check(userId, req.params.id as string, deps.now());
    if (!outcome.ok) {
      res.status(404).json({
        code: "NOT_FOUND",
        errors: outcome.issues,
        retryable: false,
        correlationId: res.locals.correlationId,
      });
      return;
    }
    res.json(outcome.data);
  });

  router.post("/watchlist/:id/budget", (req: Request, res: Response) => {
    const userId = requireUser(deps, req, res);
    if (userId == null) return;
    const raw = req.body?.thresholdIdrMinor;
    const thresholdIdrMinor = raw == null || raw === "" ? null : Number(raw);
    const outcome = deps.watchlistService.setBudget(userId, req.params.id as string, thresholdIdrMinor);
    if (!outcome.ok) {
      const notFound = outcome.issues.some((i) => i.code === "NOT_FOUND");
      res.status(notFound ? 404 : 400).json({
        code: notFound ? "NOT_FOUND" : "VALIDATION_ERROR",
        errors: outcome.issues,
        retryable: false,
        correlationId: res.locals.correlationId,
      });
      return;
    }
    res.json(outcome.data);
  });

  router.get("/alerts", (req: Request, res: Response) => {
    const userId = requireUser(deps, req, res);
    if (userId == null) return;
    const limitRaw = Number.parseInt(String(req.query.limit ?? "20"), 10);
    const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 50) : 20;
    res.json({ alerts: deps.watchlistService.alerts(userId, limit) });
  });

  router.get("/providers/health", async (_req: Request, res: Response) => {
    const health = await deps.searchService.providerHealth();
    res.json({ providers: health, correlationId: res.locals.correlationId });
  });

  router.get("/coverage", async (_req: Request, res: Response) => {
    const coverage = await deps.searchService.coverageOverview(deps.now());
    res.json(coverage);
  });

  router.post("/coverage/scan", searchLimiter, async (_req: Request, res: Response) => {
    const result = await deps.coverageService.runDueScans(deps.now());
    res.json(result);
  });

  router.get("/coverage/calendar", async (req: Request, res: Response) => {
    const now = deps.now();
    const startRaw = typeof req.query.start === "string" ? req.query.start : null;
    const endRaw = typeof req.query.end === "string" ? req.query.end : null;
    const monthsRaw = Number.parseInt(String(req.query.months ?? "12"), 10);
    const months = Number.isFinite(monthsRaw) ? Math.min(Math.max(monthsRaw, 1), 13) : 12;
    const { start, end } = calendarWindow(startRaw, endRaw, months, now);
    const days = await deps.coverageService.calendarDays(start, end, now);
    const hotelProvider = deps.searchService.coverageOverview(now);
    const frontier = (await hotelProvider).hotelFrontierDate;
    res.json({
      start,
      end,
      days,
      hotelFrontierDate: frontier,
      generatedAt: now.toISOString(),
    });
  });

  // M8 booking handoff (04_PROVIDER_AND_DATA_STRATEGY.md section 11).
  // Re-verify + change summary; no auth required (the plan id itself is an
  // opaque server-side reference, matching "produk tidak memproses booking").
  router.post("/handoff/prepare", async (req: Request, res: Response) => {
    const outcome = await deps.handoffService.prepare(req.body?.planId ?? null, deps.now());
    if (!outcome.ok) {
      res.status(outcome.code === "NOT_FOUND" ? 404 : 502).json({
        code: outcome.code,
        message: outcome.message,
        retryable: outcome.code === "PROVIDER_UNAVAILABLE",
        correlationId: res.locals.correlationId,
      });
      return;
    }
    res.json({ ...outcome.data, correlationId: res.locals.correlationId });
  });

  router.post("/handoff/confirm", async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { planId?: unknown; confirmPriceIdrMinor?: unknown };
    const outcome = await deps.handoffService.confirm(body.planId ?? null, body.confirmPriceIdrMinor ?? null, deps.now());
    if (!outcome.ok) {
      const status =
        outcome.code === "NOT_FOUND" ? 404 : outcome.code === "QUOTE_CHANGED" ? 409 : outcome.code === "INVALID_PROVIDER_RESPONSE" ? 502 : 502;
      res.status(status).json({
        code: outcome.code,
        message: outcome.message,
        retryable: false,
        correlationId: res.locals.correlationId,
      });
      return;
    }
    res.json({ ...outcome.data, correlationId: res.locals.correlationId });
  });

  return router;
}
