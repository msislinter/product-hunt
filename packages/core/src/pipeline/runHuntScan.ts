import {
  finishSourceRun,
  getBlockedSignalsForHunt,
  getHuntWithTargets,
  getSourceCursor,
  listActiveFeedbackRules,
  listOfferPhotoHashesByHunt,
  listOffersByHunt,
  mergeSellerInfo,
  startSourceRun,
  updateOffer,
  upsertOfferCard,
  upsertSourceCursor,
  type Database,
  type Hunt,
  type HuntTarget,
  type Offer,
  type QueryRunStat,
  type SellerPreference,
  type SourceQuerySpec,
} from '@product-hunt/db';
import {
  createDecisionClient,
  type DecisionClient,
} from '../ai/decisionClient.js';
import { evaluateOffer } from '../ai/evaluateStage.js';
import type { GenerativeClient } from '../ai/generativeClient.js';
import { triageCard } from '../ai/triageStage.js';
import { writeOfferVerdict } from '../ai/verdictWriter.js';
import { getEurToRsdRate } from '../currency/exchangeRate.js';
import {
  computeDHashBatch,
  computeDHashFromUrl,
  detectStealthRepost,
  isValidDHash,
  type ExistingOfferForRepostCheck,
  type RejectedOfferForRepostCheck,
} from '../fingerprinting/photoHash.js';
import { computeCompositeScore } from '../scoring/compositeScore.js';
import {
  classifySeller,
  isOfferAllowedBySellerPreference,
} from '../scoring/sellerClassifier.js';
import {
  DEFAULT_ALERT_COOLDOWN_MS,
  evaluateAlertGate,
  recomputeHuntTop5,
  type AlertGateDecision,
} from '../scoring/leaderboard.js';
import type { NormalizedCard, SourceAdapter } from '../sources/types.js';
import { extractTopRejectedTerms } from './queryHealth.js';
import {
  KNOWN_RETAIL_SOURCE_IDS,
  computeMarketBenchmarks,
  reEvaluateHuntOffers,
  type MarketBenchmarks,
} from './reEvaluateHunt.js';
import {
  EU_REFERENCE_SOURCE_IDS,
  fetchEuBenchmarkForHunt,
  isEuReferenceSource,
} from './euBenchmark.js';
import { runTier0Filter, type Tier0Result } from './tier0Filter.js';

export interface AlertCandidate {
  hunt: Hunt;
  target: HuntTarget | null;
  offer: Offer;
  rank: number;
  gate: AlertGateDecision;
}

export interface SourceRunSummary {
  sourceId: string;
  runType: 'search' | 'category_sweep';
  status: 'success' | 'degraded' | 'failed';
  cardsFound: number;
  newOrChanged: number;
  tier0Skipped: number;
  stage2Triaged: number;
  stage3Inspected: number;
  queryStats: QueryRunStat[];
  errorMessage?: string;
}

export interface RunHuntScanOptions {
  db: Database;
  huntId: string;
  adapters: SourceAdapter[];
  sourceIds?: string[] | null;
  mode?: 'steady' | 'baseline';
  decisionClient?: DecisionClient;
  generativeClient?: GenerativeClient | null;
  maxStage3PerRun?: number;
  cooldownMs?: number;
  markAlerted?: boolean;
  photoHashConcurrency?: number;
  fetchFn?: typeof fetch;
  signal?: AbortSignal;
  skipEuBenchmark?: boolean;
}

export interface RunHuntScanResult {
  huntId: string;
  runSummaries: SourceRunSummary[];
  top5: Offer[];
  alertCandidates: AlertCandidate[];
  aborted?: boolean;
}

interface QueryStatTracker {
  targetId: string | null;
  targetSlug: string | null;
  targetModelName: string | null;
  query: string;
  runType: 'search' | 'category_sweep';
  cardsFound: number;
  newCards: number;
  tier0Skipped: number;
  stage2Rejected: number;
  stage3Inspected: number;
  rejectedTitles: string[];
}

function computeEffectivePriceAnchor(
  msrpEur: number | null,
  localRetailFloorEur: number | null,
  rolling60dMedianEur: number | null,
): number | null {
  let retailAnchor: number | null = null;
  if (msrpEur && msrpEur > 0 && localRetailFloorEur && localRetailFloorEur > 0) {
    retailAnchor = Math.min(msrpEur, localRetailFloorEur);
  } else if (msrpEur && msrpEur > 0) {
    retailAnchor = msrpEur;
  } else if (localRetailFloorEur && localRetailFloorEur > 0) {
    retailAnchor = localRetailFloorEur;
  }

  if (retailAnchor && rolling60dMedianEur && rolling60dMedianEur > 0) {
    return retailAnchor * 0.7 + rolling60dMedianEur * 0.3;
  }
  if (!retailAnchor && rolling60dMedianEur && rolling60dMedianEur > 0) {
    return rolling60dMedianEur;
  }
  return retailAnchor;
}

