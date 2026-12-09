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
  ANANAS_BASE_URL,
  parseAnanasDetailPage,
  parseAnanasSearchPage,
  toAbsoluteAnanasUrl,
} from './parser.js';

export interface AnanasAdapterOptions {
  transport?: TransportDriver;
  rsdPerEur?: number;
  minDelayMs?: number;
  jitterMs?: number;
  healthCheckQuery?: string;
}

export function buildAnanasSearchUrl(
  input: SourceSearchInput,
  page = 1,
  rsdPerEur = DEFAULT_EUR_TO_RSD_RATE,
): string {
  const url = new URL('/search', ANANAS_BASE_URL);
  if (input.query.trim()) {
    url.searchParams.set('query', input.query.trim());
  }

  const hasMin = input.priceFromEur != null && input.priceFromEur > 0;
  const hasMax = input.priceToEur != null && input.priceToEur > 0;
  if (hasMin || hasMax) {
    const minStr = hasMin ? String(eurToRsd(input.priceFromEur as number, rsdPerEur)) : '';
    const maxStr = hasMax ? String(eurToRsd(input.priceToEur as number, rsdPerEur)) : '';
    url.searchParams.set('price', `${minStr}:${maxStr}`);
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

export class AnanasAdapter implements SourceAdapter {
  readonly id = 'ananas';
  readonly name = 'Ananas';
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

  constructor(options: AnanasAdapterOptions = {}) {
    this.transport =
      options.transport ??
      new GotScrapingTransport({
        minDelayMs: options.minDelayMs ?? 650,
        jitterMs: options.jitterMs ?? 450,
      });
    this.rsdPerEur = options.rsdPerEur ?? DEFAULT_EUR_TO_RSD_RATE;
    this.healthCheckQuery = options.healthCheckQuery ?? '3d stampac';
  }

  async search(input: SourceSearchInput): Promise<NormalizedCard[]> {
    const maxPages = Math.max(1, input.maxPages ?? 1);
    const maxResults = input.maxResults ?? 60;
    const seen = new Set<string>();
    const results: NormalizedCard[] = [];

    for (let page = 1; page <= maxPages; page++) {
      const url = buildAnanasSearchUrl(input, page, this.rsdPerEur);
      const res = await this.transport.fetch(url);
      if (res.status !== 200) {
        throw new Error(`Ananas search HTTP ${res.status} for ${url}`);
      }

      const parsed = parseAnanasSearchPage(res.body, {
        rsdPerEur: this.rsdPerEur,
      });

      for (const card of parsed.cards) {
        if (seen.has(card.externalId)) continue;
        seen.add(card.externalId);
        if (!matchesPriceBounds(card, input.priceFromEur, input.priceToEur)) continue;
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
    const targetUrl = toAbsoluteAnanasUrl(url);
    const res = await this.transport.fetch(targetUrl);
    if (res.status === 404 || res.status === 410) {
      return {
        sourceId: 'ananas',
        externalId,
        url: targetUrl,
        description: null,
        imageUrls: [],
        isAvailable: false,
        raw: { httpStatus: res.status },
      };
    }
    if (res.status !== 200) {
      throw new Error(`Ananas detail HTTP ${res.status} for ${targetUrl}`);
    }

    return parseAnanasDetailPage(res.body, targetUrl, externalId, {
      rsdPerEur: this.rsdPerEur,
    });
  }

  async healthCheck(): Promise<AdapterHealth> {
    const t0 = Date.now();
    try {
      const url = buildAnanasSearchUrl({ query: this.healthCheckQuery, maxPages: 1 }, 1, this.rsdPerEur);
      const res = await this.transport.fetch(url, { skipRateLimit: true });
      const latencyMs = Date.now() - t0;

      if (res.status === 403 || res.status === 429) {
        return {
          sourceId: this.id,
          ok: false,
          status: 'degraded',
          latencyMs,
          message: `Ananas returned HTTP ${res.status} (rate limit or soft-block)`,
          checkedAt: new Date(),
        };
      }

      if (res.status !== 200) {
        return {
          sourceId: this.id,
          ok: false,
          status: 'down',
          latencyMs,
          message: `Unexpected HTTP ${res.status} from Ananas`,
          checkedAt: new Date(),
        };
      }

      const parsed = parseAnanasSearchPage(res.body, { rsdPerEur: this.rsdPerEur });
      if (parsed.cards.length === 0) {
        return {
          sourceId: this.id,
          ok: false,
          status: 'degraded',
          latencyMs,
          message: 'Ananas returned HTTP 200 but 0 parsed product cards',
          checkedAt: new Date(),
        };
      }

      return {
        sourceId: this.id,
        ok: true,
        status: 'healthy',
        latencyMs,
        message: `Parsed ${parsed.cards.length} products via ${res.tierUsed} (maxPage=${parsed.maxPage})`,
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

export function createAnanasAdapter(options?: AnanasAdapterOptions): AnanasAdapter {
  return new AnanasAdapter(options);
}
