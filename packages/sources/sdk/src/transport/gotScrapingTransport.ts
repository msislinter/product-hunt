import { gotScraping } from 'got-scraping';
import { PoliteRateLimiter, sleep } from '../rateLimit.js';
import type { TransportDriver, TransportFetchOptions, TransportResponse } from '../types.js';

export interface GotScrapingTransportOptions {
  minDelayMs?: number;
  jitterMs?: number;
  timeoutMs?: number;
  maxRetries?: number;
  locales?: string[];
  defaultHeaders?: Record<string, string>;
}

const CF_CHALLENGE_TITLE_RE =
  /<title[^>]*>\s*(Just a moment\.\.\.|Sačekajte trenutak\.\.\.|Attention Required!)/i;

export function isCloudflareChallenge(
  status: number,
  headers: Record<string, string | string[] | undefined>,
  body: string,
): boolean {
  const mitigated = headers['cf-mitigated'];
  if (typeof mitigated === 'string' && mitigated.toLowerCase().includes('challenge')) {
    return true;
  }
  if (status === 403 || status === 503) {
    if (CF_CHALLENGE_TITLE_RE.test(body)) return true;
    if (body.includes('/cdn-cgi/challenge-platform/') && body.includes('_cf_chl_opt')) {
      return true;
    }
  }
  return false;
}

export class GotScrapingTransport implements TransportDriver {
  readonly tier = 'tier_a_http' as const;
  private readonly limiter: PoliteRateLimiter;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly locales: string[];
  private readonly defaultHeaders: Record<string, string>;

  constructor(options: GotScrapingTransportOptions = {}) {
    this.limiter = new PoliteRateLimiter({
      minDelayMs: options.minDelayMs ?? 650,
      jitterMs: options.jitterMs ?? 450,
    });
    this.timeoutMs = options.timeoutMs ?? 20_000;
    this.maxRetries = options.maxRetries ?? 2;
    this.locales = options.locales ?? ['sr-RS', 'en-US'];
    this.defaultHeaders = options.defaultHeaders ?? {};
  }

  async fetch(url: string, options: TransportFetchOptions = {}): Promise<TransportResponse> {
    const execute = async (): Promise<TransportResponse> => {
      let lastError: unknown;
      for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
        const t0 = Date.now();
        try {
          const headers: Record<string, string> = {
            ...this.defaultHeaders,
            ...options.headers,
          };
          if (options.cookieHeader) {
            headers['cookie'] = options.cookieHeader;
          }
          if (options.userAgent) {
            headers['user-agent'] = options.userAgent;
          }

          // When reusing a browser cf_clearance cookie + UA, disable header generator
          // so got-scraping does not overwrite the matching User-Agent.
          const hasExplicitUa = Boolean(options.userAgent);

          const res = await gotScraping({
            url,
            headers,
            useHeaderGenerator: !hasExplicitUa,
            ...(hasExplicitUa
              ? {}
              : {
                  headerGeneratorOptions: {
                    browsers: ['chrome'],
                    locales: this.locales,
                  },
                }),
            timeout: { request: options.timeoutMs ?? this.timeoutMs },
            throwHttpErrors: false,
            retry: { limit: 0 },
          });

          const latencyMs = Date.now() - t0;
          const isTransient = res.statusCode === 429 || (res.statusCode >= 500 && res.statusCode < 600);
          if (isTransient && attempt < this.maxRetries) {
            await sleep(750 * (attempt + 1));
            continue;
          }

          return {
            url,
            finalUrl: res.url,
            status: res.statusCode,
            headers: res.headers as Record<string, string | string[] | undefined>,
            body: res.body,
            latencyMs,
            tierUsed: 'tier_a_http',
          };
        } catch (err) {
          lastError = err;
          if (attempt < this.maxRetries) {
            await sleep(750 * (attempt + 1));
            continue;
          }
        }
      }
      throw lastError instanceof Error ? lastError : new Error(String(lastError));
    };

    if (options.skipRateLimit) {
      return execute();
    }
    return this.limiter.schedule(execute);
  }
}
