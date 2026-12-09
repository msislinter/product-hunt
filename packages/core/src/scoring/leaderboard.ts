import {
  getBlockedFingerprintsAndSellers,
  getHuntById,
  listHuntTargets,
  listOffersByHunt,
  updateOffer,
  type Database,
  type HuntTarget,
  type Offer,
} from '@product-hunt/db';
import { normalizeSellerKey } from '../fingerprinting/fingerprint.js';
import {
  DEFAULT_BLOCKED_PHOTO_MAX_DISTANCE,
  DEFAULT_DUPLICATE_PHOTO_MAX_DISTANCE,
  isPerceptualMatch,
  isValidDHash,
} from '../fingerprinting/photoHash.js';
import {
  clusterOfferClones,
  isOfferAllowedBySellerPreference,
} from './sellerClassifier.js';

export const DEFAULT_ALERT_COOLDOWN_MS = 24 * 60 * 60 * 1000;
export const SIGNIFICANT_PRICE_DROP_PCT = 5;

export interface RecomputeTop5Result {
  top5: Offer[];
  previousTop5Ids: string[];
  enteredTop5Ids: string[];
  movedUpIds: string[];
  rankByOfferId: Map<string, number>;
}

/**
 * Returns the current unified Top N leaderboard (including saved offers that qualify).
 */
export async function getHuntLeaderboard(
  db: Database,
  huntId: string,
  limit = 5,
): Promise<Offer[]> {
  const candidates = await listOffersByHunt(db, huntId, {
    statuses: ['top_ranked', 'saved'],
  });
  return candidates
    .filter(
      (o) =>
        o.huntUtilityScore !== null &&
        o.priceEur !== null &&
        o.isCloneRepresentative !== false,
    )
    .sort((a, b) => {
      const diff = (b.huntUtilityScore ?? 0) - (a.huntUtilityScore ?? 0);
      if (Math.abs(diff) > 0.001) return diff;
      return (a.priceEur ?? Number.MAX_SAFE_INTEGER) - (b.priceEur ?? Number.MAX_SAFE_INTEGER);
    })
    .slice(0, limit);
}

/**
 * Recomputes the unified Top 5 leaderboard for a Hunt in Postgres.
 * Preserves `saved` and `rejected_by_user` statuses; promotes up to 5 highest-utility
 * eligible offers to `top_ranked` and demotes displaced `top_ranked` offers to `inspected`.
 */
