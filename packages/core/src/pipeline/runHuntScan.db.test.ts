import {
  closeDb,
  createHunt,
  createHuntTargets,
  deleteHunt,
  getDb,
  listEvaluationsForOffer,
  listFeedbackRulesByHunt,
  listOfferPriceHistory,
  listOffersByHunt,
  listRecentSourceRuns,
  logDecisionEvaluation,
  upsertOfferCard,
  type Database,
} from '@product-hunt/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DecisionCallResult, DecisionClient } from '../ai/decisionClient.js';
import type { GenerativeClient } from '../ai/generativeClient.js';
import type { NormalizedCard, NormalizedDetail, SourceAdapter } from '../sources/types.js';
import { compileHuntPrompt, refineHuntPlan } from '../ai/promptCompiler.js';
import { applyOfferFeedback } from './feedback.js';
import { reEvaluateHuntOffers } from './reEvaluateHunt.js';
import { resolveHuntAdapters, runHuntScan } from './runHuntScan.js';

describe('End-to-end pipeline (runHuntScan + feedback + reEvaluateHuntOffers) against Postgres', () => {
  let db: Database;
  const createdHuntIds: string[] = [];

  beforeAll(() => {
    db = getDb();
  });

  afterAll(async () => {
    for (const id of createdHuntIds) {
      await deleteHunt(db, id);
    }
    await closeDb();
  });

  it('executes full 4-stage funnel, skips unchanged ads on 2nd run, reacts to price drop, and handles feedback/living prompts', async () => {
    const hunt = await createHunt(db, {
      title: 'Test 3D Printer Hunt',
      userPrompt: 'Looking for Elegoo Centauri Carbon 2 Combo around 400 EUR, or Bambu Lab P1S Combo under 600 EUR.',
      referencePriceEur: 499,
      goalProfile: 'like_new_open_box',
      searchDepth: 'deep',
      watchUnpricedLeads: true,
      patienceLevel: 3,
      status: 'active',
      compiledRubricJson: {
        summary: 'Enclosed CoreXY multi-color 3D printer',
        mustHaves: ['working', 'enclosed'],
        niceToHaves: ['multi-color combo'],
        dealBreakers: ['broken', 'for parts'],
        negativeKeywords: ['filament', 'mlaznica'],
        hardStretchMaxEur: 600,
        categoryHints: { kp: ['3d-stampaci'] },
      },
    });
    createdHuntIds.push(hunt.id);

    const targets = await createHuntTargets(db, [
      {
        huntId: hunt.id,
        slug: 'target_centauri_carbon_2',
        modelName: 'Elegoo Centauri Carbon 2 Combo',
        role: 'primary',
        origin: 'prompt',
        referencePriceEur: 499,
        maxBudgetEur: 470,
        alertThreshold: 78,
        sourceQueriesJson: {
          kp: { keywords: ['Elegoo Centauri'], categoryIds: ['3d-stampaci'], priceToEur: 470 },
        },
        enabled: true,
      },
      {
        huntId: hunt.id,
        slug: 'target_bambu_p1s',
        modelName: 'Bambu Lab P1S Combo',
        role: 'stretch',
        origin: 'prompt',
        referencePriceEur: 850,
        maxBudgetEur: 600,
        alertThreshold: 88,
        sourceQueriesJson: {
          kp: { keywords: ['Bambu P1S'], priceToEur: 600 },
        },
        enabled: true,
      },
    ]);

    let primaryPriceEur = 385;
    let decisionCalls = 0;
    let detailCalls = 0;
    let verdictCalls = 0;

    const mockAdapter: SourceAdapter = {
      id: 'kp',
      name: 'Mock KP',
      type: 'classifieds',
      defaultIntervalMinutes: 30,
      capabilities: {
        requiresBrowser: false,
        supportsCategorySweep: true,
        supportsPriceFilter: true,
        hasCardThumbnails: true,
      },
      async search(): Promise<NormalizedCard[]> {
        return [
          // 1. Accessory -> dropped at Tier 0
          {
            sourceId: 'kp',
            externalId: 'ad-filament',
            url: 'https://kp.example/ad-filament',
            title: 'PLA Filament 1kg za Elegoo',
            priceRaw: 22,
            currency: 'EUR',
            isNegotiable: false,
          },
          // 2. Unpriced Kontakt -> routed to unpriced_lead
          {
            sourceId: 'kp',
            externalId: 'ad-kontakt',
            url: 'https://kp.example/ad-kontakt',
            title: 'Elegoo Centauri Carbon 2 - Kontakt',
            priceRaw: null,
            currency: null,
            isNegotiable: true,
          },
          // 3. Solid primary deal -> passes Tier 0, Stage 2, Stage 3 -> Top 5
          {
            sourceId: 'kp',
            externalId: 'ad-primary',
            url: 'https://kp.example/ad-primary',
            title: 'Elegoo Centauri Carbon 2 Combo kao nov',
            priceRaw: primaryPriceEur,
            currency: 'EUR',
            isNegotiable: false,
            conditionRaw: 'Kao novo',
            location: 'Beograd',
            seller: { id: 's-1', name: 'Milos', positiveReviews: 88, negativeReviews: 0 },
          },
          // 4. Killer stretch deal -> €510 <= €600, clears 88 bar -> gets +6 bonus -> #1!
          {
            sourceId: 'kp',
            externalId: 'ad-stretch',
            url: 'https://kp.example/ad-stretch',
            title: 'Bambu Lab P1S Combo sa AMS jedinicom',
            priceRaw: 510,
            currency: 'EUR',
            isNegotiable: false,
            conditionRaw: 'Kao novo',
            location: 'Novi Sad',
            seller: { id: 's-2', name: 'Ana', positiveReviews: 140, negativeReviews: 0, isVerified: true },
          },
        ];
      },
      async sweepCategory(): Promise<NormalizedCard[]> {
        return [
          {
            sourceId: 'kp',
            externalId: 'ad-sweep-junk',
            url: 'https://kp.example/ad-sweep-junk',
            title: 'Stari inkjet stampac HP',
            priceRaw: 50,
            currency: 'EUR',
            isNegotiable: false,
          },
        ];
      },
      async fetchDetails(url: string, externalId: string): Promise<NormalizedDetail> {
        detailCalls++;
        return {
          sourceId: 'kp',
          externalId,
          url,
          description: 'Kompletan 3D stampac u odlicnom stanju sa originalnom kutijom i garancijom.',
          imageUrls: [],
          seller:
            externalId === 'ad-stretch'
              ? { id: 's-2', name: 'Ana', positiveReviews: 140, negativeReviews: 0, isVerified: true }
              : { id: 's-1', name: 'Milos', positiveReviews: 88, negativeReviews: 0 },
        };
      },
      async healthCheck() {
        return {
          sourceId: 'kp',
          ok: true,
          status: 'healthy',
          latencyMs: 12,
          checkedAt: new Date(),
        };
      },
    };

    const mockDecisionClient: DecisionClient = {
      async createDecision(req) {
        decisionCalls++;
        const rawText = typeof req.input === 'string'
          ? req.input
          : Array.isArray(req.input)
            ? req.input.map((b) => (b.type === 'text' ? b.text : '')).join('\n')
            : req.input.type === 'text'
              ? req.input.text
              : '';

        // Stage 2 triage
        if ('is_relevant_machine' in req.questions) {
          const parsedInput = JSON.parse(rawText) as { card?: { title?: string } };
          const cardTitle = parsedInput.card?.title ?? '';
          if (cardTitle.includes('inkjet')) {
            return {
              answers: {
                is_relevant_machine: { type: 'noul', noul: 0.04, confidence: 0.96 },
                worth_opening_page: { type: 'noul', noul: 0.03, confidence: 0.97 },
                matched_target: {
                  type: 'choice',
                  choice: 'other',
                  probabilities: { other: 0.98 },
                  confidence: 0.98,
                },
              },
              usage: { inputTokens: 210, outputTokens: 0, byModality: [{ modality: 'text', tokens: 210 }] },
              modelId: 'gemini-decision-1',
              blockedBySafety: false,
            };
          }
          const isBambu = cardTitle.includes('Bambu');
          return {
            answers: {
              is_relevant_machine: { type: 'noul', noul: 0.96, confidence: 0.96 },
              worth_opening_page: { type: 'noul', noul: 0.92, confidence: 0.92 },
              matched_target: {
                type: 'choice',
                choice: isBambu ? 'target_bambu_p1s' : 'target_centauri_carbon_2',
                probabilities: {
                  target_bambu_p1s: isBambu ? 0.97 : 0.01,
                  target_centauri_carbon_2: isBambu ? 0.01 : 0.97,
                  other: 0.02,
                },
                confidence: 0.97,
              },
            },
            usage: { inputTokens: 280, outputTokens: 0, byModality: [{ modality: 'text', tokens: 280 }] },
            modelId: 'gemini-decision-1',
            blockedBySafety: false,
          };
        }

        // Stage 3B evaluation (+ any dynamic learned rule keys)
        const answers: Record<string, any> = {
          is_exact_variant: { type: 'noul', noul: 0.96, confidence: 0.96 },
          condition_fit: { type: 'score', score: 3.7, probabilities: { '3': 0.3, '4': 0.7 }, legend: {}, confidence: 0.7 },
          seller_trust: { type: 'score', score: 3.8, probabilities: { '4': 0.8, '3': 0.2 }, legend: {}, confidence: 0.8 },
          prompt_fit: { type: 'score', score: 3.8, probabilities: { '4': 0.8, '3': 0.2 }, legend: {}, confidence: 0.8 },
          has_red_flags: { type: 'noul', noul: 0.04, confidence: 0.96 },
          visible_photo_damage: { type: 'noul', noul: 0.02, confidence: 0.98 },
        };
        for (const key of Object.keys(req.questions)) {
          if (key.startsWith('rule_')) {
            // Simulate triggering rule on primary offer during re-evaluation
            const violated = rawText.includes('Milos');
            answers[key] = {
              type: 'noul',
              noul: violated ? 0.92 : 0.05,
              confidence: violated ? 0.92 : 0.95,
            };
          }
        }
        return {
          answers,
          usage: { inputTokens: 450, outputTokens: 0, byModality: [{ modality: 'text', tokens: 450 }] },
          modelId: 'gemini-decision-1',
          blockedBySafety: false,
        };
      },
    };

    const mockGenClient: GenerativeClient = {
      async generateStructuredJson() {
        verdictCalls++;
        return {
          data: {
            verdictSummary: 'Strong discounted enclosed 3D printer from a trusted seller.',
            pros: ['Great discount vs MSRP', 'Verified positive seller'],
            cons: ['Used private listing'],
          } as any,
          rawText: '{}',
          modelId: 'gemini-3.5-flash-lite',
          inputTokens: 180,
          outputTokens: 45,
        };
      },
    };

    // RUN 1: Initial scan
    const run1 = await runHuntScan({
      db,
      huntId: hunt.id,
      adapters: [mockAdapter],
      decisionClient: mockDecisionClient,
      generativeClient: mockGenClient,
    });

    expect(run1.runSummaries).toHaveLength(1);
    expect(run1.runSummaries[0]?.cardsFound).toBe(5);
    expect(run1.runSummaries[0]?.tier0Skipped).toBe(1); // filament
    expect(run1.runSummaries[0]?.stage2Triaged).toBe(3); // primary, stretch, sweep-junk
    expect(run1.runSummaries[0]?.stage3Inspected).toBe(2); // primary + stretch only!
    expect(detailCalls).toBe(2);
    expect(run1.top5).toHaveLength(2);
    // Stretch deal (€510 Bambu P1S Combo with +6 bonus) should jump to #1!
    expect(run1.top5[0]?.externalId).toBe('ad-stretch');
    expect(run1.top5[1]?.externalId).toBe('ad-primary');
    expect(run1.top5[0]?.verdictSummary).toContain('Strong discounted');
    expect(run1.alertCandidates).toHaveLength(2);
    expect(verdictCalls).toBe(2);

    // Check DB telemetry
    const runs = await listRecentSourceRuns(db, { huntId: hunt.id });
    expect(runs[0]?.status).toBe('success');
    const allOffers = await listOffersByHunt(db, hunt.id);
    expect(allOffers.find((o) => o.externalId === 'ad-kontakt')?.status).toBe('unpriced_lead');
    expect(allOffers.find((o) => o.externalId === 'ad-sweep-junk')?.status).toBe('triaged_skip');
    expect(allOffers.find((o) => o.externalId === 'ad-primary')?.discoveredByQuery).toBe('Elegoo Centauri, Bambu P1S');
    expect(allOffers.find((o) => o.externalId === 'ad-sweep-junk')?.discoveredByQuery).toBe('category:3d-stampaci');
    const stretchOffer = run1.top5[0]!;
    const evals = await listEvaluationsForOffer(db, stretchOffer.id);
    expect(evals.some((e) => e.stage === 'stage2_triage' && e.outputTokens === 0)).toBe(true);
    expect(evals.some((e) => e.stage === 'stage3_evaluate' && e.outputTokens === 0)).toBe(true);
    expect(evals.some((e) => e.stage === 'stage3_verdict')).toBe(true);

    // RUN 2: Unchanged listings -> ZERO new AI calls or detail fetches!
    const callsBeforeRun2 = decisionCalls;
    const detailsBeforeRun2 = detailCalls;
    const run2 = await runHuntScan({
      db,
      huntId: hunt.id,
      adapters: [mockAdapter],
      decisionClient: mockDecisionClient,
      generativeClient: mockGenClient,
    });
    expect(decisionCalls).toBe(callsBeforeRun2);
    expect(detailCalls).toBe(detailsBeforeRun2);
    expect(run2.alertCandidates).toHaveLength(0);

    // RUN 3: Price drops >= 5% on primary offer (€385 -> €340) -> re-inspected & alerts!
    primaryPriceEur = 340;
    const run3 = await runHuntScan({
      db,
      huntId: hunt.id,
      adapters: [mockAdapter],
      decisionClient: mockDecisionClient,
      generativeClient: mockGenClient,
    });
    expect(run3.runSummaries[0]?.stage3Inspected).toBe(1);
    expect(run3.alertCandidates.some((c) => c.offer.externalId === 'ad-primary' && c.gate.triggerKind === 'price_drop')).toBe(true);

    const primaryOffer = run3.top5.find((o) => o.externalId === 'ad-primary')!;
    const history = await listOfferPriceHistory(db, primaryOffer.id);
    expect(history.length).toBeGreaterThanOrEqual(2);
    expect(history[history.length - 1]?.priceEur).toBe(340);

    // Feedback: Reject stretch offer (`listing_only`) -> disappears from Top 5 immediately
    const fb1 = await applyOfferFeedback({
      db,
      offerId: stretchOffer.id,
      scope: 'listing_only',
      reasonCode: 'wrong_variant',
    });
    expect(fb1.offer.status).toBe('rejected_by_user');
    expect(fb1.rule.blockedFingerprint).toBe(stretchOffer.fingerprint);
    expect(fb1.top5.some((o) => o.id === stretchOffer.id)).toBe(false);

    // Feedback: Add a general rule & run Living Prompts re-evaluation (no re-scraping!)
    const fb2 = await applyOfferFeedback({
      db,
      offerId: allOffers.find((o) => o.externalId === 'ad-sweep-junk')!.id,
      scope: 'general_rule',
      userNote: 'Must include official Serbian warranty',
    });
    expect(fb2.rule.decisionQuestion).toContain('Must include official Serbian warranty');
    const rules = await listFeedbackRulesByHunt(db, hunt.id);
    expect(rules.length).toBeGreaterThanOrEqual(2);

    const detailsBeforeReeval = detailCalls;
    const reeval = await reEvaluateHuntOffers({
      db,
      huntId: hunt.id,
      decisionClient: mockDecisionClient,
      generativeClient: mockGenClient,
      reRunDecision1: true,
    });
    expect(detailCalls).toBe(detailsBeforeReeval); // Zero re-scraping!
    expect(reeval.evaluatedCount).toBeGreaterThanOrEqual(1);
    const updatedPrimary = reeval.top5.find((o) => o.externalId === 'ad-primary');
    expect(updatedPrimary?.scoreBreakdownJson?.triggeredRuleIds).toContain(fb2.rule.id);

    // Silence unused targets warning
    expect(targets).toHaveLength(2);
  });

  it('resolveHuntAdapters filters adapters by hunt enabledSources and optional overrideSourceIds', () => {
    const makeStub = (id: string): SourceAdapter => ({
      id,
      name: id,
      type: id === 'kp' ? 'classifieds' : id === 'eponuda' ? 'retail_aggregator' : 'retail_store',
      defaultIntervalMinutes: 60,
      capabilities: {
        requiresBrowser: false,
        supportsCategorySweep: id === 'kp',
        supportsPriceFilter: true,
        hasCardThumbnails: true,
      },
      async search() {
        return [];
      },
      async fetchDetails(url, externalId) {
        return { sourceId: id, externalId, url, description: '', imageUrls: [] };
      },
      async healthCheck() {
        return { sourceId: id, ok: true, status: 'healthy', latencyMs: 1, checkedAt: new Date() };
      },
    });

    const all = [makeStub('kp'), makeStub('eponuda'), makeStub('ananas'), makeStub('gigatron')];
    expect(resolveHuntAdapters(all, null).map((a) => a.id)).toEqual(['kp', 'eponuda', 'ananas', 'gigatron']);
    expect(resolveHuntAdapters(all, undefined).map((a) => a.id)).toEqual(['kp', 'eponuda', 'ananas', 'gigatron']);
    expect(resolveHuntAdapters(all, ['kp']).map((a) => a.id)).toEqual(['kp']);
    expect(resolveHuntAdapters(all, ['kp', 'ananas']).map((a) => a.id)).toEqual(['kp', 'ananas']);
    expect(resolveHuntAdapters(all, ['kp', 'ananas'], ['ananas', 'gigatron']).map((a) => a.id)).toEqual(['ananas']);
    expect(resolveHuntAdapters(all, null, ['eponuda']).map((a) => a.id)).toEqual(['eponuda']);
  });

  it('respects hunt.enabledSourcesJson during runHuntScan (null=all, single source, subset) without calling excluded adapters', async () => {
    const callsBySource: Record<string, number> = {
      kp: 0,
      eponuda: 0,
      ananas: 0,
      gigatron: 0,
    };

    const makeCountingAdapter = (id: string): SourceAdapter => ({
      id,
      name: id,
      type: id === 'kp' ? 'classifieds' : id === 'eponuda' ? 'retail_aggregator' : 'retail_store',
      defaultIntervalMinutes: 60,
      capabilities: {
        requiresBrowser: false,
        supportsCategorySweep: false,
        supportsPriceFilter: true,
        hasCardThumbnails: false,
      },
      async search() {
        callsBySource[id] = (callsBySource[id] ?? 0) + 1;
        return [];
      },
      async fetchDetails(url, externalId) {
        return { sourceId: id, externalId, url, description: '', imageUrls: [] };
      },
      async healthCheck() {
        return { sourceId: id, ok: true, status: 'healthy', latencyMs: 1, checkedAt: new Date() };
      },
    });

    const adapters = [
      makeCountingAdapter('kp'),
      makeCountingAdapter('eponuda'),
      makeCountingAdapter('ananas'),
      makeCountingAdapter('gigatron'),
    ];

    const noopDecisionClient: DecisionClient = {
      async createDecision() {
        throw new Error('Should not be called when 0 cards returned');
      },
    };

    async function createScopedHunt(title: string, enabledSourcesJson: string[] | null) {
      const h = await createHunt(db, {
        title,
        userPrompt: 'Looking for ThinkPad T14 Gen 4 32GB',
        goalProfile: 'like_new_open_box',
        searchDepth: 'focused',
        enabledSourcesJson,
        status: 'active',
      });
      createdHuntIds.push(h.id);
      await createHuntTargets(db, [
        {
          huntId: h.id,
          slug: 'target_t14',
          modelName: 'ThinkPad T14 Gen 4',
          role: 'primary',
          sourceQueriesJson: {
            kp: { keywords: ['thinkpad t14'] },
            eponuda: { keywords: ['ThinkPad T14'] },
            ananas: { keywords: ['ThinkPad T14'] },
            gigatron: { keywords: ['ThinkPad T14'] },
          },
          enabled: true,
        },
      ]);
      return h;
    }

    // 1. enabledSourcesJson: null -> scans ALL 4 adapters
    const allHunt = await createScopedHunt('All Sources Scan Test', null);
    const allRes = await runHuntScan({
      db,
      huntId: allHunt.id,
      adapters,
      decisionClient: noopDecisionClient,
    });
    expect(allRes.runSummaries.map((s) => s.sourceId)).toEqual(['kp', 'eponuda', 'ananas', 'gigatron']);
    expect(callsBySource).toEqual({ kp: 1, eponuda: 1, ananas: 1, gigatron: 1 });

    // 2. enabledSourcesJson: ['kp'] -> scans ONLY kp (others NOT called and NO source_runs logged!)
    const kpOnlyHunt = await createScopedHunt('KP Only Scan Test', ['kp']);
    const kpRes = await runHuntScan({
      db,
      huntId: kpOnlyHunt.id,
      adapters,
      decisionClient: noopDecisionClient,
    });
    expect(kpRes.runSummaries.map((s) => s.sourceId)).toEqual(['kp']);
    expect(callsBySource).toEqual({ kp: 2, eponuda: 1, ananas: 1, gigatron: 1 });
    const kpOnlyRuns = await listRecentSourceRuns(db, { huntId: kpOnlyHunt.id });
    expect(kpOnlyRuns.map((r) => r.sourceId)).toEqual(['kp']);

    // 3. enabledSourcesJson: ['kp', 'ananas'] -> scans ONLY kp and ananas
    const subsetHunt = await createScopedHunt('KP + Ananas Scan Test', ['kp', 'ananas']);
    const subsetRes = await runHuntScan({
      db,
      huntId: subsetHunt.id,
      adapters,
      decisionClient: noopDecisionClient,
    });
    expect(subsetRes.runSummaries.map((s) => s.sourceId)).toEqual(['kp', 'ananas']);
    expect(callsBySource).toEqual({ kp: 3, eponuda: 1, ananas: 2, gigatron: 1 });
    const subsetRuns = await listRecentSourceRuns(db, { huntId: subsetHunt.id });
    expect(subsetRuns.map((r) => r.sourceId).sort()).toEqual(['ananas', 'kp']);
  });

  it('compileHuntPrompt and refineHuntPlan preserve enabledSources and include active sources in prompt context', async () => {
    const promptsSeen: string[] = [];
    const mockCompilerClient: GenerativeClient = {
      async generateStructuredJson(req) {
        promptsSeen.push(req.prompt);
        return {
          data: {
            title: 'Sony A6700 Hunt',
            referencePriceEur: 1450,
            summary: 'Mirrorless APS-C camera hunt',
            mustHaves: ['working'],
            niceToHaves: ['kit lens'],
            dealBreakers: ['broken'],
            negativeKeywords: ['torba', 'kaiš'],
            hardStretchMaxEur: 1300,
            relevanceTrueDescription: 'Actual Sony A6700 camera body or kit',
            relevanceFalseDescription: 'Accessories or unrelated cameras',
            conditionFitInstructions: 'Prefer like new',
            promptFitInstructions: 'Matches Sony A6700 request',
            exactVariantInstructions: 'Sony A6700 body or Sigma kit',
            redFlagsInstructions: 'Damaged sensor or missing charger',
            targets: [
              {
                slug: 'sony_a6700',
                modelName: 'Sony A6700',
                role: 'primary',
                origin: 'prompt',
                referencePriceEur: 1450,
                maxBudgetEur: 1200,
                alertThreshold: 80,
                kpKeywords: ['sony a6700'],
                eponudaKeywords: ['Sony A6700'],
              },
            ],
          } as any,
          rawText: '{}',
          modelId: 'gemini-3.8-flash',
          inputTokens: 100,
          outputTokens: 50,
        };
      },
    };

    const compiled = await compileHuntPrompt(
      {
        userPrompt: 'Looking for Sony A6700 under 1200 EUR',
        enabledSources: ['kp', 'eponuda'],
      },
      { generativeClient: mockCompilerClient },
    );
    expect(compiled.plan.enabledSources).toEqual(['kp', 'eponuda']);
    expect(promptsSeen[0]).toContain('Active Marketplace Sources: kp, eponuda');

    const refined = await refineHuntPlan(
      compiled.plan,
      'Lower max budget to 1100 EUR',
      { generativeClient: mockCompilerClient },
    );
    expect(refined.plan.enabledSources).toEqual(['kp', 'eponuda']);
  });

  it('compileHuntPrompt strips non-numeric kpCategoryHints from kp.categoryIds while mapping known numeric hints', async () => {
    const mockCompilerClient: GenerativeClient = {
      async generateStructuredJson() {
        return {
          data: {
            title: '3D Printer Hunt',
            referencePriceEur: 499,
            summary: 'Enclosed CoreXY 3D printer hunt',
            mustHaves: ['working'],
            niceToHaves: ['combo'],
            dealBreakers: ['broken'],
            negativeKeywords: ['filament'],
            hardStretchMaxEur: 550,
            kpCategoryHints: ['3D štampači i oprema', '10/1381'],
            relevanceTrueDescription: 'Actual 3D printer',
            relevanceFalseDescription: 'Accessories only',
            conditionFitInstructions: 'Prefer new or like new',
            promptFitInstructions: 'Matches 3D printer request',
            exactVariantInstructions: 'Exact enclosed printer model',
            redFlagsInstructions: 'Broken or missing parts',
            targets: [
              {
                slug: 'centauri_carbon',
                modelName: 'Elegoo Centauri Carbon 2 Combo',
                role: 'primary',
                origin: 'prompt',
                referencePriceEur: 499,
                maxBudgetEur: 450,
                alertThreshold: 78,
                kpKeywords: ['Elegoo Centauri Carbon'],
                kpCategoryHints: ['3D štampači i oprema'],
                eponudaKeywords: ['Elegoo Centauri Carbon'],
              },
              {
                slug: 'bambu_p1s',
                modelName: 'Bambu Lab P1S Combo',
                role: 'stretch',
                origin: 'prompt',
                referencePriceEur: 850,
                maxBudgetEur: 550,
                alertThreshold: 88,
                kpKeywords: ['Bambu P1S Combo'],
                kpCategoryHints: ['3D štampači i oprema', '10/1381'],
                eponudaKeywords: ['Bambu Lab P1S'],
              },
            ],
          } as any,
          rawText: '{}',
          modelId: 'gemini-3.8-flash',
          inputTokens: 100,
          outputTokens: 50,
        };
      },
    };

    const compiled = await compileHuntPrompt(
      { userPrompt: 'Looking for Elegoo Centauri Carbon 2 Combo or Bambu P1S Combo' },
      { generativeClient: mockCompilerClient },
    );

    expect(compiled.plan.targets[0]?.sourceQueries.kp?.categoryIds).toBeUndefined();
    expect(compiled.plan.targets[1]?.sourceQueries.kp?.categoryIds).toEqual(['10/1381']);
    expect(compiled.plan.rubric.categoryHints?.kp).toEqual(['10/1381']);
  });

  it('isolates per-query errors in runHuntScan: 1 of 3 failing queries marks run degraded while preserving and scoring cards from the other 2', async () => {
    const hunt = await createHunt(db, {
      title: 'Isolated Query Failure Test Hunt',
      userPrompt: 'Looking for Elegoo Centauri Carbon 2 Combo or Bambu P1S Combo under 450 EUR',
      referencePriceEur: 499,
      goalProfile: 'best_new_deal',
      searchDepth: 'focused',
      status: 'active',
      compiledRubricJson: {
        summary: 'Enclosed CoreXY 3D printer',
        mustHaves: ['working'],
        niceToHaves: ['combo'],
        dealBreakers: ['broken'],
        negativeKeywords: ['filament'],
        hardStretchMaxEur: 500,
      },
    });
    createdHuntIds.push(hunt.id);

    await createHuntTargets(db, [
      {
        huntId: hunt.id,
        slug: 'target_centauri_isolated',
        modelName: 'Elegoo Centauri Carbon 2 Combo',
        role: 'primary',
        origin: 'prompt',
        referencePriceEur: 499,
        maxBudgetEur: 450,
        alertThreshold: 75,
        sourceQueriesJson: {
          kp: {
            keywords: ['Elegoo Centauri', 'Bambu P1S Combo', 'Centauri Carbon 2'],
            priceToEur: 450,
          },
        },
        enabled: true,
      },
    ]);

    const partialFailAdapter: SourceAdapter = {
      id: 'kp',
      name: 'Partial Fail KP',
      type: 'classifieds',
      defaultIntervalMinutes: 30,
      capabilities: {
        requiresBrowser: false,
        supportsCategorySweep: false,
        supportsPriceFilter: true,
        hasCardThumbnails: false,
      },
      async search(input): Promise<NormalizedCard[]> {
        if (input.query === 'Bambu P1S Combo') {
          throw new Error('KP search returned Redux isError=true for Bambu P1S Combo');
        }
        if (input.query === 'Elegoo Centauri') {
          return [
            {
              sourceId: 'kp',
              externalId: 'iso-ad-1',
              url: 'https://kp.example/iso-ad-1',
              title: 'Elegoo Centauri Carbon 2 Combo novo',
              priceRaw: 380,
              currency: 'EUR',
              isNegotiable: false,
              conditionRaw: 'Novo',
              location: 'Beograd',
              seller: { id: 's-iso-1', name: 'Prodavac 1', positiveReviews: 120, negativeReviews: 0 },
            },
          ];
        }
        return [
          {
            sourceId: 'kp',
            externalId: 'iso-ad-2',
            url: 'https://kp.example/iso-ad-2',
            title: 'Elegoo Centauri Carbon 2 Combo zapakovano',
            priceRaw: 410,
            currency: 'EUR',
            isNegotiable: false,
            conditionRaw: 'Novo',
            location: 'Novi Sad',
            seller: { id: 's-iso-2', name: 'Prodavac 2', positiveReviews: 60, negativeReviews: 0 },
          },
        ];
      },
      async fetchDetails(url, externalId): Promise<NormalizedDetail> {
        return {
          sourceId: 'kp',
          externalId,
          url,
          description: 'Fabricki zapakovan 3D stampac sa garancijom.',
          imageUrls: [],
        };
      },
      async healthCheck() {
        return { sourceId: 'kp', ok: true, status: 'healthy', latencyMs: 5, checkedAt: new Date() };
      },
    };

    const mockDecisionClient: DecisionClient = {
      async createDecision(req) {
        if ('is_relevant_machine' in req.questions) {
          return {
            answers: {
              is_relevant_machine: { type: 'noul', noul: 0.96, confidence: 0.96 },
              worth_opening_page: { type: 'noul', noul: 0.94, confidence: 0.94 },
              matched_target: {
                type: 'choice',
                choice: 'target_centauri_isolated',
                probabilities: { target_centauri_isolated: 0.98, other: 0.02 },
                confidence: 0.98,
              },
            } as Record<string, any>,
            usage: { inputTokens: 150, outputTokens: 0, byModality: [{ modality: 'text', tokens: 150 }] },
            modelId: 'gemini-decision-1',
            blockedBySafety: false,
          };
        }
        const answers: Record<string, any> = {
          is_exact_variant: { type: 'noul', noul: 0.97, confidence: 0.97 },
          condition_fit: { type: 'score', score: 3.9, probabilities: { '4': 0.9, '3': 0.1 }, legend: {}, confidence: 0.9 },
          seller_trust: { type: 'score', score: 3.7, probabilities: { '4': 0.7, '3': 0.3 }, legend: {}, confidence: 0.7 },
          prompt_fit: { type: 'score', score: 3.9, probabilities: { '4': 0.9, '3': 0.1 }, legend: {}, confidence: 0.9 },
          has_red_flags: { type: 'noul', noul: 0.02, confidence: 0.98 },
          visible_photo_damage: { type: 'noul', noul: 0.02, confidence: 0.98 },
        };
        return {
          answers,
          usage: { inputTokens: 250, outputTokens: 0, byModality: [{ modality: 'text', tokens: 250 }] },
          modelId: 'gemini-decision-1',
          blockedBySafety: false,
        };
      },
    };

    const mockGenClient: GenerativeClient = {
      async generateStructuredJson() {
        return {
          data: {
            verdictSummary: 'Solid Centauri Carbon 2 Combo offer.',
            pros: ['Below MSRP'],
            cons: ['Verify shipping'],
          } as any,
          rawText: '{}',
          modelId: 'gemini-3.5-flash-lite',
          inputTokens: 100,
          outputTokens: 30,
        };
      },
    };

    const res = await runHuntScan({
      db,
      huntId: hunt.id,
      adapters: [partialFailAdapter],
      decisionClient: mockDecisionClient,
      generativeClient: mockGenClient,
    });

    expect(res.runSummaries).toHaveLength(1);
    expect(res.runSummaries[0]?.status).toBe('degraded');
    expect(res.runSummaries[0]?.errorMessage).toContain('1/3 queries failed');
    expect(res.runSummaries[0]?.errorMessage).toContain('Bambu P1S Combo');
    expect(res.runSummaries[0]?.cardsFound).toBe(2);
    expect(res.runSummaries[0]?.stage3Inspected).toBe(2);
    expect(res.top5).toHaveLength(2);
    expect(res.top5.map((o) => o.externalId).sort()).toEqual(['iso-ad-1', 'iso-ad-2']);

    const runs = await listRecentSourceRuns(db, { huntId: hunt.id });
    expect(runs[0]?.status).toBe('degraded');
    expect(runs[0]?.cardsFound).toBe(2);
    expect(runs[0]?.errorMessage).toContain('1/3 queries failed');

    // Also verify all-queries-failed marks run as 'failed'
    const totalFailAdapter: SourceAdapter = {
      ...partialFailAdapter,
      async search() {
        throw new Error('KP hard block 403');
      },
    };
    const failRes = await runHuntScan({
      db,
      huntId: hunt.id,
      adapters: [totalFailAdapter],
      decisionClient: mockDecisionClient,
      generativeClient: mockGenClient,
    });
    expect(failRes.runSummaries[0]?.status).toBe('failed');
    expect(failRes.runSummaries[0]?.errorMessage).toContain('3/3 queries failed');
    expect(failRes.runSummaries[0]?.cardsFound).toBe(0);
  });

  it('stops gracefully mid-scan when AbortSignal is aborted, preserving processed cards and marking open source_run degraded', async () => {
    const hunt = await createHunt(db, {
      title: 'Abortable Scan Test Hunt',
      userPrompt: 'Looking for Xiaomi Vacuum Cleaner G30 Max under 280 EUR',
      referencePriceEur: 320,
      goalProfile: 'best_new_deal',
      searchDepth: 'focused',
      status: 'active',
    });
    createdHuntIds.push(hunt.id);

    await createHuntTargets(db, [
      {
        huntId: hunt.id,
        slug: 'target_g30_max',
        modelName: 'Xiaomi Vacuum Cleaner G30 Max',
        role: 'primary',
        origin: 'prompt',
        referencePriceEur: 320,
        maxBudgetEur: 280,
        alertThreshold: 78,
        sourceQueriesJson: {
          kp: { keywords: ['Xiaomi G30 Max', 'BHR08C6EU'] },
          eponuda: { keywords: ['Xiaomi G30 Max'] },
        },
        enabled: true,
      },
    ]);

    const controller = new AbortController();
    const queriesExecuted: string[] = [];
    let eponudaCalled = false;
    let decisionCalls = 0;

    const kpAdapter: SourceAdapter = {
      id: 'kp',
      name: 'Mock KP Abort',
      type: 'classifieds',
      defaultIntervalMinutes: 30,
      capabilities: {
        requiresBrowser: false,
        supportsCategorySweep: false,
        supportsPriceFilter: true,
        hasCardThumbnails: false,
      },
      async search(input) {
        queriesExecuted.push(input.query);
        // Return 2 cards on first query; abort during Stage 2 of first card
        return [
          {
            sourceId: 'kp',
            externalId: 'abort-ad-1',
            url: 'https://kp.example/abort-ad-1',
            title: 'Xiaomi G30 Max nov neotpakovan',
            priceRaw: 250,
            currency: 'EUR',
            isNegotiable: false,
          },
          {
            sourceId: 'kp',
            externalId: 'abort-ad-2',
            url: 'https://kp.example/abort-ad-2',
            title: 'Xiaomi G30 Max polovan',
            priceRaw: 240,
            currency: 'EUR',
            isNegotiable: false,
          },
        ];
      },
      async fetchDetails(url, externalId) {
        return {
          sourceId: 'kp',
          externalId,
          url,
          description: 'Novo',
          imageUrls: [],
        };
      },
      async healthCheck() {
        return { sourceId: 'kp', ok: true, status: 'healthy', latencyMs: 1, checkedAt: new Date() };
      },
    };

    const eponudaAdapter: SourceAdapter = {
      id: 'eponuda',
      name: 'Mock ePonuda Abort',
      type: 'retail_aggregator',
      defaultIntervalMinutes: 60,
      capabilities: {
        requiresBrowser: false,
        supportsCategorySweep: false,
        supportsPriceFilter: true,
        hasCardThumbnails: false,
      },
      async search() {
        eponudaCalled = true;
        return [];
      },
      async fetchDetails(url, externalId) {
        return { sourceId: 'eponuda', externalId, url, description: '', imageUrls: [] };
      },
      async healthCheck() {
        return { sourceId: 'eponuda', ok: true, status: 'healthy', latencyMs: 1, checkedAt: new Date() };
      },
    };

    const abortingDecisionClient: DecisionClient = {
      async createDecision() {
        decisionCalls++;
        // Abort right after first Stage 2 triage call!
        controller.abort('Stopped by user');
        return {
          answers: {
            is_relevant_machine: { type: 'noul', noul: 0.95, confidence: 0.95 },
            worth_opening_page: { type: 'noul', noul: 0.9, confidence: 0.9 },
            matched_target: {
              type: 'choice',
              choice: 'target_g30_max',
              probabilities: { target_g30_max: 0.95, other: 0.05 },
              confidence: 0.95,
            },
          },
          usage: { inputTokens: 10, outputTokens: 0, byModality: [] },
          modelId: 'decision-test',
          blockedBySafety: false,
        };
      },
    };

    const res = await runHuntScan({
      db,
      huntId: hunt.id,
      adapters: [kpAdapter, eponudaAdapter],
      decisionClient: abortingDecisionClient,
      signal: controller.signal,
    });

    expect(res.aborted).toBe(true);
    expect(eponudaCalled).toBe(false);
    expect(decisionCalls).toBe(1);
    expect(res.runSummaries).toHaveLength(1);
    expect(res.runSummaries[0]?.sourceId).toBe('kp');
    expect(res.runSummaries[0]?.status).toBe('degraded');
    expect(res.runSummaries[0]?.errorMessage).toBe('Scan stopped by user');

    // Persisted source_runs row should be closed as degraded with 'Scan stopped by user'
    const runs = await listRecentSourceRuns(db, { huntId: hunt.id });
    expect(runs).toHaveLength(1);
    expect(runs[0]?.status).toBe('degraded');
    expect(runs[0]?.errorMessage).toBe('Scan stopped by user');
    expect(runs[0]?.finishedAt).toBeTruthy();

    // First processed card (cheapest €240 abort-ad-2 before €250 abort-ad-1) was preserved in offers table
    const storedOffers = await listOffersByHunt(db, hunt.id);
    expect(storedOffers.some((o) => o.externalId === 'abort-ad-2')).toBe(true);
  });

  it('processes cheaper Tier 0 passing cards before pricier cards when maxStage3PerRun is tight', async () => {
    const hunt = await createHunt(db, {
      title: 'Cheapest-First Stage 3 Priority Hunt',
      userPrompt: 'Xiaomi Vacuum Cleaner G30 Max under 400 EUR',
      referencePriceEur: 350,
      goalProfile: 'best_new_deal',
      searchDepth: 'focused',
      status: 'active',
      compiledRubricJson: {
        summary: 'Cordless stick vacuum Xiaomi G30 Max',
        mustHaves: ['working'],
        niceToHaves: [],
        dealBreakers: ['broken'],
        negativeKeywords: ['filter'],
        hardStretchMaxEur: 450,
      },
    });
    createdHuntIds.push(hunt.id);

    await createHuntTargets(db, [
      {
        huntId: hunt.id,
        slug: 'target_g30_priority',
        modelName: 'Xiaomi G30 Max',
        role: 'primary',
        origin: 'prompt',
        referencePriceEur: 350,
        maxBudgetEur: 400,
        alertThreshold: 80,
        sourceQueriesJson: {
          kp: { keywords: ['Xiaomi G30 Max'] },
        },
        enabled: true,
      },
    ]);

    const inspectedIds: string[] = [];

    const kpAdapter: SourceAdapter = {
      id: 'kp',
      name: 'Mock KP Relevance Order',
      type: 'classifieds',
      defaultIntervalMinutes: 30,
      capabilities: {
        requiresBrowser: false,
        supportsCategorySweep: false,
        supportsPriceFilter: true,
        hasCardThumbnails: false,
      },
      async search(): Promise<NormalizedCard[]> {
        // Deliberately return expensive promoted ads BEFORE cheaper ads
        return [
          {
            sourceId: 'kp',
            externalId: 'kp-expensive-425',
            url: 'https://kp.example/425',
            title: 'Xiaomi G30 Max promoted',
            priceRaw: 425,
            currency: 'EUR',
            isNegotiable: false,
            seller: { id: 's-425', name: 'ExpensiveShop' },
          },
          {
            sourceId: 'kp',
            externalId: 'kp-mid-335',
            url: 'https://kp.example/335',
            title: 'Xiaomi G30 Max standard',
            priceRaw: 335,
            currency: 'EUR',
            isNegotiable: false,
            seller: { id: 's-335', name: 'MidShop' },
          },
          {
            sourceId: 'kp',
            externalId: 'kp-cheap-269',
            url: 'https://kp.example/269',
            title: 'Xiaomi G30 Max best deal',
            priceRaw: 269,
            currency: 'EUR',
            isNegotiable: false,
            seller: { id: 's-269', name: 'Nova Tehnika' },
          },
          {
            sourceId: 'kp',
            externalId: 'kp-second-288',
            url: 'https://kp.example/288',
            title: 'Xiaomi G30 Max second deal',
            priceRaw: 288,
            currency: 'EUR',
            isNegotiable: false,
            seller: { id: 's-288', name: 'Joker' },
          },
        ];
      },
      async fetchDetails(url, externalId): Promise<NormalizedDetail> {
        inspectedIds.push(externalId);
        return {
          sourceId: 'kp',
          externalId,
          url,
          description: 'Novo neotpakovano Xiaomi G30 Max',
          imageUrls: [],
        };
      },
      async healthCheck() {
        return { sourceId: 'kp', ok: true, status: 'healthy', latencyMs: 1, checkedAt: new Date() };
      },
    };

    const mockDecisionClient: DecisionClient = {
      async createDecision(req): Promise<DecisionCallResult> {
        if ('is_relevant_machine' in req.questions) {
          return {
            answers: {
              is_relevant_machine: { type: 'noul', noul: 0.96, confidence: 0.96 },
              worth_opening_page: { type: 'noul', noul: 0.95, confidence: 0.95 },
              matched_target: {
                type: 'choice',
                choice: 'target_g30_priority',
                probabilities: { target_g30_priority: 0.98, other: 0.02 },
                confidence: 0.98,
              },
            },
            usage: { inputTokens: 100, outputTokens: 0, byModality: [] },
            modelId: 'gemini-decision-1',
            blockedBySafety: false,
          };
        }
        return {
          answers: {
            is_exact_variant: { type: 'noul', noul: 0.97, confidence: 0.97 },
            condition_fit: { type: 'score', score: 3.9, probabilities: {}, legend: {}, confidence: 0.9 },
            seller_trust: { type: 'score', score: 3.6, probabilities: {}, legend: {}, confidence: 0.7 },
            prompt_fit: { type: 'score', score: 3.9, probabilities: {}, legend: {}, confidence: 0.9 },
            has_red_flags: { type: 'noul', noul: 0.02, confidence: 0.98 },
            visible_photo_damage: { type: 'noul', noul: 0.02, confidence: 0.98 },
          },
          usage: { inputTokens: 150, outputTokens: 0, byModality: [] },
          modelId: 'gemini-decision-1',
          blockedBySafety: false,
        };
      },
    };

    const res = await runHuntScan({
      db,
      huntId: hunt.id,
      adapters: [kpAdapter],
      decisionClient: mockDecisionClient,
      generativeClient: null,
      maxStage3PerRun: 2,
    });

    // Only the 2 cheapest listings (€269, €288) should consume the Stage 3 budget, in ascending price order!
    expect(inspectedIds).toEqual(['kp-cheap-269', 'kp-second-288']);
    expect(res.runSummaries[0]?.stage3Inspected).toBe(2);
    expect(res.top5.map((o) => o.externalId)).toEqual(['kp-cheap-269', 'kp-second-288']);
  });

  it('skips adapter.sweepCategory in deep search when no categoryHints or categoryIds exist and persists discoveredByQuery', async () => {
    const hunt = await createHunt(db, {
      title: 'Deep Search No-Category Vacuum Hunt',
      userPrompt: 'Looking for Xiaomi Vacuum Cleaner G30 Max under 250 EUR',
      referencePriceEur: 340,
      goalProfile: 'best_new_deal',
      searchDepth: 'deep',
      watchUnpricedLeads: true,
      status: 'active',
      compiledRubricJson: {
        summary: 'Cordless stick vacuum Xiaomi G30 Max',
        mustHaves: ['working'],
        niceToHaves: [],
        dealBreakers: ['broken'],
        negativeKeywords: ['filter'],
        hardStretchMaxEur: 280,
      },
    });
    createdHuntIds.push(hunt.id);

    await createHuntTargets(db, [
      {
        huntId: hunt.id,
        slug: 'target_xiaomi_g30_max',
        modelName: 'Xiaomi G30 Max',
        role: 'primary',
        origin: 'prompt',
        referencePriceEur: 340,
        maxBudgetEur: 250,
        alertThreshold: 80,
        sourceQueriesJson: {
          kp: { keywords: ['Xiaomi G30 Max'] },
        },
        enabled: true,
      },
    ]);

    let sweepCalls = 0;
    const kpAdapter: SourceAdapter = {
      id: 'kp',
      name: 'Mock KP Deep No-Cat',
      type: 'classifieds',
      defaultIntervalMinutes: 45,
      capabilities: {
        requiresBrowser: false,
        supportsCategorySweep: true,
        supportsPriceFilter: true,
        hasCardThumbnails: true,
      },
      async search(): Promise<NormalizedCard[]> {
        return [
          {
            sourceId: 'kp',
            externalId: 'g30-ad-1',
            url: 'https://kp.example/g30-ad-1',
            title: 'Xiaomi G30 Max usisivac nov',
            priceRaw: 230,
            currency: 'EUR',
            isNegotiable: false,
            conditionRaw: 'Novo',
            location: 'Beograd',
          },
        ];
      },
      async sweepCategory(): Promise<NormalizedCard[]> {
        sweepCalls++;
        return [];
      },
      async fetchDetails(url, externalId): Promise<NormalizedDetail> {
        return {
          sourceId: 'kp',
          externalId,
          url,
          description: 'Nov neotpakovan Xiaomi G30 Max usisivac.',
          imageUrls: [],
        };
      },
      async healthCheck() {
        return { sourceId: 'kp', ok: true, status: 'healthy', latencyMs: 5, checkedAt: new Date() };
      },
    };

    const mockDecisionClient: DecisionClient = {
      async createDecision(req) {
        if ('is_relevant_machine' in req.questions) {
          return {
            answers: {
              is_relevant_machine: { type: 'noul', noul: 0.96, confidence: 0.96 },
              worth_opening_page: { type: 'noul', noul: 0.95, confidence: 0.95 },
              matched_target: {
                type: 'choice',
                choice: 'target_xiaomi_g30_max',
                probabilities: { target_xiaomi_g30_max: 0.98, other: 0.02 },
                confidence: 0.98,
              },
            } as Record<string, any>,
            usage: { inputTokens: 120, outputTokens: 0, byModality: [] },
            modelId: 'gemini-decision-1',
            blockedBySafety: false,
          };
        }
        return {
          answers: {
            is_exact_variant: { type: 'noul', noul: 0.97, confidence: 0.97 },
            condition_fit: { type: 'score', score: 3.9, probabilities: { '4': 0.9, '3': 0.1 }, legend: {}, confidence: 0.9 },
            seller_trust: { type: 'score', score: 3.6, probabilities: { '4': 0.6, '3': 0.4 }, legend: {}, confidence: 0.6 },
            prompt_fit: { type: 'score', score: 3.9, probabilities: { '4': 0.9, '3': 0.1 }, legend: {}, confidence: 0.9 },
            has_red_flags: { type: 'noul', noul: 0.02, confidence: 0.98 },
            visible_photo_damage: { type: 'noul', noul: 0.02, confidence: 0.98 },
          } as Record<string, any>,
          usage: { inputTokens: 200, outputTokens: 0, byModality: [] },
          modelId: 'gemini-decision-1',
          blockedBySafety: false,
        };
      },
    };

    const mockGenClient: GenerativeClient = {
      async generateStructuredJson() {
        return {
          data: {
            verdictSummary: 'New Xiaomi G30 Max well under retail price.',
            pros: ['Below budget'],
            cons: ['Verify warranty'],
          } as any,
          rawText: '{}',
          modelId: 'gemini-3.5-flash-lite',
          inputTokens: 80,
          outputTokens: 25,
        };
      },
    };

    const res = await runHuntScan({
      db,
      huntId: hunt.id,
      adapters: [kpAdapter],
      decisionClient: mockDecisionClient,
      generativeClient: mockGenClient,
    });

    expect(sweepCalls).toBe(0);
    expect(res.runSummaries[0]?.queryStats.some((s) => s.runType === 'category_sweep')).toBe(false);
    expect(res.runSummaries[0]?.queryStats.map((s) => s.query)).toEqual(['Xiaomi G30 Max']);

    const storedOffers = await listOffersByHunt(db, hunt.id);
    expect(storedOffers).toHaveLength(1);
    expect(storedOffers[0]?.discoveredByQuery).toBe('Xiaomi G30 Max');
  });

  it('auto-normalizes stale pre-median price scores at end of runHuntScan so cheaper deals cleanly outrank pre-median expensive offers', async () => {
    const hunt = await createHunt(db, {
      title: 'Xiaomi G30 Max No-Ref Median Normalization Hunt',
      userPrompt: 'Looking for Xiaomi Vacuum Cleaner G30 Max at the best price',
      referencePriceEur: null,
      goalProfile: 'best_new_deal',
      searchDepth: 'focused',
      status: 'active',
      compiledRubricJson: {
        summary: 'Xiaomi Vacuum Cleaner G30 Max cordless stick vacuum',
        mustHaves: ['working'],
        niceToHaves: ['new sealed'],
        dealBreakers: ['broken'],
        negativeKeywords: ['filter'],
      },
    });
    createdHuntIds.push(hunt.id);

    const [target] = await createHuntTargets(db, [
      {
        huntId: hunt.id,
        slug: 'target_g30_max_noref',
        modelName: 'Xiaomi Vacuum Cleaner G30 Max',
        role: 'primary',
        origin: 'prompt',
        referencePriceEur: null,
        maxBudgetEur: null,
        alertThreshold: 75,
        sourceQueriesJson: {
          kp: { keywords: ['Xiaomi G30 Max'] },
        },
        enabled: true,
      },
    ]);

    const sharedDecisionAnswers = {
      is_exact_variant: { type: 'noul', noul: 0.97, confidence: 0.97 },
      condition_fit: { type: 'score', score: 3.8, probabilities: { '4': 0.8, '3': 0.2 }, legend: {}, confidence: 0.8 },
      seller_trust: { type: 'score', score: 3.7, probabilities: { '4': 0.7, '3': 0.3 }, legend: {}, confidence: 0.7 },
      prompt_fit: { type: 'score', score: 3.8, probabilities: { '4': 0.8, '3': 0.2 }, legend: {}, confidence: 0.8 },
      has_red_flags: { type: 'noul', noul: 0.02, confidence: 0.98 },
      visible_photo_damage: { type: 'noul', noul: 0.02, confidence: 0.98 },
    };

    // Seed pre-existing expensive €388 offer previously scored with flat priceValue: 20 ("No reference price anchor")
    const { offer: stale388 } = await upsertOfferCard(db, {
      huntId: hunt.id,
      matchedTargetId: target!.id,
      sourceId: 'kp',
      externalId: 'kp-stale-388',
      fingerprint: 'fp-stale-388',
      url: 'https://kp.example/stale-388',
      title: 'Xiaomi Vacuum Cleaner G30 Max Novo',
      priceRaw: 388,
      currency: 'EUR',
      priceEur: 388,
      conditionRaw: 'Novo',
      location: 'Beograd',
      description: 'Fabricki zapakovan Xiaomi G30 Max usisivac.',
      isDeepFetched: true,
      status: 'top_ranked',
      sellerType: 'private_owner',
      sellerJson: { id: 's-388', name: 'Prodavac388', positiveReviews: 120, negativeReviews: 0 },
      modelDealScore: 77.6,
      huntUtilityScore: 77.6,
      scoreBreakdownJson: {
        priceValue: 20,
        conditionAndFit: 23.75,
        sellerTrust: 18.85,
        completenessAndRisk: 15,
        tierAdjustment: 0,
        vsMsrpPct: null,
        vsMedianPct: null,
        notes: ['No reference price anchor'],
      },
    });
    await logDecisionEvaluation(db, {
      huntId: hunt.id,
      offerId: stale388.id,
      stage: 'stage3_evaluate',
      planVersion: 1,
      modelId: 'gemini-decision-1',
      answersJson: sharedDecisionAnswers,
      inputTokens: 200,
      outputTokens: 0,
    });

    // Seed a saved offer (€300) also previously scored with "No reference price anchor" to ensure saved status is preserved
    const { offer: saved300 } = await upsertOfferCard(db, {
      huntId: hunt.id,
      matchedTargetId: target!.id,
      sourceId: 'kp',
      externalId: 'kp-saved-300',
      fingerprint: 'fp-saved-300',
      url: 'https://kp.example/saved-300',
      title: 'Xiaomi Vacuum Cleaner G30 Max Sacuvano',
      priceRaw: 300,
      currency: 'EUR',
      priceEur: 300,
      conditionRaw: 'Novo',
      location: 'Novi Sad',
      description: 'Nov neotpakovan Xiaomi G30 Max.',
      isDeepFetched: true,
      status: 'saved',
      sellerType: 'private_owner',
      sellerJson: { id: 's-300', name: 'Prodavac300', positiveReviews: 120, negativeReviews: 0 },
      modelDealScore: 77.6,
      huntUtilityScore: 77.6,
      scoreBreakdownJson: {
        priceValue: 20,
        conditionAndFit: 23.75,
        sellerTrust: 18.85,
        completenessAndRisk: 15,
        tierAdjustment: 0,
        vsMsrpPct: null,
        vsMedianPct: null,
        notes: ['No reference price anchor'],
      },
    });
    await logDecisionEvaluation(db, {
      huntId: hunt.id,
      offerId: saved300.id,
      stage: 'stage3_evaluate',
      planVersion: 1,
      modelId: 'gemini-decision-1',
      answersJson: sharedDecisionAnswers,
      inputTokens: 200,
      outputTokens: 0,
    });

    let decisionCalls = 0;

    const kpAdapter: SourceAdapter = {
      id: 'kp',
      name: 'Mock KP Median Norm',
      type: 'classifieds',
      defaultIntervalMinutes: 30,
      capabilities: {
        requiresBrowser: false,
        supportsCategorySweep: false,
        supportsPriceFilter: true,
        hasCardThumbnails: false,
      },
      async search(): Promise<NormalizedCard[]> {
        return [
          {
            sourceId: 'kp',
            externalId: 'kp-deal-280',
            url: 'https://kp.example/deal-280',
            title: 'Xiaomi Vacuum Cleaner G30 Max Novo 280',
            priceRaw: 280,
            currency: 'EUR',
            isNegotiable: false,
            conditionRaw: 'Novo',
            location: 'Beograd',
            seller: { id: 's-280', name: 'Prodavac280', positiveReviews: 120, negativeReviews: 0 },
          },
          {
            sourceId: 'kp',
            externalId: 'kp-deal-295',
            url: 'https://kp.example/deal-295',
            title: 'Xiaomi Vacuum Cleaner G30 Max Novo 295',
            priceRaw: 295,
            currency: 'EUR',
            isNegotiable: false,
            conditionRaw: 'Novo',
            location: 'Beograd',
            seller: { id: 's-295', name: 'Prodavac295', positiveReviews: 120, negativeReviews: 0 },
          },
          {
            sourceId: 'kp',
            externalId: 'kp-deal-310',
            url: 'https://kp.example/deal-310',
            title: 'Xiaomi Vacuum Cleaner G30 Max Novo 310',
            priceRaw: 310,
            currency: 'EUR',
            isNegotiable: false,
            conditionRaw: 'Novo',
            location: 'Beograd',
            seller: { id: 's-310', name: 'Prodavac310', positiveReviews: 120, negativeReviews: 0 },
          },
        ];
      },
      async fetchDetails(url, externalId): Promise<NormalizedDetail> {
        return {
          sourceId: 'kp',
          externalId,
          url,
          description: 'Nov neotpakovan Xiaomi Vacuum Cleaner G30 Max.',
          imageUrls: [],
        };
      },
      async healthCheck() {
        return { sourceId: 'kp', ok: true, status: 'healthy', latencyMs: 1, checkedAt: new Date() };
      },
    };

    const mockDecisionClient: DecisionClient = {
      async createDecision(req): Promise<DecisionCallResult> {
        decisionCalls++;
        if ('is_relevant_machine' in req.questions) {
          return {
            answers: {
              is_relevant_machine: { type: 'noul', noul: 0.96, confidence: 0.96 },
              worth_opening_page: { type: 'noul', noul: 0.95, confidence: 0.95 },
              matched_target: {
                type: 'choice',
                choice: 'target_g30_max_noref',
                probabilities: { target_g30_max_noref: 0.98, other: 0.02 },
                confidence: 0.98,
              },
            },
            usage: { inputTokens: 100, outputTokens: 0, byModality: [] },
            modelId: 'gemini-decision-1',
            blockedBySafety: false,
          };
        }
        return {
          answers: sharedDecisionAnswers as Record<string, any>,
          usage: { inputTokens: 150, outputTokens: 0, byModality: [] },
          modelId: 'gemini-decision-1',
          blockedBySafety: false,
        };
      },
    };

    const res = await runHuntScan({
      db,
      huntId: hunt.id,
      adapters: [kpAdapter],
      decisionClient: mockDecisionClient,
      generativeClient: null,
    });

    // Only Stage 2 + Stage 3B for the 3 new cards -> 0 extra AI calls for normalization!
    expect(decisionCalls).toBe(6);

    // Median across [280, 295, 300, 310, 388] is 300 EUR.
    // All cheaper deals (280, 295, 300, 310) must cleanly outrank €388!
    expect(res.top5.map((o) => o.externalId)).toEqual([
      'kp-deal-280',
      'kp-deal-295',
      'kp-saved-300',
      'kp-deal-310',
      'kp-stale-388',
    ]);

    const normalized388 = res.top5.find((o) => o.externalId === 'kp-stale-388')!;
    const normalized280 = res.top5.find((o) => o.externalId === 'kp-deal-280')!;
    const normalizedSaved = res.top5.find((o) => o.externalId === 'kp-saved-300')!;

    expect(normalizedSaved.status).toBe('saved');
    expect(normalized388.scoreBreakdownJson?.priceValue).toBeLessThan(5);
    expect(normalized388.scoreBreakdownJson?.notes).not.toContain('No reference price anchor');
    expect(normalized388.scoreBreakdownJson?.vsMedianPct).toBeGreaterThan(20);
    expect(normalized280.huntUtilityScore!).toBeGreaterThan(normalized388.huntUtilityScore!);
  });
});
