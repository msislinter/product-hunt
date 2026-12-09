import { Type, type Schema } from '@google/genai';
import {
  logDecisionEvaluation,
  type Database,
  type Hunt,
  type HuntTarget,
  type Offer,
  type ScoreBreakdown,
} from '@product-hunt/db';
import { z } from 'zod';
import { getAiModelConfig } from '../env.js';
import type { EvaluateOfferResult } from './evaluateStage.js';
import {
  createGenerativeClient,
  type GenerativeClient,
} from './generativeClient.js';

export interface VerdictCopy {
  verdictSummary: string;
  pros: string[];
  cons: string[];
  generatedByAi: boolean;
  modelId: string;
  inputTokens: number;
  outputTokens: number;
}

export interface WriteOfferVerdictInput {
  hunt: Pick<Hunt, 'id' | 'title' | 'userPrompt' | 'planVersion' | 'referencePriceEur'>;
  target: Pick<HuntTarget, 'modelName' | 'role' | 'referencePriceEur' | 'maxBudgetEur'> | null;
  offer: Pick<
    Offer,
    | 'id'
    | 'sourceId'
    | 'title'
    | 'description'
    | 'priceEur'
    | 'priceRaw'
    | 'currency'
    | 'conditionRaw'
    | 'location'
    | 'sellerJson'
    | 'modelDealScore'
    | 'huntUtilityScore'
    | 'isHiddenGem'
  >;
  scoreBreakdown: ScoreBreakdown;
  evaluation?: EvaluateOfferResult | null;
  generativeClient?: GenerativeClient | null;
  model?: string;
  db?: Database;
}

const verdictSchema = z.object({
  verdictSummary: z.string().min(10).max(400),
  pros: z.array(z.string().min(2).max(90)).min(1).max(4),
  cons: z.array(z.string().min(2).max(90)).max(4),
});

const VERDICT_RESPONSE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    verdictSummary: { type: Type.STRING },
    pros: { type: Type.ARRAY, items: { type: Type.STRING } },
    cons: { type: Type.ARRAY, items: { type: Type.STRING } },
  },
  required: ['verdictSummary', 'pros', 'cons'],
};

/**
 * Deterministic fallback verdict when generative AI is disabled or unavailable.
 */
export function buildDeterministicVerdict(
  input: Pick<WriteOfferVerdictInput, 'target' | 'offer' | 'scoreBreakdown'>,
): VerdictCopy {
  const { target, offer, scoreBreakdown } = input;
  const priceStr = offer.priceEur !== null ? `€${Math.round(offer.priceEur)}` : 'Unpriced';
  const refMsrp = target?.referencePriceEur ?? null;
  const deltaStr =
    scoreBreakdown.vsMsrpPct !== null && scoreBreakdown.vsMsrpPct !== undefined
      ? ` (${scoreBreakdown.vsMsrpPct > 0 ? '+' : ''}${scoreBreakdown.vsMsrpPct}% vs €${Math.round(refMsrp ?? 0)} ref)`
      : '';

  const modelLabel = target?.modelName ?? offer.title;
  const scoreVal = Math.round(offer.huntUtilityScore ?? offer.modelDealScore ?? 0);

  const pros: string[] = [];
  const cons: string[] = [];

  if (scoreBreakdown.priceValue >= 28) {
    pros.push(`Strong price at ${priceStr}${deltaStr}`);
  } else if (offer.priceEur !== null) {
    pros.push(`Priced at ${priceStr}`);
  }

  if (scoreBreakdown.conditionAndFit >= 18) {
    pros.push('High condition & prompt fit');
  } else if (scoreBreakdown.conditionAndFit < 12) {
    cons.push('Moderate condition or partial spec fit');
  }

  if (scoreBreakdown.sellerTrust >= 15) {
    pros.push('Trusted seller profile');
  } else if (scoreBreakdown.sellerTrust < 10) {
    cons.push('Limited seller history — verify carefully');
  }

  if (offer.isHiddenGem) {
    pros.push('Hidden gem caught via Deep Search');
  }

  if ((scoreBreakdown.triggeredRuleIds?.length ?? 0) > 0) {
    cons.push(`Triggered ${scoreBreakdown.triggeredRuleIds!.length} learned rule check(s)`);
  }
  if (scoreBreakdown.completenessAndRisk < 10) {
    cons.push('Potential listing caveats or missing details');
  }

  if (pros.length === 0) {
    pros.push(`Scored ${scoreVal}/100 on ${offer.sourceId.toUpperCase()}`);
  }

  const verdictSummary = `${modelLabel} listed at ${priceStr}${deltaStr} on ${offer.sourceId.toUpperCase()}, scoring ${scoreVal}/100 overall (price ${Math.round(scoreBreakdown.priceValue)}/40, fit ${Math.round(scoreBreakdown.conditionAndFit)}/25, trust ${Math.round(scoreBreakdown.sellerTrust)}/20).`;

  return {
    verdictSummary,
    pros: pros.slice(0, 3),
    cons: cons.slice(0, 3),
    generatedByAi: false,
    modelId: 'deterministic_fallback',
    inputTokens: 0,
    outputTokens: 0,
  };
}

