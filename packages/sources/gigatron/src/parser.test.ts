import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { TransportDriver } from '@product-hunt/source-sdk';
import {
  extractGigatronSlugOrId,
  parseGigatronDetailPage,
  parseGigatronSearchPage,
} from './parser.js';
import {
  GigatronAdapter,
  buildGigatronSearchUrl,
  matchesSearchQueryRelevance,
} from './adapter.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.resolve(__dirname, '../fixtures');

function readFixture(name: string): string {
  return fs.readFileSync(path.join(FIXTURES_DIR, name), 'utf8');
}

describe('Gigatron parser (saved live fixtures)', () => {
  it('parses 3D stampac search RSC products and prefers online purchase price over MP Cena', () => {
    const html = readFixture('search-3d.html');
    const parsed = parseGigatronSearchPage(html, { rsdPerEur: 117.2 });

    expect(parsed.source).toBe('rsc');
    expect(parsed.recordsFiltered).toBe(16);
    expect(parsed.maxPage).toBe(1);
    expect(parsed.cards).toHaveLength(16);

    // Creality SparkX i7: MP Cena 58.139 RSD vs online purchase price 49.999 RSD
    const spark = parsed.cards.find((c) => c.externalId === '503475');
    expect(spark).toBeDefined();
    expect(spark?.title).toBe('CREALITY SparkX i7 3D Štampač');
    expect(spark?.url).toBe('https://gigatron.rs/proizvod/creality-spark-i7-6977726812603');
    expect(spark?.priceRaw).toBe(49999);
    expect(spark?.currency).toBe('RSD');
    expect(spark?.priceEur).toBe(426.61); // 49999 / 117.2
    expect(spark?.conditionRaw).toBe('Novo');
    expect(spark?.seller?.name).toBe('Gigatron');
    expect(spark?.thumbnailUrl).toMatch(/^https:\/\/gigatron\.vtexassets\.com\/arquivos\/ids\//);
    expect(spark?.raw?.mpPriceRsd).toBe(58139);
    expect(spark?.raw?.oldPriceRsd).toBe(58139);
    expect(spark?.raw?.savingsRsd).toBe(8140);
    expect(spark?.raw?.brand).toBe('CREALITY');
    expect(spark?.raw?.inStock).toBe(true);

    const elegoo = parsed.cards.find((c) => c.externalId === '481250');
    expect(elegoo?.title).toBe('ELEGOO Mars 5 Ultra 3D Štampač');
    expect(elegoo?.priceRaw).toBe(35999);
  });

  it('parses Sony WH-1000XM5 search result and price-filtered multi-page Sony search', () => {
    const xm5Html = readFixture('search-sony-xm5.html');
    const xm5 = parseGigatronSearchPage(xm5Html, { rsdPerEur: 117.2 });
    expect(xm5.cards).toHaveLength(1);
    expect(xm5.cards[0]?.externalId).toBe('255477');
    expect(xm5.cards[0]?.priceRaw).toBe(33999);
    expect(xm5.cards[0]?.priceEur).toBe(290.09);

    const filteredHtml = readFixture('search-sony-filtered.html');
    const filtered = parseGigatronSearchPage(filteredHtml, { rsdPerEur: 117.2 });
    expect(filtered.recordsFiltered).toBe(81);
    expect(filtered.maxPage).toBe(4);
    expect(filtered.cards).toHaveLength(24);
    for (const card of filtered.cards) {
      expect(card.priceRaw).toBeGreaterThanOrEqual(10000);
      expect(card.priceRaw).toBeLessThanOrEqual(40000);
    }
  });

  it('parses Sony WH-1000XM5 detail page with RSC text-ref description, 9 gallery images, shock deal, and warranty', () => {
    const html = readFixture('detail-sony-xm5.html');
    const detail = parseGigatronDetailPage(
      html,
      'https://gigatron.rs/proizvod/sony-wh-1000xm5b-black-4548736132580',
      '255477',
      { rsdPerEur: 117.2 },
    );

    expect(detail.sourceId).toBe('gigatron');
    expect(detail.externalId).toBe('255477');
    expect(detail.title).toBe('SONY WH-1000XM5 Black Bluetooth slušalice');
    expect(detail.priceRaw).toBe(33999);
    expect(detail.currency).toBe('RSD');
    expect(detail.priceEur).toBe(290.09);
    expect(detail.isAvailable).toBe(true);
    expect(detail.conditionRaw).toBe('Novo');
    expect(detail.seller?.name).toBe('Gigatron');
    expect(detail.warrantyText).toBe('Zakonska saobraznost 2 godine');
    expect(detail.imageUrls).toHaveLength(9);
    expect(detail.imageUrls[0]).toMatch(/^https:\/\/gigatron\.vtexassets\.com\/arquivos\/ids\/269874\//);
    expect(detail.description).toContain('Vrhunske bežične slušalice');
    expect(detail.description).not.toContain('<div');
    expect(detail.raw?.oldPriceRsd).toBe(39999);
    expect(detail.raw?.savingsRsd).toBe(6000);
    expect(detail.raw?.isShockPrice).toBe(true);
    expect(detail.raw?.brand).toBe('Sony');
    const specs = detail.raw?.specs as Record<string, string>;
    expect(specs['Bluetooth verzija']).toBe('V5.2');
  });

  it('parses Creality SparkX i7 detail page distinguishing online specialPrice (49.999) from MP Cena (58.139)', () => {
    const html = readFixture('detail-creality-spark.html');
    const detail = parseGigatronDetailPage(
      html,
      'https://gigatron.rs/proizvod/creality-spark-i7-6977726812603',
      '503475',
      { rsdPerEur: 117.2 },
    );

    expect(detail.externalId).toBe('503475');
    expect(detail.priceRaw).toBe(49999);
    expect(detail.priceEur).toBe(426.61);
    expect(detail.isAvailable).toBe(true);
    expect(detail.imageUrls.length).toBeGreaterThanOrEqual(5);
    expect(detail.description).toContain('Creality SPARKX i7');
    expect(detail.raw?.mpPriceRsd).toBe(58139);
    expect(detail.raw?.oldPriceRsd).toBe(58139);
    expect(detail.raw?.savingsRsd).toBe(8140);
    const specs = detail.raw?.specs as Record<string, string>;
    expect(specs['Dimenzije građe']).toBe('260 x 260 x 255 mm');
  });

  it('marks out-of-stock and Outlet products accurately', () => {
    const html = readFixture('detail-creality-spark.html')
      .replace('\\"stock_status\\":\\"IN_STOCK\\"', '\\"stock_status\\":\\"OUT_OF_STOCK\\"')
      .replace('\\"gs_outlet\\":\\"No\\"', '\\"gs_outlet\\":\\"Yes\\"');

    const detail = parseGigatronDetailPage(
      html,
      'https://gigatron.rs/proizvod/creality-spark-i7-6977726812603',
      '503475',
    );
    expect(detail.isAvailable).toBe(false);
    expect(detail.conditionRaw).toBe('Outlet');
  });

  it('builds explicit two-sided VTEX price range URLs and post-filters deterministically', async () => {
    expect(extractGigatronSlugOrId('/proizvod/sony-wh-1000xm5b-black-4548736132580')).toBe('4548736132580');

    const both = buildGigatronSearchUrl({ query: 'Sony', priceFromEur: 100, priceToEur: 400 }, 2, 117.2);
    expect(both).toContain('q=Sony');
    expect(both).toContain('price=11720%3A46880');
    expect(both).toContain('page=2');

    // One-sided bounds must produce explicit 0:max and min:9999999 ranges for VTEX
    const minOnly = buildGigatronSearchUrl({ query: '3D stampac', priceFromEur: 300 }, 1, 117.2);
    expect(minOnly).toContain('price=35160%3A9999999');

    const maxOnly = buildGigatronSearchUrl({ query: '3D stampac', priceToEur: 450 }, 1, 117.2);
    expect(maxOnly).toContain('price=0%3A52740');

    const html3d = readFixture('search-3d.html');
    const mockTransport: TransportDriver = {
      tier: 'tier_a_http',
      fetch: async (url) => ({
        url,
        finalUrl: url,
        status: 200,
        headers: {},
        body: html3d,
        latencyMs: 5,
        tierUsed: 'tier_a_http',
      }),
    };
    const adapter = new GigatronAdapter({ transport: mockTransport, rsdPerEur: 117.2 });
    const filtered = await adapter.search({ query: '3D stampac', priceFromEur: 300, priceToEur: 500 });
    expect(filtered.length).toBeGreaterThanOrEqual(2);
    for (const card of filtered) {
      expect(card.priceEur).toBeGreaterThanOrEqual(300);
      expect(card.priceEur).toBeLessThanOrEqual(500);
    }
  });

  it('filters VTEX OR-fallback noise with matchesSearchQueryRelevance while keeping real product hits', () => {
    const mk = (title: string, brand?: string, url = 'https://gigatron.rs/proizvod/item') => ({
      title,
      url,
      raw: brand ? { brand } : {},
    });

    // Exact / valid matches -> KEEP
    expect(
      matchesSearchQueryRelevance(
        mk('XIAOMI G30 Max BHR08C6EU', 'XIAOMI', 'https://gigatron.rs/proizvod/xiaomi-bhr08c6eu-st-usisivac-6932554452391'),
        'Xiaomi G30 Max',
      ),
    ).toBe(true);
    expect(
      matchesSearchQueryRelevance(
        mk('XIAOMI G30 Max BHR08C6EU', 'XIAOMI', 'https://gigatron.rs/proizvod/xiaomi-bhr08c6eu-st-usisivac-6932554452391'),
        'BHR08C6EU',
      ),
    ).toBe(true);
    expect(
      matchesSearchQueryRelevance(
        mk('XIAOMI G30 Max BHR08C6EU', 'XIAOMI', 'https://gigatron.rs/proizvod/xiaomi-bhr08c6eu-st-usisivac-6932554452391'),
        'Xiaomi Vacuum Cleaner G30 Max',
      ),
    ).toBe(true);
    expect(
      matchesSearchQueryRelevance(
        mk('SONY Slušalice WH-1000XM5', 'SONY', 'https://gigatron.rs/proizvod/sony-wh-1000xm5b-black-4548736132580'),
        'Sony WH-1000XM5',
      ),
    ).toBe(true);
    expect(
      matchesSearchQueryRelevance(
        mk('CREALITY Ender-3 V3 SE 3D štampač', 'CREALITY', 'https://gigatron.rs/proizvod/creality-ender-3-v3-se'),
        '3D stampac',
      ),
    ).toBe(true);
    expect(
      matchesSearchQueryRelevance(
        mk('Štapni usisivač G30 Max', undefined, 'https://gigatron.rs/proizvod/stapni-usisivac-g30-max'),
        'Xiaomi G30 Max',
      ),
    ).toBe(true);

    // VTEX OR-fallback noise -> DROP
    expect(
      matchesSearchQueryRelevance(
        mk('APPLE Zaštitna maska iPhone 18 Pro Max', 'APPLE', 'https://gigatron.rs/proizvod/apple-maska-iphone-18-pro-max'),
        'Xiaomi G30 Max',
      ),
    ).toBe(false);
    expect(
      matchesSearchQueryRelevance(
        mk('GORILLA SPORTS Set tegova (30 kg)', 'GORILLA SPORTS', 'https://gigatron.rs/proizvod/gorilla-sports-set-tegova-30-kg'),
        'Xiaomi G30 Max',
      ),
    ).toBe(false);
    expect(
      matchesSearchQueryRelevance(
        mk('STABILO Fineliner 1/30', 'STABILO', 'https://gigatron.rs/proizvod/stabilo-fineliner-1-30'),
        'Xiaomi G30 Max',
      ),
    ).toBe(false);
    expect(
      matchesSearchQueryRelevance(
        mk('STARR 1/30 ctn 1 komad Gumica', 'STARR', 'https://gigatron.rs/proizvod/starr-gumica-1-30'),
        'Xiaomi G30 Max',
      ),
    ).toBe(false);
    expect(
      matchesSearchQueryRelevance(
        mk('XIAOMI 18W 30000mAh Power Bank', 'XIAOMI', 'https://gigatron.rs/proizvod/mi-pb-30000mah-18w-fast'),
        'Xiaomi G30 Max',
      ),
    ).toBe(false);
    expect(
      matchesSearchQueryRelevance(
        mk('XIAOMI G20 BHR8831EU Štapni usisivač', 'XIAOMI', 'https://gigatron.rs/proizvod/xiaomi-g20-bhr8831eu'),
        'Xiaomi G30 Max',
      ),
    ).toBe(false);
    expect(
      matchesSearchQueryRelevance(
        mk('ROBOROCK Hepa perivi filter za serije Q7, Q7 Max, Q8 Max', 'ROBOROCK', 'https://gigatron.rs/proizvod/roborock-hepa'),
        'Xiaomi G30 Max',
      ),
    ).toBe(false);
  });
});
