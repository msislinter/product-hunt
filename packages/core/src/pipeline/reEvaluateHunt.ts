import {
  getHuntWithTargets,
  listActiveFeedbackRules,
  listEvaluationsForOffer,
  listOffersByHunt,
  updateOffer,
  type Database,
  type HuntTarget,
  type Offer,
  type ScoreBreakdown,
} from '@product-hunt/db';
import {
  createDecisionClient,
  type DecisionClient,
  type DecisionNoulAnswer,
  type DecisionScoreAnswer,
} from '../ai/decisionClient.js';
import {
  evaluateOffer,
  learnedRuleQuestionKey,
  type EvaluatedRuleHit,
  type EvaluateOfferResult,
} from '../ai/evaluateStage.js';
import type { GenerativeClient } from '../ai/generativeClient.js';
import { writeOfferVerdict } from '../ai/verdictWriter.js';
import { computeCompositeScore } from '../scoring/compositeScore.js';
import { recomputeHuntTop5 } from '../scoring/leaderboard.js';
import { classifySeller } from '../scoring/sellerClassifier.js';

export const KNOWN_RETAIL_SOURCE_IDS = new Set([
  'eponuda',
  'ananas',
  'gigatron',
]);

export interface MarketBenchmarks {
  medianByTarget: Map<string, number>;
  globalMedian: number | null;
  localRetailFloorByTarget: Map<string, number>;
  globalRetailFloor: number | null;
  currentTop5WorstEur: number | null;
  recentAlertedFingerprints: Map<string, Date>;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid] ?? null;
  }
  const left = sorted[mid - 1] ?? 0;
  const right = sorted[mid] ?? 0;
  return Math.round(((left + right) / 2) * 100) / 100;
}

export function computeMarketBenchmarks(
  existingOffers: Offer[],
  retailSourceIds: Set<string>,
  now: Date,
): MarketBenchmarks {
  const cutoffMs = now.getTime() - 60 * 24 * 60 * 60 * 1000;
  const pricesByTarget = new Map<string, number[]>();
  const retailByTarget = new Map<string, number[]>();
  const allPrices: number[] = [];
  const allRetailPrices: number[] = [];
  const topRankedPrices: number[] = [];
  const recentAlertedFingerprints = new Map<string, Date>();

  for (const o of existingOffers) {
    if (o.lastAlertedAt) {
      const prev = recentAlertedFingerprints.get(o.fingerprint);
      if (!prev || o.lastAlertedAt > prev) {
        recentAlertedFingerprints.set(o.fingerprint, o.lastAlertedAt);
      }
    }

    if (
      o.status === 'rejected_by_user' ||
      o.status === 'triaged_skip' ||
      o.priceEur === null ||
      o.priceEur <= 2
    ) {
      continue;
    }

    if (o.status === 'top_ranked') {
      topRankedPrices.push(o.priceEur);
    }

    if (o.lastSeenAt.getTime() >= cutoffMs) {
      allPrices.push(o.priceEur);
      if (o.matchedTargetId) {
        const arr = pricesByTarget.get(o.matchedTargetId) ?? [];
        arr.push(o.priceEur);
        pricesByTarget.set(o.matchedTargetId, arr);
      }
      if (retailSourceIds.has(o.sourceId)) {
        allRetailPrices.push(o.priceEur);
        if (o.matchedTargetId) {
          const arr = retailByTarget.get(o.matchedTargetId) ?? [];
          arr.push(o.priceEur);
          retailByTarget.set(o.matchedTargetId, arr);
        }
      }
    }
  }

  const medianByTarget = new Map<string, number>();
  for (const [tid, vals] of pricesByTarget.entries()) {
    const m = median(vals);
    if (m !== null) medianByTarget.set(tid, m);
  }

  const localRetailFloorByTarget = new Map<string, number>();
  for (const [tid, vals] of retailByTarget.entries()) {
    if (vals.length > 0) localRetailFloorByTarget.set(tid, Math.min(...vals));
  }

  return {
    medianByTarget,
    globalMedian: median(allPrices),
    localRetailFloorByTarget,
    globalRetailFloor:
      allRetailPrices.length > 0 ? Math.min(...allRetailPrices) : null,
    currentTop5WorstEur:
      topRankedPrices.length >= 5 ? Math.max(...topRankedPrices) : null,
    recentAlertedFingerprints,
  };
}

export interface ReEvaluateHuntOptions {
  db: Database;
  huntId: string;
  decisionClient?: DecisionClient;
  generativeClient?: GenerativeClient | null;
  /** When true, re-runs Gemini Decision 1 Stage 3B against stored listing data without re-scraping. */
  reRunDecision1?: boolean;
  /** Optional retail source IDs used when computing local retail floor benchmarks. */
  retailSourceIds?: Set<string>;
  /** When true, skips Top 5 recomputation and verdict generation (caller will run them next). */
  skipTop5Recompute?: boolean;
  fetchFn?: typeof fetch;
}