/**
 * Stage 3C: Minimal generative copywriter called ONLY for Top 5 contenders.
 * Produces a 2-sentence plain-English verdict + short pro/con chips, with a deterministic fallback.
 */
export async function writeOfferVerdict(
  input: WriteOfferVerdictInput,
): Promise<VerdictCopy> {
  const cfg = getAiModelConfig({ copywriterModel: input.model });
  let client = input.generativeClient;

  if (client === undefined && cfg.apiKey) {
    try {
      client = createGenerativeClient({
        apiKey: cfg.apiKey,
        defaultModel: cfg.copywriterModel,
      });
    } catch {
      client = null;
    }
  }

  if (!client) {
    return buildDeterministicVerdict(input);
  }

  try {
    const prompt = JSON.stringify({
      hunt_title: input.hunt.title,
      buyer_goal: input.hunt.userPrompt,
      matched_target: input.target?.modelName ?? null,
      target_role: input.target?.role ?? null,
      reference_msrp_eur: input.target?.referencePriceEur ?? input.hunt.referencePriceEur,
      listing: {
        source: input.offer.sourceId,
        title: input.offer.title,
        price_eur: input.offer.priceEur,
        condition: input.offer.conditionRaw,
        location: input.offer.location,
        seller: input.offer.sellerJson,
        is_hidden_gem: input.offer.isHiddenGem,
        description_excerpt: (input.offer.description ?? '').slice(0, 1200),
      },
      composite_score: input.offer.huntUtilityScore ?? input.offer.modelDealScore,
      breakdown: input.scoreBreakdown,
    });

    const res = await client.generateStructuredJson<unknown>({
      model: cfg.copywriterModel,
      systemInstruction:
        'Write a concise, objective 2-sentence plain-English buying verdict plus 2-3 short pro chips and 0-2 short con chips (max 8 words per chip) for a Top 5 deal card. Never invent facts not in the JSON.',
      prompt,
      responseSchema: VERDICT_RESPONSE_SCHEMA,
      temperature: 0.25,
      timeoutMs: 15_000,
    });

    const parsed = verdictSchema.parse(res.data);

    if (input.db) {
      await logDecisionEvaluation(input.db, {
        huntId: input.hunt.id,
        offerId: input.offer.id,
        stage: 'stage3_verdict',
        planVersion: input.hunt.planVersion,
        modelId: res.modelId,
        answersJson: {
          verdictSummary: parsed.verdictSummary,
          pros: parsed.pros,
          cons: parsed.cons,
        },
        inputTokens: res.inputTokens,
        outputTokens: res.outputTokens,
      });
    }

    return {
      verdictSummary: parsed.verdictSummary,
      pros: parsed.pros,
      cons: parsed.cons,
      generatedByAi: true,
      modelId: res.modelId,
      inputTokens: res.inputTokens,
      outputTokens: res.outputTokens,
    };
  } catch {
    return buildDeterministicVerdict(input);
  }
}
