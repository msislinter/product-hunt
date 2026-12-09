import { gotScraping } from 'got-scraping';
import {
  PoliteRateLimiter,
  sleep,
  type TransportDriver,
  type TransportFetchOptions,
  type TransportResponse,
} from '@product-hunt/source-sdk';

export const AMAZON_DE_DEFAULT_ZIP = '10115'; // Berlin, Germany (19% German MwSt + full DE catalog)
export const AMAZON_DE_DEFAULT_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export interface AmazonDeSessionTransportOptions {
  zipCode?: string;
  userAgent?: string;
  minDelayMs?: number;
  jitterMs?: number;
  timeoutMs?: number;
  sessionTtlMs?: number;
  seedQuery?: string;
}

class SimpleCookieJar {
  private readonly cookies = new Map<string, string>();

  updateFromHeaders(headers: Record<string, string | string[] | undefined>): void {
    const raw = headers['set-cookie'];
    if (!raw) return;
    const list = Array.isArray(raw) ? raw : [raw];
    for (const line of list) {
      const firstPart = line.split(';')[0];
      if (!firstPart) continue;
      const eq = firstPart.indexOf('=');
      if (eq <= 0) continue;
      const name = firstPart.slice(0, eq).trim();
      const val = firstPart.slice(eq + 1).trim();
      if (!val || val === 'deleted' || val === '"-"') {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, val);
      }
    }
  }

  hasCookies(): boolean {
    return this.cookies.size > 0;
  }

  toHeader(): string {
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }

  clear(): void {
    this.cookies.clear();
  }
}

export function isAmazonBlockedResponse(status: number, body: string): boolean {
  if (status === 202 || status === 403 || status === 429 || status === 503) {
    return true;
  }
  if (
    body.includes('errors/validateCaptcha') ||
    body.includes('validateCaptcha') ||
    /<title[^>]*>\s*(Robot Check|Bot Check|Tut uns leid)/i.test(body)
  ) {
    return true;
  }
  return false;
}

/**
 * Tier A HTTP transport for amazon.de that preserves:
 * 1. Pinned desktop Chrome User-Agent + matching sec-ch-ua headers (useHeaderGenerator: false)
 *    so Amazon never flags UA drift across a shared session-id cookie.
 * 2. Cookie seeding on /s?k=... (HTTP 200) instead of / (which triggers HTTP 202 AWS WAF).
 * 3. German Berlin (10115) Glow delivery location so non-EU IPs receive 19% MwSt retail prices
 *    and full domestic catalog availability.
 */
export class AmazonDeSessionTransport implements TransportDriver {
  readonly tier = 'tier_a_http' as const;
  private readonly zipCode: string;
  private readonly userAgent: string;
  private readonly timeoutMs: number;
  private readonly sessionTtlMs: number;
  private readonly seedQuery: string;
  private readonly limiter: PoliteRateLimiter;
  private readonly jar = new SimpleCookieJar();

  private sessionReadyAt = 0;
  private initInFlight: Promise<void> | null = null;

  constructor(options: AmazonDeSessionTransportOptions = {}) {
    this.zipCode = options.zipCode ?? AMAZON_DE_DEFAULT_ZIP;
    this.userAgent = options.userAgent ?? AMAZON_DE_DEFAULT_UA;
    this.timeoutMs = options.timeoutMs ?? 20_000;
    this.sessionTtlMs = options.sessionTtlMs ?? 25 * 60 * 1000;
    this.seedQuery = options.seedQuery ?? 'Sony WH-1000XM5';
    this.limiter = new PoliteRateLimiter({
      minDelayMs: options.minDelayMs ?? 1200,
      jitterMs: options.jitterMs ?? 500,
    });
  }

  private pinnedHeaders(): Record<string, string> {
    return {
      'user-agent': this.userAgent,
      'sec-ch-ua': '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"',
      'sec-ch-ua-mobile': '?0',
      'sec-ch-ua-platform': '"macOS"',
      'accept-language': 'de-DE,de;q=0.9,en;q=0.8',
    };
  }

  private async rawRequest(
    url: string,
    opts: {
      method?: 'GET' | 'POST';
      headers?: Record<string, string>;
      body?: string;
      timeoutMs?: number;
    } = {},
  ): Promise<TransportResponse> {
    const t0 = Date.now();
    const headers: Record<string, string> = {
      ...this.pinnedHeaders(),
      accept:
        'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
      'upgrade-insecure-requests': '1',
      'sec-fetch-dest': 'document',
      'sec-fetch-mode': 'navigate',
      'sec-fetch-site': 'same-origin',
      ...(this.jar.hasCookies() ? { cookie: this.jar.toHeader() } : {}),
      ...(opts.headers ?? {}),
    };

    const res = await gotScraping({
      url,
      method: opts.method ?? 'GET',
      headers,
      ...(opts.body !== undefined ? { body: opts.body } : {}),
      useHeaderGenerator: false,
      timeout: { request: opts.timeoutMs ?? this.timeoutMs },
      throwHttpErrors: false,
      retry: { limit: 0 },
    });

    const responseHeaders = res.headers as Record<string, string | string[] | undefined>;
    this.jar.updateFromHeaders(responseHeaders);

    return {
      url,
      finalUrl: res.url,
      status: res.statusCode,
      headers: responseHeaders,
      body: res.body ?? '',
      latencyMs: Date.now() - t0,
      tierUsed: 'tier_a_http',
    };
  }