export interface ReEvaluateHuntResult {
  huntId: string;
  evaluatedCount: number;
  top5: Offer[];
}

export function reconstructEvaluationFromAnswers(
  answers: Record<string, unknown>,
  activeRuleIds: Set<string>,
): EvaluateOfferResult {
  const exact = answers.is_exact_variant as DecisionNoulAnswer | undefined;
  const cond = answers.condition_fit as DecisionScoreAnswer | undefined;
  const trust = answers.seller_trust as DecisionScoreAnswer | undefined;
  const fit = answers.prompt_fit as DecisionScoreAnswer | undefined;
  const redFlags = answers.has_red_flags as DecisionNoulAnswer | undefined;
  const damage = answers.visible_photo_damage as DecisionNoulAnswer | undefined;

  const ruleHits: EvaluatedRuleHit[] = [];
  for (const ruleId of activeRuleIds) {
    const key = learnedRuleQuestionKey(ruleId);
    const ans = answers[key] as DecisionNoulAnswer | undefined;
    if (ans && typeof ans.noul === 'number') {
      ruleHits.push({
        ruleId,
        question: '',
        violationProb: ans.noul,
        confidence: ans.confidence ?? 0.5,
        triggered: ans.noul >= 0.6,
      });
    }
  }

  return {
    isExactVariantProb: exact?.noul ?? 0.75,
    conditionFitScore: cond?.score ?? 2.5,
    conditionFitConfidence: cond?.confidence ?? 0.5,
    sellerTrustScore: trust?.score ?? 2.5,
    sellerTrustConfidence: trust?.confidence ?? 0.5,
    promptFitScore: fit?.score ?? 2.5,
    promptFitConfidence: fit?.confidence ?? 0.5,
    hasRedFlagsProb: redFlags?.noul ?? 0.1,
    visiblePhotoDamageProb: damage?.noul ?? 0.05,
    ruleHits,
    photosAttached: 0,
    inputTokens: 0,
    modelId: 'cached_answers',
    blockedBySafety: false,
    answers,
  };
}

function reconstructEvaluationFromBreakdown(
  breakdown: ScoreBreakdown,
  activeRuleIds: Set<string>,
): EvaluateOfferResult | null {
  const ds = breakdown.decisionScores;
  if (!ds) return null;

  const triggeredIds = new Set(breakdown.triggeredRuleIds ?? []);
  const ruleHits: EvaluatedRuleHit[] = [];
  for (const ruleId of activeRuleIds) {
    if (triggeredIds.has(ruleId)) {
      ruleHits.push({
        ruleId,
        question: '',
        violationProb: 0.9,
        confidence: 0.9,
        triggered: true,
      });
    }
  }

  return {
    isExactVariantProb: ds.isExactVariantProb ?? 0.75,
    conditionFitScore: ds.conditionFitScore ?? 2.5,
    conditionFitConfidence: 0.5,
    sellerTrustScore: ds.sellerTrustScore ?? 2.5,
    sellerTrustConfidence: 0.5,
    promptFitScore: ds.promptFitScore ?? 2.5,
    promptFitConfidence: 0.5,
    hasRedFlagsProb: ds.hasRedFlagsProb ?? 0.1,
    visiblePhotoDamageProb: ds.visiblePhotoDamageProb ?? 0.05,
    ruleHits,
    photosAttached: 0,
    inputTokens: 0,
    modelId: 'cached_breakdown',
    blockedBySafety: false,
    answers: {},
  };
}

/**
 * Flow 3 (Living Prompts): Re-evaluates already-stored inspected offers for a Hunt
 * when the prompt, targets, budgets, or Learned Rules change — WITHOUT re-scraping!
 */
