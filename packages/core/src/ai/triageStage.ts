import {
  logDecisionEvaluation,
  type CompiledRubric,
  type Database,
  type Hunt,
  type HuntTarget,
} from '@product-hunt/db';
import type { Tier0ComputedMetrics } from '../pipeline/tier0Filter.js';
import type { NormalizedCard } from '../sources/types.js';
import {
  fetchImageAsDecisionBlock,
  type DecisionChoiceAnswer,
  type DecisionClient,
  type DecisionInputBlock,
  type DecisionNoulAnswer,
  type DecisionQuestion,
} from './decisionClient.js';

export interface TriageCardInput {
  hunt: Pick<
    Hunt,
    'id' | 'title' | 'userPrompt' | 'compiledRubricJson' | 'planVersion' | 'goalProfile'
  >;
  targets: Array<
    Pick<
      HuntTarget,
      'id' | 'slug' | 'modelName' | 'role' | 'referencePriceEur' | 'maxBudgetEur' | 'enabled'
    >
  >;
  card: NormalizedCard;
  computed: Tier0ComputedMetrics;
  decisionClient: DecisionClient;
  db?: Database;
  offerId?: string;
  fetchFn?: typeof fetch;
}

export interface TriageCardResult {
  shouldOpenDetailPage: boolean;
  skipReason?: string;
  matchedTargetId: string | null;
  matchedTargetSlug: string | null;
  matchedTargetConfidence: number;
  relevanceProb: number;
  worthOpeningProb: number;
  worthOpeningConfidence: number;
  usedThumbnail: boolean;
  inputTokens: number;
  modelId: string;
  answers: Record<string, unknown>;
}

/**
 * Stage 2: Card & low-res thumbnail triage using Gemini Decision 1 (0 output tokens).
 * Never opens the full listing page; uses confidence-gated branching + per-target budget checks.
 */