function needsPriceScoreNormalization(params: {
  hunt: Hunt;
  targetById: Map<string, HuntTarget>;
  offers: Offer[];
  preScanBenchmarks: MarketBenchmarks;
  postScanBenchmarks: MarketBenchmarks;
}): boolean {
  const { hunt, targetById, offers, preScanBenchmarks, postScanBenchmarks } =
    params;

  const hasPostAnchor =
    postScanBenchmarks.globalMedian !== null ||
    postScanBenchmarks.globalRetailFloor !== null;
  if (!hasPostAnchor) {
    return false;
  }

  const scoredOffers = offers.filter(
    (o) =>
      (o.status === 'inspected' ||
        o.status === 'top_ranked' ||
        o.status === 'saved') &&
      o.priceEur !== null &&
      o.priceEur > 0,
  );

  for (const offer of scoredOffers) {
    const bd = offer.scoreBreakdownJson;
    if (!bd) {
      return true;
    }

    // 1. Offer was previously scored with flat fallback ("No reference price anchor")
    const priceAnchorUsed = (bd as unknown as Record<string, unknown>)
      .priceAnchorUsed;
    if (
      priceAnchorUsed === 'No reference price anchor' ||
      priceAnchorUsed === null ||
      bd.notes?.includes('No reference price anchor')
    ) {
      return true;
    }

    const target = offer.matchedTargetId
      ? targetById.get(offer.matchedTargetId) ?? null
      : null;
    const msrp = target?.referencePriceEur ?? hunt.referencePriceEur ?? null;

    const postMedian = target
      ? postScanBenchmarks.medianByTarget.get(target.id) ??
        postScanBenchmarks.globalMedian
      : postScanBenchmarks.globalMedian;
    const postRetailFloor = target
      ? postScanBenchmarks.localRetailFloorByTarget.get(target.id) ??
        postScanBenchmarks.globalRetailFloor
      : postScanBenchmarks.globalRetailFloor;

    // 2. Rolling median now exists while offer had no vsMedianPct, or median drifted >= 10%
    if (postMedian !== null && postMedian > 0) {
      if (bd.vsMedianPct === null || bd.vsMedianPct === undefined) {
        return true;
      }

      const ratio = 1 + bd.vsMedianPct / 100;
      if (ratio > 0 && offer.priceEur !== null) {
        const scoredMedian = offer.priceEur / ratio;
        if (scoredMedian > 0) {
          const drift = Math.abs(postMedian - scoredMedian) / scoredMedian;
          if (drift >= 0.1) {
            return true;
          }
        }
      }
    }

    // 3. Effective anchor (blended MSRP/retail floor + median) drifted >= 10% during this scan
    const preMedian = target
      ? preScanBenchmarks.medianByTarget.get(target.id) ??
        preScanBenchmarks.globalMedian
      : preScanBenchmarks.globalMedian;
    const preRetailFloor = target
      ? preScanBenchmarks.localRetailFloorByTarget.get(target.id) ??
        preScanBenchmarks.globalRetailFloor
      : preScanBenchmarks.globalRetailFloor;

    const preAnchor = computeEffectivePriceAnchor(msrp, preRetailFloor, preMedian);
    const postAnchor = computeEffectivePriceAnchor(
      msrp,
      postRetailFloor,
      postMedian,
    );
    if (postAnchor !== null && postAnchor > 0) {
      if (preAnchor === null || preAnchor <= 0) {
        return true;
      }
      if (Math.abs(postAnchor - preAnchor) / preAnchor >= 0.1) {
        return true;
      }
    }
  }

  return false;
}

function dedupeCards(cards: NormalizedCard[]): NormalizedCard[] {
  const byKey = new Map<string, NormalizedCard>();
  for (const card of cards) {
    const key = `${card.sourceId}:${card.externalId}`;
    if (!byKey.has(key)) {
      byKey.set(key, card);
    }
  }
  return Array.from(byKey.values());
}

/**
 * Filters registered source adapters according to a hunt's `enabledSources`
 * (`null`/`undefined` = all default Serbian sources; EU reference sources such as
 * `idealo_de` and `amazon_de` are excluded by default unless explicitly opted in
 * via `enabledSources` or `overrideSourceIds`).
 */
export function resolveHuntAdapters(
  adapters: SourceAdapter[],
  enabledSources?: string[] | null,
  overrideSourceIds?: string[] | null,
  sellerPreference: SellerPreference = 'all',
): SourceAdapter[] {
  const hasExplicitOverride =
    Array.isArray(overrideSourceIds) && overrideSourceIds.length > 0;
  let active = adapters;

  if (Array.isArray(enabledSources)) {
    const allowed = new Set(enabledSources);
    active = active.filter((a) => allowed.has(a.id));
  } else if (!hasExplicitOverride) {
    // Default ("All Serbian sources"): exclude EU reference adapters unless explicitly selected
    active = active.filter((a) => !EU_REFERENCE_SOURCE_IDS.has(a.id));
  }

  if (hasExplicitOverride) {
    const overrideSet = new Set(overrideSourceIds);
    active = active.filter((a) => overrideSet.has(a.id));
  }
  if (sellerPreference === 'official_retail_only') {
    active = active.filter((a) => a.type !== 'classifieds');
  } else if (sellerPreference === 'private_only') {
    active = active.filter(
      (a) => a.type !== 'retail_store' && a.type !== 'retail_aggregator',
    );
  }
  return active;
}

/**
 * Resolves per-target search queries for ANY registered adapter.
 * Falls back gracefully to ePonuda queries or `target.modelName` for retail stores
 * (`ananas`, `gigatron`, etc.) on older hunts that didn't define explicit keys.
 */