export async function recomputeHuntTop5(
  db: Database,
  huntId: string,
  topN = 5,
): Promise<RecomputeTop5Result> {
  const [hunt, allHuntOffers, targets, blocked] = await Promise.all([
    getHuntById(db, huntId),
    listOffersByHunt(db, huntId),
    listHuntTargets(db, huntId),
    getBlockedFingerprintsAndSellers(db, huntId),
  ]);

  // Run cross-account clone clustering across active offers and persist changed assignments
  const cloneAssignments = clusterOfferClones(allHuntOffers);
  const refreshedOffers: Offer[] = [];
  for (const offer of allHuntOffers) {
    const assignment = cloneAssignments.get(offer.id);
    if (
      assignment &&
      (offer.cloneGroupId !== assignment.cloneGroupId ||
        offer.isCloneRepresentative !== assignment.isCloneRepresentative)
    ) {
      const updated = await updateOffer(db, offer.id, {
        cloneGroupId: assignment.cloneGroupId,
        isCloneRepresentative: assignment.isCloneRepresentative,
      });
      refreshedOffers.push(
        updated ?? {
          ...offer,
          cloneGroupId: assignment.cloneGroupId,
          isCloneRepresentative: assignment.isCloneRepresentative,
        },
      );
    } else {
      refreshedOffers.push(offer);
    }
  }

  const allCandidates = refreshedOffers.filter(
    (o) =>
      o.status === 'inspected' ||
      o.status === 'top_ranked' ||
      o.status === 'saved',
  );

  const targetById = new Map<string, HuntTarget>(targets.map((t) => [t.id, t]));
  const sellerPreference = hunt?.sellerPreference ?? 'all';

  // Snapshot previous Top 5 order before updating
  const previousTop5 = allCandidates
    .filter((o) => o.status === 'top_ranked' || o.status === 'saved')
    .filter((o) => o.huntUtilityScore !== null && o.priceEur !== null)
    .sort((a, b) => (b.huntUtilityScore ?? 0) - (a.huntUtilityScore ?? 0))
    .slice(0, topN);

  const previousRankById = new Map<string, number>();
  previousTop5.forEach((o, idx) => previousRankById.set(o.id, idx + 1));
  const previousTop5Ids = previousTop5.map((o) => o.id);

  // Filter eligible offers (exclude expired, rejected_by_user, triaged_skip, unpriced_lead,
  // non-representative clones, and offers disallowed by hunt.sellerPreference)
  const eligible = allCandidates.filter((offer) => {
    if (offer.huntUtilityScore === null || offer.priceEur === null) return false;
    if (!offer.isCloneRepresentative) return false;
    if (!isOfferAllowedBySellerPreference(offer.sellerType, sellerPreference)) {
      return false;
    }
    if (blocked.fingerprints.has(offer.fingerprint)) return false;
    if (
      isValidDHash(offer.photoHash) &&
      blocked.blockedPhotoHashes.some((b) =>
        isPerceptualMatch(
          offer.photoHash,
          b.hash,
          DEFAULT_BLOCKED_PHOTO_MAX_DISTANCE,
        ),
      )
    ) {
      return false;
    }

    const target = offer.matchedTargetId
      ? targetById.get(offer.matchedTargetId) ?? null
      : null;

    // Exclude offers whose matched target was disabled by user
    if (target && !target.enabled) return false;

    // Enforce strict stretch gating
    if (target && target.role === 'stretch') {
      if (target.maxBudgetEur !== null && offer.priceEur > target.maxBudgetEur) {
        return false;
      }
      if ((offer.modelDealScore ?? 0) < target.alertThreshold) {
        return false;
      }
    }

    return true;
  });

  // Sort deterministically by huntUtilityScore DESC, then priceEur ASC
  eligible.sort((a, b) => {
    const scoreDiff = (b.huntUtilityScore ?? 0) - (a.huntUtilityScore ?? 0);
    if (Math.abs(scoreDiff) > 0.001) return scoreDiff;
    return (a.priceEur ?? Number.MAX_SAFE_INTEGER) - (b.priceEur ?? Number.MAX_SAFE_INTEGER);
  });

  // Keep at most one Top 5 listing per perceptual photo hash ONLY when two offers share
  // the same sourceId AND the same normalized seller (same-seller spam that wasn't clustered).
  // Cross-source and distinct-seller listings sharing manufacturer stock photos are NEVER blocked.
  const nextTop5: Offer[] = [];
  for (const offer of eligible) {
    if (nextTop5.length >= topN) break;
    if (isValidDHash(offer.photoHash)) {
      const offerSellerKey = normalizeSellerKey(
        offer.sellerJson?.id,
        offer.sellerJson?.name,
      );
      if (offerSellerKey !== 'unknown') {
        const duplicateSameSeller = nextTop5.some((chosen) => {
          if (chosen.sourceId !== offer.sourceId) return false;
          const chosenSellerKey = normalizeSellerKey(
            chosen.sellerJson?.id,
            chosen.sellerJson?.name,
          );
          if (chosenSellerKey === 'unknown' || chosenSellerKey !== offerSellerKey) {
            return false;
          }
          return isPerceptualMatch(
            offer.photoHash,
            chosen.photoHash,
            DEFAULT_DUPLICATE_PHOTO_MAX_DISTANCE,
          );
        });
        if (duplicateSameSeller) continue;
      }
    }
    nextTop5.push(offer);
  }
  const nextTop5IdSet = new Set(nextTop5.map((o) => o.id));
  const rankByOfferId = new Map<string, number>();
  nextTop5.forEach((o, idx) => rankByOfferId.set(o.id, idx + 1));

  // Persist status transitions
  const updatedTop5: Offer[] = [];
  for (const offer of nextTop5) {
    if (offer.status === 'inspected') {
      const updated = await updateOffer(db, offer.id, { status: 'top_ranked' });
      updatedTop5.push(updated ?? { ...offer, status: 'top_ranked' });
    } else {
      // Keep 'top_ranked' or 'saved' as-is
      updatedTop5.push(offer);
    }
  }

  // Demote displaced previously top_ranked offers back to inspected
  for (const offer of allCandidates) {
    if (offer.status === 'top_ranked' && !nextTop5IdSet.has(offer.id)) {
      await updateOffer(db, offer.id, { status: 'inspected' });
    }
  }

  const enteredTop5Ids: string[] = [];
  const movedUpIds: string[] = [];
  for (const offer of updatedTop5) {
    const prevRank = previousRankById.get(offer.id);
    const nextRank = rankByOfferId.get(offer.id)!;
    if (prevRank === undefined) {
      enteredTop5Ids.push(offer.id);
    } else if (nextRank < prevRank) {
      movedUpIds.push(offer.id);
    }
  }

  return {
    top5: updatedTop5,
    previousTop5Ids,
    enteredTop5Ids,
    movedUpIds,
    rankByOfferId,
  };
}

