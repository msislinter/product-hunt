import { Type } from '@google/genai';
import {
  createFeedbackRule,
  getOfferById,
  listHuntTargets,
  updateHuntTarget,
  updateOffer,
  type Database,
  type FeedbackRule,
  type FeedbackScope,
  type HuntTarget,
  type Offer,
} from '@product-hunt/db';
import type { GenerativeClient } from '../ai/generativeClient.js';
import { normalizeSellerKey } from '../fingerprinting/fingerprint.js';
import { computeDHashFromUrl } from '../fingerprinting/photoHash.js';
import { recomputeHuntTop5 } from '../scoring/leaderboard.js';

export interface ApplyOfferFeedbackInput {
  db: Database;
  offerId: string;
  scope: FeedbackScope;
  reasonCode?: string | null;
  userNote?: string | null;
  targetBudgetEur?: number | null;
  blockSeller?: boolean;
  generativeClient?: GenerativeClient | null;
  fetchFn?: typeof fetch;
}

export interface ApplyOfferFeedbackResult {
  offer: Offer;
  rule: FeedbackRule;
  updatedTarget?: HuntTarget | null;
  top5: Offer[];
}

/**
 * Converts a user's feedback note / reason code into a clean, violation-phrased
 * yes/no (`noul`) question for Gemini Decision 1 (true = listing violates rule).
 */
export async function distillRuleDecisionQuestion(
  userNote: string | null | undefined,
  reasonCode: string | null | undefined,
  generativeClient?: GenerativeClient | null,
): Promise<string> {
  const rawRule = (userNote ?? '').trim() || (reasonCode ?? '').trim();
  const fallback = rawRule
    ? `Does this listing violate the buyer's preference or rule: "${rawRule}"?`
    : 'Does this listing have defects, wrong variant, or unfavorable terms that fail the buyer requirements?';

  if (!rawRule || !generativeClient) {
    return fallback;
  }

  try {
    const res = await generativeClient.generateStructuredJson<{
      decisionQuestion?: string;
    }>({
      systemInstruction:
        'Convert a buyer rejection note into a single crisp yes/no question for a listing classifier where YES (true) strictly means the listing VIOLATES the buyer rule and should be penalized. Keep under 160 characters.',
      prompt: `Buyer rejection note: "${rawRule}"`,
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          decisionQuestion: { type: Type.STRING },
        },
        required: ['decisionQuestion'],
      },
      temperature: 0.1,
      timeoutMs: 10_000,
    });
    const q = res.data.decisionQuestion?.trim();
    return q && q.length >= 10 ? q : fallback;
  } catch {
    return fallback;
  }
}

/**
 * Implements 1-click "Not Good" feedback memory (PLAN.md Section 2.3):
 * - Marks the listing `rejected_by_user` and suppresses its repost fingerprint.
 * - Supports `listing_only`, `tighten_target`, `drop_target`, and `general_rule`.
 * - Immediately recomputes the Hunt's Top 5 leaderboard.
 */
export async function applyOfferFeedback(
  input: ApplyOfferFeedbackInput,
): Promise<ApplyOfferFeedbackResult> {
  const { db, offerId, scope } = input;
  const offer = await getOfferById(db, offerId);
  if (!offer) {
    throw new Error(`Offer not found: ${offerId}`);
  }

  let resolvedPhotoHash = offer.photoHash ?? null;
  if (!resolvedPhotoHash) {
    const candidateImageUrl = offer.thumbnailUrl ?? offer.imageUrlsJson?.[0] ?? null;
    if (candidateImageUrl) {
      resolvedPhotoHash = await computeDHashFromUrl(candidateImageUrl, {
        fetchFn: input.fetchFn,
      });
    }
  }

  const rejectedOffer =
    (await updateOffer(db, offer.id, {
      status: 'rejected_by_user',
      ...(resolvedPhotoHash && resolvedPhotoHash !== offer.photoHash
        ? { photoHash: resolvedPhotoHash }
        : {}),
    })) ?? {
      ...offer,
      status: 'rejected_by_user' as const,
      photoHash: resolvedPhotoHash ?? offer.photoHash,
    };

  const shouldBlockSeller =
    Boolean(input.blockSeller) || input.reasonCode === 'bad_seller';
  const sellerKey = shouldBlockSeller
    ? normalizeSellerKey(offer.sellerJson?.id, offer.sellerJson?.name)
    : null;
  const blockedSeller = sellerKey && sellerKey !== 'unknown' ? sellerKey : null;

  let updatedTarget: HuntTarget | null = null;
  if (
    (scope === 'tighten_target' || scope === 'drop_target') &&
    offer.matchedTargetId
  ) {
    const targets = await listHuntTargets(db, offer.huntId);
    const target = targets.find((t) => t.id === offer.matchedTargetId) ?? null;

    if (target && scope === 'drop_target') {
      updatedTarget =
        (await updateHuntTarget(db, target.id, { enabled: false })) ?? null;
    } else if (target && scope === 'tighten_target') {
      const currentBudget = target.maxBudgetEur ?? offer.priceEur;
      const tightenedBudget =
        input.targetBudgetEur !== null && input.targetBudgetEur !== undefined
          ? input.targetBudgetEur
          : currentBudget !== null
            ? Math.max(10, Math.round(currentBudget * 0.9))
            : null;
      const tightenedThreshold = Math.min(97, target.alertThreshold + 3);
      updatedTarget =
        (await updateHuntTarget(db, target.id, {
          maxBudgetEur: tightenedBudget,
          alertThreshold: tightenedThreshold,
        })) ?? null;
    }
  }

  let decisionQuestion: string | null = null;
  if (scope === 'general_rule') {
    decisionQuestion = await distillRuleDecisionQuestion(
      input.userNote,
      input.reasonCode,
      input.generativeClient,
    );
  }

  const rule = await createFeedbackRule(db, {
    huntId: offer.huntId,
    sourceOfferId: offer.id,
    scope,
    reasonCode: input.reasonCode ?? null,
    userNote: input.userNote ?? null,
    decisionQuestion,
    blockedFingerprint: offer.fingerprint,
    blockedSeller,
    blockedPhotoHash: resolvedPhotoHash,
    active: true,
  });

  const { top5 } = await recomputeHuntTop5(db, offer.huntId, 5);

  return {
    offer: rejectedOffer,
    rule,
    updatedTarget,
    top5,
  };
}
