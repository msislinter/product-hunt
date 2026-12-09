import { describe, expect, it } from 'vitest';
import { convertToEur } from '../currency/exchangeRate.js';
import {
  buildOfferFingerprint,
  normalizeSerbianText,
} from '../fingerprinting/fingerprint.js';
import type { NormalizedCard } from '../sources/types.js';
import { runTier0Filter, type Tier0Context } from './tier0Filter.js';

function makeContext(overrides: Partial<Tier0Context> = {}): Tier0Context {
  return {
    hunt: {
      referencePriceEur: 499,
      searchDepth: 'deep',
      watchUnpricedLeads: false,
      compiledRubricJson: {
        mustHaves: ['enclosed CoreXY 3D printer', 'working'],
        niceToHaves: ['multi-color'],
        dealBreakers: ['broken'],
        negativeKeywords: ['stepper motor', 'tockic'],
        hardStretchMaxEur: 600,
      },
    },
    targets: [
      {
        id: 't-primary',
        slug: 'target_centauri_carbon_2',
        modelName: 'Elegoo Centauri Carbon 2 Combo',
        role: 'primary',
        referencePriceEur: 499,
        maxBudgetEur: 470,
        enabled: true,
      },
      {
        id: 't-stretch',
        slug: 'target_bambu_p1s',
        modelName: 'Bambu Lab P1S Combo',
        role: 'stretch',
        referencePriceEur: 850,
        maxBudgetEur: 600,
        enabled: true,
      },
    ],
    blockedFingerprints: new Set(),
    blockedSellers: new Set(),
    eurToRsdRate: 117.2,
    currentTop5WorstEur: 440,
    ...overrides,
  };
}

function makeCard(overrides: Partial<NormalizedCard> = {}): NormalizedCard {
  return {
    sourceId: 'kp',
    externalId: '123456',
    url: 'https://www.kupujemprodajem.com/oglasi/123456',
    title: 'Elegoo Centauri Carbon 2 Combo kao nov',
    priceRaw: 410,
    currency: 'EUR',
    isNegotiable: false,
    conditionRaw: 'Kao novo',
    location: 'Beograd',
    thumbnailUrl: 'https://images.kupujemprodajem.com/photos/ad_123456.jpg',
    seller: { id: 'seller-1', name: 'Marko', positiveReviews: 45, negativeReviews: 0 },
    ...overrides,
  };
}

describe('Serbian normalization, fingerprinting, and currency', () => {
  it('normalizes Serbian Latin diacritics and Cyrillic consistently', () => {
    expect(normalizeSerbianText('3D Štampač — Čačak, Đorđe Žić')).toBe(
      '3d stampac cacak dorde zic',
    );
    expect(normalizeSerbianText('3D штампач Чачак')).toBe('3d stampac cacak');
  });

  it('produces identical repost fingerprints regardless of diacritics/punctuation', () => {
    const fp1 = buildOfferFingerprint({
      sourceId: 'kp',
      sellerName: 'Đorđe Petrović',
      title: '3D Štampač — Elegoo Centauri!',
      thumbnailUrl: 'https://cdn.example.com/a/b/img01.jpg?v=1',
    });
    const fp2 = buildOfferFingerprint({
      sourceId: 'kp',
      sellerName: 'Dorde Petrovic',
      title: '3d stampac elegoo centauri',
      thumbnailUrl: 'https://cdn.example.com/x/y/IMG01.JPG?v=9',
    });
    expect(fp1).toBe(fp2);
    expect(fp1).toHaveLength(32);
  });

  it('converts EUR and RSD accurately', () => {
    expect(convertToEur(450, 'EUR', 117.2)).toBe(450);
    expect(convertToEur(46880, 'RSD', 117.2)).toBe(400);
    expect(convertToEur(null, 'EUR', 117.2)).toBeNull();
    expect(convertToEur(0, 'EUR', 117.2)).toBeNull();
  });
});