export interface AlertGateInput {
  offer: Offer;
  target: Pick<HuntTarget, 'role' | 'alertThreshold' | 'maxBudgetEur'> | null;
  rank: number; // 1..5
  enteredTop5: boolean;
  movedUp: boolean;
  previousPriceEur?: number | null;
  recentAlertedFingerprints: Map<string, Date>;
  cooldownMs?: number;
  now?: Date;
}

export interface AlertGateDecision {
  shouldAlert: boolean;
  reason: string;
  triggerKind?: 'entered_top5' | 'moved_up' | 'price_drop';
  priceDropPct?: number | null;
}

/**
 * Stage 4 Anti-Spam Alert Gate per PLAN.md Section 4:
 * Fires ONLY if:
 * 1. Listing enters or moves up in Top 5, OR an existing Top 5 listing drops >= 5% in price.
 * 2. Score clears that Target's alertThreshold (default 80 if untargeted).
 * 3. Neither the offer nor its fingerprint has alerted inside the cooldown window
 *    (unless a >= 5% price drop occurred).
 */
export function evaluateAlertGate(input: AlertGateInput): AlertGateDecision {
  const now = input.now ?? new Date();
  const cooldownMs = input.cooldownMs ?? DEFAULT_ALERT_COOLDOWN_MS;
  const { offer, target, rank } = input;

  if (rank < 1 || rank > 5) {
    return { shouldAlert: false, reason: 'outside_top5' };
  }
  if (offer.status === 'rejected_by_user' || offer.status === 'expired') {
    return { shouldAlert: false, reason: `status_${offer.status}` };
  }

  let priceDropPct: number | null = null;
  if (
    input.previousPriceEur !== null &&
    input.previousPriceEur !== undefined &&
    input.previousPriceEur > 0 &&
    offer.priceEur !== null &&
    offer.priceEur < input.previousPriceEur
  ) {
    priceDropPct =
      Math.round(
        ((input.previousPriceEur - offer.priceEur) / input.previousPriceEur) * 1000,
      ) / 10;
  }

  const hasSignificantDrop =
    priceDropPct !== null && priceDropPct >= SIGNIFICANT_PRICE_DROP_PCT;

  let triggerKind: AlertGateDecision['triggerKind'];
  if (hasSignificantDrop) {
    triggerKind = 'price_drop';
  } else if (input.enteredTop5) {
    triggerKind = 'entered_top5';
  } else if (input.movedUp) {
    triggerKind = 'moved_up';
  } else {
    return { shouldAlert: false, reason: 'no_rank_or_price_improvement', priceDropPct };
  }

  const threshold = target?.alertThreshold ?? 80;
  const effectiveScore = offer.modelDealScore ?? offer.huntUtilityScore ?? 0;
  if (effectiveScore < threshold) {
    return {
      shouldAlert: false,
      reason: `below_alert_threshold:${effectiveScore}<${threshold}`,
      priceDropPct,
    };
  }

  if (
    target?.role === 'stretch' &&
    target.maxBudgetEur !== null &&
    offer.priceEur !== null &&
    offer.priceEur > target.maxBudgetEur
  ) {
    return {
      shouldAlert: false,
      reason: `stretch_over_budget:${offer.priceEur}>${target.maxBudgetEur}`,
      priceDropPct,
    };
  }

  // Cooldown checks (bypassed only on >= 5% price drop)
  if (!hasSignificantDrop) {
    if (offer.lastAlertedAt) {
      const elapsed = now.getTime() - offer.lastAlertedAt.getTime();
      if (elapsed < cooldownMs) {
        return { shouldAlert: false, reason: 'offer_cooldown_active', priceDropPct };
      }
    }
    const fpLastAlerted = input.recentAlertedFingerprints.get(offer.fingerprint);
    if (fpLastAlerted) {
      const elapsed = now.getTime() - fpLastAlerted.getTime();
      if (elapsed < cooldownMs) {
        return { shouldAlert: false, reason: 'fingerprint_cooldown_active', priceDropPct };
      }
    }
  }

  return {
    shouldAlert: true,
    reason: `alert_${triggerKind}`,
    triggerKind,
    priceDropPct,
  };
}
