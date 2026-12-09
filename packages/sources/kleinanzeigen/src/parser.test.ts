import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { TransportDriver, TransportResponse } from '@product-hunt/source-sdk';
import {
  applyCategorySweepCursor,
  detectKleinanzeigenBlock,
  parseKleinanzeigenDate,
  parseKleinanzeigenDetailPage,
  parseKleinanzeigenPrice,
  parseKleinanzeigenSearchPage,
} from './parser.js';
import {
  KLEINANZEIGEN_DEFAULT_3D_PRINTERS_CATEGORY_URL,
  KleinanzeigenAdapter,
  buildKleinanzeigenCategorySweepUrl,
  buildKleinanzeigenSearchUrl,
  parseKleinanzeigenCategoryId,
  resolveKleinanzeigenSweepUrl,
} from './adapter.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.resolve(__dirname, '../fixtures');

function readFixture(name: string): string {
  return fs.readFileSync(path.join(FIXTURES_DIR, name), 'utf8');
}

// Fixtures were captured on 2026-12-09 (Europe/Berlin) — "Heute"/"Gestern" resolve against this.
const CAPTURE_NOW = new Date('2026-12-09T09:00:00+01:00');

const CAPTCHA_HTML =
  '<html><head><title>kleinanzeigen.de</title><script src="https://www.google.com/recaptcha/api.js"></script></head>' +
  '<body><div class="g-recaptcha" data-sitekey="x"></div></body></html>';

function response(url: string, body: string, status = 200, finalUrl = url): TransportResponse {
  return { url, finalUrl, status, headers: {}, body, latencyMs: 1, tierUsed: 'tier_a_http' };
}

function fakeTransport(
  handler: (url: string) => TransportResponse,
): TransportDriver & { calls: string[] } {
  const calls: string[] = [];
  return {
    tier: 'tier_a_http',
    calls,
    async fetch(url: string) {
      calls.push(url);
      return handler(url);
    },
  };
}