export async function triageCard(input: TriageCardInput): Promise<TriageCardResult> {
  const { hunt, targets, card, computed, decisionClient } = input;
  const enabledTargets = targets.filter((t) => t.enabled);
  const rubric = hunt.compiledRubricJson as CompiledRubric | null;

  const inputBlocks: DecisionInputBlock[] = [
    {
      type: 'text',
      text:
        JSON.stringify({
          hunt_title: hunt.title,
          hunt_brief: hunt.userPrompt,
          goal_profile: hunt.goalProfile,
          must_haves: rubric?.mustHaves ?? [],
          deal_breakers: rubric?.dealBreakers ?? [],
          card: {
            source: card.sourceId,
            title: card.title,
            price_eur: computed.priceEur,
            price_band: computed.priceBand,
            vs_primary_msrp_pct: computed.vsPrimaryMsrpPct,
            is_negotiable: card.isNegotiable,
            condition_tag: card.conditionRaw ?? null,
            location: card.location ?? null,
            discovered_via: card.discoveredVia ?? 'search',
          },
        }) + '\n',
    },
  ];

  let usedThumbnail = false;
  if (computed.needsThumbnailCheck && card.thumbnailUrl) {
    const imgBlock = await fetchImageAsDecisionBlock(
      card.thumbnailUrl,
      'low',
      input.fetchFn,
    );
    if (imgBlock) {
      inputBlocks.push(imgBlock);
      usedThumbnail = true;
    }
  }

  const targetCriteria: Record<string, string> = {};
  const slugToTarget = new Map<string, (typeof enabledTargets)[number]>();
  for (const t of enabledTargets) {
    // Ensure key conforms to Decisions API option key rules
    const key = t.slug.trim();
    if (!key || key === 'other') continue;
    slugToTarget.set(key, t);
    const roleHint =
      t.role === 'discovery'
        ? 'Discovery / category catch-all matching the buying brief.'
        : `${t.modelName} (${t.role} target${t.referencePriceEur ? `, ref ~${t.referencePriceEur} EUR` : ''}).`;
    targetCriteria[key] = roleHint;
  }
  targetCriteria.other =
    'None of the tracked targets, wrong product category, accessory/parts only, or completely unrelated item.';

  const relevanceCriteria = rubric?.decisionCriteria?.relevance;
  const questions: Record<string, DecisionQuestion> = {
    is_relevant_machine: {
      type: 'noul',
      instructions:
        relevanceCriteria?.instructions ??
        'Is this listing selling an actual main product matching the hunt brief (not an accessory, consumable, spare part, service, or unrelated item)?',
      criteria: {
        true_description:
          relevanceCriteria?.trueDescription ??
          'A complete main product unit matching or plausibly matching the hunt brief.',
        false_description:
          relevanceCriteria?.falseDescription ??
          'Accessory, consumable, spare parts, broken for-parts-only junk, repair service, or unrelated product.',
      },
    },
    worth_opening_page: {
      type: 'noul',
      instructions:
        'Given the listing card title, thumbnail (if attached), condition_tag, and price_band, is this listing promising enough to open the full ad page for detailed inspection?',
      criteria: {
        true_description:
          'Plausible match for the buyer with reasonable or attractive pricing, or a vague/misspelled cheap listing that could be a hidden gem.',
        false_description:
          'Clearly wrong product, accessory, overpriced junk, or obviously violates deal-breakers.',
      },
    },
  };

  // Choice requires >= 2 options
  if (Object.keys(targetCriteria).length >= 2) {
    questions.matched_target = {
      type: 'choice',
      instructions:
        'Which tracked target in this hunt best matches the listing card (and thumbnail if provided)? Choose "other" if none fit.',
      criteria: targetCriteria,
    };
  }

  const res = await decisionClient.createDecision({
    input: inputBlocks,
    questions,
  });

  if (input.db && input.offerId) {
    await logDecisionEvaluation(input.db, {
      huntId: hunt.id,
      offerId: input.offerId,
      stage: 'stage2_triage',
      planVersion: hunt.planVersion,
      modelId: res.modelId,
      answersJson: {
        ...res.answers,
        _meta: {
          usedThumbnail,
          blockedBySafety: res.blockedBySafety,
          safetyReason: res.safetyReason ?? null,
        },
      },
      inputTokens: res.usage.inputTokens,
      outputTokens: res.usage.outputTokens,
    });
  }

  if (res.blockedBySafety) {
    return {
      shouldOpenDetailPage: false,
      skipReason: `safety_block:${res.safetyReason ?? 'unknown'}`,
      matchedTargetId: null,
      matchedTargetSlug: null,
      matchedTargetConfidence: 0,
      relevanceProb: 0,
      worthOpeningProb: 0,
      worthOpeningConfidence: 1,
      usedThumbnail,
      inputTokens: res.usage.inputTokens,
      modelId: res.modelId,
      answers: res.answers,
    };
  }

  const rel = res.answers.is_relevant_machine as DecisionNoulAnswer | undefined;
  const worth = res.answers.worth_opening_page as DecisionNoulAnswer | undefined;
  const matched = res.answers.matched_target as DecisionChoiceAnswer | undefined;

  const relevanceProb = rel?.noul ?? 0;
  const worthOpeningProb = worth?.noul ?? 0;
  const worthOpeningConfidence = worth?.confidence ?? 0;

  let matchedTarget =
    matched && matched.choice !== 'other'
      ? slugToTarget.get(matched.choice) ?? null
      : null;

  // Fallback to discovery target if model picked 'other' with low confidence on a very cheap relevant item
  if (!matchedTarget && relevanceProb >= 0.55) {
    const discoveryTarget = enabledTargets.find((t) => t.role === 'discovery') ?? null;
    if (discoveryTarget && (matched?.confidence ?? 0) < 0.75) {
      matchedTarget = discoveryTarget;
    }
  }

  // Per-target maxBudgetEur gate (avoid opening expensive stretch/primary ads over target budget)
  if (
    matchedTarget &&
    matchedTarget.maxBudgetEur !== null &&
    computed.priceEur !== null &&
    computed.priceEur > matchedTarget.maxBudgetEur &&
    (matched?.confidence ?? 1) >= 0.65
  ) {
    return {
      shouldOpenDetailPage: false,
      skipReason: `over_target_budget:${matchedTarget.slug}:${computed.priceEur}>${matchedTarget.maxBudgetEur}`,
      matchedTargetId: matchedTarget.id,
      matchedTargetSlug: matchedTarget.slug,
      matchedTargetConfidence: matched?.confidence ?? 0,
      relevanceProb,
      worthOpeningProb,
      worthOpeningConfidence,
      usedThumbnail,
      inputTokens: res.usage.inputTokens,
      modelId: res.modelId,
      answers: res.answers,
    };
  }

  // Deterministic confidence-gated escalation per PLAN.md Section 4:
  // Escalate if relevant AND (worth opening OR uncertain on an exceptional/unpriced cheap deal)
  const isUncertainGoodDeal =
    worthOpeningConfidence < 0.7 &&
    (computed.priceBand === 'exceptional' || computed.priceBand === 'suspiciously_cheap');

  const shouldOpenDetailPage =
    relevanceProb >= 0.45 && (worthOpeningProb >= 0.55 || isUncertainGoodDeal);

  const skipReason = shouldOpenDetailPage
    ? undefined
    : relevanceProb < 0.45
      ? `low_relevance:${relevanceProb.toFixed(2)}`
      : `low_worth:${worthOpeningProb.toFixed(2)}`;

  return {
    shouldOpenDetailPage,
    skipReason,
    matchedTargetId: matchedTarget?.id ?? null,
    matchedTargetSlug: matchedTarget?.slug ?? null,
    matchedTargetConfidence: matched?.confidence ?? 0,
    relevanceProb,
    worthOpeningProb,
    worthOpeningConfidence,
    usedThumbnail,
    inputTokens: res.usage.inputTokens,
    modelId: res.modelId,
    answers: res.answers,
  };
}