export function resolveTargetQueriesForAdapter(
  target: HuntTarget,
  adapter: Pick<SourceAdapter, 'id' | 'type'>,
): { keywords: string[]; spec: SourceQuerySpec | undefined } {
  const explicitSpec = target.sourceQueriesJson?.[adapter.id];
  if (explicitSpec) {
    return {
      keywords: explicitSpec.keywords,
      spec: explicitSpec,
    };
  }

  if (adapter.type === 'retail_store' || adapter.type === 'retail_aggregator') {
    const eponudaSpec = target.sourceQueriesJson?.eponuda;
    if (eponudaSpec && eponudaSpec.keywords.length > 0) {
      return {
        keywords: eponudaSpec.keywords,
        spec: {
          keywords: eponudaSpec.keywords,
          priceFromEur: eponudaSpec.priceFromEur ?? null,
          priceToEur: eponudaSpec.priceToEur ?? target.maxBudgetEur ?? null,
        },
      };
    }
  }

  return {
    keywords: [target.modelName],
    spec: {
      keywords: [target.modelName],
      priceToEur: target.maxBudgetEur ?? null,
    },
  };
}

function finalizeQueryStats(
  trackers: Map<string, QueryStatTracker>,
  allTargetModelNames: string[],
): QueryRunStat[] {
  const stats: QueryRunStat[] = [];
  for (const t of trackers.values()) {
    const topRejectedTerms = extractTopRejectedTerms(
      t.rejectedTitles,
      [t.targetModelName, t.query, ...allTargetModelNames],
      8,
    );
    stats.push({
      targetId: t.targetId,
      targetSlug: t.targetSlug,
      query: t.query,
      runType: t.runType,
      cardsFound: t.cardsFound,
      newCards: t.newCards,
      tier0Skipped: t.tier0Skipped,
      stage2Rejected: t.stage2Rejected,
      stage3Inspected: t.stage3Inspected,
      topRejectedTerms,
    });
  }
  return stats;
}

/**
 * Full 4-stage pipeline orchestrator:
 * Stage 1 (Discovery scripts) -> Tier 0 (Deterministic filter + perceptual photo stealth repost check)
 * -> Stage 2 (Decision 1 triage) -> Stage 3A (Fetch detail)
 * -> Stage 3B (Decision 1 parallel rubric + learned rules)
 * -> Deterministic 0-100 Score -> Top 5 Recompute -> Stage 3C (Top 5 Verdict Copy) -> Stage 4 Alert Gate.
 */
