import {
  createDb,
  createHunt,
  createHuntTarget,
  deleteHunt,
  getHuntWithTargets,
  listRecentSourceRunsByHunt,
  runMigrations,
  type DbConnection,
} from '@product-hunt/db';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { NormalizedCard, SourceAdapter } from '../sources/types.js';
import {
  EU_BENCHMARK_TTL_MS,
  fetchEuBenchmarkForHunt,
  filterEuBenchmarkCards,
  isEuBenchmarkFresh,
} from './euBenchmark.js';
import { resolveHuntAdapters } from './runHuntScan.js';

function makeMockAdapter(
  id: string,
  type: SourceAdapter['type'],
  onSearch?: (query: string) => Promise<NormalizedCard[]>,
): SourceAdapter {
  return {
    id,
    name: id,
    type,
    defaultIntervalMinutes: 60,
    capabilities: {
      requiresBrowser: false,
      supportsCategorySweep: false,
      supportsPriceFilter: true,
      hasCardThumbnails: false,
    },
    async search(params) {
      if (onSearch) return onSearch(params.query);
      return [];
    },
    async fetchDetails(url, externalId) {
      return {
        sourceId: id,
        externalId,
        url,
        description: '',
        imageUrls: [],
        isAvailable: true,
      };
    },
    async healthCheck() {
      return {
        sourceId: id,
        ok: true,
        status: 'healthy',
        latencyMs: 5,
        checkedAt: new Date(),
      };
    },
  };
}

describe('resolveHuntAdapters with EU reference sources', () => {
  const allAdapters = [
    makeMockAdapter('kp', 'classifieds'),
    makeMockAdapter('eponuda', 'retail_aggregator'),
    makeMockAdapter('ananas', 'retail_store'),
    makeMockAdapter('gigatron', 'retail_store'),
    makeMockAdapter('idealo_de', 'retail_aggregator'),
    makeMockAdapter('amazon_de', 'retail_store'),
  ];

  it('excludes EU reference sources by default when enabledSources is null', () => {
    const active = resolveHuntAdapters(allAdapters, null, null, 'all');
    expect(active.map((a) => a.id)).toEqual([
      'kp',
      'eponuda',
      'ananas',
      'gigatron',
    ]);
  });

  it('includes EU reference sources when explicitly opted in via enabledSources', () => {
    const active = resolveHuntAdapters(
      allAdapters,
      ['kp', 'eponuda', 'idealo_de', 'amazon_de'],
      null,
      'all',
    );
    expect(active.map((a) => a.id)).toEqual([
      'kp',
      'eponuda',
      'idealo_de',
      'amazon_de',
    ]);
  });

  it('allows explicit overrideSourceIds to scan EU reference sources directly', () => {
    const active = resolveHuntAdapters(
      allAdapters,
      null,
      ['idealo_de', 'amazon_de'],
      'all',
    );
    expect(active.map((a) => a.id)).toEqual(['idealo_de', 'amazon_de']);
  });

  it('respects sellerPreference together with EU opt-in', () => {
    const retailOnly = resolveHuntAdapters(
      allAdapters,
      ['kp', 'idealo_de', 'amazon_de'],
      null,
      'official_retail_only',
    );
    expect(retailOnly.map((a) => a.id)).toEqual(['idealo_de', 'amazon_de']);

    const privateOnly = resolveHuntAdapters(
      allAdapters,
      ['kp', 'idealo_de', 'amazon_de'],
      null,
      'private_only',
    );
    expect(privateOnly.map((a) => a.id)).toEqual(['kp']);
  });
});

