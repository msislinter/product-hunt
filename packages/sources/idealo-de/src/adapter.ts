import {
  GotScrapingTransport,
  type AdapterHealth,
  type NormalizedCard,
  type NormalizedDetail,
  type SourceAdapter,
  type SourceSearchInput,
  type TransportDriver,
} from '@product-hunt/source-sdk';
import {
  IDEALO_DE_BASE_URL,
  parseIdealoDetailPage,
  parseIdealoSearchPage,
  toAbsoluteIdealoUrl,
} from './parser.js';

export interface IdealoDeAdapterOptions {
  transport?: TransportDriver;
  minDelayMs?: number;
  jitterMs?: number;
  healthCheckQuery?: string;
  includeSingleOffers?: boolean;
}

export function buildIdealoSearchUrl(input: SourceSearchInput): string {
  const url = new URL('/preisvergleich/MainSearchProductCategory.html', IDEALO_DE_BASE_URL);
  if (input.query.trim()) {
    url.searchParams.set('q', input.query.trim());
  }
  if (input.extraParams) {
    for (const [k, v] of Object.entries(input.extraParams)) {
      if (k === 'includeSingleOffers') continue;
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
  'vollgummireifen',
  'druckplatte',
  'bauplatte',
  'pei',
  'filament',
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
  'diaper',
  'staubbeutel',
  'buerste',
  'burste',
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
 * Keeps genuine product matches for EU benchmarking while dropping off-topic
 * models (e.g. G20 Max when searching G30 Max) and accessories (filter kits,
 * tires, nozzles, earpads) unless the query itself asks for an accessory.
 */
export function matchesIdealoQueryRelevance(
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

  // Drop accessory cards unless the user explicitly searched for an accessory term
  const queryWantsAccessory = queryTokens.some((t) => ACCESSORY_TOKENS.has(t));
  if (!queryWantsAccessory) {
    const titleIsAccessory = titleTokens.some(
      (t) =>
        ACCESSORY_TOKENS.has(t) ||
        t.endsWith('filter') ||
        t.endsWith('duse') ||
        t.endsWith('dusen') ||
        t.endsWith('reifen') ||
        t.endsWith('polster') ||
        t.endsWith('platte'),
    );
    if (titleIsAccessory) return false;
  }

  let urlPath = '';
  try {
    urlPath = new URL(card.url).pathname;
  } catch {
    urlPath = card.url;
  }
  const haystackText = normalizeSearchText(`${card.title} ${urlPath}`);
  const haystackArray = haystackText.split(' ').filter(Boolean);
  const haystackTokens = new Set(haystackArray);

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

  const comboRequested = queryTokens.includes('combo');
  if (comboRequested && !titleSet.has('combo') && !haystackTokens.has('combo')) {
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

export class IdealoDeAdapter implements SourceAdapter {
  readonly id = 'idealo_de';
  readonly name = 'idealo.de';
  readonly type = 'retail_aggregator' as const;
  readonly defaultIntervalMinutes = 360;
  readonly capabilities = {
    requiresBrowser: false,
    supportsCategorySweep: false,
    supportsPriceFilter: true,
    hasCardThumbnails: true,
  };

  private readonly transport: TransportDriver;
  private readonly healthCheckQuery: string;
  private readonly includeSingleOffers: boolean;

  constructor(options: IdealoDeAdapterOptions = {}) {
    this.transport =
      options.transport ??
      new GotScrapingTransport({
        minDelayMs: options.minDelayMs ?? 1200,
        jitterMs: options.jitterMs ?? 500,
        locales: ['de-DE', 'en-US'],
        defaultHeaders: {
          accept:
            'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
          'accept-language': 'de-DE,de;q=0.9,en;q=0.8',
        },
      });
    this.healthCheckQuery = options.healthCheckQuery ?? 'Sony WH-1000XM5';
    this.includeSingleOffers = options.includeSingleOffers ?? false;
  }

  async search(input: SourceSearchInput): Promise<NormalizedCard[]> {
    const maxPages = Math.max(1, input.maxPages ?? 1);
    const maxResults = input.maxResults ?? 30;
    const includeSingleOffers =
      typeof input.extraParams?.includeSingleOffers === 'boolean'
        ? input.extraParams.includeSingleOffers
        : this.includeSingleOffers;

    const seen = new Set<string>();
    const results: NormalizedCard[] = [];
    let currentUrl: string | null = buildIdealoSearchUrl(input);

    for (let page = 1; page <= maxPages && currentUrl; page++) {
      const res = await this.transport.fetch(currentUrl);
      if (res.status !== 200) {
        throw new Error(`idealo.de search HTTP ${res.status} for ${currentUrl}`);
      }

      const parsed = parseIdealoSearchPage(res.body, { includeSingleOffers });

      for (const card of parsed.cards) {
        if (seen.has(card.externalId)) continue;
        seen.add(card.externalId);
        if (!matchesPriceBounds(card, input.priceFromEur, input.priceToEur)) continue;
        if (!matchesIdealoQueryRelevance(card, input.query)) continue;
        results.push(card);
        if (results.length >= maxResults) {
          return results;
        }
      }

      currentUrl = parsed.nextPageUrl;
      if (!currentUrl || parsed.cards.length === 0) {
        break;
      }
    }

    return results;
  }

  async fetchDetails(url: string, externalId: string): Promise<NormalizedDetail> {
    const targetUrl = toAbsoluteIdealoUrl(url);
    const res = await this.transport.fetch(targetUrl);
    if (res.status === 404 || res.status === 410) {
      return {
        sourceId: 'idealo_de',
        externalId,
        url: targetUrl,
        description: null,
        imageUrls: [],
        isAvailable: false,
        raw: { region: 'DE', currency: 'EUR', httpStatus: res.status },
      };
    }
    if (res.status !== 200) {
      throw new Error(`idealo.de detail HTTP ${res.status} for ${targetUrl}`);
    }

    return parseIdealoDetailPage(res.body, targetUrl, externalId);
  }

  async healthCheck(): Promise<AdapterHealth> {
    const t0 = Date.now();
    try {
      const url = buildIdealoSearchUrl({ query: this.healthCheckQuery, maxPages: 1 });
      const res = await this.transport.fetch(url, { skipRateLimit: true });
      const latencyMs = Date.now() - t0;

      if (res.status === 403 || res.status === 429) {
        return {
          sourceId: this.id,
          ok: false,
          status: 'degraded',
          latencyMs,
          message: `idealo.de returned HTTP ${res.status} (Akamai/rate limit)`,
          checkedAt: new Date(),
        };
      }

      if (res.status !== 200) {
        return {
          sourceId: this.id,
          ok: false,
          status: 'down',
          latencyMs,
          message: `Unexpected HTTP ${res.status} from idealo.de`,
          checkedAt: new Date(),
        };
      }

      const parsed = parseIdealoSearchPage(res.body);
      if (parsed.cards.length === 0) {
        return {
          sourceId: this.id,
          ok: false,
          status: 'degraded',
          latencyMs,
          message: `idealo.de returned HTTP 200 but 0 parsed catalog products (tiles=${parsed.totalTiles})`,
          checkedAt: new Date(),
        };
      }

      return {
        sourceId: this.id,
        ok: true,
        status: 'healthy',
        latencyMs,
        message: `Parsed ${parsed.cards.length} catalog products via ${res.tierUsed} (tiles=${parsed.totalTiles})`,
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

export function createIdealoDeAdapter(options?: IdealoDeAdapterOptions): IdealoDeAdapter {
  return new IdealoDeAdapter(options);
}
