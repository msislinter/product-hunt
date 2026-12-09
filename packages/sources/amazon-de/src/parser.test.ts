import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { TransportDriver } from '@product-hunt/source-sdk';
import {
  extractAmazonAsin,
  isGermanDeliverTo,
  parseAmazonDeDetailPage,
  parseAmazonDeSearchPage,
  parseGermanEurPrice,
} from './parser.js';
import {
  AmazonDeAdapter,
  buildAmazonDeSearchUrl,
  matchesAmazonQueryRelevance,
} from './adapter.js';
import { isAmazonBlockedResponse } from './sessionTransport.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.resolve(__dirname, '../fixtures');

function readFixture(name: string): string {
  return fs.readFileSync(path.join(FIXTURES_DIR, name), 'utf8');
}

describe('Amazon.de parser (saved live Berlin 10115 fixtures)', () => {
  it('parses German EUR prices, ASINs, German location check, and bot-block detection', () => {
    expect(parseGermanEurPrice('341,79\u00a0€')).toBe(341.79);
    expect(parseGermanEurPrice('1.299,00 €')).toBe(1299);
    expect(parseGermanEurPrice('209,00€')).toBe(209);
    expect(parseGermanEurPrice('')).toBeNull();

    expect(extractAmazonAsin('https://www.amazon.de/dp/B0FQJJ56DB/ref=sr_1_1')).toBe('B0FQJJ56DB');
    expect(extractAmazonAsin('B0G528LGVQ')).toBe('B0G528LGVQ');
    expect(extractAmazonAsin('https://www.amazon.de/s?k=test')).toBeNull();

    expect(isGermanDeliverTo('Liefern nach 10115 Berlin')).toBe(true);
    expect(isGermanDeliverTo('Liefern nach Serbien')).toBe(false);

    expect(isAmazonBlockedResponse(503, 'Service Unavailable')).toBe(true);
    expect(isAmazonBlockedResponse(202, '')).toBe(true);
    expect(isAmazonBlockedResponse(200, '<form action="/errors/validateCaptcha">')).toBe(true);
    expect(isAmazonBlockedResponse(200, '<html><body>Amazon.de</body></html>')).toBe(false);
  });

  it('parses Xiaomi G30 Max search fixture using secondary-offer-recipe fallback when Buy Box is suppressed', () => {
    const html = readFixture('search-de10115-xiaomi-g30-max.sanitized.html');
    const parsed = parseAmazonDeSearchPage(html);

    expect(parsed.isCaptcha).toBe(false);
    expect(parsed.isGermanLocation).toBe(true);
    expect(parsed.deliverTo).toContain('10115');
    expect(parsed.sponsoredCount).toBeGreaterThanOrEqual(4);
    expect(parsed.cards.every((c) => !c.isPromoted)).toBe(true);

    const g30 = parsed.cards.find((c) => c.externalId === 'B0FQJJ56DB');
    expect(g30).toBeDefined();
    expect(g30?.sourceId).toBe('amazon_de');
    expect(g30?.title).toBe('Xiaomi Vacuum Cleaner G30 Max EU');
    expect(g30?.url).toBe('https://www.amazon.de/dp/B0FQJJ56DB');
    expect(g30?.priceEur).toBe(341.79);
    expect(g30?.currency).toBe('EUR');
    expect(g30?.raw?.priceSource).toBe('secondary_offers');
    expect(g30?.raw?.secondaryOfferCount).toBe(9);
    expect(g30?.raw?.rating).toBe(4.4);
    expect(g30?.raw?.reviewCount).toBe(12);
    expect(g30?.raw?.region).toBe('DE');
    expect(g30?.thumbnailUrl).toMatch(/^https:\/\/m\.media-amazon\.com\/images\/I\//);
  });

  it('parses Elegoo Centauri Carbon 2 Combo and Sony WH-1000XM5 Berlin 10115 search fixtures (incl. 19% MwSt)', () => {
    const elegooHtml = readFixture('search-de10115-elegoo-cc2-combo.sanitized.html');
    const elegoo = parseAmazonDeSearchPage(elegooHtml);
    expect(elegoo.isGermanLocation).toBe(true);
    const cc2 = elegoo.cards.find((c) => c.externalId === 'B0G528LGVQ');
    expect(cc2?.title).toContain('ELEGOO Centauri Carbon 2 Combo');
    expect(cc2?.priceEur).toBe(399);
    expect(cc2?.raw?.priceSource).toBe('buybox');
    expect(cc2?.raw?.rating).toBe(4.2);
    expect(cc2?.raw?.reviewCount).toBe(698);

    const sonyHtml = readFixture('search-de10115-sony-wh1000xm5.sanitized.html');
    const sony = parseAmazonDeSearchPage(sonyHtml);
    expect(sony.isGermanLocation).toBe(true);
    const silver = sony.cards.find((c) => c.externalId === 'B09Y2LL45F');
    const black = sony.cards.find((c) => c.externalId === 'B0DBLP647C');
    expect(silver?.priceEur).toBe(199.99);
    expect(black?.priceEur).toBe(209);
    expect(black?.title).toBe('Sony WH-1000XM5 Premium kabellose Noise Cancelling Kopfhörer');
  });

  it('parses /dp/<ASIN> detail fixtures cleanly without leaking inline scripts into availability', () => {
    const elegooDp = parseAmazonDeDetailPage(
      readFixture('dp-de10115-B0HD7X3ZXY.sanitized.html'),
      'https://www.amazon.de/dp/B0HD7X3ZXY',
      'B0HD7X3ZXY',
    );
    expect(elegooDp.sourceId).toBe('amazon_de');
    expect(elegooDp.externalId).toBe('B0HD7X3ZXY');
    expect(elegooDp.title).toContain('ELEGOO Centauri Carbon 2 Combo');
    expect(elegooDp.priceEur).toBe(411.62);
    expect(elegooDp.currency).toBe('EUR');
    expect(elegooDp.isAvailable).toBe(true);
    expect(elegooDp.seller?.name).toBe('ELEGOO DE');
    expect(elegooDp.imageUrls.length).toBeGreaterThanOrEqual(1);
    expect(elegooDp.raw?.region).toBe('DE');
    expect(elegooDp.raw?.isGermanLocation).toBe(true);

    const sonyDp = parseAmazonDeDetailPage(
      readFixture('dp-de10115-B0DBLP647C.sanitized.html'),
      'https://www.amazon.de/dp/B0DBLP647C',
      'B0DBLP647C',
    );
    expect(sonyDp.priceEur).toBe(209);
    expect(sonyDp.isAvailable).toBe(true);
    expect(sonyDp.seller?.name).toBe('Amazon');
    expect(String(sonyDp.raw?.availabilityText ?? '')).not.toContain('showInsightsHub');

    const g30Dp = parseAmazonDeDetailPage(
      readFixture('dp-de10115-B0FQJJ56DB.sanitized.html'),
      'https://www.amazon.de/dp/B0FQJJ56DB',
      'B0FQJJ56DB',
    );
    expect(g30Dp.title).toBe('Xiaomi Vacuum Cleaner G30 Max EU');
    expect(g30Dp.isAvailable).toBe(true);
  });

  it('filters sponsored cards, accessories, and wrong models while preserving exact EU matches', async () => {
    const mk = (title: string) => ({
      title,
      url: 'https://www.amazon.de/dp/B000000000',
      raw: {},
    });

    // Keep exact target products
    expect(matchesAmazonQueryRelevance(mk('Xiaomi Vacuum Cleaner G30 Max EU'), 'Xiaomi G30 Max')).toBe(true);
    expect(
      matchesAmazonQueryRelevance(
        mk('ELEGOO Centauri Carbon 2 Combo 3D Drucker & PETG Filament Schwarz 1KG'),
        'Elegoo Centauri Carbon 2 Combo',
      ),
    ).toBe(true);
    expect(
      matchesAmazonQueryRelevance(
        mk('Sony WH-1000XM5 Premium kabellose Noise Cancelling Kopfhörer'),
        'Sony WH-1000XM5',
      ),
    ).toBe(true);

    // Drop accessories & unrelated models
    expect(
      matchesAmazonQueryRelevance(
        mk('XIAOMI G20 Max Akku-Staubsauger, 180 AW'),
        'Xiaomi G30 Max',
      ),
    ).toBe(false);
    expect(
      matchesAmazonQueryRelevance(
        mk('5 Stück Nozzle für Centauri Carbon Elegoo Centauri, Bimetall-Düse'),
        'Elegoo Centauri Carbon 2 Combo',
      ),
    ).toBe(false);
    expect(
      matchesAmazonQueryRelevance(
        mk('PEO PET Centauri Carbon 2 Druckplatte 260x271mm'),
        'Elegoo Centauri Carbon 2 Combo',
      ),
    ).toBe(false);
    expect(
      matchesAmazonQueryRelevance(
        mk('ELEGOO PETG Filament 1.75mm Translucent Bernstein 1KG'),
        'Elegoo Centauri Carbon 2 Combo',
      ),
    ).toBe(false);
    expect(
      matchesAmazonQueryRelevance(
        mk('Sony WH-1000XM6 Flaggschiff kabellose Noise Cancelling Kopfhörer'),
        'Sony WH-1000XM5',
      ),
    ).toBe(false);
    expect(
      matchesAmazonQueryRelevance(
        mk('ELEGOO Centauri 2 Combo 3D-Drucker, Für Einsteiger, Mehrfarbdruck'),
        'Elegoo Centauri Carbon 2 Combo',
      ),
    ).toBe(false);
    expect(
      matchesAmazonQueryRelevance(
        mk('BIQU Panda Diaper CC2 für ELE-GOO Centauri Carbon 2 Combo 3D Drucker'),
        'Elegoo Centauri Carbon 2 Combo',
      ),
    ).toBe(false);

    // End-to-end adapter search & healthCheck on mock Berlin fixture
    const html = readFixture('search-de10115-xiaomi-g30-max.sanitized.html');
    const mockTransport: TransportDriver = {
      tier: 'tier_a_http',
      fetch: async (url) => ({
        url,
        finalUrl: url,
        status: 200,
        headers: {},
        body: html,
        latencyMs: 12,
        tierUsed: 'tier_a_http',
      }),
    };
    const adapter = new AmazonDeAdapter({ transport: mockTransport });
    expect(buildAmazonDeSearchUrl({ query: 'Xiaomi G30 Max' }, 2)).toBe(
      'https://www.amazon.de/s?k=Xiaomi+G30+Max&page=2',
    );

    const results = await adapter.search({ query: 'Xiaomi G30 Max', priceFromEur: 250, priceToEur: 450 });
    expect(results).toHaveLength(1);
    expect(results[0]?.externalId).toBe('B0FQJJ56DB');
    expect(results[0]?.priceEur).toBe(341.79);

    const health = await adapter.healthCheck();
    expect(health.ok).toBe(true);
    expect(health.status).toBe('healthy');
  });
});
