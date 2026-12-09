import type {
  AdapterHealth,
  NormalizedCard,
  NormalizedDetail,
  SourceAdapter,
  SourceSearchInput,
  TransportDriver,
} from '@product-hunt/source-sdk';
import {
  AmazonDeSessionTransport,
  isAmazonBlockedResponse,
  type AmazonDeSessionTransportOptions,
} from './sessionTransport.js';
import {
  AMAZON_DE_BASE_URL,
  parseAmazonDeDetailPage,
  parseAmazonDeSearchPage,
  toAbsoluteAmazonDeUrl,
} from './parser.js';

export interface AmazonDeAdapterOptions extends AmazonDeSessionTransportOptions {
  transport?: TransportDriver;
  healthCheckQuery?: string;
  includeSponsored?: boolean;
}

export function buildAmazonDeSearchUrl(input: SourceSearchInput, page = 1): string {
  const url = new URL('/s', AMAZON_DE_BASE_URL);
  if (input.query.trim()) {
    url.searchParams.set('k', input.query.trim());
  }
  if (page > 1) {
    url.searchParams.set('page', String(page));
  }
  if (input.extraParams) {
    for (const [k, v] of Object.entries(input.extraParams)) {
      if (k === 'includeSponsored') continue;
      url.searchParams.set(k, String(v));
    }
  }
  return url.toString();
}

const GENERIC_QUERY_TOKENS = new Set([
  'max',
  'pro',
  'plus',
  'mini',
  'lite',
  'ultra',
  'air',
  'new',
  'neu',
  'combo',
  'edition',
  'series',
  'gen',
  'version',
  'eu',
  'de',
  'v2',
  'v3',
  '3d',
  '2d',
  '4k',
  '5g',
  'hd',
  'the',
  'and',
  'for',
  'with',
  'fur',
  'fuer',
  'mit',
  'und',
  'der',
  'die',
  'das',
  'black',
  'white',
  'silver',
  'grey',
  'gray',
  'schwarz',
  'weiss',
  'silber',
  'grau',
  'blau',
]);

const ACCESSORY_TOKENS = new Set([
  'filter',
  'hepa',
  'duse',
  'dusen',
  'duese',
  'duesen',
  'nozzle',
  'nozzles',
  'ersatzteil',
  'ersatzteile',
  'ersatz',
  'zubehoer',
  'zubehor',
  'reifen',
  'druckplatte',
  'bauplatte',
  'druckbett',
  'pei',
  'peo',
  'ohrmuschel',
  'ohrpolster',
  'earpads',
  'schutzhuelle',
  'schutzhulle',
  'huelle',
  'hulle',
  'tasche',
  'case',
  'kabel',
  'netzteil',
  'ladegeraet',
  'ladegerat',
  'staubbeutel',
  'buerste',
  'burste',
  'diaper',
  'abdeckung',
  'cover',
  'halter',
  'staender',
  'stander',
]);

function normalizeSearchText(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/ä/g, 'a')
    .replace(/ö/g, 'o')
    .replace(/ü/g, 'u')
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isModelCodeToken(token: string): boolean {
  return /[a-z]/.test(token) && /\d/.test(token);
}

function isDistinctiveQueryToken(token: string): boolean {
  if (GENERIC_QUERY_TOKENS.has(token)) return false;
  if (/^\d{1,2}$/.test(token)) return false;
  if (isModelCodeToken(token)) return token.length >= 2;
  return token.length >= 3;
}

function matchesToken(haystackTokens: Set<string>, haystackArray: string[], token: string): boolean {
  if (haystackTokens.has(token)) return true;
  if (isModelCodeToken(token) && token.length >= 3) {
    return haystackArray.some(
      (ht) => ht.startsWith(token) && !/^\d/.test(ht.slice(token.length)),
    );
  }
  if (token.length >= 4 && !/^\d+$/.test(token)) {
    return haystackArray.some((ht) => ht.startsWith(token));
  }
  return false;
}

/**
 * Filters out Amazon search noise (accessories like nozzles, PEI build plates,
 * filament rolls, or alternative models/brands) so EU price benchmarks reflect
 * the actual target product.
 */