describe('filterEuBenchmarkCards', () => {
  it('filters out accessories, wrong models, and price outliers while keeping valid matches', () => {
    const cards: NormalizedCard[] = [
      {
        sourceId: 'idealo_de',
        externalId: '205001',
        url: 'https://www.idealo.de/preisvergleich/OffersOfProduct/205001.html',
        title: 'Xiaomi Vacuum Cleaner G30 Max',
        priceRaw: 301.9,
        currency: 'EUR',
        priceEur: 301.9,
        isNegotiable: false,
        conditionRaw: 'Neu',
        discoveredVia: 'search',
        raw: { offerCount: 15 },
      },
      {
        sourceId: 'amazon_de',
        externalId: 'B0ACCESS01',
        url: 'https://www.amazon.de/dp/B0ACCESS01',
        title: 'HEPA Filter Ersatz für Xiaomi G30 Max Staubsauger',
        priceRaw: 19.99,
        currency: 'EUR',
        priceEur: 19.99,
        isNegotiable: false,
        conditionRaw: 'Neu',
        discoveredVia: 'search',
      },
      {
        sourceId: 'amazon_de',
        externalId: 'B0WRONG001',
        url: 'https://www.amazon.de/dp/B0WRONG001',
        title: 'Xiaomi Vacuum Cleaner G20 Lite Akku-Staubsauger',
        priceRaw: 129,
        currency: 'EUR',
        priceEur: 129,
        isNegotiable: false,
        conditionRaw: 'Neu',
        discoveredVia: 'search',
      },
      {
        sourceId: 'amazon_de',
        externalId: 'B0GOOD0001',
        url: 'https://www.amazon.de/dp/B0GOOD0001',
        title: 'Xiaomi Vacuum Cleaner G30 Max Akku-Staubsauger 280 AW',
        priceRaw: 329.99,
        currency: 'EUR',
        priceEur: 329.99,
        isNegotiable: false,
        conditionRaw: 'Neu',
        discoveredVia: 'search',
        seller: { name: 'Amazon.de', isShop: true },
      },
    ];

    const filtered = filterEuBenchmarkCards(cards, {
      query: 'Xiaomi G30 Max',
      modelName: 'Xiaomi Vacuum Cleaner G30 Max',
      referencePriceEur: 320,
    });

    expect(filtered).toHaveLength(2);
    expect(filtered[0]).toMatchObject({
      sourceId: 'idealo_de',
      externalId: '205001',
      priceEur: 301.9,
      offerCount: 15,
    });
    expect(filtered[1]).toMatchObject({
      sourceId: 'amazon_de',
      externalId: 'B0GOOD0001',
      priceEur: 329.99,
      sellerName: 'Amazon.de',
    });
  });
});

