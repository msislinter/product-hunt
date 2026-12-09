import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { TransportDriver } from '@product-hunt/source-sdk';
import {
  extractAnanasProductId,
  normalizeAnanasImageUrl,
  parseAnanasDetailPage,
  parseAnanasSearchPage,
} from './parser.js';
import { AnanasAdapter, buildAnanasSearchUrl } from './adapter.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.resolve(__dirname, '../fixtures');

function readFixture(name: string): string {
  return fs.readFileSync(path.join(FIXTURES_DIR, name), 'utf8');
}

describe('Ananas parser (saved live fixtures)', () => {
  it('parses Sony WH-1000XM5 search cards with merchant names, unwrapped CDN thumbnails, and EUR conversion', () => {
    const html = readFixture('search-sony.html');
    const parsed = parseAnanasSearchPage(html, { rsdPerEur: 117.2 });

    expect(parsed.cards).toHaveLength(5);
    expect(parsed.maxPage).toBe(1);

    const bigBang = parsed.cards.find((c) => c.externalId === '2642801');
    expect(bigBang).toBeDefined();
    expect(bigBang?.title).toBe('Sony WH-1000XM5 Bluetooth slušalice, Crne');
    expect(bigBang?.url).toBe('https://ananas.rs/proizvod/sony-wh-1000xm5-bluetooth-slusalice-crne/2642801');
    expect(bigBang?.priceRaw).toBe(34899);
    expect(bigBang?.currency).toBe('RSD');
    expect(bigBang?.priceEur).toBe(297.77); // 34899 / 117.2
    expect(bigBang?.seller?.name).toBe('BIG BANG by BC Group');
    expect(bigBang?.conditionRaw).toBe('Novo');
    expect(bigBang?.thumbnailUrl).toBe(
      'https://static.ananas.rs/assets/Product_Images/10_10_2024/0507001bbb7a20c5.jpeg',
    );
    expect(bigBang?.raw?.inStock).toBe(true);

    const spark = parsed.cards.find((c) => c.externalId === '2328043');
    expect(spark?.seller?.name).toBe('Spark');
    expect(spark?.priceRaw).toBe(33999);
    expect(spark?.priceEur).toBe(290.09);
  });

  it('extracts discounted selling price (not old struck-through price) and pagination on 3D stampac search', () => {
    const html = readFixture('search-3d.html');
    const parsed = parseAnanasSearchPage(html, { rsdPerEur: 117.2 });

    expect(parsed.cards.length).toBe(48);
    expect(parsed.maxPage).toBe(8);

    // Discounted card: old 2.250 RSD -> active 1.849 RSD (-18%)
    const discounted = parsed.cards.find((c) => c.externalId === '7416675');
    expect(discounted).toBeDefined();
    expect(discounted?.priceRaw).toBe(1849);
    expect(discounted?.priceEur).toBe(15.78);
    expect(discounted?.seller?.name).toBe('DOISTA');
    expect(discounted?.raw?.oldPriceRsd).toBe(2250);
    expect(discounted?.raw?.discountPercentage).toBe(18);
    expect(discounted?.raw?.lowestPrice30DaysRsd).toBe(2250);
    expect(discounted?.raw?.isFastDelivery).toBe(true);

    // Regular non-discounted card
    const regular = parsed.cards.find((c) => c.externalId === '7082116');
    expect(regular?.priceRaw).toBe(2999);
    expect(regular?.seller?.name).toBe('WINCADO');
    expect(regular?.raw?.oldPriceRsd).toBeNull();
  });

  it('parses server-side price-filtered 3D stampac results', () => {
    const html = readFixture('search-3d-filtered.html');
    const parsed = parseAnanasSearchPage(html, { rsdPerEur: 117.2 });

    expect(parsed.cards.length).toBe(48);
    for (const card of parsed.cards) {
      expect(card.priceRaw).toBeGreaterThanOrEqual(2000);
      expect(card.priceRaw).toBeLessThanOrEqual(60000);
    }
  });

  it('parses Sony WH-1000XM5 detail page from JSON-LD + RSC (gallery, merchant, stock, specs)', () => {
    const html = readFixture('detail-sony.html');
    const detail = parseAnanasDetailPage(
      html,
      'https://ananas.rs/proizvod/sony-wh-1000xm5-bluetooth-slusalice-crne/2642801',
      '2642801',
      { rsdPerEur: 117.2 },
    );

    expect(detail.sourceId).toBe('ananas');
    expect(detail.externalId).toBe('2642801');
    expect(detail.title).toBe('Sony WH-1000XM5 Bluetooth slušalice, Crne');
    expect(detail.priceRaw).toBe(34899);
    expect(detail.currency).toBe('RSD');
    expect(detail.priceEur).toBe(297.77);
    expect(detail.isAvailable).toBe(true);
    expect(detail.seller?.name).toBe('BIG BANG by BC Group');
    expect(detail.imageUrls).toHaveLength(6);
    expect(detail.imageUrls[0]).toMatch(/^https:\/\/static\.ananas\.rs\/assets\/Product_Images\//);
    expect(detail.description).toContain('Precise Voice Pickup');
    expect(detail.description).not.toContain('<br');
    expect(detail.raw?.brand).toBe('Sony');
    expect(detail.raw?.stockLevel).toBe(2);
    expect(detail.raw?.shippingCostRsd).toBe(349);
    const specs = detail.raw?.specs as Record<string, string>;
    expect(specs['Tip konektora']).toBe('Bluetooth');
    expect(specs['Težina']).toBe('0.3 kg');
  });

  it('parses discounted filament detail page with basePrice, sellablePrice, FBA, and discount metadata', () => {
    const html = readFixture('detail-filament-discounted.html');
    const detail = parseAnanasDetailPage(
      html,
      'https://ananas.rs/proizvod/nextshapes-filament-za-3d-stampac-petg-hf-refill-1kg-crni/7416675',
      '7416675',
      { rsdPerEur: 117.2 },
    );

    expect(detail.externalId).toBe('7416675');
    expect(detail.priceRaw).toBe(1849);
    expect(detail.priceEur).toBe(15.78);
    expect(detail.seller?.name).toBe('DOISTA');
    expect(detail.isAvailable).toBe(true);
    expect(detail.raw?.oldPriceRsd).toBe(2250);
    expect(detail.raw?.discountPercentage).toBe(18);
    expect(detail.raw?.lowestPrice30DaysRsd).toBe(2250);
    expect(detail.raw?.fba).toBe(true);
    expect(detail.raw?.stockLevel).toBe(4);
  });

  it('marks out-of-stock detail pages as unavailable when stockLevel is 0', () => {
    const html = readFixture('detail-sony.html')
      .replace('\\"stockLevel\\":2', '\\"stockLevel\\":0')
      .replace('\\"available\\":2', '\\"available\\":0')
      .replace('https://schema.org/InStock', 'https://schema.org/OutOfStock');

    const detail = parseAnanasDetailPage(
      html,
      'https://ananas.rs/proizvod/sony-wh-1000xm5-bluetooth-slusalice-crne/2642801',
      '2642801',
    );
    expect(detail.isAvailable).toBe(false);
    expect(detail.raw?.stockLevel).toBe(0);
  });

  it('builds EUR->RSD search URLs, normalizes image proxy URLs, and post-filters deterministically', async () => {
    expect(extractAnanasProductId('/proizvod/sony-wh-1000xm5-bluetooth-slusalice-crne/2642801')).toBe('2642801');
    expect(
      normalizeAnanasImageUrl(
        '/app2/_next/image?url=https%3A%2F%2Fstatic.ananas.rs%2Fassets%2FProduct_Images%2Ftest.jpeg&w=1648&q=75',
      ),
    ).toBe('https://static.ananas.rs/assets/Product_Images/test.jpeg');

    const bothUrl = buildAnanasSearchUrl({ query: 'Sony WH-1000XM5', priceFromEur: 200, priceToEur: 350 }, 2, 117.2);
    expect(bothUrl).toContain('query=Sony+WH-1000XM5');
    expect(bothUrl).toContain('price=23440%3A41020');
    expect(bothUrl).toContain('page=2');

    const minOnly = buildAnanasSearchUrl({ query: '3D stampac', priceFromEur: 100 }, 1, 117.2);
    expect(minOnly).toContain('price=11720%3A');

    const maxOnly = buildAnanasSearchUrl({ query: '3D stampac', priceToEur: 50 }, 1, 117.2);
    expect(maxOnly).toContain('price=%3A5860');

    // Verify deterministic post-filter in AnanasAdapter.search()
    const sonyHtml = readFixture('search-sony.html');
    const mockTransport: TransportDriver = {
      tier: 'tier_a_http',
      fetch: async (url) => ({
        url,
        finalUrl: url,
        status: 200,
        headers: {},
        body: sonyHtml,
        latencyMs: 5,
        tierUsed: 'tier_a_http',
      }),
    };
    const adapter = new AnanasAdapter({ transport: mockTransport, rsdPerEur: 117.2 });
    // Sony cards in fixture: 33999 (290.09€), 34899 (297.77€), 41617 (355.09€), etc.
    const filtered = await adapter.search({ query: 'Sony WH-1000XM5', priceFromEur: 295, priceToEur: 310 });
    expect(filtered.length).toBeGreaterThanOrEqual(1);
    for (const card of filtered) {
      expect(card.priceEur).toBeGreaterThanOrEqual(295);
      expect(card.priceEur).toBeLessThanOrEqual(310);
    }
  });
});
