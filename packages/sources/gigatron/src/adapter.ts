import {
  DEFAULT_EUR_TO_RSD_RATE,
  GotScrapingTransport,
  eurToRsd,
  type AdapterHealth,
  type NormalizedCard,
  type NormalizedDetail,
  type SourceAdapter,
  type SourceSearchInput,
  type TransportDriver,
} from '@product-hunt/source-sdk';
import {
  GIGATRON_BASE_URL,
  parseGigatronDetailPage,
  parseGigatronSearchPage,
  toAbsoluteGigatronUrl,
} from './parser.js';

export const GIGATRON_MAX_PRICE_BOUND_RSD = 9_999_999;

export interface GigatronAdapterOptions {
  transport?: TransportDriver;
  rsdPerEur?: number;
  minDelayMs?: number;
  jitterMs?: number;
  healthCheckQuery?: string;
}

export function buildGigatronSearchUrl(
  input: SourceSearchInput,
  page = 1,
  rsdPerEur = DEFAULT_EUR_TO_RSD_RATE,
): string {
  const url = new URL('/pretraga', GIGATRON_BASE_URL);
  if (input.query.trim()) {
    url.searchParams.set('q', input.query.trim());
  }

  // Gigatron VTEX requires both numeric bounds in price=min:max (open-ended bounds return 0 items)
  const hasMin = input.priceFromEur != null && input.priceFromEur > 0;
  const hasMax = input.priceToEur != null && input.priceToEur > 0;
  if (hasMin || hasMax) {
    const minRsd = hasMin ? eurToRsd(input.priceFromEur as number, rsdPerEur) : 0;
    const maxRsd = hasMax
      ? eurToRsd(input.priceToEur as number, rsdPerEur)
      : GIGATRON_MAX_PRICE_BOUND_RSD;
    url.searchParams.set('price', `${minRsd}:${maxRsd}`);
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

const GENERIC_QUERY_TOKENS = new Set([
  'max',
  'pro',
  'plus',
  'mini',
  'lite',
  'ultra',
  'air',
  'new',
  'novo',
  'combo',
  'edition',
  'series',
  'gen',
  'version',
  'v2',
  'v3',
  '3d',
  '2d',
  '4k',
  '5g',
  'hd',
  'sa',
  'za',
  'od',
  'do',
  'na',
  'po',
  'u',
  'i',
  'ili',
  'the',
  'and',
  'for',
  'with',
  'black',
  'white',
  'crni',
  'crna',
  'beli',
  'bela',
  'sivi',
  'siva',
]);

function normalizeGigatronSearchText(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/đ/g, 'dj')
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
  // Pure short numbers (<= 2 digits like "2", "3", "30") trigger VTEX OR-fallback noise (e.g. "30 kg", "1/30")
  if (/^\d{1,2}$/.test(token)) return false;
  if (isModelCodeToken(token)) return token.length >= 2;
  return token.length >= 3;
}

function cardMatchesQueryToken(
  haystackTokens: Set<string>,
  haystackArray: string[],
  token: string,
): boolean {
  if (haystackTokens.has(token)) return true;
  // Safe prefix match for alphanumeric model codes (e.g. 1000xm5 -> 1000xm5b, g30 -> g30max)
  // without matching numeric extensions (g30 must not match g300).
  if (isModelCodeToken(token) && token.length >= 3) {
    return haystackArray.some(
      (ht) => ht.startsWith(token) && !/^\d/.test(ht.slice(token.length)),
    );
  }
  // Safe prefix match for Serbian word inflections (e.g. stampac -> stampaci)
  if (token.length >= 4 && !/^\d+$/.test(token)) {
    return haystackArray.some((ht) => ht.startsWith(token));
  }
  return false;
}

/**
 * Filters out Gigatron VTEX silent OR-fallback noise (e.g. "30 kg" dumbbells,
 * "1/30" markers, "Pro Max" phone cases, or brand-only power banks when a
 * specific model query like "Xiaomi G30 Max" has 0 exact hits in the price band).
 */
export function matchesSearchQueryRelevance(
  card: Pick<NormalizedCard, 'title' | 'url' | 'raw'>,
  query: string,
): boolean {
  const normalizedQuery = normalizeGigatronSearchText(query);
  if (!normalizedQuery) return true;

  const queryTokens = Array.from(new Set(normalizedQuery.split(' ').filter(Boolean)));
  if (queryTokens.length === 0) return true;

  const brand = typeof card.raw?.brand === 'string' ? card.raw.brand : '';
  let urlPath = '';
  try {
    urlPath = new URL(card.url).pathname;
  } catch {
    urlPath = card.url;
  }
  const haystackText = normalizeGigatronSearchText(`${card.title} ${brand} ${urlPath}`);
  const haystackArray = haystackText.split(' ').filter(Boolean);
  const haystackTokens = new Set(haystackArray);

  const distinctiveTokens = queryTokens.filter(isDistinctiveQueryToken);
  const matchedQueryTokens = queryTokens.filter((t) =>
    cardMatchesQueryToken(haystackTokens, haystackArray, t),
  );

  // If the query consists purely of generic/short tokens (e.g. "3D", "Pro Max"), require all of them
  if (distinctiveTokens.length === 0) {
    return matchedQueryTokens.length === queryTokens.length;
  }

  const matchedDistinctive = distinctiveTokens.filter((t) =>
    cardMatchesQueryToken(haystackTokens, haystackArray, t),
  );

  // Single distinctive token (e.g. "BHR08C6EU", "Sony", "3D stampac"): require that token
  if (distinctiveTokens.length === 1) {
    return matchedDistinctive.length === 1;
  }

  // Multi-token query (2+ distinctive tokens):
  // If alphanumeric model codes are present (e.g. g30, 1000xm5, p1s, t14, a1), require at least
  // one model code match AND either 2+ distinctive tokens or 2+ total query tokens.
  const modelCodeTokens = distinctiveTokens.filter(isModelCodeToken);
  if (modelCodeTokens.length > 0) {
    const matchedModelCodes = modelCodeTokens.filter((t) =>
      cardMatchesQueryToken(haystackTokens, haystackArray, t),
    );
    if (matchedModelCodes.length === 0) return false;
    return matchedDistinctive.length >= 2 || matchedQueryTokens.length >= 2;
  }

  // Multi-word query without alphanumeric model codes (e.g. "Elegoo Centauri Carbon"):
  // require at least 2 distinctive tokens to match.
  return matchedDistinctive.length >= 2;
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

export class GigatronAdapter implements SourceAdapter {
  readonly id = 'gigatron';
  readonly name = 'Gigatron';
  readonly type = 'retail_store' as const;
  readonly defaultIntervalMinutes = 360;
  readonly capabilities = {
    requiresBrowser: false,
    supportsCategorySweep: false,
    supportsPriceFilter: true,
    hasCardThumbnails: true,
  };

  private readonly transport: TransportDriver;
  private readonly rsdPerEur: number;
  private readonly healthCheckQuery: string;

  constructor(options: GigatronAdapterOptions = {}) {
    this.transport =
      options.transport ??
      new GotScrapingTransport({
        minDelayMs: options.minDelayMs ?? 650,
        jitterMs: options.jitterMs ?? 450,
      });
    this.rsdPerEur = options.rsdPerEur ?? DEFAULT_EUR_TO_RSD_RATE;
    this.healthCheckQuery = options.healthCheckQuery ?? '3D stampac';
  }

  async search(input: SourceSearchInput): Promise<NormalizedCard[]> {
    const maxPages = Math.max(1, input.maxPages ?? 1);
    const maxResults = input.maxResults ?? 60;
    const seen = new Set<string>();
    const results: NormalizedCard[] = [];

    for (let page = 1; page <= maxPages; page++) {
      const url = buildGigatronSearchUrl(input, page, this.rsdPerEur);
      const res = await this.transport.fetch(url);
      if (res.status !== 200) {
        throw new Error(`Gigatron search HTTP ${res.status} for ${url}`);
      }

      const parsed = parseGigatronSearchPage(res.body, {
        rsdPerEur: this.rsdPerEur,
      });

      for (const card of parsed.cards) {
        if (seen.has(card.externalId)) continue;
        seen.add(card.externalId);
        if (!matchesPriceBounds(card, input.priceFromEur, input.priceToEur)) continue;
        if (!matchesSearchQueryRelevance(card, input.query)) continue;
        results.push(card);
        if (results.length >= maxResults) {
          return results;
        }
      }

      if (page >= parsed.maxPage || parsed.cards.length === 0) {
        break;
      }
    }

    return results;
  }

  async fetchDetails(url: string, externalId: string): Promise<NormalizedDetail> {
    const targetUrl = toAbsoluteGigatronUrl(url);
    const res = await this.transport.fetch(targetUrl);
    if (res.status === 404 || res.status === 410) {
      return {
        sourceId: 'gigatron',
        externalId,
        url: targetUrl,
        description: null,
        imageUrls: [],
        isAvailable: false,
        raw: { httpStatus: res.status },
      };
    }
    if (res.status !== 200) {
      throw new Error(`Gigatron detail HTTP ${res.status} for ${targetUrl}`);
    }

    return parseGigatronDetailPage(res.body, targetUrl, externalId, {
      rsdPerEur: this.rsdPerEur,
    });
  }

  async healthCheck(): Promise<AdapterHealth> {
    const t0 = Date.now();
    try {
      const url = buildGigatronSearchUrl({ query: this.healthCheckQuery, maxPages: 1 }, 1, this.rsdPerEur);
      const res = await this.transport.fetch(url, { skipRateLimit: true });
      const latencyMs = Date.now() - t0;

      if (res.status === 403 || res.status === 429) {
        return {
          sourceId: this.id,
          ok: false,
          status: 'degraded',
          latencyMs,
          message: `Gigatron returned HTTP ${res.status} (WAF/rate limit)`,
          checkedAt: new Date(),
        };
      }

      if (res.status !== 200) {
        return {
          sourceId: this.id,
          ok: false,
          status: 'down',
          latencyMs,
          message: `Unexpected HTTP ${res.status} from Gigatron`,
          checkedAt: new Date(),
        };
      }

      const parsed = parseGigatronSearchPage(res.body, { rsdPerEur: this.rsdPerEur });
      if (parsed.cards.length === 0) {
        return {
          sourceId: this.id,
          ok: false,
          status: 'degraded',
          latencyMs,
          message: `Gigatron returned HTTP 200 but 0 parsed products (source=${parsed.source})`,
          checkedAt: new Date(),
        };
      }

      return {
        sourceId: this.id,
        ok: true,
        status: 'healthy',
        latencyMs,
        message: `Parsed ${parsed.cards.length} products via ${res.tierUsed} (${parsed.recordsFiltered} total, maxPage=${parsed.maxPage})`,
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

export function createGigatronAdapter(options?: GigatronAdapterOptions): GigatronAdapter {
  return new GigatronAdapter(options);
}
