import {
  DEFAULT_EUR_TO_RSD_RATE,
  GotScrapingTransport,
  type AdapterHealth,
  type CategorySweepInput,
  type NormalizedCard,
  type NormalizedDetail,
  type SourceAdapter,
  type SourceSearchInput,
  type TransportDriver,
} from '@product-hunt/source-sdk';
import {
  KP_BASE_URL,
  applyCategorySweepCursor,
  parseKpDetailPage,
  parseKpSearchPage,
  toAbsoluteKpUrl,
} from './parser.js';

export const KP_DEFAULT_3D_PRINTERS_CATEGORY_URL =
  'https://www.kupujemprodajem.com/kompjuteri-desktop/3d-stampaci-i-skeneri/grupa/10/1381/1';

export interface KpAdapterOptions {
  transport?: TransportDriver;
  rsdPerEur?: number;
  minDelayMs?: number;
  jitterMs?: number;
  healthCheckQuery?: string;
}

export function parseNumericKpCategory(
  raw: string | undefined | null,
): { categoryId: string; groupId?: string } | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const match = trimmed.match(/^(\d+)(?:\/(\d+))?$/);
  if (!match?.[1]) return null;
  return match[2]
    ? { categoryId: match[1], groupId: match[2] }
    : { categoryId: match[1] };
}

function normalizeKpCategoryHint(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/đ/g, 'dj')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildKpSearchUrl(input: SourceSearchInput, page = 1): string {
  const url = new URL('/pretraga', KP_BASE_URL);
  if (input.query.trim()) {
    url.searchParams.set('keywords', input.query.trim());
  }
  const parsedCategory = parseNumericKpCategory(input.categoryId);
  if (parsedCategory) {
    url.searchParams.set('categoryId', parsedCategory.categoryId);
    if (parsedCategory.groupId) {
      url.searchParams.set('groupId', parsedCategory.groupId);
    }
  }
  if (input.priceFromEur != null && input.priceFromEur > 0) {
    url.searchParams.set('priceFrom', String(Math.floor(input.priceFromEur)));
    url.searchParams.set('currency', 'eur');
  }
  if (input.priceToEur != null && input.priceToEur > 0) {
    url.searchParams.set('priceTo', String(Math.ceil(input.priceToEur)));
    url.searchParams.set('currency', 'eur');
  }
  if (page > 1) {
    url.searchParams.set('page', String(page));
  }
  if (input.extraParams) {
    for (const [k, v] of Object.entries(input.extraParams)) {
      url.searchParams.set(k, String(v));
    }
  }
  return url.toString();
}

function applyKpSweepQueryParams(url: URL, input: CategorySweepInput): URL {
  url.searchParams.set('order', 'posted desc');
  if (input.priceFromEur != null && input.priceFromEur > 0) {
    url.searchParams.set('priceFrom', String(Math.floor(input.priceFromEur)));
    url.searchParams.set('currency', 'eur');
  }
  if (input.priceToEur != null && input.priceToEur > 0) {
    url.searchParams.set('priceTo', String(Math.ceil(input.priceToEur)));
    url.searchParams.set('currency', 'eur');
  }
  return url;
}

