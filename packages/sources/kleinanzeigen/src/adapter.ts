import {
  GotScrapingTransport,
  type AdapterHealth,
  type CategorySweepInput,
  type NormalizedCard,
  type NormalizedDetail,
  type SourceAdapter,
  type SourceSearchInput,
  type TransportDriver,
  type TransportResponse,
} from '@product-hunt/source-sdk';
import {
  KLEINANZEIGEN_BASE_URL,
  KLEINANZEIGEN_SOURCE_ID,
  applyCategorySweepCursor,
  detectKleinanzeigenBlock,
  parseKleinanzeigenDetailPage,
  parseKleinanzeigenSearchPage,
  toAbsoluteKleinanzeigenUrl,
} from './parser.js';

/** Newest-first "3d drucker" offers inside PC-Zubehör & Software (c225), where 3D printers are listed. */
export const KLEINANZEIGEN_DEFAULT_3D_PRINTERS_CATEGORY_URL =
  'https://www.kleinanzeigen.de/s-anzeige:angebote/sortierung:neuste/3d-drucker/k0c225';

export interface KleinanzeigenAdapterOptions {
  transport?: TransportDriver;
  minDelayMs?: number;
  jitterMs?: number;
  healthCheckQuery?: string;
}

const LOCATION_TOKEN_RE = /^(k0)?(c\d+)?(l\d+)?(r\d+)?$/;

/** Accepts "225" or "c225" and returns the URL token "c225". */
export function parseKleinanzeigenCategoryId(raw: string | undefined | null): string | null {
  const match = raw?.trim().match(/^c?(\d+)$/i);
  return match?.[1] ? `c${match[1]}` : null;
}

export function slugifyKleinanzeigenQuery(query: string): string {
  const slug = query
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  return encodeURIComponent(slug);
}

function buildPriceSegment(
  priceFromEur: number | null | undefined,
  priceToEur: number | null | undefined,
): string | null {
  const from = priceFromEur != null && priceFromEur > 0 ? String(Math.floor(priceFromEur)) : '';
  const to = priceToEur != null && priceToEur > 0 ? String(Math.ceil(priceToEur)) : '';
  return from || to ? `preis:${from}:${to}` : null;
}

function joinSearchPath(segments: string[]): string {
  return `${KLEINANZEIGEN_BASE_URL}/s-${segments.join('/')}`;
}

/**
 * Builds an offers-only ("anzeige:angebote") search URL using Kleinanzeigen's path grammar:
 * /s-anzeige:angebote/[preis:MIN:MAX/][seite:N/]<keyword-slug>/k0[cXXX]
 */
export function buildKleinanzeigenSearchUrl(input: SourceSearchInput, page = 1): string {
  const filters = ['anzeige:angebote'];
  const price = buildPriceSegment(input.priceFromEur, input.priceToEur);
  if (price) filters.push(price);
  if (input.extraParams) {
    for (const [k, v] of Object.entries(input.extraParams)) {
      filters.push(`${encodeURIComponent(k)}:${encodeURIComponent(String(v))}`);
    }
  }
  if (page > 1) filters.push(`seite:${page}`);

  const slug = slugifyKleinanzeigenQuery(input.query ?? '');
  const category = parseKleinanzeigenCategoryId(input.categoryId) ?? '';
  if (slug) return joinSearchPath([...filters, slug, `k0${category}`]);
  if (category) return joinSearchPath([...filters, category]);
  return joinSearchPath([...filters, 'k0']);
}

function isThreeDPrinterHint(raw: string): boolean {
  const norm = raw
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  return norm.includes('3d') && /(drucker|printer|stampac)/.test(norm);
}

/**
 * Rewrites a Kleinanzeigen search/category URL so it is sorted newest-first, carries the sweep price
 * filter, and points at the requested page. Non-search URLs are returned unchanged for page 1 only.
 */
