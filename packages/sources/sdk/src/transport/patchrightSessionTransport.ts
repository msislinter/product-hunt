import fs from 'node:fs/promises';
import path from 'node:path';
import { GotScrapingTransport, isCloudflareChallenge } from './gotScrapingTransport.js';
import type {
  CloudflareCookieEntry,
  CloudflareSessionData,
  TransportDriver,
  TransportFetchOptions,
  TransportResponse,
} from '../types.js';

export class CloudflareBlockedError extends Error {
  readonly status: number;
  readonly url: string;

  constructor(message: string, url: string, status = 403) {
    super(message);
    this.name = 'CloudflareBlockedError';
    this.url = url;
    this.status = status;
  }
}

export interface PatchrightSessionTransportOptions {
  sourceId: string;
  domain: string;
  profileDir?: string;
  httpTransport?: GotScrapingTransport;
  /** Disable launching a browser (e.g. CI / dry environments). Also honors EPONUDA_DISABLE_BROWSER=1. */
  disableBrowser?: boolean;
  /** Default false because Cloudflare Turnstile rejects headless Chrome. Honors EPONUDA_HEADLESS=1. */
  headless?: boolean;
  /** Browser channel ('chrome' uses installed Google Chrome for best Turnstile pass rate). */
  channel?: string;
  clearanceTimeoutMs?: number;
}

function defaultProfilesRoot(): string {
  if (process.env.KP_BROWSER_PROFILES_DIR) {
    return path.resolve(process.env.KP_BROWSER_PROFILES_DIR);
  }
  return path.resolve(process.cwd(), '.browser-profiles');
}

/**
 * Hybrid Tier C -> Tier A transport driver:
 * 1. Tries fast Tier A got-scraping with persisted cf_clearance cookie + matching Chrome UA (~400ms, 0 browser RAM).
 * 2. Only when Cloudflare responds with a 403 challenge (or no valid session exists), launches a
 *    persistent Patchright Chrome context to clear Turnstile once, saves cf_clearance + UA to disk,
 *    closes the browser, and serves subsequent requests via Tier A HTTP.
 */
export class PatchrightSessionTransport implements TransportDriver {
  readonly tier = 'tier_c_hybrid' as const;
  private readonly sourceId: string;
  private readonly domain: string;
  private readonly profileRoot: string;
  private readonly sessionFilePath: string;
  private readonly chromeProfilePath: string;
  private readonly http: GotScrapingTransport;
  private readonly disableBrowser: boolean;
  private readonly headless: boolean;
  private readonly channel: string;
  private readonly clearanceTimeoutMs: number;

  private cachedSession: CloudflareSessionData | null = null;
  private clearanceInFlight: Promise<{ session: CloudflareSessionData; html: string; finalUrl: string } | null> | null = null;

  constructor(options: PatchrightSessionTransportOptions) {
    this.sourceId = options.sourceId;
    this.domain = options.domain;
    this.profileRoot = options.profileDir ?? defaultProfilesRoot();
    this.sessionFilePath = path.join(this.profileRoot, `${this.sourceId}-session.json`);
    this.chromeProfilePath = path.join(this.profileRoot, `${this.sourceId}-chrome`);
    this.http =
      options.httpTransport ??
      new GotScrapingTransport({
        minDelayMs: 550,
        jitterMs: 350,
        defaultHeaders: {
          accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'accept-language': 'sr-RS,sr;q=0.9,en;q=0.8',
        },
      });
    this.disableBrowser =
      options.disableBrowser ??
      (process.env.EPONUDA_DISABLE_BROWSER === '1' || process.env.EPONUDA_DISABLE_BROWSER === 'true');
    this.headless =
      options.headless ??
      (process.env.EPONUDA_HEADLESS === '1' || process.env.EPONUDA_HEADLESS === 'true');
    this.channel = options.channel ?? process.env.EPONUDA_CHROME_CHANNEL ?? 'chrome';
    this.clearanceTimeoutMs = options.clearanceTimeoutMs ?? 35_000;
  }

  async fetch(url: string, options: TransportFetchOptions = {}): Promise<TransportResponse> {
    const session = await this.loadValidSession();

    // 1. Try fast Tier A HTTP first (reusing cf_clearance + matching UA if cached)
    const httpRes = await this.http.fetch(url, {
      ...options,
      ...(session
        ? {
            cookieHeader: options.cookieHeader ?? session.cookieHeader,
            userAgent: options.userAgent ?? session.userAgent,
          }
        : {}),
    });

    if (httpRes.status === 200 && !isCloudflareChallenge(httpRes.status, httpRes.headers, httpRes.body)) {
      return httpRes;
    }

    if (!isCloudflareChallenge(httpRes.status, httpRes.headers, httpRes.body)) {
      return httpRes;
    }

    // 2. Cloudflare challenge encountered — mint or refresh session via Patchright
    if (this.disableBrowser) {
      throw new CloudflareBlockedError(
        `Cloudflare challenge blocked ${url} and browser clearance is disabled (EPONUDA_DISABLE_BROWSER=1)`,
        url,
        httpRes.status,
      );
    }

    const t0 = Date.now();
    const cleared = await this.acquireClearance(url);
    if (!cleared) {
      throw new CloudflareBlockedError(
        `Cloudflare Turnstile challenge did not clear for ${url} within ${this.clearanceTimeoutMs}ms`,
        url,
        httpRes.status,
      );
    }

    // If the clearance browser navigated directly to our target URL, return that HTML immediately
    if (normalizeUrlKey(cleared.finalUrl) === normalizeUrlKey(url) && cleared.html.length > 10_000) {
      return {
        url,
        finalUrl: cleared.finalUrl,
        status: 200,
        headers: {},
        body: cleared.html,
        latencyMs: Date.now() - t0,
        tierUsed: 'tier_c_hybrid',
      };
    }

    // Otherwise retry the requested URL over fast Tier A HTTP with the fresh cf_clearance cookie
    const retryRes = await this.http.fetch(url, {
      ...options,
      cookieHeader: cleared.session.cookieHeader,
      userAgent: cleared.session.userAgent,
    });

    if (isCloudflareChallenge(retryRes.status, retryRes.headers, retryRes.body)) {
      throw new CloudflareBlockedError(
        `Cloudflare challenge persisted after cookie refresh for ${url}`,
        url,
        retryRes.status,
      );
    }

    return retryRes;
  }