export function resolveKpSweepUrl(input: CategorySweepInput, page = 1): string | null {
  let url: URL | null = null;
  const parsedCategory = parseNumericKpCategory(input.categoryId);

  if (input.categoryUrl?.trim()) {
    const trimmed = input.categoryUrl.trim();
    const raw = trimmed.startsWith('http')
      ? trimmed
      : `${KP_BASE_URL}${trimmed.startsWith('/') ? '' : '/'}${trimmed}`;
    url = new URL(raw);
    // Replace trailing /<page> on /grupa/<cat>/<group>/<page> URLs
    const grupaMatch = url.pathname.match(/^(.*\/grupa\/\d+\/\d+)(?:\/\d+)?\/?$/);
    if (grupaMatch?.[1]) {
      url.pathname = `${grupaMatch[1]}/${page}`;
    } else if (page > 1) {
      url.searchParams.set('page', String(page));
    }
  } else if (parsedCategory) {
    url = new URL('/pretraga', KP_BASE_URL);
    url.searchParams.set('categoryId', parsedCategory.categoryId);
    if (parsedCategory.groupId) {
      url.searchParams.set('groupId', parsedCategory.groupId);
    }
    if (page > 1) url.searchParams.set('page', String(page));
  } else if (input.categoryId?.trim()) {
    const normalizedHint = normalizeKpCategoryHint(input.categoryId);
    if (
      normalizedHint.includes('3d') &&
      (normalizedHint.includes('stampac') || normalizedHint.includes('printer'))
    ) {
      url = new URL(KP_DEFAULT_3D_PRINTERS_CATEGORY_URL);
      if (page > 1) {
        url.pathname = url.pathname.replace(/\/\d+$/, `/${page}`);
      }
    }
  }

  if (!url) return null;
  return applyKpSweepQueryParams(url, input).toString();
}

export function buildKpCategorySweepUrl(input: CategorySweepInput, page = 1): string {
  const resolved = resolveKpSweepUrl(input, page);
  if (resolved) return resolved;

  const fallback = new URL('/pretraga', KP_BASE_URL);
  if (page > 1) fallback.searchParams.set('page', String(page));
  return applyKpSweepQueryParams(fallback, input).toString();
}

export class KpAdapter implements SourceAdapter {
  readonly id = 'kp';
  readonly name = 'KupujemProdajem';
  readonly type = 'classifieds' as const;
  readonly defaultIntervalMinutes = 45;
  readonly capabilities = {
    requiresBrowser: false,
    supportsCategorySweep: true,
    supportsPriceFilter: true,
    hasCardThumbnails: true,
  };

  private readonly transport: TransportDriver;
  private rsdPerEur: number;
  private readonly healthCheckQuery: string;

  constructor(options: KpAdapterOptions = {}) {
    this.transport =
      options.transport ??
      new GotScrapingTransport({
        minDelayMs: options.minDelayMs ?? 700,
        jitterMs: options.jitterMs ?? 500,
      });
    this.rsdPerEur = options.rsdPerEur ?? DEFAULT_EUR_TO_RSD_RATE;
    this.healthCheckQuery = options.healthCheckQuery ?? '3d stampac';
  }

  getLastFxRate(): number {
    return this.rsdPerEur;
  }

  async search(input: SourceSearchInput): Promise<NormalizedCard[]> {
    const maxPages = Math.max(1, input.maxPages ?? 2);
    const maxResults = input.maxResults ?? 100;
    const seen = new Set<string>();
    const results: NormalizedCard[] = [];

    for (let page = 1; page <= maxPages; page++) {
      const url = buildKpSearchUrl(input, page);
      const res = await this.transport.fetch(url);
      if (res.status !== 200) {
        throw new Error(`KP search HTTP ${res.status} for ${url}`);
      }

      const parsed = parseKpSearchPage(res.body, {
        discoveredVia: 'search',
        rsdPerEur: this.rsdPerEur,
      });
      this.rsdPerEur = parsed.rsdPerEur;

      if (parsed.isError) {
        throw new Error(`KP search returned Redux isError=true for ${url}`);
      }

      for (const card of parsed.cards) {
        if (seen.has(card.externalId)) continue;
        seen.add(card.externalId);
        results.push(card);
        if (results.length >= maxResults) {
          return results;
        }
      }

      if (page >= parsed.pages || parsed.cards.length === 0) {
        break;
      }
    }

    return results;
  }

