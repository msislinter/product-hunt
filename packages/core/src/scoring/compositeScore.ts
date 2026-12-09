import type {
  HuntTarget,
  ScoreBreakdown,
  SellerInfo,
  SellerPreference,
  SellerType,
  TargetRole,
} from '@product-hunt/db';
import type { EvaluateOfferResult } from '../ai/evaluateStage.js';

export interface CompositeScoreInput {
  priceEur: number | null;
  sourceId: string;
  seller?: SellerInfo | null;
  sellerType?: SellerType;
  hasStalePriceWarning?: boolean;
  sellerPreference?: SellerPreference;
  sellerSignals?: string[];
  stalePriceSignals?: string[];
  target: Pick<
    HuntTarget,
    'id' | 'slug' | 'modelName' | 'role' | 'referencePriceEur' | 'maxBudgetEur' | 'alertThreshold'
  > | null;
  huntReferencePriceEur?: number | null;
  localRetailFloorEur?: number | null;
  rolling60dMedianEur?: number | null;
  isHiddenGem?: boolean;
  evaluation: EvaluateOfferResult;
}

export interface CompositeScoreOutput {
  modelDealScore: number; // 0..100
  huntUtilityScore: number; // 0..100
  eligibleForTop5: boolean;
  breakdown: ScoreBreakdown;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function round2(val: number): number {
  return Math.round(val * 100) / 100;
}

/**
 * Computes Price Value (0..40 pts) purely in TypeScript from priceEur vs
 * Target MSRP, local ePonuda retail floor, and rolling 60-day median.
 */
function computePriceValue(
  priceEur: number | null,
  targetMsrpEur: number | null,
  localRetailFloorEur: number | null,
  rolling60dMedianEur: number | null,
): {
  points: number;
  vsMsrpPct: number | null;
  vsMedianPct: number | null;
  note?: string;
} {
  if (priceEur === null || priceEur <= 0) {
    return { points: 0, vsMsrpPct: null, vsMedianPct: null, note: 'Unpriced listing' };
  }

  const vsMsrpPct =
    targetMsrpEur && targetMsrpEur > 0
      ? round2(((priceEur - targetMsrpEur) / targetMsrpEur) * 100)
      : null;

  const vsMedianPct =
    rolling60dMedianEur && rolling60dMedianEur > 0
      ? round2(((priceEur - rolling60dMedianEur) / rolling60dMedianEur) * 100)
      : null;

  // Determine retail anchor: lower of MSRP and verified local retail floor when both exist
  let retailAnchor: number | null = null;
  if (targetMsrpEur && targetMsrpEur > 0 && localRetailFloorEur && localRetailFloorEur > 0) {
    retailAnchor = Math.min(targetMsrpEur, localRetailFloorEur);
  } else if (targetMsrpEur && targetMsrpEur > 0) {
    retailAnchor = targetMsrpEur;
  } else if (localRetailFloorEur && localRetailFloorEur > 0) {
    retailAnchor = localRetailFloorEur;
  }

  // Blend retail anchor (70%) with rolling 60-day median (30%) when both are available
  let anchor: number | null = retailAnchor;
  if (retailAnchor && rolling60dMedianEur && rolling60dMedianEur > 0) {
    anchor = retailAnchor * 0.7 + rolling60dMedianEur * 0.3;
  } else if (!retailAnchor && rolling60dMedianEur && rolling60dMedianEur > 0) {
    anchor = rolling60dMedianEur;
  }

  if (!anchor || anchor <= 0) {
    return { points: 20, vsMsrpPct, vsMedianPct, note: 'No reference price anchor' };
  }

  // Discount fraction: +0.30 means 30% cheaper than anchor, -0.10 means 10% more expensive
  const discountFrac = (anchor - priceEur) / anchor;

  // Piecewise linear mapping:
  //   discount >= 0.45 (45%+ off) -> 40 pts
  //   discount == 0.25 (25% off)  -> 33 pts
  //   discount == 0.10 (10% off)  -> 25 pts
  //   discount == 0.00 (at anchor)-> 18 pts
  //   discount <= -0.25 (+25% over)-> 0 pts
  let points: number;
  if (discountFrac >= 0.45) {
    points = 40;
  } else if (discountFrac >= 0.25) {
    points = 33 + ((discountFrac - 0.25) / 0.2) * 7;
  } else if (discountFrac >= 0.1) {
    points = 25 + ((discountFrac - 0.1) / 0.15) * 8;
  } else if (discountFrac >= 0) {
    points = 18 + (discountFrac / 0.1) * 7;
  } else {
    points = 18 + (discountFrac / 0.25) * 18;
  }

  return {
    points: round2(clamp(points, 0, 40)),
    vsMsrpPct,
    vsMedianPct,
  };
}

/**
 * Computes numeric seller reputation (0..10 pts) from source + KP/retail rating stats.
 * Combined with Decision 1 `seller_trust` (0..10 pts) for total Seller Trust (0..20 pts).
 */
function computeNumericSellerTrust(
  sourceId: string,
  seller: SellerInfo | null | undefined,
  sellerType?: SellerType,
): number {
  // Established retail stores/aggregators (ePonuda, Ananas, Gigatron) or verified shops carry baseline trust
  if (
    sourceId === 'eponuda' ||
    sourceId === 'ananas' ||
    sourceId === 'gigatron' ||
    sellerType === 'official_retail' ||
    seller?.isShop
  ) {
    return 9;
  }
  if (!seller) {
    return 4.5;
  }

  const pos = typeof seller.positiveReviews === 'number' ? Math.max(0, seller.positiveReviews) : null;
  const neg = typeof seller.negativeReviews === 'number' ? Math.max(0, seller.negativeReviews) : null;

  if (pos === null && neg === null) {
    return seller.isVerified ? 6.5 : 5;
  }

  const positive = pos ?? 0;
  const negative = neg ?? 0;
  const total = positive + negative;

  // Volume factor: log-scaled up to ~50 positive reviews
  const volumeScore = Math.min(1, Math.log10(positive + 1) / Math.log10(51)); // 0..1
  const ratio = total > 0 ? positive / total : 0.5;

  let pts = 2.5 + volumeScore * 4.5 + ratio * 3;
  // Penalize negative reviews steeply
  pts -= Math.min(6, negative * 1.5);
  if (seller.isVerified) pts += 0.5;

  return round2(clamp(pts, 0, 10));
}

/**
 * Computes the deterministic 0-100 composite deal score and tiered Hunt Utility Score
 * per PLAN.md Section 4.
 */
export function computeCompositeScore(
  input: CompositeScoreInput,
): CompositeScoreOutput {
  const { evaluation, target, priceEur } = input;
  const notes: string[] = [];

  // 1. Price Value (0..40 pts)
  const effectiveMsrp =
    target?.referencePriceEur ?? input.huntReferencePriceEur ?? null;
  const priceRes = computePriceValue(
    priceEur,
    effectiveMsrp,
    input.localRetailFloorEur ?? null,
    input.rolling60dMedianEur ?? null,
  );
  if (priceRes.note) notes.push(priceRes.note);

  // 2. Condition & Prompt Fit (0..25 pts)
  const conditionPts = clamp(evaluation.conditionFitScore / 4, 0, 1) * 12.5;
  const promptFitPts = clamp(evaluation.promptFitScore / 4, 0, 1) * 12.5;
  const conditionAndFit = round2(clamp(conditionPts + promptFitPts, 0, 25));

  // 3. Seller Trust (0..20 pts)
  const numericSellerPts = computeNumericSellerTrust(
    input.sourceId,
    input.seller,
    input.sellerType,
  );
  const aiSellerPts = clamp(evaluation.sellerTrustScore / 4, 0, 1) * 10;
  const sellerTrust = round2(clamp(numericSellerPts + aiSellerPts, 0, 20));

  // 4. Completeness & Risk (0..15 pts)
  let riskPts = 15;
  const role: TargetRole = target?.role ?? 'discovery';

  // Exact variant penalty (more forgiving on discovery targets)
  if (role !== 'discovery' && evaluation.isExactVariantProb < 0.7) {
    const penalty = ((0.7 - evaluation.isExactVariantProb) / 0.7) * 5;
    riskPts -= penalty;
    notes.push(`Uncertain exact variant (${Math.round(evaluation.isExactVariantProb * 100)}%)`);
  }

  // Red flags deduction
  if (evaluation.hasRedFlagsProb >= 0.45) {
    const penalty = ((evaluation.hasRedFlagsProb - 0.45) / 0.55) * 8;
    riskPts -= penalty;
    notes.push(`Red flags signal (${Math.round(evaluation.hasRedFlagsProb * 100)}%)`);
  }

  // Visible photo damage deduction
  if (evaluation.visiblePhotoDamageProb >= 0.45) {
    const penalty = ((evaluation.visiblePhotoDamageProb - 0.45) / 0.55) * 6;
    riskPts -= penalty;
    notes.push(`Damage signal (${Math.round(evaluation.visiblePhotoDamageProb * 100)}%)`);
  }

  // Learned User Rules deduction
  const triggeredRules = evaluation.ruleHits.filter((r) => r.triggered);
  const triggeredRuleIds = triggeredRules.map((r) => r.ruleId);
  if (triggeredRules.length > 0) {
    riskPts -= triggeredRules.length * 6;
    notes.push(`Triggered ${triggeredRules.length} learned rule(s)`);
  }

  // Stale-price / order-on-request disclaimer deduction
  let stalePricePenalty: number | undefined;
  if (input.hasStalePriceWarning) {
    riskPts -= 4;
    stalePricePenalty = -4;
    notes.push('Stale-price / order-on-request disclaimer (-4)');
  }

  const completenessAndRisk = round2(clamp(riskPts, 0, 15));

  const modelDealScore = round2(
    clamp(
      priceRes.points + conditionAndFit + sellerTrust + completenessAndRisk,
      0,
      100,
    ),
  );

  // 5. Tier Adjustment (Hunt Utility Score)
  let tierAdjustment = 0;
  let eligibleForTop5 = priceEur !== null && !evaluation.blockedBySafety;

  if (target) {
    if (target.role === 'primary') {
      tierAdjustment = 0;
      if (target.maxBudgetEur !== null && priceEur !== null && priceEur > target.maxBudgetEur) {
        tierAdjustment = -10;
        notes.push(`Over primary budget (€${priceEur} > €${target.maxBudgetEur})`);
      }
    } else if (target.role === 'alternative') {
      tierAdjustment = -4;
      if (target.maxBudgetEur !== null && priceEur !== null && priceEur > target.maxBudgetEur) {
        tierAdjustment -= 10;
        notes.push(`Over alternative budget (€${priceEur} > €${target.maxBudgetEur})`);
      }
    } else if (target.role === 'stretch') {
      const withinBudget =
        target.maxBudgetEur === null ||
        (priceEur !== null && priceEur <= target.maxBudgetEur);
      const clearsBar = modelDealScore >= target.alertThreshold;

      if (withinBudget && clearsBar) {
        tierAdjustment = 6;
        notes.push('Stretch Upgrade Opportunity (+6)');
      } else {
        tierAdjustment = -25;
        eligibleForTop5 = false;
        if (!withinBudget) {
          notes.push(`Stretch gated: over budget (€${priceEur} > €${target.maxBudgetEur})`);
        } else {
          notes.push(
            `Stretch gated: score ${modelDealScore} < ${target.alertThreshold} alert bar`,
          );
        }
      }
    } else if (target.role === 'discovery') {
      tierAdjustment = input.isHiddenGem ? 0 : -2;
      if (target.maxBudgetEur !== null && priceEur !== null && priceEur > target.maxBudgetEur) {
        tierAdjustment -= 10;
        eligibleForTop5 = false;
      }
    }
  }

  // Seller Preference adjustment & gating
  let sellerPreferenceAdjustment = 0;
  const pref = input.sellerPreference ?? 'all';
  if (pref === 'prefer_private') {
    if (input.sellerType === 'private_owner') {
      sellerPreferenceAdjustment = 5;
      notes.push('Prefer private owner (+5)');
    } else if (input.sellerType === 'kp_import_shop') {
      sellerPreferenceAdjustment = -5;
      notes.push('KP import shop deprioritized (-5)');
    }
  } else if (pref === 'private_only') {
    if (
      input.sellerType === 'kp_import_shop' ||
      input.sellerType === 'official_retail'
    ) {
      sellerPreferenceAdjustment = -25;
      eligibleForTop5 = false;
      notes.push(`Seller preference private_only: excluded (${input.sellerType})`);
    }
  } else if (pref === 'official_retail_only') {
    if (input.sellerType && input.sellerType !== 'official_retail') {
      sellerPreferenceAdjustment = -25;
      eligibleForTop5 = false;
      notes.push(
        `Seller preference official_retail_only: excluded (${input.sellerType})`,
      );
    }
  }

  // Heavy penalty if user learned rules triggered (should not jump into Top 5 lightly)
  if (triggeredRules.length >= 2) {
    eligibleForTop5 = false;
  }

  const huntUtilityScore = round2(
    clamp(modelDealScore + tierAdjustment + sellerPreferenceAdjustment, 0, 100),
  );

  const breakdown: ScoreBreakdown = {
    priceValue: priceRes.points,
    conditionAndFit,
    sellerTrust,
    completenessAndRisk,
    tierAdjustment,
    vsMsrpPct: priceRes.vsMsrpPct,
    vsMedianPct: priceRes.vsMedianPct,
    triggeredRuleIds,
    decisionScores: {
      isExactVariantProb: round2(evaluation.isExactVariantProb),
      conditionFitScore: round2(evaluation.conditionFitScore),
      sellerTrustScore: round2(evaluation.sellerTrustScore),
      promptFitScore: round2(evaluation.promptFitScore),
      hasRedFlagsProb: round2(evaluation.hasRedFlagsProb),
      visiblePhotoDamageProb: round2(evaluation.visiblePhotoDamageProb),
    },
    notes,
    ...(sellerPreferenceAdjustment !== 0 ? { sellerPreferenceAdjustment } : {}),
    ...(stalePricePenalty !== undefined ? { stalePricePenalty } : {}),
    ...(input.sellerSignals && input.sellerSignals.length > 0
      ? { sellerSignals: input.sellerSignals }
      : {}),
    ...(input.stalePriceSignals && input.stalePriceSignals.length > 0
      ? { stalePriceSignals: input.stalePriceSignals }
      : {}),
  };

  return {
    modelDealScore,
    huntUtilityScore,
    eligibleForTop5,
    breakdown,
  };
}