describe('Kleinanzeigen parser (sanitized live fixtures)', () => {
  it('parses a keyword search page with EUR prices, VB, top ads and PRO shops', () => {
    const parsed = parseKleinanzeigenSearchPage(readFixture('search-bambu-lab.sanitized.html'), {
      discoveredVia: 'search',
      now: CAPTURE_NOW,
    });

    expect(parsed.blockReason).toBeNull();
    expect(parsed.isRecognizedLayout).toBe(true);
    expect(parsed.isEmptyResult).toBe(false);
    expect(parsed.total).toBe(1270);
    expect(parsed.page).toBe(1);
    expect(parsed.pages).toBeGreaterThan(1);
    expect(parsed.cards).toHaveLength(27);
    expect(parsed.cards.every((c) => c.sourceId === 'kleinanzeigen' && c.currency !== 'RSD')).toBe(true);

    const fixed = parsed.cards.find((c) => c.externalId === '3594362038');
    expect(fixed).toMatchObject({
      title: 'Bambu Lab 0.4mm PrintTool - P3С',
      url: 'https://www.kleinanzeigen.de/s-anzeige/bambu-lab-0-4mm-printtool-p3-/3594362038-242-26973',
      priceRaw: 80,
      currency: 'EUR',
      priceEur: 80,
      isNegotiable: false,
      isPromoted: false,
      location: '47167 Röttgersbach',
      discoveredVia: 'search',
      seller: null,
    });
    expect(fixed?.thumbnailUrl).toMatch(/^https:\/\/img\.kleinanzeigen\.de\/api\/v1\/prod-ads\/images\//);
    expect((fixed?.postedAt as Date).toISOString()).toBe('2026-12-09T07:40:00.000Z');
    expect(fixed?.raw?.shippingAvailable).toBe(true);

    const vb = parsed.cards.find((c) => c.externalId === '3594343755');
    expect(vb).toMatchObject({ priceRaw: 150, priceEur: 150, isNegotiable: true });
    expect(vb?.raw?.priceText).toBe('150 € VB');

    const thousands = parsed.cards.find((c) => c.externalId === '3594305544');
    expect(thousands).toMatchObject({ priceRaw: 1499, isNegotiable: true });

    const bait = parsed.cards.find((c) => c.externalId === '3594303034');
    expect(bait?.priceRaw).toBe(1);
    expect(bait?.raw?.isPlaceholderPrice).toBe(true);
  });

  it('tags top ads as promoted and exposes PRO shop sellers without personal data', () => {
    const parsed = parseKleinanzeigenSearchPage(readFixture('search-bambu-lab.sanitized.html'), {
      now: CAPTURE_NOW,
    });
    const promoted = parsed.cards.filter((c) => c.isPromoted).map((c) => c.externalId);
    expect(promoted).toEqual(['3360104837', '3593346856']);

    const topAd = parsed.cards.find((c) => c.externalId === '3593346856');
    expect(topAd).toMatchObject({ priceRaw: 1990, currency: 'EUR', isNegotiable: false, postedAt: null });

    const proCard = parsed.cards.find((c) => c.externalId === '3360104837');
    expect(proCard?.seller).toEqual({
      id: null,
      name: 'Test Shop 1',
      profileUrl: 'https://www.kleinanzeigen.de/pro/test-shop-1',
      isShop: true,
    });
  });

  it('parses the newest-first category sweep page including price-less "VB" ads', () => {
    const parsed = parseKleinanzeigenSearchPage(
      readFixture('category-3d-drucker-newest.sanitized.html'),
      { discoveredVia: 'category_sweep', now: CAPTURE_NOW },
    );
    expect(parsed.total).toBe(2586);
    expect(parsed.cards).toHaveLength(27);
    expect(parsed.cards.slice(0, 2).every((c) => c.isPromoted)).toBe(true);
    expect(parsed.cards.slice(2).every((c) => !c.isPromoted)).toBe(true);
    expect(parsed.cards.every((c) => c.discoveredVia === 'category_sweep')).toBe(true);

    const organicDates = parsed.cards.slice(2).map((c) => (c.postedAt as Date).getTime());
    expect([...organicDates].sort((a, b) => b - a)).toEqual(organicDates);

    const bareVb = parsed.cards.find((c) => c.externalId === '3594308220');
    expect(bareVb).toMatchObject({ priceRaw: null, currency: null, priceEur: null, isNegotiable: true });
  });

  it('recognizes an empty result page', () => {
    const parsed = parseKleinanzeigenSearchPage(readFixture('search-no-results.sanitized.html'));
    expect(parsed).toMatchObject({
      cards: [],
      total: 0,
      pages: 0,
      isEmptyResult: true,
      isRecognizedLayout: true,
      blockReason: null,
    });
  });

  it('flags unknown markup as an unrecognized layout', () => {
    const parsed = parseKleinanzeigenSearchPage('<html><body><main>Wartungsarbeiten</main></body></html>');
    expect(parsed.cards).toHaveLength(0);
    expect(parsed.isRecognizedLayout).toBe(false);
  });

  it('parses a private seller detail page', () => {
    const detail = parseKleinanzeigenDetailPage(
      readFixture('detail-bambu-h2c-private.sanitized.html'),
      'https://www.kleinanzeigen.de/s-anzeige/bambu-lab-h2c-mit-2-ams-2-pro-vortek-viel-zubehoer/3593346856-225-3492',
      '3593346856',
      { now: CAPTURE_NOW },
    );
    expect(detail).toMatchObject({
      sourceId: 'kleinanzeigen',
      externalId: '3593346856',
      title: 'Bambu Lab H2C mit 2 × AMS 2 Pro, Vortek, viel Zubehör',
      priceRaw: 1990,
      currency: 'EUR',
      priceEur: 1990,
      isNegotiable: false,
      conditionRaw: 'Sehr Gut',
      location: '10405 Pankow - Prenzlauer Berg',
      isAvailable: true,
    });
    expect(detail.description).toContain('Neupreis zusammen: 3.116,14 €');
    expect(detail.description).toContain('\n');
    expect(detail.warrantyText).toMatch(/Garantie/);
    expect(detail.imageUrls).toHaveLength(2);
    expect(detail.imageUrls.every((u) => u.includes('/prod-ads/images/'))).toBe(true);
    expect(detail.seller).toMatchObject({
      id: '10000001',
      name: 'Test Seller',
      profileUrl: 'https://www.kleinanzeigen.de/s-bestandsliste.html?userId=10000001',
      memberSince: '28.02.2016',
      isShop: false,
    });
    expect(detail.seller?.raw?.sellerType).toBe('Privater Nutzer');
    expect(detail.raw).toMatchObject({
      shippingText: 'Nur Abholung',
      postedRaw: '07.12.2026',
      postedAt: '2026-12-06T23:00:00.000Z',
      attributes: { Art: 'Drucker & Scanner', Zustand: 'Sehr Gut' },
      isFree: false,
    });
  });

  it('parses a "Zu verschenken" detail page as a free EUR listing', () => {
    const detail = parseKleinanzeigenDetailPage(
      readFixture('detail-zu-verschenken.sanitized.html'),
      '/s-anzeige/drucker-canon-zu-verschenken-gegen-abholung/3594362845-225-6333',
      '3594362845',
    );
    expect(detail).toMatchObject({
      url: 'https://www.kleinanzeigen.de/s-anzeige/drucker-canon-zu-verschenken-gegen-abholung/3594362845-225-6333',
      priceRaw: 0,
      currency: 'EUR',
      priceEur: 0,
      isNegotiable: false,
      conditionRaw: null,
      isAvailable: true,
    });
    expect(detail.raw?.isFree).toBe(true);
    expect(detail.raw?.priceText).toBe('Zu verschenken');
  });

  it('parses a commercial PRO shop detail page with a VB price', () => {
    const detail = parseKleinanzeigenDetailPage(
      readFixture('detail-pro-shop-vb.sanitized.html'),
      'https://www.kleinanzeigen.de/s-anzeige/3d-druck-filament-pla-petg-bambu-lab-abholung-hamburg/3131421523-225-16405',
      '3131421523',
    );
    expect(detail).toMatchObject({
      priceRaw: 10,
      currency: 'EUR',
      isNegotiable: true,
      conditionRaw: 'Neu',
      isAvailable: true,
    });
    expect(detail.seller).toMatchObject({
      name: 'Test Shop 1',
      profileUrl: 'https://www.kleinanzeigen.de/pro/test-shop-1',
      isShop: true,
      memberSince: '27.02.2024',
    });
    expect(detail.seller?.raw?.sellerType).toBe('Gewerblicher Nutzer');
    expect(detail.imageUrls.length).toBeGreaterThan(5);
  });

  it('marks pages without an ad title or with sold/deleted markers as unavailable', () => {
    const gone = parseKleinanzeigenDetailPage(
      '<html><body><p>Die Anzeige ist nicht mehr verfügbar.</p></body></html>',
      '/s-anzeige/x/1-225-1',
      '1',
    );
    expect(gone.isAvailable).toBe(false);
    expect(gone.raw?.expiredReason).toBe('kleinanzeigen_unavailable');

    const sold = parseKleinanzeigenDetailPage(
      '<html><body><h1 id="viewad-title"><span class="pvap-reserved-title">Gelöscht • </span>Drucker</h1>' +
        '<h2 id="viewad-price">50 €</h2></body></html>',
      '/s-anzeige/x/2-225-1',
      '2',
    );
    expect(sold.title).toBe('Drucker');
    expect(sold.isAvailable).toBe(false);
    expect(sold.raw?.expiredReason).toBe('kleinanzeigen_sold_or_deleted');

    const reserved = parseKleinanzeigenDetailPage(
      '<html><body><h1 id="viewad-title"><span class="pvap-reserved-title">Reserviert • </span>Drucker</h1></body></html>',
      '/s-anzeige/x/3-225-1',
      '3',
    );
    expect(reserved.isAvailable).toBe(true);
    expect(reserved.raw?.isReserved).toBe(true);

    const hiddenLabel = parseKleinanzeigenDetailPage(
      '<html><body><h1 id="viewad-title"><span class="pvap-reserved-title is-hidden">Reserviert • </span>Drucker</h1></body></html>',
      '/s-anzeige/x/4-225-1',
      '4',
    );
    expect(hiddenLabel.raw?.isReserved).toBe(false);
  });
});

describe('Kleinanzeigen price and date helpers', () => {
  it('handles fixed, VB, bare VB, free, and empty prices', () => {
    expect(parseKleinanzeigenPrice('1.990 €')).toMatchObject({ priceRaw: 1990, currency: 'EUR', priceEur: 1990, isNegotiable: false });
    expect(parseKleinanzeigenPrice('10 € VB')).toMatchObject({ priceRaw: 10, currency: 'EUR', isNegotiable: true });
    expect(parseKleinanzeigenPrice('1.249,50 € VB')).toMatchObject({ priceRaw: 1249.5, isNegotiable: true });
    expect(parseKleinanzeigenPrice(' VB')).toMatchObject({ priceRaw: null, currency: null, isNegotiable: true });
    expect(parseKleinanzeigenPrice('Zu verschenken')).toMatchObject({ priceRaw: 0, currency: 'EUR', priceEur: 0, isFree: true });
    expect(parseKleinanzeigenPrice('')).toMatchObject({ priceRaw: null, isNegotiable: false, priceText: null });
  });

  it('resolves relative and absolute dates in Europe/Berlin time', () => {
    expect(parseKleinanzeigenDate('Heute, 08:40', CAPTURE_NOW)?.toISOString()).toBe('2026-12-09T07:40:00.000Z');
    expect(parseKleinanzeigenDate('Gestern, 18:25', CAPTURE_NOW)?.toISOString()).toBe('2026-12-08T17:25:00.000Z');
    expect(parseKleinanzeigenDate('07.12.2026')?.toISOString()).toBe('2026-12-06T23:00:00.000Z');
    // Summer time (CEST, UTC+2)
    expect(parseKleinanzeigenDate('Heute, 10:00', new Date('2026-07-01T12:00:00Z'))?.toISOString()).toBe('2026-07-01T08:00:00.000Z');
    expect(parseKleinanzeigenDate('irgendwann')).toBeNull();
  });

  it('detects captcha, access-denied and Cloudflare block pages but not real pages', () => {
    expect(detectKleinanzeigenBlock(CAPTCHA_HTML)).toBe('captcha');
    expect(detectKleinanzeigenBlock('<html><head><title>Zugriff verweigert</title></head></html>', 403)).toBe('access_denied');
    expect(detectKleinanzeigenBlock('<script src="https://geo.captcha-delivery.com/captcha/"></script>', 403)).toBe('captcha');
    expect(detectKleinanzeigenBlock('<title>Just a moment...</title>', 503)).toBe('cloudflare_challenge');
    expect(detectKleinanzeigenBlock('<html></html>', 429)).toBe('http_429');
    for (const name of [
      'search-bambu-lab.sanitized.html',
      'category-3d-drucker-newest.sanitized.html',
      'search-no-results.sanitized.html',
      'detail-bambu-h2c-private.sanitized.html',
      'detail-pro-shop-vb.sanitized.html',
      'detail-zu-verschenken.sanitized.html',
    ]) {
      expect(detectKleinanzeigenBlock(readFixture(name)), name).toBeNull();
    }
  });
});

describe('Kleinanzeigen URL builders', () => {
  it('builds offers-only search URLs with price, page, and category segments', () => {
    expect(buildKleinanzeigenSearchUrl({ query: 'Bambu Lab' })).toBe(
      'https://www.kleinanzeigen.de/s-anzeige:angebote/bambu-lab/k0',
    );
    expect(
      buildKleinanzeigenSearchUrl({ query: 'bambu lab', priceFromEur: 100.4, priceToEur: 499.2 }, 2),
    ).toBe('https://www.kleinanzeigen.de/s-anzeige:angebote/preis:100:500/seite:2/bambu-lab/k0');
    expect(buildKleinanzeigenSearchUrl({ query: 'Bambu Lab A1', priceToEur: 300 })).toBe(
      'https://www.kleinanzeigen.de/s-anzeige:angebote/preis::300/bambu-lab-a1/k0',
    );
    expect(buildKleinanzeigenSearchUrl({ query: '3D Drucker', categoryId: '225' })).toBe(
      'https://www.kleinanzeigen.de/s-anzeige:angebote/3d-drucker/k0c225',
    );
    expect(buildKleinanzeigenSearchUrl({ query: 'Drucker Zubehör' })).toBe(
      'https://www.kleinanzeigen.de/s-anzeige:angebote/drucker-zubeh%C3%B6r/k0',
    );
    expect(buildKleinanzeigenSearchUrl({ query: '', categoryId: 'c225' })).toBe(
      'https://www.kleinanzeigen.de/s-anzeige:angebote/c225',
    );
  });

  it('parses category ids', () => {
    expect(parseKleinanzeigenCategoryId('225')).toBe('c225');
    expect(parseKleinanzeigenCategoryId(' c225 ')).toBe('c225');
    expect(parseKleinanzeigenCategoryId('3d drucker')).toBeNull();
    expect(parseKleinanzeigenCategoryId(undefined)).toBeNull();
  });

  it('resolves newest-first sweep URLs from category URLs, ids, and 3D printer hints', () => {
    expect(resolveKleinanzeigenSweepUrl({ categoryUrl: KLEINANZEIGEN_DEFAULT_3D_PRINTERS_CATEGORY_URL })).toBe(
      KLEINANZEIGEN_DEFAULT_3D_PRINTERS_CATEGORY_URL,
    );
    expect(
      resolveKleinanzeigenSweepUrl({ categoryUrl: KLEINANZEIGEN_DEFAULT_3D_PRINTERS_CATEGORY_URL, priceToEur: 600 }, 3),
    ).toBe('https://www.kleinanzeigen.de/s-anzeige:angebote/sortierung:neuste/preis::600/seite:3/3d-drucker/k0c225');
    expect(
      resolveKleinanzeigenSweepUrl({ categoryUrl: '/s-pc-zubehoer-software/seite:4/c225' }, 2),
    ).toBe('https://www.kleinanzeigen.de/s-sortierung:neuste/seite:2/pc-zubehoer-software/c225');
    expect(resolveKleinanzeigenSweepUrl({ categoryId: '225', priceFromEur: 50 })).toBe(
      'https://www.kleinanzeigen.de/s-anzeige:angebote/sortierung:neuste/preis:50:/c225',
    );
    expect(resolveKleinanzeigenSweepUrl({ categoryId: '3D-Drucker' })).toBe(
      KLEINANZEIGEN_DEFAULT_3D_PRINTERS_CATEGORY_URL,
    );
    expect(resolveKleinanzeigenSweepUrl({ categoryId: 'fahrräder' })).toBeNull();
    expect(resolveKleinanzeigenSweepUrl({})).toBeNull();
    expect(buildKleinanzeigenCategorySweepUrl({}, 2)).toBe(
      'https://www.kleinanzeigen.de/s-anzeige:angebote/sortierung:neuste/seite:2/k0',
    );
  });
});

describe('Kleinanzeigen category sweep cursor', () => {
  it('ignores top ads for the stop condition and stops at the organic cursor', () => {
    const parsed = parseKleinanzeigenSearchPage(
      readFixture('category-3d-drucker-newest.sanitized.html'),
      { discoveredVia: 'category_sweep' },
    );
    // Cursor matches a top ad -> skip it but keep sweeping
    const viaTopAd = applyCategorySweepCursor(parsed.cards, '3593525225');
    expect(viaTopAd.reachedCursor).toBe(false);
    expect(viaTopAd.cards.map((c) => c.externalId)).not.toContain('3593525225');
    expect(viaTopAd.cards).toHaveLength(26);

    const organic = applyCategorySweepCursor(parsed.cards, '3594316270');
    expect(organic.reachedCursor).toBe(true);
    expect(organic.cards.map((c) => c.externalId)).toEqual([
      '3593525225',
      '3522237031',
      '3594351209',
      '3594324447',
    ]);
  });
});

describe('KleinanzeigenAdapter (fake transport)', () => {
  const searchHtml = readFixture('search-bambu-lab.sanitized.html');
  const categoryHtml = readFixture('category-3d-drucker-newest.sanitized.html');

  it('exposes classifieds metadata', () => {
    const adapter = new KleinanzeigenAdapter({ transport: fakeTransport(() => response('x', '')) });
    expect(adapter.id).toBe('kleinanzeigen');
    expect(adapter.name).toBe('Kleinanzeigen');
    expect(adapter.type).toBe('classifieds');
    expect(adapter.capabilities).toMatchObject({ requiresBrowser: false, supportsCategorySweep: true });
  });

  it('paginates search results and dedupes across pages', async () => {
    const transport = fakeTransport((url) => response(url, searchHtml));
    const adapter = new KleinanzeigenAdapter({ transport });
    const cards = await adapter.search({ query: 'bambu lab', maxPages: 2 });
    expect(transport.calls).toEqual([
      'https://www.kleinanzeigen.de/s-anzeige:angebote/bambu-lab/k0',
      'https://www.kleinanzeigen.de/s-anzeige:angebote/seite:2/bambu-lab/k0',
    ]);
    expect(cards).toHaveLength(27);
  });

  it('stops after an empty result page and respects maxResults', async () => {
    const empty = fakeTransport((url) => response(url, readFixture('search-no-results.sanitized.html')));
    await expect(new KleinanzeigenAdapter({ transport: empty }).search({ query: 'qqzz', maxPages: 3 })).resolves.toEqual([]);
    expect(empty.calls).toHaveLength(1);

    const full = fakeTransport((url) => response(url, searchHtml));
    const cards = await new KleinanzeigenAdapter({ transport: full }).search({ query: 'bambu', maxResults: 5 });
    expect(cards).toHaveLength(5);
  });

  it('throws on captcha/block pages and unrecognized layouts', async () => {
    const blocked = new KleinanzeigenAdapter({ transport: fakeTransport((url) => response(url, CAPTCHA_HTML)) });
    await expect(blocked.search({ query: 'bambu' })).rejects.toThrow(/blocked \(captcha\)/);

    const forbidden = new KleinanzeigenAdapter({ transport: fakeTransport((url) => response(url, '<html></html>', 403)) });
    await expect(forbidden.search({ query: 'bambu' })).rejects.toThrow(/blocked \(http_403\)/);

    const odd = new KleinanzeigenAdapter({ transport: fakeTransport((url) => response(url, '<html><body></body></html>')) });
    await expect(odd.search({ query: 'bambu' })).rejects.toThrow(/layout not recognized/);
  });

  it('sweeps the category newest-first and stops at the cursor', async () => {
    const transport = fakeTransport((url) => response(url, categoryHtml));
    const adapter = new KleinanzeigenAdapter({ transport });
    const cards = await adapter.sweepCategory({
      categoryUrl: KLEINANZEIGEN_DEFAULT_3D_PRINTERS_CATEGORY_URL,
      lastSeenExternalId: '3594316270',
      maxPages: 3,
    });
    expect(transport.calls).toEqual([KLEINANZEIGEN_DEFAULT_3D_PRINTERS_CATEGORY_URL]);
    expect(cards.map((c) => c.externalId)).toEqual(['3593525225', '3522237031', '3594351209', '3594324447']);
    expect(cards.every((c) => c.discoveredVia === 'category_sweep')).toBe(true);

    await expect(adapter.sweepCategory({ categoryId: 'fahrräder' })).resolves.toEqual([]);
  });

  it('fetches details and reports 404/410/redirected ads as unavailable', async () => {
    const detailHtml = readFixture('detail-bambu-h2c-private.sanitized.html');
    const url = 'https://www.kleinanzeigen.de/s-anzeige/bambu-lab-h2c/3593346856-225-3492';

    const ok = new KleinanzeigenAdapter({ transport: fakeTransport((u) => response(u, detailHtml)) });
    await expect(ok.fetchDetails(url, '3593346856')).resolves.toMatchObject({ isAvailable: true, priceRaw: 1990 });

    for (const status of [404, 410]) {
      const gone = new KleinanzeigenAdapter({ transport: fakeTransport((u) => response(u, '', status)) });
      const detail = await gone.fetchDetails(url, '3593346856');
      expect(detail.isAvailable).toBe(false);
      expect(detail.raw?.expiredReason).toBe(`http_${status}`);
    }

    const redirected = new KleinanzeigenAdapter({
      transport: fakeTransport((u) =>
        response(u, categoryHtml, 200, 'https://www.kleinanzeigen.de/s-drucker-scanner/c225'),
      ),
    });
    const detail = await redirected.fetchDetails(url, '3593346856');
    expect(detail.isAvailable).toBe(false);
    expect(detail.raw?.expiredReason).toBe('redirected_away');

    const blocked = new KleinanzeigenAdapter({ transport: fakeTransport((u) => response(u, CAPTCHA_HTML)) });
    await expect(blocked.fetchDetails(url, '3593346856')).rejects.toThrow(/blocked/);

    const fallback = fakeTransport((u) => response(u, detailHtml));
    await new KleinanzeigenAdapter({ transport: fallback }).fetchDetails('', '3593346856');
    expect(fallback.calls).toEqual(['https://www.kleinanzeigen.de/s-anzeige/3593346856']);
  });

  it('reports health as healthy, degraded on captcha, and down on HTTP errors', async () => {
    const healthy = await new KleinanzeigenAdapter({
      transport: fakeTransport((u) => response(u, searchHtml)),
    }).healthCheck();
    expect(healthy).toMatchObject({ sourceId: 'kleinanzeigen', ok: true, status: 'healthy' });

    const captcha = await new KleinanzeigenAdapter({
      transport: fakeTransport((u) => response(u, CAPTCHA_HTML)),
    }).healthCheck();
    expect(captcha).toMatchObject({ ok: false, status: 'degraded' });
    expect(captcha.message).toMatch(/captcha/);

    const down = await new KleinanzeigenAdapter({
      transport: fakeTransport((u) => response(u, '', 500)),
    }).healthCheck();
    expect(down).toMatchObject({ ok: false, status: 'down' });
  });
});
