import {
  getExchangeRate,
  upsertExchangeRate,
  type Database,
} from '@product-hunt/db';

export const EUR_RSD_PAIR = 'EUR_RSD';
export const DEFAULT_EUR_TO_RSD_RATE = 117.2;
const DEFAULT_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

export interface ExchangeRateResult {
  eurToRsd: number;
  source: string;
  fetchedAt: Date;
  fromCache: boolean;
}

export interface ExchangeRateOptions {
  db?: Database;
  ttlMs?: number;
  forceRefresh?: boolean;
  fetchFn?: typeof fetch;
}

let inMemoryRate: { rate: number; source: string; fetchedAt: Date } | null = null;

/**
 * Fetches live EUR -> RSD exchange rate from public free endpoints.
 * Falls back cleanly to DEFAULT_EUR_TO_RSD_RATE (117.2) if offline.
 */
export async function fetchLiveEurToRsdRate(
  fetchFn: typeof fetch = fetch,
): Promise<{ rate: number; source: string }> {
  const endpoints: Array<{
    name: string;
    url: string;
    parse: (json: unknown) => number | null;
  }> = [
    {
      name: 'open.er-api.com',
      url: 'https://open.er-api.com/v6/latest/EUR',
      parse: (json) => {
        const rates = (json as { rates?: Record<string, unknown> })?.rates;
        const val = rates?.RSD;
        return typeof val === 'number' && val > 50 && val < 300 ? val : null;
      },
    },
    {
      name: 'frankfurter.app',
      url: 'https://api.frankfurter.app/latest?from=EUR&to=RSD',
      parse: (json) => {
        const rates = (json as { rates?: Record<string, unknown> })?.rates;
        const val = rates?.RSD;
        return typeof val === 'number' && val > 50 && val < 300 ? val : null;
      },
    },
  ];

  for (const ep of endpoints) {
    try {
      const resp = await fetchFn(ep.url, {
        signal: AbortSignal.timeout(5000),
        headers: { Accept: 'application/json' },
      });
      if (!resp.ok) continue;
      const json: unknown = await resp.json();
      const rate = ep.parse(json);
      if (rate !== null) {
        return { rate, source: ep.name };
      }
    } catch {
      // Try next endpoint
    }
  }

  return { rate: DEFAULT_EUR_TO_RSD_RATE, source: 'fallback_default' };
}

export async function getEurToRsdRate(
  options: ExchangeRateOptions = {},
): Promise<ExchangeRateResult> {
  const ttlMs = options.ttlMs ?? DEFAULT_CACHE_TTL_MS;
  const now = Date.now();

  if (!options.forceRefresh && inMemoryRate) {
    if (now - inMemoryRate.fetchedAt.getTime() < ttlMs) {
      return {
        eurToRsd: inMemoryRate.rate,
        source: inMemoryRate.source,
        fetchedAt: inMemoryRate.fetchedAt,
        fromCache: true,
      };
    }
  }

  if (options.db && !options.forceRefresh) {
    const cached = await getExchangeRate(options.db, EUR_RSD_PAIR);
    if (cached && now - cached.fetchedAt.getTime() < ttlMs && cached.rate > 50) {
      inMemoryRate = {
        rate: cached.rate,
        source: cached.source,
        fetchedAt: cached.fetchedAt,
      };
      return {
        eurToRsd: cached.rate,
        source: cached.source,
        fetchedAt: cached.fetchedAt,
        fromCache: true,
      };
    }
  }

  const live = await fetchLiveEurToRsdRate(options.fetchFn);
  const fetchedAt = new Date();
  inMemoryRate = { rate: live.rate, source: live.source, fetchedAt };

  if (options.db) {
    await upsertExchangeRate(options.db, {
      currencyPair: EUR_RSD_PAIR,
      rate: live.rate,
      source: live.source,
      fetchedAt,
    });
  }

  return {
    eurToRsd: live.rate,
    source: live.source,
    fetchedAt,
    fromCache: false,
  };
}

export function resetExchangeRateMemoryCache(): void {
  inMemoryRate = null;
}

/**
 * Converts a raw numeric listing price to EUR using the provided EUR->RSD rate.
 */
export function convertToEur(
  amount: number | null | undefined,
  currency: string | null | undefined,
  eurToRsdRate: number = DEFAULT_EUR_TO_RSD_RATE,
): number | null {
  if (amount === null || amount === undefined || !Number.isFinite(amount) || amount <= 0) {
    return null;
  }

  const cur = (currency ?? '').trim().toUpperCase();
  if (cur === 'EUR' || cur === '€' || cur === 'E') {
    return Math.round(amount * 100) / 100;
  }
  if (cur === 'RSD' || cur === 'DIN' || cur === 'DIN.' || cur === 'RSD.') {
    const safeRate = eurToRsdRate > 0 ? eurToRsdRate : DEFAULT_EUR_TO_RSD_RATE;
    return Math.round((amount / safeRate) * 100) / 100;
  }

  // Heuristic if currency is omitted: values >= 5000 in Serbian classifieds are almost always RSD
  if (!cur) {
    return amount >= 5000
      ? Math.round((amount / eurToRsdRate) * 100) / 100
      : Math.round(amount * 100) / 100;
  }

  return null;
}
