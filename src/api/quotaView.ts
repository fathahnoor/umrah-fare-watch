import type { SerpapiUsage } from "../providers/serpapi/serpapiClient.js";

/** Public, secret-free view of the live search budget. */
export function quotaView(usage: SerpapiUsage | null, live: boolean, visitorDailyLimit: number) {
  return {
    live,
    visitorDailyLimit: live ? visitorDailyLimit : 0,
    cacheMinutes: usage ? Math.round(usage.cacheTtlMs / 60_000) : null,
    today: usage
      ? { used: usage.usedToday, limit: usage.dailyLimit, left: usage.dailyLimit > 0 ? Math.max(0, usage.dailyLimit - usage.usedToday) : null }
      : null,
    month: usage
      ? { used: usage.usedThisMonth, limit: usage.monthlyLimit, left: usage.monthlyLimit > 0 ? Math.max(0, usage.monthlyLimit - usage.usedThisMonth) : null }
      : null,
  };
}
