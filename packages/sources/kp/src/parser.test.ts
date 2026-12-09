import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  applyCategorySweepCursor,
  parseKpDetailPage,
  parseKpSearchPage,
} from './parser.js';
import type { TransportDriver } from '@product-hunt/source-sdk';
import {
  KP_DEFAULT_3D_PRINTERS_CATEGORY_URL,
  KpAdapter,
  buildKpCategorySweepUrl,
  buildKpSearchUrl,
  parseNumericKpCategory,
  resolveKpSweepUrl,
} from './adapter.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.resolve(__dirname, '../fixtures');

function readFixture(name: string): string {
  return fs.readFileSync(path.join(FIXTURES_DIR, name), 'utf8');
}

describe('KP parser (saved live fixtures)', () => {
  it('parses filtered Bambu Lab search with mixed EUR/RSD prices and live FX rate', () => {
    const html = readFixture('search-bambu.html');
    const parsed = parseKpSearchPage(html, { discoveredVia: 'search' });

    expect(parsed.isError).toBe(false);
    expect(parsed.source).toBe('next_data');
    expect(parsed.rsdPerEur).toBe(117.65);
    expect(parsed.total).toBe(39);
    expect(parsed.pages).toBe(2);
    expect(parsed.cards.length).toBeGreaterThanOrEqual(6);

    const eurCard = parsed.cards.find((c) => c.externalId === '189106786');
    expect(eurCard).toBeDefined();
    expect(eurCard?.title).toBe('Bambu Lab A1 Mini - 3D štampač');
    expect(eurCard?.priceRaw).toBe(245);
    expect(eurCard?.currency).toBe('EUR');
    expect(eurCard?.priceEur).toBe(245);
    expect(eurCard?.isNegotiable).toBe(false);
    expect(eurCard?.location).toBe('Subotica');
    expect(eurCard?.thumbnailUrl).toMatch(/tmb-300x300-.*\.webp$/);

    const rsdCard = parsed.cards.find((c) => c.externalId === '197747345');
    expect(rsdCard).toBeDefined();
    expect(rsdCard?.priceRaw).toBe(15000);
    expect(rsdCard?.currency).toBe('RSD');
    expect(rsdCard?.priceEur).toBe(127.5); // 15000 / 117.65
    expect(rsdCard?.conditionRaw).toBe('Oštećeno ili neispravno');
  });

  it('parses newest-first category sweep, tags promoted ads, and handles Kontakt unpriced ads', () => {
    const html = readFixture('category-3d-newest.html');
    const parsed = parseKpSearchPage(html, { discoveredVia: 'category_sweep' });

    expect(parsed.cards.length).toBeGreaterThanOrEqual(6);
    expect(parsed.cards[0]?.externalId).toBe('197744836');
    expect(parsed.cards[0]?.isPromoted).toBe(true); // sticky isPriority ad from 2 days earlier

    const kontaktCard = parsed.cards.find((c) => c.externalId === '192787726');
    expect(kontaktCard).toBeDefined();
    expect(kontaktCard?.isNegotiable).toBe(true);
    expect(kontaktCard?.priceRaw).toBeNull();
    expect(kontaktCard?.priceEur).toBeNull();
  });

  it('ignores out-of-order sticky/promoted ads when checking lastSeenExternalId stop cursor', () => {
    const html = readFixture('category-3d-newest.html');
    const parsed = parseKpSearchPage(html, { discoveredVia: 'category_sweep' });

    // Even if lastSeenExternalId matches the sticky promoted ad at index 0, sweep MUST NOT stop early!
    const sweepWithPromotedCursor = applyCategorySweepCursor(parsed.cards, '197744836');
    expect(sweepWithPromotedCursor.reachedCursor).toBe(false);
    expect(sweepWithPromotedCursor.cards.some((c) => c.externalId === '197744836')).toBe(false);
    expect(sweepWithPromotedCursor.cards.some((c) => c.externalId === '197814008')).toBe(true);

    // Stopping on an organic listing stops cleanly right before it
    const sweepWithOrganicCursor = applyCategorySweepCursor(parsed.cards, '195558375');
    expect(sweepWithOrganicCursor.reachedCursor).toBe(true);
    const ids = sweepWithOrganicCursor.cards.map((c) => c.externalId);
    expect(ids).toContain('195558387');
    expect(ids).not.toContain('195558375');
    expect(ids).not.toContain('197814008');
  });

  it('flags 1 EUR catalog bait listings cleanly', () => {
    const html = readFixture('category-3d-price-asc.html');
    const parsed = parseKpSearchPage(html);

    const oneEur = parsed.cards.find((c) => c.externalId === '191179895');
    expect(oneEur).toBeDefined();
    expect(oneEur?.title).toBe('eufyMake - E1 UV štampači');
    expect(oneEur?.priceRaw).toBe(1);
    expect(oneEur?.currency).toBe('EUR');
    expect(oneEur?.priceEur).toBe(1);
    expect(oneEur?.raw?.isPlaceholderPrice).toBe(true);
  });

  it('parses detail page including Serbian dot thousands in seller reviews ("1.405" -> 1405)', () => {
    const html = readFixture('detail-subotica.html');
    const detail = parseKpDetailPage(
      html,
      'https://www.kupujemprodajem.com/kompjuteri-desktop/3d-stampaci-i-skeneri/bambu-lab-p2s-combo-3d-stampac/oglas/189108096',
      '189108096',
    );

    expect(detail.externalId).toBe('189108096');
    expect(detail.title).toBe('Bambu Lab P2S Combo - 3D štampač');
    expect(detail.priceRaw).toBe(770);
    expect(detail.currency).toBe('EUR');
    expect(detail.priceEur).toBe(770);
    expect(detail.location).toBe('Subotica');
    expect(detail.imageUrls.length).toBe(4);
    expect(detail.description).toContain('Fabrički zapakovano');
    expect(detail.seller?.name).toBe('Pro Alati I Bike Oprema');
    expect(detail.seller?.positiveReviews).toBe(1405);
    expect(detail.seller?.negativeReviews).toBe(0);
    expect(detail.seller?.memberSince).toBe('09.12.2020.');
    expect(detail.seller?.isVerified).toBe(true);
    expect(detail.isAvailable).toBe(true);
  });

  it('parses RSD detail page with multiple photos and clean plain-text description', () => {
    const html = readFixture('detail-used-rsd.html');
    const detail = parseKpDetailPage(
      html,
      'https://www.kupujemprodajem.com/kompjuteri-desktop/3d-stampaci-i-skeneri/3d-printer-elegoo-mars-5/oglas/197744836',
      '197744836',
    );

    expect(detail.priceRaw).toBe(20000);
    expect(detail.currency).toBe('RSD');
    expect(detail.priceEur).toBe(170); // 20000 / 117.65 = 169.9957 -> 170
    expect(detail.imageUrls.length).toBe(5);
    expect(detail.seller?.name).toBe('Test Seller');
    expect(detail.seller?.positiveReviews).toBe(0);
    expect(detail.description).toContain('ELEGOO Mars 5');
    expect(detail.description).not.toContain('<br');
  });

  it('builds valid search and newest-first category sweep URLs', () => {
    const searchUrl = buildKpSearchUrl(
      { query: 'Elegoo Centauri Carbon', priceFromEur: 150, priceToEur: 550 },
      2,
    );
    expect(searchUrl).toContain('keywords=Elegoo+Centauri+Carbon');
    expect(searchUrl).toContain('priceFrom=150');
    expect(searchUrl).toContain('priceTo=550');
    expect(searchUrl).toContain('currency=eur');
    expect(searchUrl).toContain('page=2');

    const sweepUrl = buildKpCategorySweepUrl(
      {
        categoryUrl: 'https://www.kupujemprodajem.com/kompjuteri-desktop/3d-stampaci-i-skeneri/grupa/10/1381/1',
        priceFromEur: 50,
        priceToEur: 600,
      },
      2,
    );
    expect(sweepUrl).toContain('/grupa/10/1381/2');
    expect(sweepUrl).toContain('order=posted+desc');
    expect(sweepUrl).toContain('priceFrom=50');
    expect(sweepUrl).toContain('priceTo=600');
  });

  it('treats KP 0-result search with isError=true + valid lastSearchResult.filterId as legitimate empty result', async () => {
    const emptySearchHtml = `<!doctype html><html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
      props: {
        initialReduxState: {
          currencyConverter: { rates: { EUR: { middle: 117.5 } } },
          search: {
            isError: true,
            total: 0,
            pages: 0,
            page: 1,
            adsIds: [],
            byId: {},
            hashErrors: [],
            lastSearchResult: {
              filterId: 9202302868,
              filterName: 'bambu p1s combo | Cena: do 400&euro;',
              total: 0,
              pages: 0,
              ads: [],
              captcha: '',
              captchaSiteKey: '',
            },
          },
        },
      },
    })}</script></body></html>`;

    const parsed = parseKpSearchPage(emptySearchHtml, { discoveredVia: 'search' });
    expect(parsed.isError).toBe(false);
    expect(parsed.cards).toEqual([]);
    expect(parsed.total).toBe(0);
    expect(parsed.pages).toBe(0);
    expect(parsed.rsdPerEur).toBe(117.5);

    const mockTransport: TransportDriver = {
      tier: 'tier_a_http',
      async fetch(url: string) {
        return {
          url,
          finalUrl: url,
          status: 200,
          headers: {},
          body: emptySearchHtml,
          latencyMs: 1,
          tierUsed: 'tier_a_http',
        };
      },
    };
    const adapter = new KpAdapter({ transport: mockTransport });
    const cards = await adapter.search({
      query: 'Bambu P1S Combo',
      priceToEur: 400,
      maxPages: 2,
    });
    expect(cards).toEqual([]);
  });

  it('still flags isError=true and throws on real KP soft-block, captcha, or hashErrors', async () => {
    const makeHtml = (searchState: Record<string, unknown>) =>
      `<!doctype html><html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
        props: { initialReduxState: { search: searchState } },
      })}</script></body></html>`;

    // 1. Soft-block without filterId
    const softBlockHtml = makeHtml({
      isError: true,
      total: 0,
      pages: 0,
      adsIds: [],
      byId: {},
      hashErrors: [],
      lastSearchResult: { total: 0, ads: [], captcha: '' },
    });
    expect(parseKpSearchPage(softBlockHtml).isError).toBe(true);

    // 2. Captcha challenge even when filterId is present
    const captchaHtml = makeHtml({
      isError: true,
      total: 0,
      pages: 0,
      adsIds: [],
      byId: {},
      hashErrors: [],
      lastSearchResult: {
        filterId: 9202302868,
        total: 0,
        ads: [],
        captcha: 'required',
      },
    });
    expect(parseKpSearchPage(captchaHtml).isError).toBe(true);

    // 3. Non-empty hashErrors
    const hashErrorHtml = makeHtml({
      isError: true,
      total: 0,
      pages: 0,
      adsIds: [],
      byId: {},
      hashErrors: ['INVALID_HASH'],
      lastSearchResult: {
        filterId: 9202302868,
        total: 0,
        ads: [],
        captcha: '',
      },
    });
    expect(parseKpSearchPage(hashErrorHtml).isError).toBe(true);

    const captchaTransport: TransportDriver = {
      tier: 'tier_a_http',
      async fetch(url: string) {
        return {
          url,
          finalUrl: url,
          status: 200,
          headers: {},
          body: captchaHtml,
          latencyMs: 1,
          tierUsed: 'tier_a_http',
        };
      },
    };
    const adapter = new KpAdapter({ transport: captchaTransport });
    await expect(adapter.search({ query: 'Bambu P1S Combo' })).rejects.toThrow(
      /Redux isError=true/,
    );
  });

  it('sanitizes non-numeric categoryId in buildKpSearchUrl while preserving numeric IDs', () => {
    expect(parseNumericKpCategory('10')).toEqual({ categoryId: '10' });
    expect(parseNumericKpCategory(' 10/1381 ')).toEqual({
      categoryId: '10',
      groupId: '1381',
    });
    expect(parseNumericKpCategory('3D štampači i oprema')).toBeNull();
    expect(parseNumericKpCategory('3d-stampaci')).toBeNull();

    const freeTextUrl = buildKpSearchUrl({
      query: 'Elegoo Centauri Carbon',
      categoryId: '3D štampači i oprema',
      priceToEur: 450,
    });
    expect(freeTextUrl).toContain('keywords=Elegoo+Centauri+Carbon');
    expect(freeTextUrl).not.toContain('categoryId=');
    expect(freeTextUrl).not.toContain('groupId=');

    const numericCatUrl = buildKpSearchUrl({
      query: 'Elegoo Centauri Carbon',
      categoryId: '10',
    });
    expect(numericCatUrl).toContain('categoryId=10');
    expect(numericCatUrl).not.toContain('groupId=');

    const numericGroupUrl = buildKpSearchUrl({
      query: 'Elegoo Centauri Carbon',
      categoryId: '10/1381',
    });
    expect(numericGroupUrl).toContain('categoryId=10');
    expect(numericGroupUrl).toContain('groupId=1381');
  });

  it('safely handles free-text hints and numeric IDs in buildKpCategorySweepUrl', () => {
    const serbianHintUrl = buildKpCategorySweepUrl(
      { categoryId: '3D štampači i oprema', priceToEur: 500 },
      2,
    );
    expect(serbianHintUrl).toContain(
      KP_DEFAULT_3D_PRINTERS_CATEGORY_URL.replace(/\/1$/, '/2'),
    );
    expect(serbianHintUrl).toContain('order=posted+desc');
    expect(serbianHintUrl).not.toContain('categoryId=');

    const numericGroupUrl = buildKpCategorySweepUrl(
      { categoryId: '10/1381', priceToEur: 500 },
      2,
    );
    expect(numericGroupUrl).toContain('/pretraga?');
    expect(numericGroupUrl).toContain('categoryId=10');
    expect(numericGroupUrl).toContain('groupId=1381');
    expect(numericGroupUrl).toContain('page=2');
    expect(numericGroupUrl).toContain('order=posted+desc');

    const unknownHintUrl = buildKpCategorySweepUrl({
      categoryId: 'Nepoznata kategorija',
    });
    expect(unknownHintUrl).toContain('/pretraga?');
    expect(unknownHintUrl).not.toContain('categoryId=');
    expect(unknownHintUrl).not.toContain('/grupa/10/1381');
    expect(unknownHintUrl).toContain('order=posted+desc');

    const emptyUrl = buildKpCategorySweepUrl({});
    expect(emptyUrl).toContain('/pretraga?');
    expect(emptyUrl).not.toContain('/grupa/10/1381');
  });

  it('returns [] from sweepCategory without fetching when no valid category URL/ID/hint is given', async () => {
    expect(resolveKpSweepUrl({})).toBeNull();
    expect(resolveKpSweepUrl({ categoryId: '' })).toBeNull();
    expect(resolveKpSweepUrl({ categoryId: 'Nepoznata kategorija' })).toBeNull();
    expect(resolveKpSweepUrl({ categoryId: '10/1381' })).toContain('categoryId=10&groupId=1381');
    expect(resolveKpSweepUrl({ categoryId: '3D štampači' })).toContain('/grupa/10/1381/1');
    expect(
      resolveKpSweepUrl({ categoryUrl: KP_DEFAULT_3D_PRINTERS_CATEGORY_URL }, 2),
    ).toContain('/grupa/10/1381/2');

    let fetchCalls = 0;
    const mockTransport: TransportDriver = {
      tier: 'tier_a_http',
      async fetch(url: string) {
        fetchCalls++;
        return {
          url,
          finalUrl: url,
          status: 200,
          headers: {},
          body: '',
          latencyMs: 1,
          tierUsed: 'tier_a_http',
        };
      },
    };
    const adapter = new KpAdapter({ transport: mockTransport });

    expect(await adapter.sweepCategory({})).toEqual([]);
    expect(await adapter.sweepCategory({ priceToEur: 250 })).toEqual([]);
    expect(await adapter.sweepCategory({ categoryId: 'Usisivači' })).toEqual([]);
    expect(fetchCalls).toBe(0);
  });

  it('detects deleted, parked, inactive HTML, and HTTP 404/410 KP detail pages with expiredReason', async () => {
    const makeDetailHtml = (adPayload: Record<string, unknown>) =>
      `<!doctype html><html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
        props: {
          initialReduxState: {
            ad: { byId: { '1990001': adPayload } },
          },
        },
      })}</script></body></html>`;

    // 1. Redux isAdDeleted === true
    const deletedDetail = parseKpDetailPage(
      makeDetailHtml({
        id: 1990001,
        name: 'Sony A6700',
        isAdDeleted: true,
        isParked: false,
      }),
      'https://www.kupujemprodajem.com/oglas/1990001',
      '1990001',
    );
    expect(deletedDetail.isAvailable).toBe(false);
    expect(deletedDetail.raw?.expiredReason).toBe('kp_deleted');

    // 2. Redux isParked === true
    const parkedDetail = parseKpDetailPage(
      makeDetailHtml({
        id: 1990001,
        name: 'Sony A6700',
        isAdDeleted: false,
        isParked: true,
      }),
      'https://www.kupujemprodajem.com/oglas/1990001',
      '1990001',
    );
    expect(parkedDetail.isAvailable).toBe(false);
    expect(parkedDetail.raw?.expiredReason).toBe('kp_parked');

    // 3. HTML fallback with Serbian deleted/inactive marker (even when h1 is present)
    const inactiveHtml =
      '<!doctype html><html><body><h1>KupujemProdajem</h1><div class="msg">Ovaj oglas više nije aktivan ili je uklonjen.</div></body></html>';
    const inactiveDetail = parseKpDetailPage(
      inactiveHtml,
      'https://www.kupujemprodajem.com/oglas/1990002',
      '1990002',
    );
    expect(inactiveDetail.isAvailable).toBe(false);
    expect(inactiveDetail.raw?.expiredReason).toBe('kp_unavailable');

    const deletedMarkerHtml =
      '<!doctype html><html><body><h1>Oglas je obrisan</h1><p>Traženi oglas je obrisan.</p></body></html>';
    const deletedMarkerDetail = parseKpDetailPage(
      deletedMarkerHtml,
      'https://www.kupujemprodajem.com/oglas/1990003',
      '1990003',
    );
    expect(deletedMarkerDetail.isAvailable).toBe(false);
    expect(deletedMarkerDetail.raw?.expiredReason).toBe('kp_unavailable');

    // 4. HTTP 404 & 410 in KpAdapter.fetchDetails
    for (const status of [404, 410] as const) {
      const mockTransport: TransportDriver = {
        tier: 'tier_a_http',
        async fetch(url: string) {
          return {
            url,
            finalUrl: url,
            status,
            headers: {},
            body: 'Not found',
            latencyMs: 5,
            tierUsed: 'tier_a_http',
          };
        },
      };
      const adapter = new KpAdapter({ transport: mockTransport });
      const res = await adapter.fetchDetails(
        'https://www.kupujemprodajem.com/oglas/1990004',
        '1990004',
      );
      expect(res.isAvailable).toBe(false);
      expect(res.raw?.httpStatus).toBe(status);
      expect(res.raw?.expiredReason).toBe(`http_${status}`);
    }
  });
});
