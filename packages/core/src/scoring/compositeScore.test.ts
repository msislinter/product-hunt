import type { Offer } from '@product-hunt/db';
import { describe, expect, it } from 'vitest';
import type { EvaluateOfferResult } from '../ai/evaluateStage.js';
import { computeCompositeScore } from './compositeScore.js';
import { evaluateAlertGate } from './leaderboard.js';

function makeEval(overrides: Partial<EvaluateOfferResult> = {}): EvaluateOfferResult {
  return {
    isExactVariantProb: 0.95,
    conditionFitScore: 3.6,
    conditionFitConfidence: 0.85,
    sellerTrustScore: 3.5,
    sellerTrustConfidence: 0.88,
    promptFitScore: 3.7,
    promptFitConfidence: 0.9,
    hasRedFlagsProb: 0.05,
    visiblePhotoDamageProb: 0.03,
    ruleHits: [],
    photosAttached: 3,
    inputTokens: 1200,
    modelId: 'gemini-decision-1',
    blockedBySafety: false,
    answers: {},
    ...overrides,
  };
}

function makeOffer(overrides: Partial<Offer> = {}): Offer {
  const now = new Date();
  return {
    id: 'offer-1',
    huntId: 'hunt-1',
    matchedTargetId: 'target-1',
    sourceId: 'kp',
    externalId: 'kp-1',
    fingerprint: 'fp-1',
    url: 'https://www.kupujemprodajem.com/oglasi/1',
    title: 'Elegoo Centauri Carbon 2 Combo',
    description: 'Kao nov',
    priceRaw: 390,
    currency: 'EUR',
    priceEur: 390,
    isNegotiable: false,
    conditionRaw: 'Kao novo',
    location: 'Beograd',
    sellerJson: { positiveReviews: 120, negativeReviews: 0, isVerified: true },
    sellerType: 'private_owner',
    hasStalePriceWarning: false,
    cloneGroupId: null,
    isCloneRepresentative: true,
    thumbnailUrl: null,
    photoHash: null,
    imageUrlsJson: [],
    isDeepFetched: true,
    isHiddenGem: false,
    discoveredByQuery: null,
    status: 'top_ranked',
    modelDealScore: 86,
    huntUtilityScore: 86,
    scoreBreakdownJson: null,
    verdictSummary: null,
    verdictProsJson: null,
    verdictConsJson: null,
    lastAlertedAt: null,
    lastCheckedAt: null,
    expiredAt: null,
    expiredReason: null,
    firstSeenAt: now,
    lastSeenAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('computeCompositeScore', () => {
  it('computes high 0-100 score for strong discounted primary listing', () => {
    const out = computeCompositeScore({
      priceEur: 375,
      sourceId: 'kp',
      seller: { positiveReviews: 150, negativeReviews: 0, isVerified: true },
      target: {
        id: 't1',
        slug: 'target_centauri',
        modelName: 'Elegoo Centauri Carbon 2 Combo',
        role: 'primary',
        referencePriceEur: 499,
        maxBudgetEur: 470,
        alertThreshold: 78,
      },
      evaluation: makeEval(),
    });

    expect(out.eligibleForTop5).toBe(true);
    expect(out.modelDealScore).toBeGreaterThanOrEqual(85);
    expect(out.huntUtilityScore).toBe(out.modelDealScore);
    expect(out.breakdown.priceValue).toBeGreaterThan(30);
    expect(out.breakdown.conditionAndFit).toBeGreaterThan(20);
    expect(out.breakdown.sellerTrust).toBeGreaterThan(15);
    expect(out.breakdown.completenessAndRisk).toBe(15);
    expect(out.breakdown.tierAdjustment).toBe(0);
  });

  it('applies -4 bias on alternative targets', () => {
    const out = computeCompositeScore({
      priceEur: 400,
      sourceId: 'kp',
      seller: { positiveReviews: 50, negativeReviews: 0 },
      target: {
        id: 't2',
        slug: 'target_kobra',
        modelName: 'Anycubic Kobra S1 Combo',
        role: 'alternative',
        referencePriceEur: 549,
        maxBudgetEur: 460,
        alertThreshold: 84,
      },
      evaluation: makeEval(),
    });
    expect(out.breakdown.tierAdjustment).toBe(-4);
    expect(out.huntUtilityScore).toBeCloseTo(out.modelDealScore - 4, 2);
  });

  it('strictly gates stretch targets and awards +6 bonus only when within budget and >= alertThreshold', () => {
    const stretchTarget = {
      id: 't3',
      slug: 'target_bambu_p1s',
      modelName: 'Bambu Lab P1S Combo',
      role: 'stretch' as const,
      referencePriceEur: 850,
      maxBudgetEur: 600,
      alertThreshold: 90,
    };

    // Case 1: Killer stretch deal (€500 <= €600, ~41% off €850 MSRP, perfect condition/trust)
    const killer = computeCompositeScore({
      priceEur: 500,
      sourceId: 'kp',
      seller: { positiveReviews: 200, negativeReviews: 0, isVerified: true },
      target: stretchTarget,
      evaluation: makeEval({ conditionFitScore: 3.9, promptFitScore: 3.9, sellerTrustScore: 3.9 }),
    });
    expect(killer.modelDealScore).toBeGreaterThanOrEqual(90);
    expect(killer.eligibleForTop5).toBe(true);
    expect(killer.breakdown.tierAdjustment).toBe(6);
    expect(killer.huntUtilityScore).toBeGreaterThan(killer.modelDealScore);

    // Case 2: Over stretch maxBudgetEur (€640 > €600) -> gated out
    const overBudget = computeCompositeScore({
      priceEur: 640,
      sourceId: 'kp',
      seller: { positiveReviews: 200, negativeReviews: 0 },
      target: stretchTarget,
      evaluation: makeEval({ conditionFitScore: 4, promptFitScore: 4, sellerTrustScore: 4 }),
    });
    expect(overBudget.eligibleForTop5).toBe(false);
    expect(overBudget.breakdown.tierAdjustment).toBe(-25);

    // Case 3: Within budget (€590) but below alertThreshold (mediocre condition) -> gated out
    const mediocre = computeCompositeScore({
      priceEur: 590,
      sourceId: 'kp',
      seller: { positiveReviews: 2, negativeReviews: 1 },
      target: stretchTarget,
      evaluation: makeEval({ conditionFitScore: 2.0, promptFitScore: 2.5, sellerTrustScore: 2.0 }),
    });
    expect(mediocre.modelDealScore).toBeLessThan(90);
    expect(mediocre.eligibleForTop5).toBe(false);
    expect(mediocre.breakdown.tierAdjustment).toBe(-25);
  });

  it('deducts points for triggered learned user rules and flags them in breakdown', () => {
    const clean = computeCompositeScore({
      priceEur: 400,
      sourceId: 'kp',
      seller: { positiveReviews: 60, negativeReviews: 0 },
      target: {
        id: 't1',
        slug: 'target_centauri',
        modelName: 'Elegoo Centauri Carbon 2 Combo',
        role: 'primary',
        referencePriceEur: 499,
        maxBudgetEur: 470,
        alertThreshold: 78,
      },
      evaluation: makeEval(),
    });

    const penalized = computeCompositeScore({
      priceEur: 400,
      sourceId: 'kp',
      seller: { positiveReviews: 60, negativeReviews: 0 },
      target: {
        id: 't1',
        slug: 'target_centauri',
        modelName: 'Elegoo Centauri Carbon 2 Combo',
        role: 'primary',
        referencePriceEur: 499,
        maxBudgetEur: 470,
        alertThreshold: 78,
      },
      evaluation: makeEval({
        ruleHits: [
          {
            ruleId: 'rule-1',
            question: 'Missing multi-color AMS unit?',
            violationProb: 0.91,
            confidence: 0.91,
            triggered: true,
          },
          {
            ruleId: 'rule-2',
            question: 'Fewer than 10 positive reviews?',
            violationProb: 0.85,
            confidence: 0.85,
            triggered: true,
          },
        ],
      }),
    });

    expect(penalized.breakdown.triggeredRuleIds).toEqual(['rule-1', 'rule-2']);
    expect(penalized.breakdown.completenessAndRisk).toBe(
      clean.breakdown.completenessAndRisk - 12,
    );
    expect(penalized.eligibleForTop5).toBe(false);
  });

  it('applies stale-price penalty (-4) and sellerPreference adjustments/gating', () => {
    const baseTarget = {
      id: 't1',
      slug: 'target_centauri',
      modelName: 'Elegoo Centauri Carbon 2 Combo',
      role: 'primary' as const,
      referencePriceEur: 499,
      maxBudgetEur: 470,
      alertThreshold: 78,
    };

    const cleanPrivate = computeCompositeScore({
      priceEur: 400,
      sourceId: 'kp',
      seller: { positiveReviews: 40, negativeReviews: 0 },
      sellerType: 'private_owner',
      hasStalePriceWarning: false,
      sellerPreference: 'prefer_private',
      target: baseTarget,
      evaluation: makeEval(),
    });
    expect(cleanPrivate.breakdown.sellerPreferenceAdjustment).toBe(5);
    expect(cleanPrivate.huntUtilityScore).toBeCloseTo(
      Math.min(100, cleanPrivate.modelDealScore + 5),
      2,
    );

    const staleShop = computeCompositeScore({
      priceEur: 400,
      sourceId: 'kp',
      seller: { positiveReviews: 500, negativeReviews: 0, isShop: true },
      sellerType: 'kp_import_shop',
      hasStalePriceWarning: true,
      stalePriceSignals: ['pitajte za cenu'],
      sellerSignals: ['kp_izlog_shop'],
      sellerPreference: 'prefer_private',
      target: baseTarget,
      evaluation: makeEval(),
    });
    expect(staleShop.breakdown.stalePricePenalty).toBe(-4);
    expect(staleShop.breakdown.completenessAndRisk).toBe(11);
    expect(staleShop.breakdown.sellerPreferenceAdjustment).toBe(-5);
    expect(staleShop.breakdown.stalePriceSignals).toEqual(['pitajte za cenu']);

    const gatedShop = computeCompositeScore({
      priceEur: 400,
      sourceId: 'kp',
      sellerType: 'kp_import_shop',
      sellerPreference: 'private_only',
      target: baseTarget,
      evaluation: makeEval(),
    });
    expect(gatedShop.eligibleForTop5).toBe(false);

    const gatedPrivate = computeCompositeScore({
      priceEur: 400,
      sourceId: 'kp',
      sellerType: 'private_owner',
      sellerPreference: 'official_retail_only',
      target: baseTarget,
      evaluation: makeEval(),
    });
    expect(gatedPrivate.eligibleForTop5).toBe(false);
  });
});

describe('evaluateAlertGate', () => {
  const target = { role: 'primary' as const, alertThreshold: 78, maxBudgetEur: 470 };

  it('fires when entering Top 5 above alertThreshold', () => {
    const gate = evaluateAlertGate({
      offer: makeOffer({ modelDealScore: 84 }),
      target,
      rank: 2,
      enteredTop5: true,
      movedUp: false,
      recentAlertedFingerprints: new Map(),
    });
    expect(gate.shouldAlert).toBe(true);
    expect(gate.triggerKind).toBe('entered_top5');
  });

  it('blocks when below alertThreshold', () => {
    const gate = evaluateAlertGate({
      offer: makeOffer({ modelDealScore: 72 }),
      target,
      rank: 3,
      enteredTop5: true,
      movedUp: false,
      recentAlertedFingerprints: new Map(),
    });
    expect(gate.shouldAlert).toBe(false);
    expect(gate.reason).toContain('below_alert_threshold');
  });

  it('respects fingerprint cooldown window unless a >= 5% price drop occurs', () => {
    const now = new Date('2026-12-02T12:00:00Z');
    const twoHoursAgo = new Date('2026-12-02T10:00:00Z');
    const fpMap = new Map([['fp-1', twoHoursAgo]]);

    const blocked = evaluateAlertGate({
      offer: makeOffer({ modelDealScore: 88, lastAlertedAt: null }),
      target,
      rank: 1,
      enteredTop5: true,
      movedUp: false,
      recentAlertedFingerprints: fpMap,
      now,
    });
    expect(blocked.shouldAlert).toBe(false);
    expect(blocked.reason).toBe('fingerprint_cooldown_active');

    const priceDropAllowed = evaluateAlertGate({
      offer: makeOffer({ priceEur: 360, modelDealScore: 90, lastAlertedAt: twoHoursAgo }),
      target,
      rank: 1,
      enteredTop5: false,
      movedUp: false,
      previousPriceEur: 400, // 10% drop!
      recentAlertedFingerprints: fpMap,
      now,
    });
    expect(priceDropAllowed.shouldAlert).toBe(true);
    expect(priceDropAllowed.triggerKind).toBe('price_drop');
    expect(priceDropAllowed.priceDropPct).toBe(10);
  });
});
