import {
  CloudflareBlockedError,
  DEFAULT_EUR_TO_RSD_RATE,
  PatchrightSessionTransport,
  eurToRsd,
  type AdapterHealth,
  type NormalizedCard,
  type NormalizedDetail,
  type SourceAdapter,
  type SourceSearchInput,
  type TransportDriver,
} from '@product-hunt/source-sdk';
import {
  EPONUDA_BASE_URL,
  parseEponudaDetailPage,
  parseEponudaSearchPage,
  toAbsoluteEponudaUrl,
} from './parser.js';

export interface EponudaAdapterOptions {
  transport?: TransportDriver;
  rsdPerEur?: number;
  profileDir?: string;
  disableBrowser?: boolean;
  headless?: boolean;
  channel?: string;
  includeSponsored?: boolean;
  healthCheckQuery?: string;
}

export function buildEponudaSearchUrl(
  input: SourceSearchInput,
  page = 1,
  rsdPerEur = DEFAULT_EUR_TO_RSD_RATE,
): string {
  const pathname = page > 1 ? `/uporedicene/${page}` : '/uporedicene';
  const url = new URL(pathname, EPONUDA_BASE_URL);
  url.searchParams.set('ep', input.query.trim());

  if (input.categoryId) {
    url.searchParams.set('cat', input.categoryId);
  }
  if (input.priceFromEur != null && input.priceFromEur > 0) {
    url.searchParams.set('minPrice', String(eurToRsd(input.priceFromEur, rsdPerEur)));
  }
  if (input.priceToEur != null && input.priceToEur > 0) {
    url.searchParams.set('maxPrice', String(eurToRsd(input.priceToEur, rsdPerEur)));
  }

  const sortBy =
    typeof input.extraParams?.sortBy === 'string'
      ? input.extraParams.sortBy
      : input.priceFromEur != null || input.priceToEur != null
        ? 'minPrice'
        : undefined;

  if (sortBy) {
    url.searchParams.set('sortBy', sortBy);
  }

  if (input.extraParams) {
    for (const [k, v] of Object.entries(input.extraParams)) {
      if (k === 'sortBy') continue;
      url.searchParams.set(k, String(v));
    }
  }

  return url.toString();
}

export class EponudaAdapter implements SourceAdapter {
  readonly id = 'eponuda';
  readonly name = 'ePonuda';
  readonly type = 'retail_aggregator' as const;
  readonly defaultIntervalMinutes = 360;
  readonly capabilities = {
    requiresBrowser: true,
    supportsCategorySweep: false,
    supportsPriceFilter: true,
    hasCardThumbnails: true,
  };

  private readonly transport: TransportDriver;
  private readonly rsdPerEur: number;
  private readonly includeSponsored: boolean;
  private readonly healthCheckQuery: string;

  constructor(options: EponudaAdapterOptions = {}) {
    this.transport =
      options.transport ??
      new PatchrightSessionTransport({
        sourceId: 'eponuda',
        domain: 'www.eponuda.com',
        ...(options.profileDir ? { profileDir: options.profileDir } : {}),
        ...(options.disableBrowser !== undefined ? { disableBrowser: options.disableBrowser } : {}),
        ...(options.headless !== undefined ? { headless: options.headless } : {}),
        ...(options.channel ? { channel: options.channel } : {}),
      });
    this.rsdPerEur = options.rsdPerEur ?? DEFAULT_EUR_TO_RSD_RATE;
    this.includeSponsored = options.includeSponsored ?? false;
    this.healthCheckQuery = options.healthCheckQuery ?? '3d stampac';
  }

  async search(input: SourceSearchInput): Promise<NormalizedCard[]> {
    const maxPages = Math.max(1, input.maxPages ?? 1);
    const maxResults = input.maxResults ?? 60;
    const seen = new Set<string>();
    const results: NormalizedCard[] = [];

    for (let page = 1; page <= maxPages; page++) {
      const url = buildEponudaSearchUrl(input, page, this.rsdPerEur);
      const res = await this.transport.fetch(url);
      if (res.status !== 200) {
        throw new Error(`ePonuda search HTTP ${res.status} for ${url}`);
      }

      const parsed = parseEponudaSearchPage(res.body, {
        rsdPerEur: this.rsdPerEur,
        includeSponsored: this.includeSponsored,
      });

      for (const card of parsed.cards) {
        if (seen.has(card.externalId)) continue;
        seen.add(card.externalId);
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
    const targetUrl = toAbsoluteEponudaUrl(url);
    const res = await this.transport.fetch(targetUrl);
    if (res.status === 404 || res.status === 410) {
      return {
        sourceId: 'eponuda',
        externalId,
        url: targetUrl,
        description: null,
        imageUrls: [],
        isAvailable: false,
        raw: { httpStatus: res.status },
      };
    }
    if (res.status !== 200) {
      throw new Error(`ePonuda detail HTTP ${res.status} for ${targetUrl}`);
    }

    return parseEponudaDetailPage(res.body, targetUrl, externalId, {
      rsdPerEur: this.rsdPerEur,
    });
  }

  async healthCheck(): Promise<AdapterHealth> {
    const t0 = Date.now();
    try {
      const url = buildEponudaSearchUrl({ query: this.healthCheckQuery, maxPages: 1 }, 1, this.rsdPerEur);
      const res = await this.transport.fetch(url, { skipRateLimit: true });
      const latencyMs = Date.now() - t0;

      if (res.status !== 200) {
        return {
          sourceId: this.id,
          ok: false,
          status: 'down',
          latencyMs,
          message: `Unexpected HTTP ${res.status} from ePonuda`,
          checkedAt: new Date(),
        };
      }

      const parsed = parseEponudaSearchPage(res.body, { rsdPerEur: this.rsdPerEur });
      if (parsed.cards.length === 0) {
        return {
          sourceId: this.id,
          ok: false,
          status: 'degraded',
          latencyMs,
          message: `ePonuda returned HTTP 200 but 0 parsed cards (layout=${parsed.layout})`,
          checkedAt: new Date(),
        };
      }

      return {
        sourceId: this.id,
        ok: true,
        status: 'healthy',
        latencyMs,
        message: `Parsed ${parsed.cards.length} retail products via ${res.tierUsed} (skipped ${parsed.sponsoredCount} ads)`,
        checkedAt: new Date(),
      };
    } catch (err) {
      const latencyMs = Date.now() - t0;
      if (err instanceof CloudflareBlockedError) {
        return {
          sourceId: this.id,
          ok: false,
          status: 'degraded',
          latencyMs,
          message: err.message,
          checkedAt: new Date(),
        };
      }
      return {
        sourceId: this.id,
        ok: false,
        status: 'down',
        latencyMs,
        message: err instanceof Error ? err.message : String(err),
        checkedAt: new Date(),
      };
    }
  }
}

export function createEponudaAdapter(options?: EponudaAdapterOptions): EponudaAdapter {
  return new EponudaAdapter(options);
}