function rewriteSweepUrl(rawUrl: string, input: CategorySweepInput, page: number): string | null {
  const absolute = toAbsoluteKleinanzeigenUrl(rawUrl);
  const url = new URL(absolute);
  if (!url.pathname.startsWith('/s-')) {
    return page === 1 ? url.toString() : null;
  }

  const segments = url.pathname.slice(3).split('/').filter(Boolean);
  const offerFilters: string[] = [];
  const otherFilters: string[] = [];
  const terms: string[] = [];
  let existingPrice: string | null = null;
  for (const seg of segments) {
    if (!seg.includes(':')) {
      terms.push(seg);
    } else if (seg.startsWith('anzeige:')) {
      offerFilters.push(seg);
    } else if (seg.startsWith('preis:')) {
      existingPrice = seg;
    } else if (!seg.startsWith('sortierung:') && !seg.startsWith('seite:')) {
      otherFilters.push(seg);
    }
  }
  if (terms.length === 0) return null;
  const lastTerm = terms[terms.length - 1] ?? '';
  if (!LOCATION_TOKEN_RE.test(lastTerm) && terms.length === 1) {
    // "/s-<category-slug>" without a trailing cXXX/k0 token cannot be paginated reliably.
    return page === 1 ? url.toString() : null;
  }

  const price = buildPriceSegment(input.priceFromEur, input.priceToEur) ?? existingPrice;
  const filters = [
    ...offerFilters,
    'sortierung:neuste',
    ...(price ? [price] : []),
    ...otherFilters,
    ...(page > 1 ? [`seite:${page}`] : []),
  ];
  url.pathname = `/s-${[...filters, ...terms].join('/')}`;
  return url.toString();
}

export function resolveKleinanzeigenSweepUrl(input: CategorySweepInput, page = 1): string | null {
  if (input.categoryUrl?.trim()) {
    return rewriteSweepUrl(input.categoryUrl.trim(), input, page);
  }
  const category = parseKleinanzeigenCategoryId(input.categoryId);
  if (category) {
    return rewriteSweepUrl(`/s-anzeige:angebote/${category}`, input, page);
  }
  if (input.categoryId?.trim() && isThreeDPrinterHint(input.categoryId)) {
    return rewriteSweepUrl(KLEINANZEIGEN_DEFAULT_3D_PRINTERS_CATEGORY_URL, input, page);
  }
  return null;
}

export function buildKleinanzeigenCategorySweepUrl(input: CategorySweepInput, page = 1): string {
  return (
    resolveKleinanzeigenSweepUrl(input, page) ??
    (rewriteSweepUrl('/s-anzeige:angebote/k0', input, page) as string)
  );
}

function assertNotBlocked(res: TransportResponse, label: string, url: string): void {
  const reason = detectKleinanzeigenBlock(res.body, res.status, res.headers);
  if (reason) {
    throw new Error(`Kleinanzeigen ${label} blocked (${reason}) for ${url}`);
  }
}

export class KleinanzeigenAdapter implements SourceAdapter {
  readonly id = KLEINANZEIGEN_SOURCE_ID;
  readonly name = 'Kleinanzeigen';
  readonly type = 'classifieds' as const;
  readonly defaultIntervalMinutes = 45;
  readonly capabilities = {
    requiresBrowser: false,
    supportsCategorySweep: true,
    supportsPriceFilter: true,
    hasCardThumbnails: true,
  };

  private readonly transport: TransportDriver;
  private readonly healthCheckQuery: string;

  constructor(options: KleinanzeigenAdapterOptions = {}) {
    this.transport =
      options.transport ??
      new GotScrapingTransport({
        minDelayMs: options.minDelayMs ?? 900,
        jitterMs: options.jitterMs ?? 600,
        locales: ['de-DE', 'en-US'],
      });
    this.healthCheckQuery = options.healthCheckQuery ?? '3d drucker';
  }

  private async fetchListingPage(
    url: string,
    label: string,
    discoveredVia: 'search' | 'category_sweep',
  ) {
    const res = await this.transport.fetch(url);
    assertNotBlocked(res, label, url);
    if (res.status !== 200) {
      throw new Error(`Kleinanzeigen ${label} HTTP ${res.status} for ${url}`);
    }
    const parsed = parseKleinanzeigenSearchPage(res.body, { discoveredVia, status: res.status });
    if (!parsed.isRecognizedLayout) {
      throw new Error(`Kleinanzeigen ${label} page layout not recognized for ${url}`);
    }
    return parsed;
  }