describe('fetchEuBenchmarkForHunt integration', () => {
  let conn: DbConnection;
  const createdHuntIds: string[] = [];

  beforeAll(async () => {
    await runMigrations();
    conn = createDb();
  });

  afterEach(async () => {
    for (const id of createdHuntIds.splice(0)) {
      await deleteHunt(conn.db, id);
    }
  });

  afterAll(async () => {
    await conn.close();
  });

  it('fetches, persists snapshots on targets and hunt, logs eu_benchmark runs, and respects 6h TTL', async () => {
    const hunt = await createHunt(conn.db, {
      title: 'Xiaomi G30 Max EU Benchmark Test',
      userPrompt: 'Looking for Xiaomi Vacuum Cleaner G30 Max',
      referencePriceEur: 320,
      status: 'active',
    });
    createdHuntIds.push(hunt.id);

    const target = await createHuntTarget(conn.db, {
      huntId: hunt.id,
      slug: 'xiaomi-g30-max',
      modelName: 'Xiaomi Vacuum Cleaner G30 Max',
      role: 'primary',
      origin: 'prompt',
      referencePriceEur: 320,
      maxBudgetEur: 310,
      alertThreshold: 80,
      sourceQueriesJson: {
        kp: { keywords: ['Xiaomi G30 Max'] },
        idealo_de: { keywords: ['Xiaomi G30 Max'] },
        amazon_de: { keywords: ['Xiaomi G30 Max'] },
      },
    });

    let idealoCalls = 0;
    let amazonCalls = 0;

    const idealoAdapter = makeMockAdapter('idealo_de', 'retail_aggregator', async () => {
      idealoCalls++;
      return [
        {
          sourceId: 'idealo_de',
          externalId: '205001',
          url: 'https://www.idealo.de/preisvergleich/OffersOfProduct/205001.html',
          title: 'Xiaomi Vacuum Cleaner G30 Max',
          priceRaw: 301.9,
          currency: 'EUR',
          priceEur: 301.9,
          isNegotiable: false,
          conditionRaw: 'Neu',
          discoveredVia: 'search',
          raw: { offerCount: 15 },
        },
      ];
    });

    const amazonAdapter = makeMockAdapter('amazon_de', 'retail_store', async () => {
      amazonCalls++;
      return [
        {
          sourceId: 'amazon_de',
          externalId: 'B0XIAOMI30',
          url: 'https://www.amazon.de/dp/B0XIAOMI30',
          title: 'Xiaomi Vacuum Cleaner G30 Max Akku-Staubsauger',
          priceRaw: 329.99,
          currency: 'EUR',
          priceEur: 329.99,
          isNegotiable: false,
          conditionRaw: 'Neu',
          discoveredVia: 'search',
          seller: { name: 'Amazon.de', isShop: true },
        },
      ];
    });

    const t0 = new Date('2026-04-16T10:00:00.000Z');
    const first = await fetchEuBenchmarkForHunt({
      db: conn.db,
      huntId: hunt.id,
      adapters: [idealoAdapter, amazonAdapter],
      now: t0,
    });

    expect(first.refreshed).toBe(true);
    expect(idealoCalls).toBe(1);
    expect(amazonCalls).toBe(1);
    expect(first.primarySnapshot?.lowestEur).toBe(301.9);
    expect(first.primarySnapshot?.idealoLowEur).toBe(301.9);
    expect(first.primarySnapshot?.amazonLowEur).toBe(329.99);
    expect(first.primarySnapshot?.offers).toHaveLength(2);
    expect(isEuBenchmarkFresh(first.primarySnapshot, new Date(t0.getTime() + 60_000))).toBe(true);

    const persisted = await getHuntWithTargets(conn.db, hunt.id);
    expect(persisted?.euBenchmarkJson?.lowestEur).toBe(301.9);
    expect(persisted?.targets.find((t) => t.id === target.id)?.euBenchmarkJson?.amazonLowEur).toBe(329.99);

    const runs = await listRecentSourceRunsByHunt(conn.db, hunt.id, 10);
    expect(runs.filter((r) => r.runType === 'eu_benchmark')).toHaveLength(2);

    // Within 6-hour TTL -> cache hit, 0 adapter calls
    const cached = await fetchEuBenchmarkForHunt({
      db: conn.db,
      huntId: hunt.id,
      adapters: [idealoAdapter, amazonAdapter],
      now: new Date(t0.getTime() + 2 * 60 * 60 * 1000),
    });
    expect(cached.refreshed).toBe(false);
    expect(idealoCalls).toBe(1);
    expect(amazonCalls).toBe(1);

    // forceRefresh: true bypasses TTL
    const forced = await fetchEuBenchmarkForHunt({
      db: conn.db,
      huntId: hunt.id,
      adapters: [idealoAdapter, amazonAdapter],
      forceRefresh: true,
      now: new Date(t0.getTime() + 2 * 60 * 60 * 1000),
    });
    expect(forced.refreshed).toBe(true);
    expect(idealoCalls).toBe(2);
    expect(amazonCalls).toBe(2);

    // After TTL expires (> 6h) -> refreshes automatically even with forceRefresh: false
    const expired = await fetchEuBenchmarkForHunt({
      db: conn.db,
      huntId: hunt.id,
      adapters: [idealoAdapter, amazonAdapter],
      now: new Date(t0.getTime() + 2 * 60 * 60 * 1000 + EU_BENCHMARK_TTL_MS + 1000),
    });
    expect(expired.refreshed).toBe(true);
    expect(idealoCalls).toBe(3);
    expect(amazonCalls).toBe(3);
  });

  it('degrades gracefully when one EU source fails while the other succeeds', async () => {
    const hunt = await createHunt(conn.db, {
      title: 'Partial EU Failure Hunt',
      userPrompt: 'Elegoo Centauri Carbon 2 Combo',
      referencePriceEur: 499,
      status: 'active',
    });
    createdHuntIds.push(hunt.id);

    await createHuntTarget(conn.db, {
      huntId: hunt.id,
      slug: 'elegoo-cc2',
      modelName: 'Elegoo Centauri Carbon 2 Combo',
      role: 'primary',
      origin: 'prompt',
      referencePriceEur: 499,
      alertThreshold: 80,
    });

    const failingIdealo = makeMockAdapter('idealo_de', 'retail_aggregator', async () => {
      throw new Error('HTTP 503 Service Unavailable');
    });
    const workingAmazon = makeMockAdapter('amazon_de', 'retail_store', async () => [
      {
        sourceId: 'amazon_de',
        externalId: 'B0ELEGOO2C',
        url: 'https://www.amazon.de/dp/B0ELEGOO2C',
        title: 'ELEGOO Centauri Carbon 2 Combo 3D-Drucker',
        priceRaw: 449,
        currency: 'EUR',
        priceEur: 449,
        isNegotiable: false,
        conditionRaw: 'Neu',
        discoveredVia: 'search',
      },
    ]);

    const res = await fetchEuBenchmarkForHunt({
      db: conn.db,
      huntId: hunt.id,
      adapters: [failingIdealo, workingAmazon],
      forceRefresh: true,
    });

    expect(res.refreshed).toBe(true);
    expect(res.primarySnapshot?.lowestEur).toBe(449);
    expect(res.primarySnapshot?.amazonLowEur).toBe(449);
    expect(res.primarySnapshot?.idealoLowEur).toBeNull();
    expect(res.primarySnapshot?.errors?.idealo_de).toContain('503');
  });
});