export function matchesAmazonQueryRelevance(
  card: Pick<NormalizedCard, 'title' | 'url' | 'raw'>,
  query: string,
): boolean {
  const normalizedQuery = normalizeSearchText(query);
  if (!normalizedQuery) return true;

  const queryTokens = Array.from(new Set(normalizedQuery.split(' ').filter(Boolean)));
  if (queryTokens.length === 0) return true;

  const normalizedTitle = normalizeSearchText(card.title);
  const titleTokens = normalizedTitle.split(' ').filter(Boolean);
  const titleSet = new Set(titleTokens);

  const queryWantsAccessory = queryTokens.some(
    (t) => ACCESSORY_TOKENS.has(t) || t === 'filament' || t === 'spule',
  );
  if (!queryWantsAccessory) {
    const titleIsAccessory = titleTokens.some(
      (t) =>
        ACCESSORY_TOKENS.has(t) ||
        t.endsWith('filter') ||
        t.endsWith('duse') ||
        t.endsWith('dusen') ||
        t.endsWith('platte') ||
        t.endsWith('polster'),
    );
    if (titleIsAccessory) return false;

    // Exclude pure filament spool listings (keep printer+filament bundles that mention printer/drucker)
    const mentionsFilament = titleSet.has('filament') || titleSet.has('petg') || titleSet.has('pla');
    const mentionsPrinter =
      titleSet.has('drucker') || titleSet.has('printer') || titleSet.has('combo');
    if (mentionsFilament && !mentionsPrinter) return false;
  }

  const haystackTokens = titleSet;
  const haystackArray = titleTokens;

  const distinctiveTokens = queryTokens.filter(isDistinctiveQueryToken);
  const matchedQueryTokens = queryTokens.filter((t) => matchesToken(haystackTokens, haystackArray, t));

  if (distinctiveTokens.length === 0) {
    return matchedQueryTokens.length === queryTokens.length;
  }

  const matchedDistinctive = distinctiveTokens.filter((t) =>
    matchesToken(haystackTokens, haystackArray, t),
  );

  if (distinctiveTokens.length === 1) {
    return matchedDistinctive.length === 1;
  }

  const modelCodeTokens = distinctiveTokens.filter(isModelCodeToken);
  if (modelCodeTokens.length > 0) {
    const matchedModelCodes = modelCodeTokens.filter((t) =>
      matchesToken(haystackTokens, haystackArray, t),
    );
    if (matchedModelCodes.length === 0) return false;
    return matchedDistinctive.length >= 2 || matchedQueryTokens.length >= 2;
  }

  if (queryTokens.includes('combo') && !titleSet.has('combo')) {
    return false;
  }

  // Require up to 3 distinctive tokens when the query specifies a multi-word model name
  // (e.g. "Elegoo Centauri Carbon" must not match "Elegoo Centauri 2 Combo").
  const requiredDistinctive = Math.min(distinctiveTokens.length, 3);
  return matchedDistinctive.length >= requiredDistinctive;
}

function matchesPriceBounds(
  card: NormalizedCard,
  priceFromEur?: number | null,
  priceToEur?: number | null,
): boolean {
  if (priceFromEur == null && priceToEur == null) return true;
  if (card.priceEur == null) return false;
  if (priceFromEur != null && priceFromEur > 0 && card.priceEur < priceFromEur) return false;
  if (priceToEur != null && priceToEur > 0 && card.priceEur > priceToEur) return false;
  return true;
}

export class AmazonDeAdapter implements SourceAdapter {
  readonly id = 'amazon_de';
  readonly name = 'Amazon.de';
  readonly type = 'retail_store' as const;
  readonly defaultIntervalMinutes = 360;
  readonly capabilities = {
    requiresBrowser: false,
    supportsCategorySweep: false,
    supportsPriceFilter: true,
    hasCardThumbnails: true,
  };

  private readonly transport: TransportDriver;
  private readonly healthCheckQuery: string;
  private readonly includeSponsored: boolean;

  constructor(options: AmazonDeAdapterOptions = {}) {
    this.transport =
      options.transport ??
      new AmazonDeSessionTransport({
        zipCode: options.zipCode,
        userAgent: options.userAgent,
        minDelayMs: options.minDelayMs,
        jitterMs: options.jitterMs,
        timeoutMs: options.timeoutMs,
        sessionTtlMs: options.sessionTtlMs,
        seedQuery: options.seedQuery,
      });
    this.healthCheckQuery = options.healthCheckQuery ?? 'Sony WH-1000XM5';
    this.includeSponsored = options.includeSponsored ?? false;
  }