  async search(input: SourceSearchInput): Promise<NormalizedCard[]> {
    const maxPages = Math.max(1, input.maxPages ?? 2);
    const maxResults = input.maxResults ?? 100;
    const seen = new Set<string>();
    const results: NormalizedCard[] = [];

    for (let page = 1; page <= maxPages; page++) {
      const url = buildKleinanzeigenSearchUrl(input, page);
      const parsed = await this.fetchListingPage(url, 'search', 'search');

      for (const card of parsed.cards) {
        if (seen.has(card.externalId)) continue;
        seen.add(card.externalId);
        results.push(card);
        if (results.length >= maxResults) return results;
      }

      if (page >= parsed.pages || parsed.cards.length === 0) break;
    }

    return results;
  }

  async sweepCategory(input: CategorySweepInput): Promise<NormalizedCard[]> {
    const firstPageUrl = resolveKleinanzeigenSweepUrl(input, 1);
    if (!firstPageUrl) return [];

    const maxPages = Math.max(1, input.maxPages ?? 2);
    const maxResults = input.maxResults ?? 60;
    const seen = new Set<string>();
    const results: NormalizedCard[] = [];

    for (let page = 1; page <= maxPages; page++) {
      const url = page === 1 ? firstPageUrl : resolveKleinanzeigenSweepUrl(input, page);
      if (!url) break;
      const parsed = await this.fetchListingPage(url, 'category sweep', 'category_sweep');

      const { cards, reachedCursor } = applyCategorySweepCursor(
        parsed.cards,
        input.lastSeenExternalId,
        seen,
      );
      for (const card of cards) {
        results.push(card);
        if (results.length >= maxResults) return results;
      }

      if (reachedCursor || page >= parsed.pages || parsed.cards.length === 0) break;
    }

    return results;
  }

  async fetchDetails(url: string, externalId: string): Promise<NormalizedDetail> {
    const targetUrl = toAbsoluteKleinanzeigenUrl(url, externalId);
    const res = await this.transport.fetch(targetUrl);
    const unavailable = (reason: string): NormalizedDetail => ({
      sourceId: this.id,
      externalId,
      url: targetUrl,
      description: null,
      imageUrls: [],
      isAvailable: false,
      raw: { httpStatus: res.status, finalUrl: res.finalUrl, expiredReason: reason },
    });

    if (res.status === 404 || res.status === 410) {
      return unavailable(`http_${res.status}`);
    }
    assertNotBlocked(res, 'detail', targetUrl);
    if (res.status !== 200) {
      throw new Error(`Kleinanzeigen detail HTTP ${res.status} for ${targetUrl}`);
    }
    // Removed ads redirect to a category/search page instead of returning 404.
    if (res.finalUrl && !res.finalUrl.includes(externalId)) {
      return unavailable('redirected_away');
    }

    return parseKleinanzeigenDetailPage(res.body, targetUrl, externalId);
  }

  async healthCheck(): Promise<AdapterHealth> {
    const t0 = Date.now();
    try {
      const url = buildKleinanzeigenSearchUrl({ query: this.healthCheckQuery, maxPages: 1 }, 1);
      const res = await this.transport.fetch(url, { skipRateLimit: true });
      const latencyMs = Date.now() - t0;

      const blockReason = detectKleinanzeigenBlock(res.body, res.status, res.headers);
      if (blockReason) {
        return {
          sourceId: this.id,
          ok: false,
          status: 'degraded',
          latencyMs,
          message: `Kleinanzeigen returned a block/captcha page (${blockReason})`,
          checkedAt: new Date(),
        };
      }
      if (res.status !== 200) {
        return {
          sourceId: this.id,
          ok: false,
          status: 'down',
          latencyMs,
          message: `Unexpected HTTP ${res.status} from Kleinanzeigen`,
          checkedAt: new Date(),
        };
      }

      const parsed = parseKleinanzeigenSearchPage(res.body);
      if (parsed.cards.length === 0) {
        return {
          sourceId: this.id,
          ok: false,
          status: 'degraded',
          latencyMs,
          message: parsed.isRecognizedLayout
            ? 'Kleinanzeigen returned 0 parsed listings for probe query'
            : 'Kleinanzeigen search page layout not recognized (possible markup change)',
          checkedAt: new Date(),
        };
      }

      return {
        sourceId: this.id,
        ok: true,
        status: 'healthy',
        latencyMs,
        message: `Parsed ${parsed.cards.length} cards (${parsed.total} total)`,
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

export function createKleinanzeigenAdapter(
  options?: KleinanzeigenAdapterOptions,
): KleinanzeigenAdapter {
  return new KleinanzeigenAdapter(options);
}
