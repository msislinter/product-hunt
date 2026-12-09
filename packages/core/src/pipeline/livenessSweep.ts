import {
  finishSourceRun,
  getHuntWithTargets,
  listActiveFeedbackRules,
  listEvaluationsForOffer,
  listHunts,
  listOffersByHunt,
  listOffersForLivenessSweep,
  recordOfferPrice,
  startSourceRun,
  updateOffer,
  type Database,
  type Hunt,
  type HuntTarget,
  type Offer,
  type SellerInfo,
} from '@product-hunt/db';
import type { EvaluateOfferResult } from '../ai/evaluateStage.js';
import { convertToEur, getEurToRsdRate } from '../currency/exchangeRate.js';
import { computeCompositeScore } from '../scoring/compositeScore.js';
import { recomputeHuntTop5 } from '../scoring/leaderboard.js';
import {
  classifySeller,
  OFFICIAL_RETAIL_SOURCE_IDS,
} from '../scoring/sellerClassifier.js';
import type { SourceAdapter } from '../sources/types.js';
import { reconstructEvaluationFromAnswers } from './reEvaluateHunt.js';

export interface RunLivenessSweepOptions {
  db: Database;
  huntId?: string;
  adapters: SourceAdapter[];
  topLimit?: number;
  maxAgeMinutes?: number;
  cooldownMs?: number;
  fetchFn?: typeof fetch;
  now?: Date;
}

export interface ExpiredOfferEvent {
  huntId: string;
  huntTitle: string;
  offer: Offer;
  expiredReason: string;
  wasSaved: boolean;
  wasTopRanked: boolean;
}

export interface LivenessPriceDropEvent {
  huntId: string;
  huntTitle: string;
  offer: Offer;
  previousPriceEur: number;
  newPriceEur: number;
  dropPct: number;
  wasSaved: boolean;
  wasTopRanked: boolean;
}

export interface PromotedOfferEvent {
  huntId: string;
  huntTitle: string;
  offer: Offer;
  newRank: number;
}

export interface LivenessSweepError {
  huntId: string;
  offerId: string;
  sourceId: string;
  message: string;
}

export interface LivenessSweepResult {
  huntsChecked: number;
  offersChecked: number;
  expiredOffers: ExpiredOfferEvent[];
  priceDrops: LivenessPriceDropEvent[];
  savedPriceDropAlerts: LivenessPriceDropEvent[];
  promotedOffers: PromotedOfferEvent[];
  errors: LivenessSweepError[];
}

function mergeSellerInfo(
  existing: SellerInfo | null,
  fresh: SellerInfo | null | undefined,
): SellerInfo | null {
  if (!fresh) return existing;
  if (!existing) return fresh;
  return {
    id: fresh.id ?? existing.id ?? null,
    name: fresh.name ?? existing.name ?? null,
    profileUrl: fresh.profileUrl ?? existing.profileUrl ?? null,
    positiveReviews: fresh.positiveReviews ?? existing.positiveReviews ?? null,
    negativeReviews: fresh.negativeReviews ?? existing.negativeReviews ?? null,
    memberSince: fresh.memberSince ?? existing.memberSince ?? null,
    isVerified: fresh.isVerified ?? existing.isVerified ?? null,
    isShop: fresh.isShop ?? existing.isShop ?? null,
    city: fresh.city ?? existing.city ?? null,
    raw: fresh.raw ?? existing.raw,
  };
}

function reconstructEvaluationFromOfferBreakdown(
  offer: Offer,
): EvaluateOfferResult {
  const ds = offer.scoreBreakdownJson?.decisionScores ?? {};
  const triggeredRuleIds = offer.scoreBreakdownJson?.triggeredRuleIds ?? [];
  return {
    isExactVariantProb:
      typeof ds.isExactVariantProb === 'number' ? ds.isExactVariantProb : 0.85,
    conditionFitScore:
      typeof ds.conditionFitScore === 'number' ? ds.conditionFitScore : 3.0,
    conditionFitConfidence: 0.7,
    sellerTrustScore:
      typeof ds.sellerTrustScore === 'number' ? ds.sellerTrustScore : 3.0,
    sellerTrustConfidence: 0.7,
    promptFitScore:
      typeof ds.promptFitScore === 'number' ? ds.promptFitScore : 3.0,
    promptFitConfidence: 0.7,
    hasRedFlagsProb:
      typeof ds.hasRedFlagsProb === 'number' ? ds.hasRedFlagsProb : 0.05,
    visiblePhotoDamageProb:
      typeof ds.visiblePhotoDamageProb === 'number'
        ? ds.visiblePhotoDamageProb
        : 0.05,
    ruleHits: triggeredRuleIds.map((ruleId) => ({
      ruleId,
      question: '',
      violationProb: 0.8,
      confidence: 0.8,
      triggered: true,
    })),
    photosAttached: offer.imageUrlsJson?.length ?? 0,
    inputTokens: 0,
    modelId: 'cached_breakdown',
    blockedBySafety: false,
    answers: {},
  };
}