export async function reEvaluateHuntOffers(
  options: ReEvaluateHuntOptions,
): Promise<ReEvaluateHuntResult> {
  const { db, huntId } = options;
  const hunt = await getHuntWithTargets(db, huntId);
  if (!hunt) {
    throw new Error(`Hunt not found: ${huntId}`);
  }

  const [allHuntOffers, activeRules] = await Promise.all([
    listOffersByHunt(db, huntId),
    listActiveFeedbackRules(db, huntId),
  ]);

  const offers = allHuntOffers.filter(
    (o) =>
      o.status === 'inspected' ||
      o.status === 'top_ranked' ||
      o.status === 'saved',
  );

  const targetById = new Map<string, HuntTarget>(
    hunt.targets.map((t) => [t.id, t]),
  );
  const activeRuleIds = new Set(activeRules.map((r) => r.id));

  const reRunDecision1 = options.reRunDecision1 ?? Boolean(options.decisionClient);
  const decisionClient = reRunDecision1
    ? options.decisionClient ?? createDecisionClient()
    : null;

  // Compute current retail floor & rolling 60d median from stored hunt offers
  const retailSourceIds = options.retailSourceIds ?? KNOWN_RETAIL_SOURCE_IDS;
  const benchmarks = computeMarketBenchmarks(
    allHuntOffers,
    retailSourceIds,
    new Date(),
  );

  let evaluatedCount = 0;

  for (const offer of offers) {
    const target = offer.matchedTargetId
      ? targetById.get(offer.matchedTargetId) ?? null
      : null;

    let evaluation: EvaluateOfferResult | null = null;

    if (decisionClient) {
      evaluation = await evaluateOffer({
        hunt,
        target,
        offer,
        activeRules,
        decisionClient,
        db,
        fetchFn: options.fetchFn,
      });
    } else {
      const priorEvals = await listEvaluationsForOffer(db, offer.id);
      const latestStage3 = priorEvals.find((e) => e.stage === 'stage3_evaluate');
      if (latestStage3) {
        evaluation = reconstructEvaluationFromAnswers(
          latestStage3.answersJson,
          activeRuleIds,
        );
      } else if (offer.scoreBreakdownJson?.decisionScores) {
        evaluation = reconstructEvaluationFromBreakdown(
          offer.scoreBreakdownJson,
          activeRuleIds,
        );
      }
    }

    const classification = classifySeller({
      sourceId: offer.sourceId,
      seller: offer.sellerJson,
      title: offer.title,
      description: offer.description,
      conditionRaw: offer.conditionRaw,
    });

    if (!evaluation) {
      if (
        offer.sellerType !== classification.sellerType ||
        offer.hasStalePriceWarning !== classification.hasStalePriceWarning
      ) {
        await updateOffer(db, offer.id, {
          sellerType: classification.sellerType,
          hasStalePriceWarning: classification.hasStalePriceWarning,
        });
      }
      continue;
    }
    evaluatedCount++;

    const localRetailFloorEur = target
      ? benchmarks.localRetailFloorByTarget.get(target.id) ??
        benchmarks.globalRetailFloor
      : benchmarks.globalRetailFloor;
    const rolling60dMedianEur = target
      ? benchmarks.medianByTarget.get(target.id) ?? benchmarks.globalMedian
      : benchmarks.globalMedian;

    const scoreOut = computeCompositeScore({
      priceEur: offer.priceEur,
      sourceId: offer.sourceId,
      seller: offer.sellerJson,
      sellerType: classification.sellerType,
      hasStalePriceWarning: classification.hasStalePriceWarning,
      sellerPreference: hunt.sellerPreference,
      sellerSignals: classification.sellerSignals,
      stalePriceSignals: classification.stalePriceSignals,
      target,
      huntReferencePriceEur: hunt.referencePriceEur,
      localRetailFloorEur,
      rolling60dMedianEur,
      isHiddenGem: offer.isHiddenGem,
      evaluation,
    });

    await updateOffer(db, offer.id, {
      sellerType: classification.sellerType,
      hasStalePriceWarning: classification.hasStalePriceWarning,
      modelDealScore: scoreOut.modelDealScore,
      huntUtilityScore: scoreOut.huntUtilityScore,
      scoreBreakdownJson: scoreOut.breakdown,
    });
  }

  if (options.skipTop5Recompute) {
    return {
      huntId,
      evaluatedCount,
      top5: [],
    };
  }

  const top5Res = await recomputeHuntTop5(db, huntId, 5);
  const refreshedTop5: Offer[] = [];

  for (const offer of top5Res.top5) {
    if (offer.scoreBreakdownJson && (!offer.verdictSummary || top5Res.enteredTop5Ids.includes(offer.id))) {
      const target = offer.matchedTargetId
        ? targetById.get(offer.matchedTargetId) ?? null
        : null;
      const verdict = await writeOfferVerdict({
        hunt,
        target,
        offer,
        scoreBreakdown: offer.scoreBreakdownJson,
        generativeClient: options.generativeClient,
        db,
      });
      const updated = await updateOffer(db, offer.id, {
        verdictSummary: verdict.verdictSummary,
        verdictProsJson: verdict.pros,
        verdictConsJson: verdict.cons,
      });
      refreshedTop5.push(updated ?? offer);
    } else {
      refreshedTop5.push(offer);
    }
  }

  return {
    huntId,
    evaluatedCount,
    top5: refreshedTop5,
  };
}
