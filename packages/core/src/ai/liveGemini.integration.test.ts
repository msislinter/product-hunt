import { describe, expect, it } from 'vitest';
import { getAiModelConfig } from '../env.js';
import { createDecisionClient } from '../ai/decisionClient.js';
import { evaluateOffer } from '../ai/evaluateStage.js';
import { compileHuntPrompt } from '../ai/promptCompiler.js';
import { triageCard } from '../ai/triageStage.js';
import { writeOfferVerdict } from '../ai/verdictWriter.js';
import { computeCompositeScore } from '../scoring/compositeScore.js';

const cfg = getAiModelConfig();
const hasApiKey = Boolean(cfg.apiKey && cfg.apiKey.trim().length > 0);

describe.skipIf(!hasApiKey)('LIVE Gemini Decision 1 & Stage 0/3C integration', () => {
  it('runs compileHuntPrompt, triageCard, evaluateOffer (with learned rule), and writeOfferVerdict live', async () => {
    // 1. Stage 0: Prompt Compiler (gemini-3.5-flash-lite / fallback)
    const compiled = await compileHuntPrompt({
      userPrompt:
        'Looking for Elegoo Centauri Carbon 2 Combo enclosed 3D printer around 400-450 EUR. Open to Bambu Lab P1S Combo under 600 EUR. Working condition only.',
      goalProfile: 'like_new_open_box',
      searchDepth: 'deep',
      patienceLevel: 3,
    });

    expect(compiled.plan.title.length).toBeGreaterThan(3);
    expect(compiled.plan.targets.length).toBeGreaterThanOrEqual(1);
    expect(compiled.plan.targets.some((t) => t.role === 'primary')).toBe(true);
    expect(compiled.plan.rubric.mustHaves.length).toBeGreaterThan(0);

    const decisionClient = createDecisionClient();
    const huntStub = {
      id: 'live-hunt-1',
      title: compiled.plan.title,
      userPrompt:
        'Looking for Elegoo Centauri Carbon 2 Combo enclosed 3D printer around 400-450 EUR. Working condition only.',
      compiledRubricJson: compiled.plan.rubric,
      planVersion: 1,
      goalProfile: 'like_new_open_box' as const,
      referencePriceEur: 499,
    };
    const targetsStub = [
      {
        id: 't-1',
        slug: 'target_centauri_carbon_2',
        modelName: 'Elegoo Centauri Carbon 2 Combo',
        role: 'primary' as const,
        referencePriceEur: 499,
        maxBudgetEur: 470,
        alertThreshold: 78,
        enabled: true,
      },
      {
        id: 't-2',
        slug: 'target_bambu_p1s',
        modelName: 'Bambu Lab P1S Combo',
        role: 'stretch' as const,
        referencePriceEur: 850,
        maxBudgetEur: 600,
        alertThreshold: 90,
        enabled: true,
      },
    ];

    // 2. Stage 2: Triage a genuine matching listing vs an accessory
    const goodTriage = await triageCard({
      hunt: huntStub,
      targets: targetsStub,
      card: {
        sourceId: 'kp',
        externalId: 'live-1',
        url: 'https://www.kupujemprodajem.com/oglasi/live-1',
        title: 'Elegoo Centauri Carbon 2 Combo - kao nov, sa kutijom',
        priceRaw: 410,
        currency: 'EUR',
        isNegotiable: false,
        conditionRaw: 'Kao novo',
        location: 'Beograd',
      },
      computed: {
        fingerprint: 'fp-live-1',
        priceEur: 410,
        vsPrimaryMsrpPct: -17.8,
        vsCurrentTop5WorstEur: null,
        priceBand: 'good',
        needsThumbnailCheck: false,
      },
      decisionClient,
    });

    expect(goodTriage.shouldOpenDetailPage).toBe(true);
    expect(goodTriage.matchedTargetSlug).toBe('target_centauri_carbon_2');
    expect(goodTriage.relevanceProb).toBeGreaterThan(0.6);

    const junkTriage = await triageCard({
      hunt: huntStub,
      targets: targetsStub,
      card: {
        sourceId: 'kp',
        externalId: 'live-2',
        url: 'https://www.kupujemprodajem.com/oglasi/live-2',
        title: 'Silikonske carapice i dizne za Elegoo stampac 5 komada',
        priceRaw: 12,
        currency: 'EUR',
        isNegotiable: false,
      },
      computed: {
        fingerprint: 'fp-live-2',
        priceEur: 12,
        vsPrimaryMsrpPct: -97.6,
        vsCurrentTop5WorstEur: null,
        priceBand: 'suspiciously_cheap',
        needsThumbnailCheck: false,
      },
      decisionClient,
    });
    expect(junkTriage.shouldOpenDetailPage).toBe(false);

    // 3. Stage 3B: Parallel Rubric + Dynamic Learned Rule via gemini-decision-1
    const offerStub = {
      id: 'live-offer-1',
      sourceId: 'kp',
      title: 'Elegoo Centauri Carbon 2 Combo - kao nov, kupljen pre mesec dana',
      priceEur: 410,
      priceRaw: 410,
      currency: 'EUR',
      conditionRaw: 'Kao novo',
      location: 'Beograd',
      sellerJson: { name: 'Milan', positiveReviews: 75, negativeReviews: 0 },
      description:
        'Prodajem Elegoo Centauri Carbon 2 Combo sa multi-color jedinicom, kupljen pre mesec dana, radio samo 20 sati. Originalna kutija i fiskalni racun. Licno preuzimanje u Beogradu.',
      imageUrlsJson: [],
      thumbnailUrl: null,
    };

    const evaluation = await evaluateOffer({
      hunt: huntStub,
      target: targetsStub[0]!,
      offer: offerStub,
      activeRules: [
        {
          id: '11111111-1111-1111-1111-111111111111',
          huntId: huntStub.id,
          sourceOfferId: null,
          scope: 'general_rule',
          reasonCode: 'no_multicolor',
          userNote: 'Must include multi-color unit',
          decisionQuestion:
            'Does this listing fail to include a multi-color filament unit (violating the buyer requirement)?',
          blockedFingerprint: null,
          blockedSeller: null,
          blockedPhotoHash: null,
          active: true,
          createdAt: new Date(),
        },
      ],
      decisionClient,
    });

    expect(evaluation.blockedBySafety).toBe(false);
    expect(evaluation.conditionFitScore).toBeGreaterThan(2.5);
    expect(evaluation.promptFitScore).toBeGreaterThan(2.5);
    expect(evaluation.hasRedFlagsProb).toBeLessThan(0.4);
    expect(evaluation.ruleHits).toHaveLength(1);
    expect(evaluation.ruleHits[0]?.triggered).toBe(false);

    // 4. Deterministic Composite Score + Stage 3C Verdict Writer
    const scored = computeCompositeScore({
      priceEur: 410,
      sourceId: 'kp',
      seller: offerStub.sellerJson,
      target: targetsStub[0]!,
      evaluation,
    });
    expect(scored.modelDealScore).toBeGreaterThan(70);

    const verdict = await writeOfferVerdict({
      hunt: huntStub,
      target: targetsStub[0]!,
      offer: {
        ...offerStub,
        modelDealScore: scored.modelDealScore,
        huntUtilityScore: scored.huntUtilityScore,
        isHiddenGem: false,
      },
      scoreBreakdown: scored.breakdown,
      evaluation,
    });
    expect(verdict.verdictSummary.length).toBeGreaterThan(15);
    expect(verdict.pros.length).toBeGreaterThanOrEqual(1);
  }, 45_000);
});
