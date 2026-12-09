import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { TransportDriver } from '@product-hunt/source-sdk';
import {
  extractIdealoProductId,
  parseGermanEurPrice,
  parseIdealoDetailPage,
  parseIdealoSearchPage,
} from './parser.js';
import {
  IdealoDeAdapter,
  buildIdealoSearchUrl,
  matchesIdealoQueryRelevance,
} from './adapter.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.resolve(__dirname, '../fixtures');

function readFixture(name: string): string {
  return fs.readFileSync(path.join(FIXTURES_DIR, name), 'utf8');
}

describe('idealo.de parser (saved live fixtures)', () => {
  it('parses German EUR price strings and product IDs accurately', () => {
    expect(parseGermanEurPrice('ab 301,90 €')).toBe(301.9);
    expect(parseGermanEurPrice('ab1.299,00\u00a0€')).toBe(1299);
    expect(parseGermanEurPrice('359,00 € inkl. MwSt.')).toBe(359);
    expect(parseGermanEurPrice('€ 199,99')).toBe(199.99);
    expect(parseGermanEurPrice('')).toBeNull();

    expect(
      extractIdealoProductId(
        'https://www.idealo.de/preisvergleich/OffersOfProduct/209515108_-g30-max-xiaomi.html',
      ),
    ).toBe('209515108');
    expect(extractIdealoProductId('https://www.idealo.de/preisvergleich/MainSearch.html')).toBeNull();
  });

  it('parses Xiaomi G30 Max search fixture into clean catalog product cards', () => {
    const html = readFixture('search-xiaomi-g30-max.sanitized.html');
    const parsed = parseIdealoSearchPage(html);

    expect(parsed.totalTiles).toBe(60);
    expect(parsed.catalogCount).toBe(2);
    expect(parsed.cards).toHaveLength(2);

    const g30 = parsed.cards[0];
    expect(g30?.sourceId).toBe('idealo_de');
    expect(g30?.externalId).toBe('209515108');
    expect(g30?.title).toBe('Xiaomi G30 Max');
    expect(g30?.priceRaw).toBe(301.9);
    expect(g30?.priceEur).toBe(301.9);
    expect(g30?.currency).toBe('EUR');
    expect(g30?.url).toBe(
      'https://www.idealo.de/preisvergleich/OffersOfProduct/209515108_-g30-max-xiaomi.html',
    );
    expect(g30?.thumbnailUrl).toMatch(/^https:\/\/cdn\.idealo\.com\/folder\/Product\/209515\//);
    expect(g30?.raw?.offerCount).toBe(13);
    expect(g30?.raw?.region).toBe('DE');
    expect(g30?.raw?.currency).toBe('EUR');
  });

  it('parses Elegoo Centauri Carbon 2 Combo and Sony WH-1000XM5 search fixtures', () => {
    const elegooHtml = readFixture('search-elegoo-cc2-combo.sanitized.html');
    const elegoo = parseIdealoSearchPage(elegooHtml);
    expect(elegoo.catalogCount).toBe(5);
    expect(elegoo.cards[0]?.externalId).toBe('209249988');
    expect(elegoo.cards[0]?.title).toBe('Elegoo Centauri Carbon 2 Combo');
    expect(elegoo.cards[0]?.priceEur).toBe(359);
    expect(elegoo.cards[0]?.raw?.offerCount).toBe(13);

    const sonyHtml = readFixture('search-sony-wh1000xm5.sanitized.html');
    const sony = parseIdealoSearchPage(sonyHtml);
    expect(sony.catalogCount).toBeGreaterThanOrEqual(20);
    expect(sony.cards[0]?.externalId).toBe('201949755');
    expect(sony.cards[0]?.title).toBe('Sony WH-1000XM5');
    expect(sony.cards[0]?.priceEur).toBe(199);
    expect(sony.cards[0]?.raw?.offerCount).toBe(131);
  });

  it('parses Xiaomi G30 Max detail page JSON-LD, GTIN, specs, and merchant offers', () => {
    const html = readFixture('detail-xiaomi-g30-max.sanitized.html');
    const detail = parseIdealoDetailPage(
      html,
      'https://www.idealo.de/preisvergleich/OffersOfProduct/209515108_-g30-max-xiaomi.html',
      '209515108',
    );

    expect(detail.sourceId).toBe('idealo_de');
    expect(detail.externalId).toBe('209515108');
    expect(detail.title).toBe('Xiaomi G30 Max');
    expect(detail.priceEur).toBe(301.9);
    expect(detail.currency).toBe('EUR');
    expect(detail.isAvailable).toBe(true);
    expect(detail.imageUrls.length).toBeGreaterThanOrEqual(1);
    expect(detail.raw?.gtin).toBe('6932554452391');
    expect(detail.raw?.lowPriceEur).toBe(301.9);
    expect(detail.raw?.highPriceEur).toBe(399.99);
    expect(detail.raw?.offerCount).toBe(13);
    expect(detail.raw?.brand).toBe('Xiaomi');
    expect(detail.raw?.region).toBe('DE');

    const offers = detail.raw?.offers as Array<{
      shop: string | null;
      priceEur: number;
      totalWithShippingEur: number | null;
      shippingCostEur: number | null;
    }>;
    expect(offers.length).toBeGreaterThanOrEqual(5);
    expect(offers[0]?.shop).toBe('alza.de');
    expect(offers[0]?.priceEur).toBe(301.9);
    expect(offers[0]?.totalWithShippingEur).toBe(306.89);
    expect(offers[0]?.shippingCostEur).toBe(4.99);
  });

  it('parses Elegoo Centauri Carbon 2 Combo detail page with pre-order vs in-stock merchant flags', () => {
    const html = readFixture('detail-elegoo-cc2-combo.sanitized.html');
    const detail = parseIdealoDetailPage(
      html,
      'https://www.idealo.de/preisvergleich/OffersOfProduct/209249988_-centauri-carbon-2-combo-elegoo.html',
      '209249988',
    );

    expect(detail.title).toBe('Elegoo Centauri Carbon 2 Combo');
    expect(detail.priceEur).toBe(359);
    expect(detail.raw?.gtin).toBe('6932704919965');
    expect(detail.raw?.offerCount).toBe(12);
    const offers = detail.raw?.offers as Array<{ shop: string | null; priceEur: number; isPreOrder: boolean }>;
    expect(offers[0]?.shop).toBe('3dprima.com/de');
    expect(offers[0]?.isPreOrder).toBe(true);
    expect(offers.some((o) => o.shop === 'shop.bfi-it.de' && o.priceEur === 399 && !o.isPreOrder)).toBe(true);
  });

  it('filters irrelevant models and accessories while retaining exact target matches', async () => {
    const mk = (title: string, url = 'https://www.idealo.de/preisvergleich/OffersOfProduct/1_-item.html') => ({
      title,
      url,
      raw: {},
    });

    // Keep exact matches
    expect(matchesIdealoQueryRelevance(mk('Xiaomi G30 Max'), 'Xiaomi G30 Max')).toBe(true);
    expect(matchesIdealoQueryRelevance(mk('Elegoo Centauri Carbon 2 Combo'), 'Elegoo Centauri Carbon 2 Combo')).toBe(true);
    expect(matchesIdealoQueryRelevance(mk('Sony WH-1000XM5 Silver'), 'Sony WH-1000XM5')).toBe(true);

    // Drop wrong models & accessories
    expect(matchesIdealoQueryRelevance(mk('Xiaomi G20 Max EU grau'), 'Xiaomi G30 Max')).toBe(false);
    expect(matchesIdealoQueryRelevance(mk('Xiaomi Staubsauger G30 Max Filter-Kit'), 'Xiaomi G30 Max')).toBe(false);
    expect(matchesIdealoQueryRelevance(mk('Elegoo Centauri Carbon 2'), 'Elegoo Centauri Carbon 2 Combo')).toBe(false);
    expect(matchesIdealoQueryRelevance(mk('Elegoo Centauri 2 Combo'), 'Elegoo Centauri Carbon 2 Combo')).toBe(false);
    expect(matchesIdealoQueryRelevance(mk('Sony WH-1000XM6'), 'Sony WH-1000XM5')).toBe(false);
    expect(matchesIdealoQueryRelevance(mk('3D Drucker BIQU Panda Diaper CC2 für ELEGOO Centauri Carbon 2 Combo'), 'Elegoo Centauri Carbon 2 Combo')).toBe(false);

    // Verify adapter search + price bounds + relevance on saved fixture
    const html = readFixture('search-xiaomi-g30-max.sanitized.html');
    const mockTransport: TransportDriver = {
      tier: 'tier_a_http',
      fetch: async (url) => ({
        url,
        finalUrl: url,
        status: 200,
        headers: {},
        body: html,
        latencyMs: 10,
        tierUsed: 'tier_a_http',
      }),
    };
    const adapter = new IdealoDeAdapter({ transport: mockTransport });
    expect(buildIdealoSearchUrl({ query: 'Xiaomi G30 Max' })).toBe(
      'https://www.idealo.de/preisvergleich/MainSearchProductCategory.html?q=Xiaomi+G30+Max',
    );
    const results = await adapter.search({ query: 'Xiaomi G30 Max', priceFromEur: 250, priceToEur: 400 });
    expect(results).toHaveLength(1);
    expect(results[0]?.externalId).toBe('209515108');
    expect(results[0]?.priceEur).toBe(301.9);
  });
});