describe('Tier 0 deterministic filter', () => {
  it('passes valid in-budget card and computes numeric price metrics', () => {
    const res = runTier0Filter(makeCard({ priceRaw: 350, currency: 'EUR' }), makeContext());
    expect(res.action).toBe('pass');
    expect(res.computed.priceEur).toBe(350);
    expect(res.computed.priceBand).toBe('exceptional');
    expect(res.computed.vsPrimaryMsrpPct).toBeCloseTo(-29.9, 0);
    expect(res.computed.vsCurrentTop5WorstEur).toBe(-90);
    expect(res.computed.needsThumbnailCheck).toBe(false);
  });

  it('skips hard accessory/junk keywords and custom rubric negative keywords', () => {
    const filament = runTier0Filter(
      makeCard({ title: 'PLA Filament 1kg za 3D stampac', priceRaw: 20 }),
      makeContext(),
    );
    expect(filament.action).toBe('skip');
    expect(filament.reason).toContain('negative_keyword');

    const nozzle = runTier0Filter(
      makeCard({ title: 'Mlaznica 0.4mm za Elegoo', priceRaw: 10 }),
      makeContext(),
    );
    expect(nozzle.action).toBe('skip');

    const customNeg = runTier0Filter(
      makeCard({ title: 'Stepper motor NEMA 17', priceRaw: 15 }),
      makeContext(),
    );
    expect(customNeg.action).toBe('skip');
  });

  it('detects 1 EUR / 1 RSD multi-item catalog bait', () => {
    const skipRes = runTier0Filter(
      makeCard({ title: 'Elegoo Centauri razni modeli', priceRaw: 1, currency: 'EUR' }),
      makeContext(),
    );
    expect(skipRes.action).toBe('skip');
    expect(skipRes.reason).toBe('catalog_bait_price');

    const ctxWatch = makeContext();
    ctxWatch.hunt.watchUnpricedLeads = true;
    const leadRes = runTier0Filter(
      makeCard({ title: 'Elegoo Centauri razni modeli', priceRaw: 1, currency: 'RSD' }),
      ctxWatch,
    );
    expect(leadRes.action).toBe('unpriced_lead');
    expect(leadRes.reason).toBe('catalog_bait_price');
  });

  it('scopes catalog_bait_price to classifieds (kp) only and skips off-topic cheap retail items cleanly', () => {
    const ctxWatch = makeContext();
    ctxWatch.hunt.watchUnpricedLeads = true;

    // A €0.67 eraser on Gigatron is NOT a KP "1 EUR" unpriced_lead — it is off-topic retail noise
    const retailEraser = runTier0Filter(
      makeCard({
        sourceId: 'gigatron',
        title: 'STARR 1/30 ctn 1 komad Gumica',
        priceRaw: 78,
        currency: 'RSD',
        priceEur: 0.67,
        isNegotiable: false,
      }),
      ctxWatch,
    );
    expect(retailEraser.action).toBe('skip');
    expect(retailEraser.reason).toBe('off_topic_retail');

    // Even a €1 retail item that matches a target title is NOT treated as KP catalog bait
    const retailCheapMatch = runTier0Filter(
      makeCard({
        sourceId: 'gigatron',
        title: 'Elegoo Centauri Carbon 2 Combo promo',
        priceRaw: 1,
        currency: 'EUR',
        priceEur: 1,
        isNegotiable: false,
      }),
      ctxWatch,
    );
    expect(retailCheapMatch.action).not.toBe('unpriced_lead');
    expect(retailCheapMatch.reason).not.toBe('catalog_bait_price');

    // KP 1 EUR ad still routes to unpriced_lead when watchUnpricedLeads=true
    const kpOneEur = runTier0Filter(
      makeCard({
        sourceId: 'kp',
        title: 'Elegoo Centauri Carbon 2 Combo',
        priceRaw: 1,
        currency: 'EUR',
        priceEur: 1,
      }),
      ctxWatch,
    );
    expect(kpOneEur.action).toBe('unpriced_lead');
    expect(kpOneEur.reason).toBe('catalog_bait_price');
  });

  it('routes Kontakt / Dogovor unpriced ads according to watchUnpricedLeads', () => {
    const card = makeCard({
      title: '3D stampac Elegoo - Kontakt',
      priceRaw: null,
      currency: null,
      isNegotiable: true,
    });
    const skipped = runTier0Filter(card, makeContext());
    expect(skipped.action).toBe('skip');
    expect(skipped.reason).toBe('unpriced_disabled');

    const ctxWatch = makeContext();
    ctxWatch.hunt.watchUnpricedLeads = true;
    const lead = runTier0Filter(card, ctxWatch);
    expect(lead.action).toBe('unpriced_lead');
    expect(lead.computed.priceBand).toBe('unpriced');
  });

  it('suppresses blocked repost fingerprints and blocked sellers', () => {
    const card = makeCard();
    const fp = buildOfferFingerprint({
      sourceId: card.sourceId,
      sellerId: card.seller?.id,
      sellerName: card.seller?.name,
      title: card.title,
      thumbnailUrl: card.thumbnailUrl,
    });

    const fpBlocked = runTier0Filter(
      card,
      makeContext({ blockedFingerprints: new Set([fp]) }),
    );
    expect(fpBlocked.action).toBe('skip');
    expect(fpBlocked.reason).toBe('blocked_fingerprint');

    const sellerBlocked = runTier0Filter(
      card,
      makeContext({ blockedSellers: new Set(['id:seller 1']) }),
    );
    expect(sellerBlocked.action).toBe('skip');
    expect(sellerBlocked.reason).toBe('blocked_seller');
  });

  it('rejects listings above hardStretchMaxEur', () => {
    const res = runTier0Filter(
      makeCard({ priceRaw: 650, currency: 'EUR' }),
      makeContext(),
    );
    expect(res.action).toBe('skip');
    expect(res.reason).toContain('over_hard_budget');
    expect(res.computed.priceBand).toBe('over_budget');
  });

  it('triggers thumbnail visual triage for vague or category-sweep titles', () => {
    const vague = runTier0Filter(
      makeCard({ title: '3D štampač hitno!', priceRaw: 310 }),
      makeContext(),
    );
    expect(vague.action).toBe('pass');
    expect(vague.computed.needsThumbnailCheck).toBe(true);

    const sweep = runTier0Filter(
      makeCard({
        title: 'Elegoo Centauri Carbon 2 Combo',
        discoveredVia: 'category_sweep',
        priceRaw: 380,
      }),
      makeContext(),
    );
    expect(sweep.computed.needsThumbnailCheck).toBe(true);
  });
});
