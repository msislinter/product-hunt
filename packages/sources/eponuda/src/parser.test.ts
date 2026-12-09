import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  extractEponudaProductId,
  parseEponudaDetailPage,
  parseEponudaSearchPage,
} from './parser.js';
import { buildEponudaSearchUrl } from './adapter.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.resolve(__dirname, '../fixtures');

function readFixture(name: string): string {
  return fs.readFileSync(path.join(FIXTURES_DIR, name), 'utf8');
}

describe('ePonuda parser (saved live fixtures)', () => {
  it('parses Elegoo Centauri search cards, skips sponsored Oglas by default, and converts RSD -> EUR', () => {
    const html = readFixture('search-elegoo.html');
    const parsed = parseEponudaSearchPage(html, { rsdPerEur: 117.65 });

    expect(parsed.sponsoredCount).toBeGreaterThanOrEqual(1);
    expect(parsed.cards.length).toBeGreaterThanOrEqual(5);
    // Sponsored "Sovol SV08" Oglas card must be filtered out by default
    expect(parsed.cards.some((c) => c.title.includes('Sovol SV08'))).toBe(false);

    const combo = parsed.cards.find((c) => c.externalId === '42000656');
    expect(combo).toBeDefined();
    expect(combo?.title).toBe('Elegoo centauri carbon 2 combo');
    expect(combo?.priceRaw).toBe(55990);
    expect(combo?.currency).toBe('RSD');
    expect(combo?.priceEur).toBe(475.9);
    expect(combo?.conditionRaw).toBe('Novo');
    expect(combo?.thumbnailUrl).toMatch(/^https:\/\/img\.ep-cdn\.com\//);
    expect(combo?.raw?.storeCount).toBe(2);
    expect(combo?.raw?.brand).toBe('Elegoo');

    // Also verifies decimal RSD prices (50398.56) and single-merchant extraction ("u Aldor shop")
    const carbon2 = parsed.cards.find((c) => c.externalId === '47709682');
    expect(carbon2?.priceRaw).toBe(50398.56);

    const hotend = parsed.cards.find((c) => c.externalId === '42994655');
    expect(hotend?.priceRaw).toBe(3508.44);
    expect(hotend?.seller?.name).toBe('Aldor shop');
    expect(hotend?.raw?.storeCount).toBe(1);
  });

  it('flags sponsored Oglas cards when includeSponsored=true', () => {
    const html = readFixture('search-elegoo.html');
    const parsed = parseEponudaSearchPage(html, { includeSponsored: true });

    const ad = parsed.cards.find((c) => c.isPromoted);
    expect(ad).toBeDefined();
    expect(ad?.title).toContain('Sovol SV08');
    expect(ad?.externalId).toBe('26315661');
    expect(ad?.priceRaw).toBe(68000);
  });

  it('parses price-filtered & sorted search page and pagination metadata', () => {
    const html = readFixture('search-3d-filtered.html');
    const parsed = parseEponudaSearchPage(html, { rsdPerEur: 117.2 });

    expect(parsed.cards.length).toBeGreaterThanOrEqual(40);
    expect(parsed.cards[0]?.priceRaw).toBe(25000);
    expect(parsed.maxPage).toBeGreaterThanOrEqual(2);
  });

  it('parses detail page Product JSON-LD and .product-price merchant store rows', () => {
    const html = readFixture('detail-bambu-p1s.html');
    const detail = parseEponudaDetailPage(
      html,
      'https://www.eponuda.com/3d-stampaci-cene/bambu-lab-p1s-cena-39995958',
      '39995958',
      { rsdPerEur: 117.65 },
    );

    expect(detail.externalId).toBe('39995958');
    expect(detail.title).toBe('Bambu Lab P1S 3D štampač');
    expect(detail.priceRaw).toBe(56640);
    expect(detail.currency).toBe('RSD');
    expect(detail.priceEur).toBe(481.43); // 56640 / 117.65
    expect(detail.isAvailable).toBe(true);
    expect(detail.description).toContain('Bambu Lab P1S');
    expect(detail.imageUrls[0]).toMatch(/bambu-lab-p1s-cene\.jpg$/);
    expect(detail.seller?.name).toBe('3D Republika');

    const stores = detail.raw?.stores as Array<{ shopName: string; priceRsd: number }>;
    expect(stores).toHaveLength(2);
    expect(stores[0]?.shopName).toBe('3D Republika');
    expect(stores[0]?.priceRsd).toBe(56640);
    expect(stores[1]?.shopName).toBe('Aldor shop');
    expect(stores[1]?.priceRsd).toBe(58000);
  });

  it('parses alternate A/B layout (.b-paging-product) seamlessly and skips sponsored Oglas', () => {
    const html = readFixture('search-3d-alt-layout.html');
    const parsed = parseEponudaSearchPage(html, { rsdPerEur: 117.65 });

    expect(parsed.layout).toBe('b-paging-product');
    expect(parsed.sponsoredCount).toBeGreaterThanOrEqual(1);
    expect(parsed.cards.length).toBeGreaterThanOrEqual(40);
    expect(parsed.cards.some((c) => c.title.includes('Sovol SV08'))).toBe(false);

    const p1s = parsed.cards.find((c) => c.externalId === '39995958');
    expect(p1s).toBeDefined();
    expect(p1s?.title).toBe('Bambu Lab P1S 3D štampač');
    expect(p1s?.priceRaw).toBe(56640);
    expect(p1s?.priceEur).toBe(481.43);
    expect(p1s?.raw?.storeCount).toBe(2);
    expect(p1s?.raw?.brand).toBe('Bambu Lab');
  });

  it('extracts product IDs and builds EUR->RSD filtered search URLs', () => {
    expect(extractEponudaProductId('/3d-stampaci-cene/elegoo-centauri-carbon-2-combo-cena-42000656')).toBe('42000656');
    expect(extractEponudaProductId('/link?prodavac=2069&pr=26315661&ep-module=product_bid')).toBe('26315661');

    const url = buildEponudaSearchUrl(
      { query: 'Elegoo Centauri Carbon', priceFromEur: 200, priceToEur: 600, categoryId: '2187' },
      2,
      117.2,
    );
    expect(url).toContain('/uporedicene/2?');
    expect(url).toContain('ep=Elegoo+Centauri+Carbon');
    expect(url).toContain('cat=2187');
    expect(url).toContain('minPrice=23440');
    expect(url).toContain('maxPrice=70320');
    expect(url).toContain('sortBy=minPrice');
  });
});