function computeSimpleHuntBenchmarks(
  huntOffers: Offer[],
  retailSourceIds: Set<string>,
): {
  globalMedian: number | null;
  globalRetailFloor: number | null;
} {
  const priced = huntOffers
    .filter(
      (o) =>
        o.status !== 'rejected_by_user' &&
        o.status !== 'triaged_skip' &&
        o.status !== 'expired' &&
        o.priceEur !== null &&
        o.priceEur > 2,
    )
    .map((o) => o.priceEur as number)
    .sort((a, b) => a - b);

  const globalMedian =
    priced.length > 0 ? (priced[Math.floor(priced.length / 2)] ?? null) : null;

  const retailPrices = huntOffers
    .filter(
      (o) =>
        o.status !== 'rejected_by_user' &&
        o.status !== 'triaged_skip' &&
        o.status !== 'expired' &&
        retailSourceIds.has(o.sourceId) &&
        o.priceEur !== null &&
        o.priceEur > 2,
    )
    .map((o) => o.priceEur as number);

  const globalRetailFloor =
    retailPrices.length > 0 ? Math.min(...retailPrices) : null;

  return { globalMedian, globalRetailFloor };
}

/**
 * Re-checks Top N and all Saved listings across active hunts (or a single huntId)
 * to detect sold/expired ads, log live price drops, update deterministic scores,
 * and promote replacement offers into Top 5.
 */
