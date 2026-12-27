// Live FX snapshot (04_PROVIDER_AND_DATA_STRATEGY.md section 9). Requires a
// server-side API key; without one the app stays on the mock FX table.
// Pure conversion is separated so contract tests run offline.
import type { CurrencyCode, FxSnapshot } from "../domain/types.js";
import { ProviderError } from "./types.js";

interface FxApiResponse {
  // exchangerate.host (currencylayer-powered): { success, source, quotes },
  // where quotes use combined keys like "USDIDR" / "USDSAR".
  // open.er-api.com: { result: "success", base_code, rates }.
  success?: boolean;
  result?: string;
  base_code?: string;
  base?: string;
  source?: string;
  rates?: Record<string, number>;
  quotes?: Record<string, number>;
  error?: string | {
    code?: number;
    type?: string;
    info?: string;
    message?: string;
  };
}

function fxErrorText(payload: FxApiResponse): string {
  if (typeof payload.error === "string") {
    return payload.error;
  }
  if (payload.error && typeof payload.error === "object") {
    return [payload.error.code, payload.error.type, payload.error.info, payload.error.message]
      .filter((value) => value != null)
      .join(" ");
  }
  return "";
}

function isQuotaError(message: string): boolean {
  return /(?:quota|monthly|request volume|usage limit|access restricted|ran out)/i.test(message);
}

/**
 * Convert base-code rates to "IDR per one major unit of `currency`".
 * rates are per-one-base (e.g. USD). IDR per X = rates.IDR / rates.X.
 */
export function convertToIdrRate(rates: Record<string, number>, currency: string): number {
  const idr = rates.IDR;
  const perBase = rates[currency];
  if (idr == null || perBase == null || idr <= 0 || perBase <= 0) {
    throw new Error(`FX rate unavailable for ${currency}`);
  }
  return idr / perBase;
}

/** Keyless daily rates (ExchangeRate-API open access, attribution required:
 * https://www.exchangerate-api.com/docs/free). Used by live adapters when no
 * FX_API_KEY is set, so a live price is never converted with a made-up rate. */
export const KEYLESS_FX_HOST = "open.er-api.com";
export const KEYLESS_FX_URL = "https://open.er-api.com/v6/latest/USD";

export async function liveFxSnapshot(
  currency: CurrencyCode,
  apiKey: string | null,
  apiUrl: string,
  now: Date,
): Promise<FxSnapshot> {
  const url = new URL(apiUrl);
  if (!apiKey && url.hostname !== KEYLESS_FX_HOST) {
    throw new ProviderError("ACCESS_NOT_CONFIGURED", "FX_API_KEY belum tersedia", { retryable: false });
  }
  // exchangerate.host authenticates via access_key; open.er-api.com ignores it.
  if (apiKey) {
    url.searchParams.set("access_key", apiKey);
  }
  let res: Response;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  } catch {
    throw new ProviderError("PROVIDER_UNAVAILABLE", "FX API tidak dapat dijangkau", { retryable: true });
  }
  let payload: FxApiResponse = {};
  try {
    payload = (await res.json()) as FxApiResponse;
  } catch {
    // Status handling below still gives callers a stable public error even
    // when the upstream body is not JSON.
  }
  const providerMessage = fxErrorText(payload);
  if (isQuotaError(providerMessage)) {
    throw new ProviderError("QUOTA_EXCEEDED", "Kuota bulanan FX API telah habis", { retryable: false });
  }
  if (res.status === 429) {
    throw new ProviderError("RATE_LIMITED", "FX API sedang membatasi jumlah permintaan", { retryable: true });
  }
  if (res.status === 401 || res.status === 403) {
    throw new ProviderError("AUTH_REQUIRED", "Akses FX API ditolak", { retryable: false });
  }
  if (!res.ok) {
    throw new ProviderError("PROVIDER_UNAVAILABLE", `FX API HTTP ${res.status}`, { retryable: true });
  }
  const hasQuotes = payload.quotes != null && typeof payload.quotes === "object";
  const hasRates = payload.rates != null && typeof payload.rates === "object";
  const ok = payload.success !== false && payload.result !== "error" && (hasRates || hasQuotes);
  if (!ok) {
    throw new ProviderError("PROVIDER_UNAVAILABLE", "FX API menolak respons valid", { retryable: true });
  }
  const rates =
    hasRates
      ? (payload.rates as Record<string, number>)
      : normalizeQuotesToRates(payload.source ?? "USD", payload.quotes as Record<string, number>);
  return {
    rateIdrPerMajor: convertToIdrRate(rates, currency),
    base: currency,
    quote: "IDR",
    observedAt: now.toISOString(),
  };
}

/** Convert currencylayer-style combined quotes ("USDIDR": 17863) into a
 * per-source rates map ({ USD: 1, IDR: 17863 }) so convertToIdrRate works. */
function normalizeQuotesToRates(source: string, quotes: Record<string, number>): Record<string, number> {
  const rates: Record<string, number> = { [source]: 1 };
  for (const [pair, value] of Object.entries(quotes)) {
    if (pair.length === source.length + 3 && pair.startsWith(source)) {
      rates[pair.slice(source.length)] = Number(value);
    }
  }
  return rates;
}
