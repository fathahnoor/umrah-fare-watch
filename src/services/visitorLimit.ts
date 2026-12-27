// Per-visitor daily allowance for live searches. One visitor cannot spend the
// shared SerpAPI month on a public site. Runtime neutral: the counter store is
// memory or SQLite in Node and KV in the Cloudflare Worker. The visitor id is
// a salted hash, never the raw IP.
import type { SerpapiCounterStore } from "../providers/serpapi/serpapiClient.js";

export interface VisitorCheck {
  ok: boolean;
  used: number;
  limit: number;
  resetAt: string;
}

function nextUtcMidnight(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString();
}

export async function visitorId(ip: string, salt: string): Promise<string> {
  const bytes = new TextEncoder().encode(`${salt}|${ip}`);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].slice(0, 12).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export class VisitorLimiter {
  constructor(
    private readonly counters: SerpapiCounterStore,
    private readonly limit: number,
  ) {}

  /** Reserve `units` for this visitor today. limit 0 = no visitor limit. */
  async reserve(visitor: string, units: number, now: Date): Promise<VisitorCheck> {
    const resetAt = nextUtcMidnight(now);
    if (this.limit <= 0) {
      return { ok: true, used: 0, limit: 0, resetAt };
    }
    const key = `visitor:${now.toISOString().slice(0, 10)}:${visitor}`;
    const used = await this.counters.get(key);
    if (used + units > this.limit) {
      return { ok: false, used, limit: this.limit, resetAt };
    }
    let after = used;
    for (let i = 0; i < units; i += 1) {
      after = await this.counters.increment(key, 2 * 86_400_000);
    }
    return { ok: true, used: after, limit: this.limit, resetAt };
  }
}

export function visitorLimitMessage(check: VisitorCheck): string {
  return `Anda sudah memakai ${check.used} dari ${check.limit} jatah pencarian harga live hari ini. Jatah ini dibagi untuk semua pengunjung karena kuota gratis terbatas. Coba lagi besok, atau lihat harga acuan dan hasil yang tersimpan.`;
}

/** Units a request costs: a package search is 1, a calendar scan costs one
 * per day it may scan. */
export function searchUnits(kind: "trip" | "calendar", calendarDays: number): number {
  return kind === "trip" ? 1 : Math.max(1, calendarDays);
}
