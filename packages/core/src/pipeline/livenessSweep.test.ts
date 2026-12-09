import {
  closeDb,
  createHunt,
  createHuntTarget,
  deleteHunt,
  getDb,
  getOfferById,
  listOfferPriceHistory,
  listRecentSourceRunsByHunt,
  upsertOfferCard,
  type Database,
} from '@product-hunt/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NormalizedDetail, SourceAdapter } from '../sources/types.js';
import { runLivenessSweep } from './livenessSweep.js';

describe('runLivenessSweep (Postgres + mocked adapter)', () => {
  let db: Database;
  const createdHuntIds: string[] = [];

  beforeAll(() => {
    db = getDb();
  });

  afterAll(async () => {
    for (const id of createdHuntIds) {
      await deleteHunt(db, id);
    }
    await closeDb();
  });

  it('expires #1 listing when unavailable, promotes #6 into Top 5, logs saved price drop & recomputes score, and survives transient fetch error', async () => {
    const hunt = await createHunt(db, {
      title: 'Liveness Sweep Integration Hunt',
      userPrompt: 'Elegoo Centauri Carbon 2 Combo',
      referencePriceEur: 500,
      sellerPreference: 'prefer_private',
      status: 'active',
    });
    createdHuntIds.push(hunt.id);

    const target = await createHuntTarget(db, {
      huntId: hunt.id,
      slug: 'target_centauri',
      modelName: 'Elegoo Centauri Carbon 2 Combo',
      role: 'primary',
      referencePriceEur: 500,
      maxBudgetEur: 480,
      alertThreshold: 78,
    });

    const baseBreakdown = {
      priceValue: 28,
      conditionAndFit: 22,
      sellerTrust: 16,
      completenessAndRisk: 15,
      tierAdjustment: 0,
      decisionScores: {
        isExactVariantProb: 0.95,
        conditionFitScore: 3.6,
        sellerTrustScore: 3.5,
        promptFitScore: 3.5,
        hasRedFlagsProb: 0.05,
        visiblePhotoDamageProb: 0.02,
      },
      triggeredRuleIds: [],
      notes: [],
    };

    // #1 Top-ranked (will be expired by sweep)
    const offer1 = (
      await upsertOfferCard(db, {
        huntId: hunt.id,
        matchedTargetId: target.id,
        sourceId: 'kp',
        externalId: 'sweep-1',
        fingerprint: 'fp-sweep-1',
        url: 'https://www.kupujemprodajem.com/oglasi/sweep-1',
        title: 'Elegoo Centauri #1 Sold',
        priceRaw: 360,
        currency: 'EUR',
        priceEur: 360,
        sellerType: 'private_owner',
        status: 'top_ranked',
        modelDealScore: 91,
        huntUtilityScore: 96,
        scoreBreakdownJson: baseBreakdown,
      })
    ).offer;

    // Saved listing (will drop from €430 to €350!)
    const savedOffer = (
      await upsertOfferCard(db, {
        huntId: hunt.id,
        matchedTargetId: target.id,
        sourceId: 'kp',
        externalId: 'sweep-saved',
        fingerprint: 'fp-sweep-saved',
        url: 'https://www.kupujemprodajem.com/oglasi/sweep-saved',
        title: 'Elegoo Centauri Saved Deal',
        priceRaw: 430,
        currency: 'EUR',
        priceEur: 430,
        conditionRaw: 'Polovno',
        sellerJson: { id: 's-saved', name: 'Milos', positiveReviews: 40, negativeReviews: 0 },
        sellerType: 'private_owner',
        status: 'saved',
        modelDealScore: 82,
        huntUtilityScore: 87,
        scoreBreakdownJson: baseBreakdown,
      })
    ).offer;

    // #3, #4, #5 top_ranked (stay live; #4 will throw a transient network error!)
    const offer3 = (
      await upsertOfferCard(db, {
        huntId: hunt.id,
        matchedTargetId: target.id,
        sourceId: 'kp',
        externalId: 'sweep-3',
        fingerprint: 'fp-sweep-3',
        url: 'https://www.kupujemprodajem.com/oglasi/sweep-3',
        title: 'Elegoo Centauri #3',
        priceRaw: 400,
        currency: 'EUR',
        priceEur: 400,
        sellerType: 'private_owner',
        status: 'top_ranked',
        modelDealScore: 84,
        huntUtilityScore: 84,
        scoreBreakdownJson: baseBreakdown,
      })
    ).offer;

    const offer4Err = (
      await upsertOfferCard(db, {
        huntId: hunt.id,
        matchedTargetId: target.id,
        sourceId: 'kp',
        externalId: 'sweep-4-err',
        fingerprint: 'fp-sweep-4-err',
        url: 'https://www.kupujemprodajem.com/oglasi/sweep-4-err',
        title: 'Elegoo Centauri #4 Transient Error',
        priceRaw: 410,
        currency: 'EUR',
        priceEur: 410,
        sellerType: 'private_owner',
        status: 'top_ranked',
        modelDealScore: 83,
        huntUtilityScore: 83,
        scoreBreakdownJson: baseBreakdown,
      })
    ).offer;

    const offer5 = (
      await upsertOfferCard(db, {
        huntId: hunt.id,
        matchedTargetId: target.id,
        sourceId: 'kp',
        externalId: 'sweep-5',
        fingerprint: 'fp-sweep-5',
        url: 'https://www.kupujemprodajem.com/oglasi/sweep-5',
        title: 'Elegoo Centauri #5',
        priceRaw: 420,
        currency: 'EUR',
        priceEur: 420,
        sellerType: 'private_owner',
        status: 'top_ranked',
        modelDealScore: 81,
        huntUtilityScore: 81,
        scoreBreakdownJson: baseBreakdown,
      })
    ).offer;

    // #6 inspected (should be promoted into Top 5 when #1 expires!)
    const offer6 = (
      await upsertOfferCard(db, {
        huntId: hunt.id,
        matchedTargetId: target.id,
        sourceId: 'kp',
        externalId: 'sweep-6',
        fingerprint: 'fp-sweep-6',
        url: 'https://www.kupujemprodajem.com/oglasi/sweep-6',
        title: 'Elegoo Centauri #6 Candidate',
        priceRaw: 425,
        currency: 'EUR',
        priceEur: 425,
        sellerType: 'private_owner',
        status: 'inspected',
        modelDealScore: 79,
        huntUtilityScore: 79,
        scoreBreakdownJson: baseBreakdown,
      })
    ).offer;

    const mockAdapter: SourceAdapter = {
      id: 'kp',
      name: 'Mock KP',
      type: 'classifieds',
      defaultIntervalMinutes: 45,
      capabilities: {
        requiresBrowser: false,
        supportsCategorySweep: true,
        supportsPriceFilter: true,
        hasCardThumbnails: true,
      },
      async search() {
        return [];
      },
      async fetchDetails(url: string, externalId: string): Promise<NormalizedDetail> {
        if (externalId === 'sweep-1') {
          return {
            sourceId: 'kp',
            externalId,
            url,
            description: null,
            imageUrls: [],
            isAvailable: false,
            raw: { expiredReason: 'kp_deleted' },
          };
        }
        if (externalId === 'sweep-saved') {
          return {
            sourceId: 'kp',
            externalId,
            url,
            title: 'Elegoo Centauri Saved Deal',
            description: 'Prodajem svoj stampac, hitno snizeno!',
            priceRaw: 350,
            currency: 'EUR',
            priceEur: 350,
            conditionRaw: 'Polovno',
            seller: { id: 's-saved', name: 'Milos', positiveReviews: 40, negativeReviews: 0 },
            imageUrls: ['https://img.example/1.jpg'],
            isAvailable: true,
          };
        }
        if (externalId === 'sweep-4-err') {
          throw new Error('ECONNRESET transient timeout');
        }
        return {
          sourceId: 'kp',
          externalId,
          url,
          description: 'Still active',
          imageUrls: [],
          isAvailable: true,
        };
      },
      async healthCheck() {
        return {
          sourceId: 'kp',
          ok: true,
          status: 'healthy',
          latencyMs: 5,
          checkedAt: new Date(),
        };
      },
    };

    const sweepNow = new Date(Date.now() + 60_000);
    const res = await runLivenessSweep({
      db,
      huntId: hunt.id,
      adapters: [mockAdapter],
      topLimit: 10,
      now: sweepNow,
    });

    expect(res.huntsChecked).toBe(1);
    expect(res.offersChecked).toBe(6);

    // 1. #1 expired
    expect(res.expiredOffers).toHaveLength(1);
    expect(res.expiredOffers[0]?.offer.id).toBe(offer1.id);
    expect(res.expiredOffers[0]?.expiredReason).toBe('kp_deleted');
    expect(res.expiredOffers[0]?.wasTopRanked).toBe(true);
    expect(res.expiredOffers[0]?.wasSaved).toBe(false);

    const persisted1 = await getOfferById(db, offer1.id);
    expect(persisted1?.status).toBe('expired');
    expect(persisted1?.expiredReason).toBe('kp_deleted');
    expect(persisted1?.expiredAt).toBeInstanceOf(Date);
    expect(persisted1?.lastCheckedAt).toBeInstanceOf(Date);

    // 2. #6 promoted into Top 5
    expect(res.promotedOffers.map((p) => p.offer.id)).toContain(offer6.id);
    const persisted6 = await getOfferById(db, offer6.id);
    expect(persisted6?.status).toBe('top_ranked');

    // 3. Saved offer price drop recorded in offer_price_history, score updated, alert emitted
    expect(res.priceDrops).toHaveLength(1);
    expect(res.priceDrops[0]?.offer.id).toBe(savedOffer.id);
    expect(res.priceDrops[0]?.previousPriceEur).toBe(430);
    expect(res.priceDrops[0]?.newPriceEur).toBe(350);
    expect(res.priceDrops[0]?.wasSaved).toBe(true);
    expect(res.savedPriceDropAlerts).toHaveLength(1);
    expect(res.savedPriceDropAlerts[0]?.offer.id).toBe(savedOffer.id);

    const persistedSaved = await getOfferById(db, savedOffer.id);
    expect(persistedSaved?.priceEur).toBe(350);
    expect(persistedSaved?.status).toBe('saved'); // stays saved
    expect(persistedSaved?.huntUtilityScore).toBeGreaterThan(87);
    const history = await listOfferPriceHistory(db, savedOffer.id);
    expect(history.map((h) => h.priceEur)).toEqual([430, 350]);

    // 4. Transient error recorded without aborting sweep; other live offers still checked
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]?.offerId).toBe(offer4Err.id);
    expect(res.errors[0]?.message).toContain('ECONNRESET');

    const persisted3 = await getOfferById(db, offer3.id);
    expect(persisted3?.lastCheckedAt).toBeInstanceOf(Date);
    const persisted5 = await getOfferById(db, offer5.id);
    expect(persisted5?.lastCheckedAt).toBeInstanceOf(Date);

    // 5. source_runs row recorded as liveness_sweep with degraded status
    const runs = await listRecentSourceRunsByHunt(db, hunt.id, 10);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.runType).toBe('liveness_sweep');
    expect(runs[0]?.status).toBe('degraded');
    expect(runs[0]?.cardsFound).toBe(6);

    // 6. maxAgeMinutes skips recently checked offers (only offer4Err had no lastCheckedAt)
    const secondSweep = await runLivenessSweep({
      db,
      huntId: hunt.id,
      adapters: [mockAdapter],
      topLimit: 10,
      maxAgeMinutes: 60,
      now: new Date(sweepNow.getTime() + 10 * 60 * 1000),
    });
    expect(secondSweep.offersChecked).toBe(1);
    expect(secondSweep.errors[0]?.offerId).toBe(offer4Err.id);
  });
});