  private async loadValidSession(): Promise<CloudflareSessionData | null> {
    if (this.cachedSession && isSessionValid(this.cachedSession)) {
      return this.cachedSession;
    }
    try {
      const raw = await fs.readFile(this.sessionFilePath, 'utf8');
      const parsed = JSON.parse(raw) as CloudflareSessionData;
      if (parsed && typeof parsed.cookieHeader === 'string' && parsed.userAgent && isSessionValid(parsed)) {
        this.cachedSession = parsed;
        return parsed;
      }
    } catch {
      // No cached session on disk yet
    }
    return null;
  }

  private async saveSession(session: CloudflareSessionData): Promise<void> {
    this.cachedSession = session;
    await fs.mkdir(this.profileRoot, { recursive: true });
    await fs.writeFile(this.sessionFilePath, JSON.stringify(session, null, 2), 'utf8');
  }

  private async acquireClearance(
    targetUrl: string,
  ): Promise<{ session: CloudflareSessionData; html: string; finalUrl: string } | null> {
    if (this.clearanceInFlight) {
      return this.clearanceInFlight;
    }

    const promise = this.runPatchrightClearance(targetUrl).finally(() => {
      this.clearanceInFlight = null;
    });
    this.clearanceInFlight = promise;
    return promise;
  }

  private async runPatchrightClearance(
    targetUrl: string,
  ): Promise<{ session: CloudflareSessionData; html: string; finalUrl: string } | null> {
    const { chromium } = await import('patchright');
    await fs.mkdir(this.chromeProfilePath, { recursive: true });

    let ctx;
    try {
      ctx = await chromium.launchPersistentContext(this.chromeProfilePath, {
        channel: this.channel,
        headless: this.headless,
        viewport: null,
      });
    } catch {
      // Fallback to default bundled Chromium if system Chrome channel is unavailable
      ctx = await chromium.launchPersistentContext(this.chromeProfilePath, {
        headless: this.headless,
        viewport: null,
      });
    }

    try {
      const page = ctx.pages()[0] ?? (await ctx.newPage());
      await page.goto(targetUrl, {
        waitUntil: 'domcontentloaded',
        timeout: this.clearanceTimeoutMs,
      });

      const deadline = Date.now() + this.clearanceTimeoutMs;
      let attempt = 0;

      while (Date.now() < deadline) {
        await page.waitForTimeout(attempt === 0 ? 5500 : 3500);
        attempt++;

        const title = await page.title();
        const html = await page.content();
        const isChallenge =
          /just a moment|sačekajte trenutak|attention required/i.test(title) ||
          (html.includes('/cdn-cgi/challenge-platform/') && html.includes('_cf_chl_opt'));

        if (!isChallenge && html.length > 20_000) {
          const originUrl = `https://${this.domain}`;
          const rawCookies = await ctx.cookies(originUrl);
          const cookies: CloudflareCookieEntry[] = rawCookies.map((c) => ({
            name: c.name,
            value: c.value,
            domain: c.domain,
            path: c.path,
            expires: c.expires,
          }));
          const rawUa = await page.evaluate(() => navigator.userAgent);
          const userAgent = rawUa.replace('HeadlessChrome/', 'Chrome/');
          const cfCookie = cookies.find((c) => c.name === 'cf_clearance');
          const session: CloudflareSessionData = {
            domain: this.domain,
            userAgent,
            cookieHeader: cookies.map((c) => `${c.name}=${c.value}`).join('; '),
            cookies,
            obtainedAt: new Date().toISOString(),
            expiresAt:
              cfCookie && cfCookie.expires > 0
                ? new Date(cfCookie.expires * 1000).toISOString()
                : new Date(Date.now() + 25 * 60 * 1000).toISOString(),
          };
          await this.saveSession(session);
          return { session, html, finalUrl: page.url() };
        }

        // Click Cloudflare Turnstile checkbox inside its challenge frame if rendered
        const cfFrame = page.frames().find((f) => f.url().includes('challenges.cloudflare.com'));
        if (cfFrame) {
          try {
            const el = await cfFrame.frameElement();
            const box = await el.boundingBox();
            if (box && box.width > 50 && box.height > 30) {
              const cx = box.x + 28;
              const cy = box.y + box.height / 2;
              await page.mouse.move(cx - 45, cy + 16, { steps: 6 });
              await page.mouse.move(cx, cy, { steps: 8 });
              await page.mouse.click(cx, cy);
            }
          } catch {
            // Frame may still be navigating or detached; next iteration retries
          }
        }
      }

      return null;
    } finally {
      await ctx.close();
    }
  }
}

function isSessionValid(session: CloudflareSessionData): boolean {
  if (!session.cookieHeader || !session.userAgent) return false;
  if (!session.expiresAt) return true;
  const expiresMs = Date.parse(session.expiresAt);
  if (!Number.isFinite(expiresMs)) return true;
  // Refresh 60s before expiry
  return expiresMs - Date.now() > 60_000;
}

function normalizeUrlKey(raw: string): string {
  try {
    const u = new URL(raw);
    return `${u.origin}${u.pathname}${u.search}`;
  } catch {
    return raw;
  }
}