export async function runHuntScan(
  options: RunHuntScanOptions,
): Promise<RunHuntScanResult> {
  const { db, huntId, adapters } = options;
  const hunt = await getHuntWithTargets(db, huntId);
  if (!hunt) {
    throw new Error(`Hunt not found: ${huntId}`);
  }

  const enabledTargets = hunt.targets.filter((t) => t.enabled);
  const targetById = new Map<string, HuntTarget>(
    hunt.targets.map((t) => [t.id, t]),
  );
  const allTargetModelNames = hunt.targets.map((t) => t.modelName);

  const [rateInfo, blockedSignals, activeRules, existingOffers, existingPhotoRows] =
    await Promise.all([
      getEurToRsdRate({ db, fetchFn: options.fetchFn }),
      getBlockedSignalsForHunt(db, huntId),
      listActiveFeedbackRules(db, huntId),
      listOffersByHunt(db, huntId),
      listOfferPhotoHashesByHunt(db, huntId),
    ]);

  const retailSourceIds = new Set<string>(KNOWN_RETAIL_SOURCE_IDS);
  for (const adapter of adapters) {
    if (
      !isEuReferenceSource(adapter.id) &&
      (adapter.type === 'retail_store' || adapter.type === 'retail_aggregator')
    ) {
      retailSourceIds.add(adapter.id);
    }
  }

  const now = new Date();
  const benchmarks = computeMarketBenchmarks(existingOffers, retailSourceIds, now);
  const decisionClient = options.decisionClient ?? createDecisionClient();
  const maxStage3PerRun =
    options.maxStage3PerRun ?? (options.mode === 'baseline' ? 15 : 10);

  const existingOfferByKey = new Map<string, Offer>(
    existingOffers.map((o) => [`${o.sourceId}:${o.externalId}`, o]),
  );

  const rejectedOffersForRepost: RejectedOfferForRepostCheck[] =
    blockedSignals.rejectedOffers.map((r) => ({
      ruleId: r.ruleId,
      offerId: r.offerId,
      title: r.title,
      sellerId: r.sellerJson?.id,
      sellerName: r.sellerJson?.name,
      photoHash: r.photoHash,
      reasonCode: r.reasonCode,
    }));

  const existingPhotoOffers: ExistingOfferForRepostCheck[] = existingPhotoRows.map(
    (row) => ({
      id: row.id,
      externalId: row.externalId,
      sourceId: row.sourceId,
      title: row.title,
      priceEur: row.priceEur,
      photoHash: row.photoHash,
      sellerId: row.sellerJson?.id,
      sellerName: row.sellerJson?.name,
      status: row.status,
    }),
  );

  const activeAdapters = resolveHuntAdapters(
    adapters,
    hunt.enabledSourcesJson,
    options.sourceIds,
    hunt.sellerPreference,
  );

  const photoHashCache = new Map<string, string | null>();
  const runSummaries: SourceRunSummary[] = [];
  const priceDropByOfferId = new Map<string, number | null>();
  let totalStage3Inspected = 0;

  for (const adapter of activeAdapters) {
    if (options.signal?.aborted) {
      break;
    }

    const searchRun = await startSourceRun(db, {
      sourceId: adapter.id,
      huntId,
      runType: 'search',
    });

    const summary: SourceRunSummary = {
      sourceId: adapter.id,
      runType: 'search',
      status: 'success',
      cardsFound: 0,
      newOrChanged: 0,
      tier0Skipped: 0,
      stage2Triaged: 0,
      stage3Inspected: 0,
      queryStats: [],
    };

    const queryTrackers = new Map<string, QueryStatTracker>();
    const cardQueryKeys = new Map<string, Set<string>>();

    function getOrCreateTracker(
      runType: 'search' | 'category_sweep',
      target: HuntTarget | null,
      query: string,
    ): { key: string; tracker: QueryStatTracker } {
      const key = `${runType}|${target?.id ?? ''}|${query}`;
      let tracker = queryTrackers.get(key);
      if (!tracker) {
        tracker = {
          targetId: target?.id ?? null,
          targetSlug: target?.slug ?? null,
          targetModelName: target?.modelName ?? null,
          query,
          runType,
          cardsFound: 0,
          newCards: 0,
          tier0Skipped: 0,
          stage2Rejected: 0,
          stage3Inspected: 0,
          rejectedTitles: [],
        };
        queryTrackers.set(key, tracker);
      }
      return { key, tracker };
    }

    try {
      const discoveredCards: NormalizedCard[] = [];
      let queriesAttempted = 0;
      let queriesFailed = 0;
      const queryErrors: string[] = [];

      // 1A: Keyword search across enabled targets for ANY registered adapter
      for (const target of enabledTargets) {
        if (options.signal?.aborted) break;
        const { keywords, spec } = resolveTargetQueriesForAdapter(target, adapter);
        const priceToEur = spec?.priceToEur ?? target.maxBudgetEur ?? null;

        for (const query of keywords) {
          if (options.signal?.aborted) break;
          const { key: trackerKey, tracker } = getOrCreateTracker(
            'search',
            target,
            query,
          );
          queriesAttempted++;
          try {
            const cards = await adapter.search({
              query,
              categoryId: spec?.categoryIds?.[0],
              categoryUrl: spec?.categoryUrls?.[0],
              priceFromEur: spec?.priceFromEur ?? null,
              priceToEur,
              maxPages: options.mode === 'baseline' ? 2 : 1,
              extraParams: spec?.extraParams,
            });
            tracker.cardsFound += cards.length;
            for (const c of cards) {
              const cardKey = `${c.sourceId}:${c.externalId}`;
              const set = cardQueryKeys.get(cardKey) ?? new Set<string>();
              set.add(trackerKey);
              cardQueryKeys.set(cardKey, set);
              discoveredCards.push({ ...c, discoveredVia: c.discoveredVia ?? 'search' });
            }
          } catch (err) {
            queriesFailed++;
            const msg = err instanceof Error ? err.message : String(err);
            queryErrors.push(`search("${query}"): ${msg}`);
          }
        }
      }

      // 1B: Optional Deep Search category sweep
      if (
        !options.signal?.aborted &&
        hunt.searchDepth === 'deep' &&
        adapter.capabilities.supportsCategorySweep &&
        adapter.sweepCategory
      ) {
        const rubricCategoryHints =
          hunt.compiledRubricJson?.categoryHints?.[adapter.id] ?? [];
        const targetCategoryHints = enabledTargets.flatMap(
          (t) => t.sourceQueriesJson?.[adapter.id]?.categoryIds ?? [],
        );
        const rawCategoryHints =
          rubricCategoryHints.length > 0
            ? rubricCategoryHints
            : targetCategoryHints;
        const uniqueCategories = Array.from(
          new Set(
            rawCategoryHints
              .map((h) => h.trim())
              .filter((h) => h.length > 0 && h.toLowerCase() !== 'default'),
          ),
        );

        for (const catKey of uniqueCategories) {
          if (options.signal?.aborted) break;
          const cursorKey = `category:${catKey}`;
          const { key: trackerKey, tracker } = getOrCreateTracker(
            'category_sweep',
            null,
            cursorKey,
          );
          queriesAttempted++;
          try {
            const existingCursor = await getSourceCursor(
              db,
              adapter.id,
              huntId,
              cursorKey,
            );
            const isUrlHint =
              catKey.startsWith('http://') ||
              catKey.startsWith('https://') ||
              catKey.startsWith('/');
            const sweepCards = await adapter.sweepCategory({
              categoryUrl: isUrlHint ? catKey : undefined,
              categoryId: isUrlHint ? undefined : catKey,
              priceToEur: hunt.compiledRubricJson?.hardStretchMaxEur ?? null,
              lastSeenExternalId: existingCursor?.lastSeenExternalId ?? null,
              maxPages: 1,
            });

            tracker.cardsFound += sweepCards.length;

            if (sweepCards[0]?.externalId) {
              await upsertSourceCursor(db, {
                sourceId: adapter.id,
                huntId,
                cursorKey,
                lastSeenExternalId: sweepCards[0].externalId,
              });
            }

            for (const c of sweepCards) {
              const cardKey = `${c.sourceId}:${c.externalId}`;
              const set = cardQueryKeys.get(cardKey) ?? new Set<string>();
              set.add(trackerKey);
              cardQueryKeys.set(cardKey, set);
              discoveredCards.push({ ...c, discoveredVia: 'category_sweep' });
            }
          } catch (err) {
            queriesFailed++;
            const msg = err instanceof Error ? err.message : String(err);
            queryErrors.push(`sweep("${catKey}"): ${msg}`);
          }
        }
      }

      const uniqueCards = dedupeCards(discoveredCards);
      summary.cardsFound = uniqueCards.length;

      // Pass 1: Run fast deterministic text Tier 0 (including same-seller fuzzy title check)
      const textTier0ByKey = new Map<string, Tier0Result>();
      const urlsToHash: string[] = [];

      for (const card of uniqueCards) {
        const cardKey = `${card.sourceId}:${card.externalId}`;
        const existing = existingOfferByKey.get(cardKey);
        const textTier0 = runTier0Filter(card, {
          hunt,
          targets: enabledTargets,
          blockedFingerprints: blockedSignals.fingerprints,
          blockedSellers: blockedSignals.sellers,
          rejectedOffers: rejectedOffersForRepost,
          eurToRsdRate: rateInfo.eurToRsd,
          currentTop5WorstEur: benchmarks.currentTop5WorstEur,
          localRetailFloorEur: benchmarks.globalRetailFloor,
        });
        textTier0ByKey.set(cardKey, textTier0);

        const isExistingRejected = existing?.status === 'rejected_by_user';
        const isExistingUnchanged =
          existing &&
          existing.status !== 'discovered' &&
          (textTier0.computed.priceEur === existing.priceEur ||
            (existing.priceEur !== null &&
              textTier0.computed.priceEur !== null &&
              textTier0.computed.priceEur >= existing.priceEur));

        if (
          textTier0.action === 'pass' &&
          !isExistingRejected &&
          !isExistingUnchanged &&
          !existing?.photoHash &&
          card.thumbnailUrl
        ) {
          urlsToHash.push(card.thumbnailUrl);
        }
      }

      // Compute perceptual photo hashes in bounded concurrency batch with URL cache
      if (!options.signal?.aborted && urlsToHash.length > 0) {
        await computeDHashBatch(urlsToHash, {
          concurrency: options.photoHashConcurrency ?? 4,
          cache: photoHashCache,
          fetchFn: options.fetchFn,
        });
      }

      // Sort Pass 2 so priced Tier 0 passing candidates are processed cheapest priceEur first
      // (with unpriced/null last), ensuring the cheapest listings always get Stage 2/3 budget first.
      const pass2Cards = [...uniqueCards].sort((a, b) => {
        const tierA = textTier0ByKey.get(`${a.sourceId}:${a.externalId}`);
        const tierB = textTier0ByKey.get(`${b.sourceId}:${b.externalId}`);
        const aIsPass = tierA?.action === 'pass';
        const bIsPass = tierB?.action === 'pass';
        if (aIsPass !== bIsPass) {
          return aIsPass ? -1 : 1;
        }
        const priceA = tierA?.computed.priceEur ?? null;
        const priceB = tierB?.computed.priceEur ?? null;
        if (priceA === null && priceB === null) return 0;
        if (priceA === null) return 1;
        if (priceB === null) return -1;
        return priceA - priceB;
      });

      // Pass 2: Stealth repost perceptual check -> Upsert -> Stage 2 -> Stage 3
      for (const card of pass2Cards) {
        if (options.signal?.aborted) break;
        const cardKey = `${card.sourceId}:${card.externalId}`;
        const existing = existingOfferByKey.get(cardKey);
        const trackersForCard = Array.from(cardQueryKeys.get(cardKey) ?? [])
          .map((k) => queryTrackers.get(k))
          .filter((t): t is QueryStatTracker => Boolean(t));

        let tier0 = textTier0ByKey.get(cardKey)!;
        const resolvedPhotoHash =
          existing?.photoHash ??
          (card.thumbnailUrl
            ? photoHashCache.get(card.thumbnailUrl.trim()) ?? null
            : null);

        if (tier0.action === 'pass' && resolvedPhotoHash) {
          const stealth = detectStealthRepost({
            candidate: {
              offerId: existing?.id,
              externalId: card.externalId,
              sourceId: card.sourceId,
              title: card.title,
              priceEur: tier0.computed.priceEur,
              photoHash: resolvedPhotoHash,
              sellerId: card.seller?.id,
              sellerName: card.seller?.name,
            },
            blockedPhotoHashes: blockedSignals.blockedPhotoHashes,
            rejectedOffers: rejectedOffersForRepost,
            existingOffers: existingPhotoOffers,
          });

          if (stealth.isStealthRepost) {
            tier0 = {
              action: 'skip',
              reason: stealth.reason ?? 'stealth_repost',
              computed: {
                ...tier0.computed,
                photoHash: resolvedPhotoHash,
                stealthRepost: stealth,
              },
            };
          } else {
            tier0 = {
              ...tier0,
              computed: {
                ...tier0.computed,
                photoHash: resolvedPhotoHash,
              },
            };
          }
        }

        // Classify seller & stale-price disclaimers at card level
        const cardClassification = classifySeller({
          sourceId: card.sourceId,
          sourceType: adapter.type,
          seller: card.seller,
          title: card.title,
          descriptionSnippet:
            typeof card.raw?.descriptionSnippet === 'string'
              ? card.raw.descriptionSnippet
              : null,
          conditionRaw: card.conditionRaw ?? null,
          raw: card.raw,
        });

        // Respect hunt.sellerPreference before spending Stage 2/3 AI or detail calls
        if (
          tier0.action === 'pass' &&
          !isOfferAllowedBySellerPreference(
            cardClassification.sellerType,
            hunt.sellerPreference,
          )
        ) {
          tier0 = {
            action: 'skip',
            reason: `seller_preference:${hunt.sellerPreference}:${cardClassification.sellerType}`,
            computed: tier0.computed,
          };
        }

        const discoveredByQuery =
          Array.from(
            new Set(trackersForCard.map((t) => t.query).filter(Boolean)),
          ).join(', ') || null;

        // Diff against offers table (persisting photoHash, sellerType, hasStalePriceWarning, discoveredByQuery)
        const upserted = await upsertOfferCard(db, {
          huntId,
          sourceId: card.sourceId,
          externalId: card.externalId,
          fingerprint: tier0.computed.fingerprint,
          url: card.url,
          title: card.title,
          priceRaw: card.priceRaw,
          currency: card.currency,
          priceEur: tier0.computed.priceEur,
          isNegotiable: card.isNegotiable,
          conditionRaw: card.conditionRaw ?? null,
          location: card.location ?? null,
          thumbnailUrl: card.thumbnailUrl ?? null,
          photoHash: resolvedPhotoHash,
          sellerJson: card.seller ?? null,
          sellerType: cardClassification.sellerType,
          hasStalePriceWarning: cardClassification.hasStalePriceWarning,
          discoveredByQuery,
          status:
            tier0.action === 'unpriced_lead'
              ? 'unpriced_lead'
              : tier0.action === 'skip'
                ? 'triaged_skip'
                : 'discovered',
        });

        const offer = upserted.offer;
        existingOfferByKey.set(cardKey, offer);

        // Preserve user rejection or unchanged already-processed offers
        if (offer.status === 'rejected_by_user') {
          summary.tier0Skipped++;
          for (const t of trackersForCard) {
            t.tier0Skipped++;
            t.rejectedTitles.push(card.title);
          }
          continue;
        }
        if (
          !upserted.isNew &&
          !upserted.priceDropped &&
          offer.status !== 'discovered'
        ) {
          continue;
        }

        summary.newOrChanged++;
        for (const t of trackersForCard) {
          t.newCards++;
        }
        if (upserted.priceDropped) {
          priceDropByOfferId.set(offer.id, upserted.previousPriceEur);
        }

        if (tier0.action === 'skip') {
          summary.tier0Skipped++;
          for (const t of trackersForCard) {
            t.tier0Skipped++;
            t.rejectedTitles.push(card.title);
          }
          if (offer.status !== 'triaged_skip') {
            await updateOffer(db, offer.id, { status: 'triaged_skip' });
          }
          continue;
        }

        // Track active offer photoHash for same-scan duplicate repost suppression
        if (
          isValidDHash(offer.photoHash) &&
          !existingPhotoOffers.some((e) => e.id === offer.id)
        ) {
          existingPhotoOffers.push({
            id: offer.id,
            externalId: offer.externalId,
            sourceId: offer.sourceId,
            title: offer.title,
            priceEur: offer.priceEur,
            photoHash: offer.photoHash,
            sellerId: offer.sellerJson?.id,
            sellerName: offer.sellerJson?.name,
            status: offer.status,
          });
        }

        if (tier0.action === 'unpriced_lead') {
          if (offer.status !== 'unpriced_lead') {
            await updateOffer(db, offer.id, { status: 'unpriced_lead' });
          }
          continue;
        }

        if (options.signal?.aborted) break;

        // Stage 2: Gemini Decision 1 Card + Thumbnail Triage (0 output tokens)
        summary.stage2Triaged++;
        const triage = await triageCard({
          hunt,
          targets: enabledTargets,
          card,
          computed: tier0.computed,
          decisionClient,
          db,
          offerId: offer.id,
          fetchFn: options.fetchFn,
        });

        if (!triage.shouldOpenDetailPage) {
          for (const t of trackersForCard) {
            t.stage2Rejected++;
            t.rejectedTitles.push(card.title);
          }
          await updateOffer(db, offer.id, {
            matchedTargetId: triage.matchedTargetId,
            status: 'triaged_skip',
          });
          continue;
        }

        if (totalStage3Inspected >= maxStage3PerRun) {
          await updateOffer(db, offer.id, {
            matchedTargetId: triage.matchedTargetId,
          });
          continue;
        }

        if (options.signal?.aborted) break;

        // Stage 3A: Selective Deep Fetch of Full Listing Page
        const detail = await adapter.fetchDetails(card.url, card.externalId);
        totalStage3Inspected++;
        summary.stage3Inspected++;
        for (const t of trackersForCard) {
          t.stage3Inspected++;
        }

        const checkedAt = new Date();
        if (detail.isAvailable === false) {
          const expiredReason =
            typeof detail.raw?.expiredReason === 'string'
              ? detail.raw.expiredReason
              : 'unavailable';
          await updateOffer(db, offer.id, {
            status: 'expired',
            expiredAt: checkedAt,
            expiredReason,
            lastCheckedAt: checkedAt,
          });
          continue;
        }

        // Merge hydrated detail seller onto existing card seller so no fields are lost
        const mergedDetailSeller = mergeSellerInfo(offer.sellerJson, detail.seller);

        // Re-classify seller & stale-price warnings with full description + hydrated seller
        const detailClassification = classifySeller({
          sourceId: offer.sourceId,
          sourceType: adapter.type,
          seller: mergedDetailSeller,
          title: detail.title ?? offer.title,
          description: detail.description,
          descriptionSnippet:
            typeof card.raw?.descriptionSnippet === 'string'
              ? card.raw.descriptionSnippet
              : null,
          conditionRaw: detail.conditionRaw ?? offer.conditionRaw,
          raw: detail.raw ?? card.raw,
        });

        let finalPhotoHash = offer.photoHash;
        if (!finalPhotoHash && detail.imageUrls[0]) {
          finalPhotoHash = await computeDHashFromUrl(detail.imageUrls[0], {
            fetchFn: options.fetchFn,
          });
        }

        const matchedTarget = triage.matchedTargetId
          ? targetById.get(triage.matchedTargetId) ?? null
          : null;

        const isHiddenGem =
          card.discoveredVia === 'category_sweep' ||
          matchedTarget?.role === 'discovery' ||
          triage.usedThumbnail;

        if (options.signal?.aborted) break;

        // Stage 3B: Gemini Decision 1 Parallel Rubric + Learned Rules Evaluation
        const evaluation = await evaluateOffer({
          hunt,
          target: matchedTarget,
          offer: {
            ...offer,
            description: detail.description,
            sellerJson: mergedDetailSeller,
            imageUrlsJson: detail.imageUrls,
          },
          detail,
          activeRules,
          decisionClient,
          db,
          fetchFn: options.fetchFn,
        });

        // Deterministic 0-100 Composite Scoring
        const scoreOut = computeCompositeScore({
          priceEur: detail.priceEur ?? offer.priceEur,
          sourceId: offer.sourceId,
          seller: mergedDetailSeller,
          sellerType: detailClassification.sellerType,
          hasStalePriceWarning: detailClassification.hasStalePriceWarning,
          sellerPreference: hunt.sellerPreference,
          sellerSignals: detailClassification.sellerSignals,
          stalePriceSignals: detailClassification.stalePriceSignals,
          target: matchedTarget,
          huntReferencePriceEur: hunt.referencePriceEur,
          localRetailFloorEur: matchedTarget
            ? benchmarks.localRetailFloorByTarget.get(matchedTarget.id) ??
              benchmarks.globalRetailFloor
            : benchmarks.globalRetailFloor,
          rolling60dMedianEur: matchedTarget
            ? benchmarks.medianByTarget.get(matchedTarget.id) ??
              benchmarks.globalMedian
            : benchmarks.globalMedian,
          isHiddenGem,
          evaluation,
        });

        const updatedOffer = await updateOffer(db, offer.id, {
          matchedTargetId: matchedTarget?.id ?? null,
          title: detail.title ?? offer.title,
          description: detail.description,
          conditionRaw: detail.conditionRaw ?? offer.conditionRaw,
          location: detail.location ?? offer.location,
          sellerJson: mergedDetailSeller,
          sellerType: detailClassification.sellerType,
          hasStalePriceWarning: detailClassification.hasStalePriceWarning,
          photoHash: finalPhotoHash,
          imageUrlsJson: detail.imageUrls,
          isDeepFetched: true,
          isHiddenGem,
          lastCheckedAt: checkedAt,
          status: offer.status === 'saved' ? 'saved' : 'inspected',
          modelDealScore: scoreOut.modelDealScore,
          huntUtilityScore: scoreOut.huntUtilityScore,
          scoreBreakdownJson: scoreOut.breakdown,
        });

        if (
          updatedOffer &&
          isValidDHash(updatedOffer.photoHash) &&
          !existingPhotoOffers.some((e) => e.id === updatedOffer.id)
        ) {
          existingPhotoOffers.push({
            id: updatedOffer.id,
            externalId: updatedOffer.externalId,
            sourceId: updatedOffer.sourceId,
            title: updatedOffer.title,
            priceEur: updatedOffer.priceEur,
            photoHash: updatedOffer.photoHash,
            sellerId: updatedOffer.sellerJson?.id,
            sellerName: updatedOffer.sellerJson?.name,
            status: updatedOffer.status,
          });
        }
      }

      summary.queryStats = finalizeQueryStats(queryTrackers, allTargetModelNames);

      if (options.signal?.aborted) {
        summary.status = 'degraded';
        summary.errorMessage = 'Scan stopped by user';
      } else if (queriesFailed > 0) {
        const joined = queryErrors.slice(0, 5).join('; ');
        const suffix =
          queryErrors.length > 5 ? ` (+${queryErrors.length - 5} more)` : '';
        const errorText = `${queriesFailed}/${queriesAttempted} queries failed: ${joined}${suffix}`;
        summary.errorMessage =
          errorText.length > 1000 ? `${errorText.slice(0, 997)}...` : errorText;

        if (
          queriesAttempted > 0 &&
          queriesFailed === queriesAttempted &&
          uniqueCards.length === 0
        ) {
          summary.status = 'failed';
        } else {
          summary.status = 'degraded';
        }
      } else {
        summary.status = 'success';
      }

      await finishSourceRun(db, searchRun.id, {
        status: summary.status,
        cardsFound: summary.cardsFound,
        tier0Skipped: summary.tier0Skipped,
        stage2Triaged: summary.stage2Triaged,
        stage3Inspected: summary.stage3Inspected,
        queryStatsJson: summary.queryStats,
        errorMessage: summary.errorMessage ?? null,
      });
    } catch (err) {
      const wasAborted = Boolean(options.signal?.aborted);
      summary.status = wasAborted ? 'degraded' : 'failed';
      summary.errorMessage = wasAborted
        ? 'Scan stopped by user'
        : err instanceof Error
          ? err.message
          : String(err);
      summary.queryStats = finalizeQueryStats(queryTrackers, allTargetModelNames);
      await finishSourceRun(db, searchRun.id, {
        status: summary.status,
        cardsFound: summary.cardsFound,
        tier0Skipped: summary.tier0Skipped,
        stage2Triaged: summary.stage2Triaged,
        stage3Inspected: summary.stage3Inspected,
        queryStatsJson: summary.queryStats,
        errorMessage: summary.errorMessage,
      });
    }

    runSummaries.push(summary);
    if (options.signal?.aborted) {
      break;
    }
  }

  if (options.signal?.aborted) {
    let top5: Offer[] = [];
    try {
      const top5Res = await recomputeHuntTop5(db, huntId, 5);
      top5 = top5Res.top5;
    } catch {
      // Hunt may have been deleted concurrently while aborting
    }
    return {
      huntId,
      runSummaries,
      top5,
      alertCandidates: [],
      aborted: true,
    };
  }

  // Auto-normalize deterministic price scores once a real market anchor exists or shifts >= 10%
  // (0 AI calls, 0 scrapes) so older pre-median listings never outrank cheaper deals.
  if (totalStage3Inspected > 0) {
    const latestOffers = await listOffersByHunt(db, huntId);
    const postScanBenchmarks = computeMarketBenchmarks(
      latestOffers,
      retailSourceIds,
      new Date(),
    );
    if (
      needsPriceScoreNormalization({
        hunt,
        targetById,
        offers: latestOffers,
        preScanBenchmarks: benchmarks,
        postScanBenchmarks,
      })
    ) {
      await reEvaluateHuntOffers({
        db,
        huntId,
        reRunDecision1: false,
        retailSourceIds,
        skipTop5Recompute: true,
      });
    }
  }

  // Recompute Unified Top 5 Leaderboard (with perceptual photo cluster deduplication)
  const top5Result = await recomputeHuntTop5(db, huntId, 5);
  const enteredSet = new Set(top5Result.enteredTop5Ids);
  const movedUpSet = new Set(top5Result.movedUpIds);

  // Stage 3C: Minimal Generative Copywriter ONLY for Top 5 contenders needing a verdict
  const enrichedTop5: Offer[] = [];
  for (const offer of top5Result.top5) {
    const needsVerdict =
      !offer.verdictSummary ||
      enteredSet.has(offer.id) ||
      priceDropByOfferId.has(offer.id);

    if (needsVerdict && offer.scoreBreakdownJson) {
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
      enrichedTop5.push(updated ?? offer);
    } else {
      enrichedTop5.push(offer);
    }
  }

  // Stage 4: Anti-Spam Alert Gate
  const alertCandidates: AlertCandidate[] = [];
  const cooldownMs = options.cooldownMs ?? DEFAULT_ALERT_COOLDOWN_MS;
  const alertedFingerprintsInThisRun = new Map(
    benchmarks.recentAlertedFingerprints,
  );

  for (const offer of enrichedTop5) {
    const rank = top5Result.rankByOfferId.get(offer.id) ?? 99;
    const target = offer.matchedTargetId
      ? targetById.get(offer.matchedTargetId) ?? null
      : null;
    const gate = evaluateAlertGate({
      offer,
      target,
      rank,
      enteredTop5: enteredSet.has(offer.id),
      movedUp: movedUpSet.has(offer.id),
      previousPriceEur: priceDropByOfferId.get(offer.id) ?? null,
      recentAlertedFingerprints: alertedFingerprintsInThisRun,
      cooldownMs,
      now,
    });

    if (gate.shouldAlert) {
      alertCandidates.push({ hunt, target, offer, rank, gate });
      alertedFingerprintsInThisRun.set(offer.fingerprint, now);
      if (options.markAlerted !== false) {
        await updateOffer(db, offer.id, { lastAlertedAt: now });
      }
    }
  }

  // Non-blocking EU Price Benchmark refresh (respects 6-hour cache TTL)
  if (
    !options.skipEuBenchmark &&
    !options.signal?.aborted &&
    adapters.some((a) => EU_REFERENCE_SOURCE_IDS.has(a.id))
  ) {
    try {
      await fetchEuBenchmarkForHunt({
        db,
        huntId,
        adapters,
        forceRefresh: false,
      });
    } catch {
      // EU reference lookup is strictly non-blocking and must never fail a hunt scan
    }
  }

  return {
    huntId,
    runSummaries,
    top5: enrichedTop5,
    alertCandidates,
  };
}