export async function runLivenessSweep(
  options: RunLivenessSweepOptions,
): Promise<LivenessSweepResult> {
  const { db, adapters } = options;
  const topLimit = options.topLimit ?? 10;
  const maxAgeMinutes = options.maxAgeMinutes ?? 0;
  const now = options.now ?? new Date();

  const adapterById = new Map<string, SourceAdapter>(
    adapters.map((a) => [a.id, a]),
  );
  const retailSourceIds = new Set<string>(OFFICIAL_RETAIL_SOURCE_IDS);
  for (const a of adapters) {
    if (a.type === 'retail_store' || a.type === 'retail_aggregator') {
      retailSourceIds.add(a.id);
    }
  }

  // Resolve target hunts with their targets
  const targetHunts: Array<Hunt & { targets: HuntTarget[] }> = [];
  if (options.huntId) {
    const hunt = await getHuntWithTargets(db, options.huntId);
    if (!hunt) {
      throw new Error(`Hunt not found: ${options.huntId}`);
    }
    targetHunts.push(hunt);
  } else {
    const activeHunts = await listHunts(db, { statuses: ['active'] });
    for (const h of activeHunts) {
      const full = await getHuntWithTargets(db, h.id);
      if (full) targetHunts.push(full);
    }
  }

  const rateInfo = await getEurToRsdRate({ db, fetchFn: options.fetchFn });

  const result: LivenessSweepResult = {
    huntsChecked: 0,
    offersChecked: 0,
    expiredOffers: [],
    priceDrops: [],
    savedPriceDropAlerts: [],
    promotedOffers: [],
    errors: [],
  };

  for (const hunt of targetHunts) {
    result.huntsChecked++;

    const rawCandidates = await listOffersForLivenessSweep(
      db,
      hunt.id,
      topLimit,
    );
    const maxAgeMs = maxAgeMinutes > 0 ? maxAgeMinutes * 60 * 1000 : 0;
    const candidates =
      maxAgeMs > 0
        ? rawCandidates.filter(
            (o) =>
              !o.lastCheckedAt ||
              now.getTime() - o.lastCheckedAt.getTime() >= maxAgeMs,
          )
        : rawCandidates;

    if (candidates.length === 0) continue;

    // Group candidates by sourceId while preserving priority ordering
    const bySource = new Map<string, Offer[]>();
    for (const offer of candidates) {
      const list = bySource.get(offer.sourceId) ?? [];
      list.push(offer);
      bySource.set(offer.sourceId, list);
    }

    const targetById = new Map<string, HuntTarget>(
      hunt.targets.map((t) => [t.id, t]),
    );
    let activeRuleIdsCache: Set<string> | null = null;
    let benchmarksCache: {
      globalMedian: number | null;
      globalRetailFloor: number | null;
    } | null = null;
    let huntHadMutation = false;

    for (const [sourceId, sourceCandidates] of bySource.entries()) {
      const adapter = adapterById.get(sourceId);
      if (!adapter) continue;

      const sourceRun = await startSourceRun(db, {
        sourceId,
        huntId: hunt.id,
        runType: 'liveness_sweep',
      });

      let sourceChecked = 0;
      const sourceErrors: string[] = [];

      for (const offer of sourceCandidates) {
        result.offersChecked++;
        sourceChecked++;

        try {
          const detail = await adapter.fetchDetails(offer.url, offer.externalId);

          if (detail.isAvailable === false) {
            const expiredReason =
              typeof detail.raw?.expiredReason === 'string' &&
              detail.raw.expiredReason.trim().length > 0
                ? detail.raw.expiredReason.trim()
                : 'unavailable';

            const updated = await updateOffer(db, offer.id, {
              status: 'expired',
              expiredAt: now,
              expiredReason,
              lastCheckedAt: now,
            });

            result.expiredOffers.push({
              huntId: hunt.id,
              huntTitle: hunt.title,
              offer: updated ?? {
                ...offer,
                status: 'expired',
                expiredAt: now,
                expiredReason,
                lastCheckedAt: now,
              },
              expiredReason,
              wasSaved: offer.status === 'saved',
              wasTopRanked: offer.status === 'top_ranked',
            });
            huntHadMutation = true;
            continue;
          }

          // Offer is still live — refresh richer fields and re-classify seller
          const nextTitle =
            detail.title && detail.title.trim().length > 0
              ? detail.title.trim()
              : offer.title;
          const nextDescription =
            detail.description &&
            (!offer.description ||
              detail.description.length > offer.description.length)
              ? detail.description
              : offer.description;
          const nextSeller = mergeSellerInfo(offer.sellerJson, detail.seller);
          const nextImageUrls =
            detail.imageUrls.length > (offer.imageUrlsJson?.length ?? 0)
              ? detail.imageUrls
              : offer.imageUrlsJson;
          const nextCondition = detail.conditionRaw ?? offer.conditionRaw;

          const classification = classifySeller({
            sourceId: offer.sourceId,
            sourceType: adapter.type,
            seller: nextSeller,
            title: nextTitle,
            description: nextDescription,
            conditionRaw: nextCondition,
            raw: detail.raw,
          });

          const nextPriceRaw =
            detail.priceRaw !== undefined && detail.priceRaw !== null
              ? detail.priceRaw
              : offer.priceRaw;
          const nextCurrency = detail.currency ?? offer.currency;
          const computedPriceEur =
            detail.priceEur !== undefined && detail.priceEur !== null
              ? Math.round(detail.priceEur * 100) / 100
              : detail.priceRaw !== undefined && detail.priceRaw !== null
                ? convertToEur(
                    detail.priceRaw,
                    detail.currency ?? offer.currency,
                    rateInfo.eurToRsd,
                  )
                : null;

          const priceChanged =
            computedPriceEur !== null &&
            offer.priceEur !== null &&
            Math.abs(computedPriceEur - offer.priceEur) >= 0.5;

          const sellerMetaChanged =
            classification.sellerType !== offer.sellerType ||
            classification.hasStalePriceWarning !== offer.hasStalePriceWarning;

          if (priceChanged && computedPriceEur !== null && offer.priceEur !== null) {
            await recordOfferPrice(db, {
              offerId: offer.id,
              priceEur: computedPriceEur,
              priceRaw: nextPriceRaw,
              currency: nextCurrency,
              recordedAt: now,
            });

            let nextModelDealScore = offer.modelDealScore;
            let nextHuntUtilityScore = offer.huntUtilityScore;
            let nextBreakdown = offer.scoreBreakdownJson;

            if (
              offer.scoreBreakdownJson !== null ||
              offer.modelDealScore !== null
            ) {
              if (!activeRuleIdsCache) {
                const rules = await listActiveFeedbackRules(db, hunt.id);
                activeRuleIdsCache = new Set(rules.map((r) => r.id));
              }
              if (!benchmarksCache) {
                const allHuntOffers = await listOffersByHunt(db, hunt.id);
                benchmarksCache = computeSimpleHuntBenchmarks(
                  allHuntOffers,
                  retailSourceIds,
                );
              }

              const priorEvals = await listEvaluationsForOffer(db, offer.id);
              const latestStage3 = priorEvals.find(
                (e) => e.stage === 'stage3_evaluate',
              );
              const evaluation: EvaluateOfferResult = latestStage3
                ? reconstructEvaluationFromAnswers(
                    latestStage3.answersJson,
                    activeRuleIdsCache,
                  )
                : reconstructEvaluationFromOfferBreakdown(offer);

              const target = offer.matchedTargetId
                ? targetById.get(offer.matchedTargetId) ?? null
                : null;

              const scoreOut = computeCompositeScore({
                priceEur: computedPriceEur,
                sourceId: offer.sourceId,
                seller: nextSeller,
                sellerType: classification.sellerType,
                hasStalePriceWarning: classification.hasStalePriceWarning,
                sellerPreference: hunt.sellerPreference,
                sellerSignals: classification.sellerSignals,
                stalePriceSignals: classification.stalePriceSignals,
                target,
                huntReferencePriceEur: hunt.referencePriceEur,
                localRetailFloorEur: benchmarksCache.globalRetailFloor,
                rolling60dMedianEur: benchmarksCache.globalMedian,
                isHiddenGem: offer.isHiddenGem,
                evaluation,
              });

              nextModelDealScore = scoreOut.modelDealScore;
              nextHuntUtilityScore = scoreOut.huntUtilityScore;
              nextBreakdown = scoreOut.breakdown;
            }

            const updatedOffer = await updateOffer(db, offer.id, {
              title: nextTitle,
              description: nextDescription,
              conditionRaw: nextCondition,
              sellerJson: nextSeller,
              imageUrlsJson: nextImageUrls,
              sellerType: classification.sellerType,
              hasStalePriceWarning: classification.hasStalePriceWarning,
              priceEur: computedPriceEur,
              priceRaw: nextPriceRaw,
              currency: nextCurrency,
              modelDealScore: nextModelDealScore,
              huntUtilityScore: nextHuntUtilityScore,
              scoreBreakdownJson: nextBreakdown,
              lastCheckedAt: now,
            });

            huntHadMutation = true;

            if (computedPriceEur < offer.priceEur) {
              const dropPct =
                Math.round(
                  ((offer.priceEur - computedPriceEur) / offer.priceEur) * 1000,
                ) / 10;
              const dropEvent: LivenessPriceDropEvent = {
                huntId: hunt.id,
                huntTitle: hunt.title,
                offer: updatedOffer ?? {
                  ...offer,
                  priceEur: computedPriceEur,
                  priceRaw: nextPriceRaw,
                  currency: nextCurrency,
                  modelDealScore: nextModelDealScore,
                  huntUtilityScore: nextHuntUtilityScore,
                  scoreBreakdownJson: nextBreakdown,
                  lastCheckedAt: now,
                },
                previousPriceEur: offer.priceEur,
                newPriceEur: computedPriceEur,
                dropPct,
                wasSaved: offer.status === 'saved',
                wasTopRanked: offer.status === 'top_ranked',
              };
              result.priceDrops.push(dropEvent);

              const inCooldown =
                typeof options.cooldownMs === 'number' &&
                options.cooldownMs > 0 &&
                offer.lastAlertedAt !== null &&
                now.getTime() - offer.lastAlertedAt.getTime() <
                  options.cooldownMs;

              if (
                offer.status === 'saved' ||
                (offer.status === 'top_ranked' &&
                  dropPct >= 5 &&
                  !inCooldown)
              ) {
                result.savedPriceDropAlerts.push(dropEvent);
              }
            }
          } else {
            await updateOffer(db, offer.id, {
              title: nextTitle,
              description: nextDescription,
              conditionRaw: nextCondition,
              sellerJson: nextSeller,
              imageUrlsJson: nextImageUrls,
              sellerType: classification.sellerType,
              hasStalePriceWarning: classification.hasStalePriceWarning,
              lastCheckedAt: now,
            });
            if (sellerMetaChanged) {
              huntHadMutation = true;
            }
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          result.errors.push({
            huntId: hunt.id,
            offerId: offer.id,
            sourceId,
            message,
          });
          sourceErrors.push(`${offer.externalId}: ${message}`);
        }
      }

      const runStatus =
        sourceErrors.length === 0
          ? 'success'
          : sourceErrors.length < sourceChecked
            ? 'degraded'
            : 'failed';
      const errorText =
        sourceErrors.length > 0
          ? `${sourceErrors.length}/${sourceChecked} detail checks failed: ${sourceErrors.slice(0, 5).join('; ')}`
          : null;

      await finishSourceRun(db, sourceRun.id, {
        status: runStatus,
        cardsFound: sourceChecked,
        errorMessage:
          errorText && errorText.length > 1000
            ? `${errorText.slice(0, 997)}...`
            : errorText,
      });
    }

    if (huntHadMutation) {
      const top5Res = await recomputeHuntTop5(db, hunt.id, 5);
      for (const enteredId of top5Res.enteredTop5Ids) {
        const promoted = top5Res.top5.find((o) => o.id === enteredId);
        if (!promoted) continue;
        result.promotedOffers.push({
          huntId: hunt.id,
          huntTitle: hunt.title,
          offer: promoted,
          newRank: top5Res.rankByOfferId.get(enteredId) ?? 0,
        });
      }
    }
  }

  return result;
}