  private isSessionFresh(): boolean {
    return (
      this.sessionReadyAt > 0 &&
      this.jar.hasCookies() &&
      Date.now() - this.sessionReadyAt < this.sessionTtlMs
    );
  }

  private invalidateSession(): void {
    this.sessionReadyAt = 0;
    this.jar.clear();
  }

  async ensureGermanSession(): Promise<void> {
    if (this.isSessionFresh()) return;
    if (this.initInFlight) {
      return this.initInFlight;
    }

    const promise = this.bootstrapGermanSession().finally(() => {
      this.initInFlight = null;
    });
    this.initInFlight = promise;
    return promise;
  }

  private async bootstrapGermanSession(): Promise<void> {
    this.jar.clear();
    const seedUrl = `https://www.amazon.de/s?k=${encodeURIComponent(this.seedQuery)}`;

    // Step 1: Seed session cookies on /s?k=... (HTTP 200; never hit / which triggers HTTP 202 AWS WAF)
    const seedRes = await this.rawRequest(seedUrl, {
      headers: {
        'sec-fetch-site': 'none',
        'sec-fetch-user': '?1',
      },
    });
    if (seedRes.status !== 200 || isAmazonBlockedResponse(seedRes.status, seedRes.body)) {
      throw new Error(`Amazon.de session seed failed with HTTP ${seedRes.status}`);
    }

    // Step 2: Optionally fetch Glow modal widget to obtain CSRF token if exposed
    await sleep(450);
    let csrfToken: string | null = null;
    try {
      const modalRes = await this.rawRequest(
        'https://www.amazon.de/portal-migration/hz/glow/get-rendered-address-selections?deviceType=desktop&pageType=Search&storeContext=NoStoreName&actionSource=desktop-modal',
        {
          headers: {
            accept: 'text/html,*/*',
            'x-requested-with': 'XMLHttpRequest',
            'sec-fetch-dest': 'empty',
            'sec-fetch-mode': 'cors',
            referer: seedUrl,
          },
        },
      );
      const m = modalRes.body.match(/CSRF_TOKEN\s*:\s*['"]([^'"]+)['"]/);
      csrfToken = m?.[1] ?? null;
    } catch {
      // Proceed even if modal endpoint fails; address-change accepts valid session cookies
    }

    // Step 3: Set German delivery postcode (10115 Berlin) via Glow address-change
    await sleep(450);
    const addrRes = await this.rawRequest(
      'https://www.amazon.de/portal-migration/hz/glow/address-change?actionSource=glow',
      {
        method: 'POST',
        headers: {
          accept: 'text/html,*/*',
          'content-type': 'application/x-www-form-urlencoded;charset=UTF-8',
          'x-requested-with': 'XMLHttpRequest',
          'sec-fetch-dest': 'empty',
          'sec-fetch-mode': 'cors',
          origin: 'https://www.amazon.de',
          referer: seedUrl,
          ...(csrfToken ? { 'anti-csrftoken-a2z': csrfToken } : {}),
        },
        body: new URLSearchParams({
          locationType: 'LOCATION_INPUT',
          zipCode: this.zipCode,
          storeContext: 'generic',
          deviceType: 'web',
          pageType: 'Search',
          actionSource: 'glow',
          almBrandId: 'undefined',
        }).toString(),
      },
    );

    if (addrRes.status !== 200 || !addrRes.body.includes('"isAddressUpdated":1')) {
      throw new Error(
        `Amazon.de Glow address-change to PLZ ${this.zipCode} failed (HTTP ${addrRes.status})`,
      );
    }

    this.sessionReadyAt = Date.now();
  }

  async fetch(url: string, options: TransportFetchOptions = {}): Promise<TransportResponse> {
    const run = async (): Promise<TransportResponse> => {
      await this.ensureGermanSession();

      const extraHeaders: Record<string, string> = {
        referer: 'https://www.amazon.de/',
        ...(options.headers ?? {}),
      };
      if (options.cookieHeader) extraHeaders.cookie = options.cookieHeader;
      if (options.userAgent) extraHeaders['user-agent'] = options.userAgent;

      const first = await this.rawRequest(url, {
        headers: extraHeaders,
        timeoutMs: options.timeoutMs,
      });

      if (!isAmazonBlockedResponse(first.status, first.body)) {
        return first;
      }

      // Recover once by discarding stale session cookies, backing off politely, and re-seeding
      this.invalidateSession();
      await sleep(2500);
      await this.ensureGermanSession();

      return this.rawRequest(url, {
        headers: extraHeaders,
        timeoutMs: options.timeoutMs,
      });
    };

    if (options.skipRateLimit) {
      return run();
    }
    return this.limiter.schedule(run);
  }
}