  async sweepCategory(input: CategorySweepInput): Promise<NormalizedCard[]> {
    const firstPageUrl = resolveKpSweepUrl(input, 1);
    if (!firstPageUrl) {
      return [];
    }

    const maxPages = Math.max(1, input.maxPages ?? 2);
    const maxResults = input.maxResults ?? 60;
    const seen = new Set<string>();
    const results: NormalizedCard[] = [];

    for (let page = 1; page <= maxPages; page++) {
      const url = page === 1 ? firstPageUrl : resolveKpSweepUrl(input, page);
      if (!url) break;
      const res = await this.transport.fetch(url);
      if (res.status !== 200) {
        throw new Error(`KP category sweep HTTP ${res.status} for ${url}`);
      }

      const parsed = parseKpSearchPage(res.body, {
        discoveredVia: 'category_sweep',
        rsdPerEur: this.rsdPerEur,
      });
      this.rsdPerEur = parsed.rsdPerEur;

      if (parsed.isError) {
        throw new Error(`KP category sweep returned Redux isError=true for ${url}`);
      }

      const { cards, reachedCursor } = applyCategorySweepCursor(
        parsed.cards,
        input.lastSeenExternalId,
        seen,
      );

      for (const card of cards) {
        results.push(card);
        if (results.length >= maxResults) {
          return results;
        }
      }

      if (reachedCursor || page >= parsed.pages || parsed.cards.length === 0) {
        break;
      }
    }

    return results;
  }

  async fetchDetails(url: string, externalId: string): Promise<NormalizedDetail> {
    const targetUrl = toAbsoluteKpUrl(url, externalId);
    const res = await this.transport.fetch(targetUrl);
    if (res.status === 404 || res.status === 410) {
      return {
        sourceId: 'kp',
        externalId,
        url: targetUrl,
        description: null,
        imageUrls: [],
        isAvailable: false,
        raw: { httpStatus: res.status, expiredReason: `http_${res.status}` },
      };
    }
    if (res.status !== 200) {
      throw new Error(`KP detail HTTP ${res.status} for ${targetUrl}`);
    }

    const detail = parseKpDetailPage(res.body, targetUrl, externalId, {
      rsdPerEur: this.rsdPerEur,
    });
    const fx = detail.raw?.rsdPerEur;
    if (typeof fx === 'number' && fx > 50) {
      this.rsdPerEur = fx;
    }
    return detail;
  }

  async healthCheck(): Promise<AdapterHealth> {
    const t0 = Date.now();
    try {
      const url = buildKpSearchUrl({ query: this.healthCheckQuery, maxPages: 1 }, 1);
      const res = await this.transport.fetch(url, { skipRateLimit: true });
      const latencyMs = Date.now() - t0;

      if (res.status !== 200) {
        return {
          sourceId: this.id,
          ok: false,
          status: 'down',
          latencyMs,
          message: `Unexpected HTTP ${res.status} from KP`,
          checkedAt: new Date(),
        };
      }

      const parsed = parseKpSearchPage(res.body, { rsdPerEur: this.rsdPerEur });
      if (parsed.isError || parsed.cards.length === 0) {
        return {
          sourceId: this.id,
          ok: false,
          status: 'degraded',
          latencyMs,
          message: parsed.isError
            ? 'KP returned Redux search.isError=true (possible fingerprint/soft-block)'
            : 'KP returned 0 parsed listings for probe query',
          checkedAt: new Date(),
        };
      }

      return {
        sourceId: this.id,
        ok: true,
        status: 'healthy',
        latencyMs,
        message: `Parsed ${parsed.cards.length} cards (${parsed.total} total, FX ${parsed.rsdPerEur} RSD/EUR)`,
        checkedAt: new Date(),
      };
    } catch (err) {
      return {
        sourceId: this.id,
        ok: false,
        status: 'down',
        latencyMs: Date.now() - t0,
        message: err instanceof Error ? err.message : String(err),
        checkedAt: new Date(),
      };
    }
  }
}

export function createKpAdapter(options?: KpAdapterOptions): KpAdapter {
  return new KpAdapter(options);
}
