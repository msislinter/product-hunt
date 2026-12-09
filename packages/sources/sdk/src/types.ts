import type { SellerInfo } from '@product-hunt/db';

export type { SellerInfo };

export type SourceType = 'classifieds' | 'retail_aggregator' | 'retail_store';

export interface SourceCapabilities {
  requiresBrowser: boolean;
  supportsCategorySweep: boolean;
  supportsPriceFilter: boolean;
  hasCardThumbnails: boolean;
}

export interface SourceSearchInput {
  query: string;
  categoryId?: string;
  categoryUrl?: string;
  priceFromEur?: number | null;
  priceToEur?: number | null;
  maxPages?: number;
  maxResults?: number;
  extraParams?: Record<string, string | number | boolean>;
}

export interface CategorySweepInput {
  categoryId?: string;
  categoryUrl?: string;
  priceFromEur?: number | null;
  priceToEur?: number | null;
  lastSeenExternalId?: string | null;
  maxPages?: number;
  maxResults?: number;
}

export interface NormalizedCard {
  sourceId: string;
  externalId: string;
  url: string;
  title: string;
  priceRaw: number | null;
  currency: string | null; // 'EUR' | 'RSD' | null
  priceEur?: number | null;
  isNegotiable: boolean;
  conditionRaw?: string | null;
  location?: string | null;
  thumbnailUrl?: string | null;
  seller?: SellerInfo | null;
  isPromoted?: boolean;
  discoveredVia?: 'search' | 'category_sweep';
  postedAt?: Date | string | null;
  raw?: Record<string, unknown>;
}

export interface NormalizedDetail {
  sourceId: string;
  externalId: string;
  url: string;
  title?: string | null;
  description: string | null;
  priceRaw?: number | null;
  currency?: string | null;
  priceEur?: number | null;
  isNegotiable?: boolean;
  conditionRaw?: string | null;
  location?: string | null;
  seller?: SellerInfo | null;
  imageUrls: string[];
  warrantyText?: string | null;
  isAvailable?: boolean;
  raw?: Record<string, unknown>;
}

export interface AdapterHealth {
  sourceId: string;
  ok: boolean;
  status: 'healthy' | 'degraded' | 'down';
  latencyMs: number;
  message?: string;
  checkedAt: Date;
}

export interface SourceAdapter {
  readonly id: string;
  readonly name: string;
  readonly type: SourceType;
  readonly defaultIntervalMinutes: number;
  readonly capabilities: SourceCapabilities;

  /** Stage 1A: Keyword search (list cards only) */
  search(input: SourceSearchInput): Promise<NormalizedCard[]>;

  /** Stage 1B: Incremental newest-first category sweep (optional, for classifieds) */
  sweepCategory?(input: CategorySweepInput): Promise<NormalizedCard[]>;

  /** Stage 3A: Deep fetch of a single listing (called selectively) */
  fetchDetails(url: string, externalId: string): Promise<NormalizedDetail>;

  /** Health monitoring to detect layout changes / blocks */
  healthCheck(): Promise<AdapterHealth>;
}

export class SourceRegistry {
  private readonly adapters = new Map<string, SourceAdapter>();

  constructor(initialAdapters: SourceAdapter[] = []) {
    for (const adapter of initialAdapters) {
      this.register(adapter);
    }
  }

  register(adapter: SourceAdapter): this {
    this.adapters.set(adapter.id, adapter);
    return this;
  }

  unregister(sourceId: string): boolean {
    return this.adapters.delete(sourceId);
  }

  get(sourceId: string): SourceAdapter | undefined {
    return this.adapters.get(sourceId);
  }

  has(sourceId: string): boolean {
    return this.adapters.has(sourceId);
  }

  list(): SourceAdapter[] {
    return Array.from(this.adapters.values());
  }

  ids(): string[] {
    return Array.from(this.adapters.keys());
  }
}

export type TransportTier = 'tier_a_http' | 'tier_b_lightpanda' | 'tier_c_hybrid';

export interface TransportFetchOptions {
  headers?: Record<string, string>;
  cookieHeader?: string;
  userAgent?: string;
  timeoutMs?: number;
  skipRateLimit?: boolean;
}

export interface TransportResponse {
  url: string;
  finalUrl: string;
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
  latencyMs: number;
  tierUsed: TransportTier;
}

export interface TransportDriver {
  readonly tier: TransportTier;
  fetch(url: string, options?: TransportFetchOptions): Promise<TransportResponse>;
  close?(): Promise<void>;
}

export interface CloudflareCookieEntry {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number;
}

export interface CloudflareSessionData {
  domain: string;
  userAgent: string;
  cookieHeader: string;
  cookies: CloudflareCookieEntry[];
  obtainedAt: string;
  expiresAt: string | null;
}