  async search(input: SourceSearchInput): Promise<NormalizedCard[]> {
    const maxPages = Math.max(1, input.maxPages ?? 1);
    const maxResults = input.maxResults ?? 30;
    const includeSponsored =
      typeof input.extraParams?.includeSponsored === 'boolean'
        ? input.extraParams.includeSponsored
        : this.includeSponsored;

    const seen = new Set<string>();
    const results: NormalizedCard[] = [];

    for (let page = 1; page <= maxPages; page++) {
      const url = buildAmazonDeSearchUrl(input, page);
      const res = await this.transport.fetch(url);
      if (res.status !== 200 || isAmazonBlockedResponse(res.status, res.body)) {
        throw new Error(`Amazon.de search blocked/HTTP ${res.status} for ${url}`);
      }

      const parsed = parseAmazonDeSearchPage(res.body, { includeSponsored });
      if (parsed.isCaptcha) {
        throw new Error(`Amazon.de returned Robot Check captcha for ${url}`);
      }

      for (const card of parsed.cards) {
        if (seen.has(card.externalId)) continue;
        seen.add(card.externalId);
        if (!matchesPriceBounds(card, input.priceFromEur, input.priceToEur)) continue;
        if (!matchesAmazonQueryRelevance(card, input.query)) continue;
        results.push(card);
        if (results.length >= maxResults) {
          return results;
        }
      }

      if (!parsed.hasNextPage || parsed.cards.length === 0) {
        break;
      }
    }

    return results;
  }

  async fetchDetails(url: string, externalId: string): Promise<NormalizedDetail> {
    const targetUrl = toAbsoluteAmazonDeUrl(url);
    const res = await this.transport.fetch(targetUrl);
    if (res.status === 404 || res.status === 410) {
      return {
        sourceId: 'amazon_de',
        externalId,
        url: targetUrl,
        description: null,
        imageUrls: [],
        isAvailable: false,
        raw: { region: 'DE', currency: 'EUR', httpStatus: res.status },
      };
    }
    if (res.status !== 200 || isAmazonBlockedResponse(res.status, res.body)) {
      throw new Error(`Amazon.de detail blocked/HTTP ${res.status} for ${targetUrl}`);
    }

    return parseAmazonDeDetailPage(res.body, targetUrl, externalId);
  }

  async healthCheck(): Promise<AdapterHealth> {
    const t0 = Date.now();
    try {
      const url = buildAmazonDeSearchUrl({ query: this.healthCheckQuery, maxPages: 1 }, 1);
      const res = await this.transport.fetch(url, { skipRateLimit: true });
      const latencyMs = Date.now() - t0;

      if (isAmazonBlockedResponse(res.status, res.body)) {
        return {
          sourceId: this.id,
          ok: false,
          status: 'degraded',
          latencyMs,
          message: `Amazon.de returned HTTP ${res.status} / bot challenge`,
          checkedAt: new Date(),
        };
      }

      if (res.status !== 200) {
        return {
          sourceId: this.id,
          ok: false,
          status: 'down',
          latencyMs,
          message: `Unexpected HTTP ${res.status} from Amazon.de`,
          checkedAt: new Date(),
        };
      }

      const parsed = parseAmazonDeSearchPage(res.body);
      if (parsed.isCaptcha) {
        return {
          sourceId: this.id,
          ok: false,
          status: 'degraded',
          latencyMs,
          message: 'Amazon.de returned Robot Check captcha',
          checkedAt: new Date(),
        };
      }

      if (parsed.cards.length === 0) {
        return {
          sourceId: this.id,
          ok: false,
          status: 'degraded',
          latencyMs,
          message: `Amazon.de returned HTTP 200 but 0 priced organic cards (nodes=${parsed.totalResultNodes})`,
          checkedAt: new Date(),
        };
      }

      if (!parsed.isGermanLocation) {
        return {
          sourceId: this.id,
          ok: false,
          status: 'degraded',
          latencyMs,
          message: `Amazon.de delivery location is not Germany (${parsed.deliverTo ?? 'unknown'}) — prices may exclude 19% MwSt`,
          checkedAt: new Date(),
        };
      }

      return {
        sourceId: this.id,
        ok: true,
        status: 'healthy',
        latencyMs,
        message: `Parsed ${parsed.cards.length} organic products via ${res.tierUsed} (${parsed.deliverTo}, ${parsed.sponsoredCount} sponsored skipped)`,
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

export function createAmazonDeAdapter(options?: AmazonDeAdapterOptions): AmazonDeAdapter {
  return new AmazonDeAdapter(options);
}
