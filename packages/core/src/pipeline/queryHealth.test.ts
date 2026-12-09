import {
  closeDb,
  createHunt,
  createHuntTargets,
  deleteHunt,
  finishSourceRun,
  getDb,
  getHuntWithTargets,
  listRecentSourceRunsByHunt,
  startSourceRun,
  type Database,
} from '@product-hunt/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DecisionCallResult, DecisionClient } from '../ai/decisionClient.js';
import type { GenerativeClient } from '../ai/generativeClient.js';
import type { NormalizedCard, NormalizedDetail, SourceAdapter } from '../sources/types.js';
import {
  analyzeHuntQueryHealth,
  applyQueryHealthSuggestion,
  extractTopRejectedTerms,
} from './queryHealth.js';
import { resolveTargetQueriesForAdapter, runHuntScan } from './runHuntScan.js';

describe('extractTopRejectedTerms', () => {
  it('extracts recurring non-target noise tokens while ignoring Serbian stopwords and target model terms', () => {
    const terms = extractTopRejectedTerms(
      [
        'PLA Filament 1kg za Elegoo Centauri novo',
        'PETG Filament 1kg crni za 3D stampac',
        'Mlaznica 0.4mm mesing za Elegoo Centauri',
        'Mlaznica 0.6mm celicna za stampac',
        'Hotend mlaznica za Centauri Carbon',
        'Silikonska carapa za hotend',
      ],
      ['Elegoo Centauri Carbon 2 Combo', 'elegoo centauri'],
      5,
    );

    expect(terms[0]).toBe('mlaznica');
    expect(terms).toContain('filament');
    expect(terms).toContain('hotend');
    expect(terms).not.toContain('elegoo');
    expect(terms).not.toContain('centauri');
    expect(terms).not.toContain('novo');
  });
});

describe('Query Health analysis, telemetry, suggestions & generalized retail adapters (live Postgres)', () => {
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

  it('detects high-noise (>85%) and dead (0 cards across 3+ runs) queries, generates suggestions, and applies them atomically', async () => {
    const hunt = await createHunt(db, {
      title: 'Query Health Test Hunt',
      userPrompt: 'Looking for Elegoo Centauri Carbon 2 Combo under 470 EUR',
      referencePriceEur: 499,
      goalProfile: 'best_new_deal',
      searchDepth: 'focused',
      status: 'active',
      planVersion: 1,
      compiledRubricJson: {
        summary: 'CoreXY 3D printer',
        mustHaves: ['enclosed'],
        niceToHaves: [],
        dealBreakers: ['broken'],
        negativeKeywords: ['filament'],
        hardStretchMaxEur: 500,
      },
    });
    createdHuntIds.push(hunt.id);

    const [target] = await createHuntTargets(db, [
      {
        huntId: hunt.id,
        slug: 'target_centauri',
        modelName: 'Elegoo Centauri Carbon 2 Combo',
        role: 'primary',
        referencePriceEur: 499,
        maxBudgetEur: 470,
        alertThreshold: 78,
        sourceQueriesJson: {
          kp: {
            keywords: ['elegoo', 'elegoo centauri carbon 2 combo eu'],
            priceToEur: 470,
          },
          eponuda: {
            keywords: ['Elegoo Centauri Carbon 2'],
          },
        },
        enabled: true,
      },
    ]);

    // Seed 3 historical source runs:
    // - "elegoo" on kp: noisy (20 cards/run -> 18 tier0Skipped + 1 stage2Rejected + 1 stage3Inspected = 95% noise)
    // - "elegoo centauri carbon 2 combo eu" on kp: dead (0 cards across 3 runs)
    // - "Elegoo Centauri Carbon 2" on eponuda: healthy (4 cards/run -> 0 skipped, 2 inspected)
    for (let i = 0; i < 3; i++) {
      const kpRun = await startSourceRun(db, {
        sourceId: 'kp',
        huntId: hunt.id,
        runType: 'search',
      });
      await finishSourceRun(db, kpRun.id, {
        status: 'success',
        cardsFound: 20,
        tier0Skipped: 18,
        stage2Triaged: 2,
        stage3Inspected: 1,
        queryStatsJson: [
          {
            targetId: target!.id,
            targetSlug: target!.slug,
            query: 'elegoo',
            runType: 'search',
            cardsFound: 20,
            newCards: 20,
            tier0Skipped: 18,
            stage2Rejected: 1,
            stage3Inspected: 1,
            topRejectedTerms: ['mars', 'saturn', 'smola', 'filament'],
          },
          {
            targetId: target!.id,
            targetSlug: target!.slug,
            query: 'elegoo centauri carbon 2 combo eu',
            runType: 'search',
            cardsFound: 0,
            newCards: 0,
            tier0Skipped: 0,
            stage2Rejected: 0,
            stage3Inspected: 0,
            topRejectedTerms: [],
          },
        ],
      });

      const epRun = await startSourceRun(db, {
        sourceId: 'eponuda',
        huntId: hunt.id,
        runType: 'search',
      });
      await finishSourceRun(db, epRun.id, {
        status: 'success',
        cardsFound: 4,
        tier0Skipped: 0,
        stage2Triaged: 2,
        stage3Inspected: 2,
        queryStatsJson: [
          {
            targetId: target!.id,
            targetSlug: target!.slug,
            query: 'Elegoo Centauri Carbon 2',
            runType: 'search',
            cardsFound: 4,
            newCards: 4,
            tier0Skipped: 0,
            stage2Rejected: 1,
            stage3Inspected: 3,
            topRejectedTerms: [],
          },
        ],
      });
    }

    const report = await analyzeHuntQueryHealth({ db, huntId: hunt.id });
    expect(report.evaluatedRuns).toBe(6);
    expect(report.overallHealth).toBe('needs_attention');
    expect(report.queries).toHaveLength(3);

    const deadItem = report.queries.find(
      (q) => q.query === 'elegoo centauri carbon 2 combo eu',
    );
    expect(deadItem?.status).toBe('dead_query');
    expect(deadItem?.runsCount).toBe(3);
    expect(deadItem?.totalCards).toBe(0);
    expect(deadItem?.suggestions.some((s) => s.kind === 'disable_query')).toBe(true);
    expect(deadItem?.suggestions.some((s) => s.kind === 'tighten_query')).toBe(true);

    const noisyItem = report.queries.find((q) => q.query === 'elegoo');
    expect(noisyItem?.status).toBe('high_noise');
    expect(noisyItem?.noiseRatio).toBeGreaterThanOrEqual(0.85);
    expect(noisyItem?.topNoiseTerms).toContain('mars');
    expect(noisyItem?.topNoiseTerms).toContain('saturn');
    expect(noisyItem?.topNoiseTerms).toContain('smola');

    const addNegSug = noisyItem?.suggestions.find(
      (s) => s.kind === 'add_negative_keywords',
    );
    expect(addNegSug).toBeDefined();
    if (addNegSug?.patch.kind === 'add_negative_keywords') {
      // "filament" is already in negativeKeywords so only NEW noise terms are proposed
      expect(addNegSug.patch.negativeKeywordsToAdd).not.toContain('filament');
      expect(addNegSug.patch.negativeKeywordsToAdd).toContain('mars');
      expect(addNegSug.patch.negativeKeywordsToAdd).toContain('saturn');
    }

    const tightenSug = noisyItem?.suggestions.find(
      (s) => s.kind === 'tighten_query',
    );
    expect(tightenSug).toBeDefined();

    const priceFilterSug = noisyItem?.suggestions.find(
      (s) => s.kind === 'narrow_price_filter',
    );
    expect(priceFilterSug).toBeDefined();

    const healthyItem = report.queries.find(
      (q) => q.query === 'Elegoo Centauri Carbon 2',
    );
    expect(healthyItem?.status).toBe('healthy');
    expect(healthyItem?.suggestions).toHaveLength(0);

    // Optional AI suggestion rewrite path
    const mockGen: GenerativeClient = {
      async generateStructuredJson() {
        return {
          data: {
            rewrittenQuery: 'elegoo centauri carbon',
            negativeKeywordsToAdd: ['resin'],
            reason: 'Targets Centauri series specifically without Mars/Saturn resin hits.',
          } as any,
          rawText: '{}',
          modelId: 'gemini-3.5-flash-lite',
          inputTokens: 120,
          outputTokens: 35,
        };
      },
    };
    const aiReport = await analyzeHuntQueryHealth({
      db,
      huntId: hunt.id,
      useAiSuggestions: true,
      generativeClient: mockGen,
    });
    const aiNoisy = aiReport.queries.find((q) => q.query === 'elegoo');
    const aiTighten = aiNoisy?.suggestions.find((s) => s.kind === 'tighten_query');
    expect(aiTighten?.patch.kind === 'tighten_query' && aiTighten.patch.newQuery).toBe(
      'elegoo centauri carbon',
    );

    // Apply suggestions atomically and verify DB mutations + planVersion increments!
    const res1 = await applyQueryHealthSuggestion({
      db,
      huntId: hunt.id,
      suggestion: addNegSug!,
    });
    expect(res1.hunt.planVersion).toBe(2);
    expect(res1.hunt.compiledRubricJson?.negativeKeywords).toContain('mars');
    expect(res1.hunt.compiledRubricJson?.negativeKeywords).toContain('saturn');

    const res2 = await applyQueryHealthSuggestion({
      db,
      huntId: hunt.id,
      suggestion: aiTighten!,
    });
    expect(res2.hunt.planVersion).toBe(3);
    expect(res2.updatedTarget?.sourceQueriesJson?.kp?.keywords).toContain(
      'elegoo centauri carbon',
    );
    expect(res2.updatedTarget?.sourceQueriesJson?.kp?.keywords).not.toContain('elegoo');

    const res3 = await applyQueryHealthSuggestion({
      db,
      huntId: hunt.id,
      suggestion: priceFilterSug!,
    });
    expect(res3.hunt.planVersion).toBe(4);
    expect(res3.updatedTarget?.sourceQueriesJson?.kp?.priceFromEur).toBeGreaterThan(50);

    const disableSug = deadItem!.suggestions.find((s) => s.kind === 'disable_query')!;
    const res4 = await applyQueryHealthSuggestion({
      db,
      huntId: hunt.id,
      suggestion: disableSug,
    });
    expect(res4.hunt.planVersion).toBe(5);
    expect(res4.updatedTarget?.sourceQueriesJson?.kp?.keywords).not.toContain(
      'elegoo centauri carbon 2 combo eu',
    );

    const reloaded = await getHuntWithTargets(db, hunt.id);
    expect(reloaded?.planVersion).toBe(5);
    expect(reloaded?.targets[0]?.sourceQueriesJson?.kp?.keywords).toEqual([
      'elegoo centauri carbon',
    ]);
  });

  it('records per-query telemetry in runHuntScan and executes generalized retail adapters (ananas/gigatron) with graceful fallback', async () => {
    const hunt = await createHunt(db, {
      title: 'Multi-Adapter Telemetry Test Hunt',
      userPrompt: 'Elegoo Centauri Carbon 2 Combo',
      referencePriceEur: 499,
      goalProfile: 'best_new_deal',
      searchDepth: 'focused',
      status: 'active',
      compiledRubricJson: {
        summary: 'CoreXY printer',
        mustHaves: ['working'],
        niceToHaves: [],
        dealBreakers: [],
        negativeKeywords: ['filament', 'mlaznica'],
        hardStretchMaxEur: 550,
      },
    });
    createdHuntIds.push(hunt.id);

    // Intentionally omit `ananas` and `gigatron` keys to verify graceful fallback!
    const [target] = await createHuntTargets(db, [
      {
        huntId: hunt.id,
        slug: 'target_centauri',
        modelName: 'Elegoo Centauri Carbon 2 Combo',
        role: 'primary',
        referencePriceEur: 499,
        maxBudgetEur: 480,
        alertThreshold: 78,
        sourceQueriesJson: {
          eponuda: { keywords: ['Elegoo Centauri Carbon 2'] },
        },
        enabled: true,
      },
    ]);

    const ananasQueriesCalled: string[] = [];
    const gigatronQueriesCalled: string[] = [];

    const makeRetailAdapter = (
      id: string,
      calledList: string[],
      cards: NormalizedCard[],
    ): SourceAdapter => ({
      id,
      name: id,
      type: 'retail_store',
      defaultIntervalMinutes: 180,
      capabilities: {
        requiresBrowser: false,
        supportsCategorySweep: false,
        supportsPriceFilter: true,
        hasCardThumbnails: true,
      },
      async search(input) {
        calledList.push(input.query);
        return cards;
      },
      async fetchDetails(url, externalId): Promise<NormalizedDetail> {
        return {
          sourceId: id,
          externalId,
          url,
          description: 'Brand new retail unit with 2-year warranty',
          imageUrls: [],
        };
      },
      async healthCheck() {
        return { sourceId: id, ok: true, status: 'healthy', latencyMs: 10, checkedAt: new Date() };
      },
    });

    const ananasAdapter = makeRetailAdapter('ananas', ananasQueriesCalled, [
      {
        sourceId: 'ananas',
        externalId: 'an-1',
        url: 'https://ananas.rs/p/an-1',
        title: 'PLA Filament za Elegoo Centauri',
        priceRaw: 20,
        currency: 'EUR',
        isNegotiable: false,
      },
      {
        sourceId: 'ananas',
        externalId: 'an-2',
        url: 'https://ananas.rs/p/an-2',
        title: 'Elegoo Centauri Carbon 2 Combo',
        priceRaw: 459,
        currency: 'EUR',
        isNegotiable: false,
      },
    ]);

    const gigatronAdapter = makeRetailAdapter('gigatron', gigatronQueriesCalled, []);

    // Verify fallback resolution helper directly
    expect(resolveTargetQueriesForAdapter(target!, ananasAdapter).keywords).toEqual([
      'Elegoo Centauri Carbon 2',
    ]);

    const mockDecisionClient: DecisionClient = {
      async createDecision(req): Promise<DecisionCallResult> {
        if ('is_relevant_machine' in req.questions) {
          return {
            answers: {
              is_relevant_machine: { type: 'noul', noul: 0.96, confidence: 0.96 },
              worth_opening_page: { type: 'noul', noul: 0.9, confidence: 0.9 },
              matched_target: {
                type: 'choice',
                choice: 'target_centauri',
                probabilities: { target_centauri: 0.97, other: 0.03 },
                confidence: 0.97,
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
            condition_fit: { type: 'score', score: 4, probabilities: {}, legend: {}, confidence: 0.95 },
            seller_trust: { type: 'score', score: 4, probabilities: {}, legend: {}, confidence: 0.95 },
            prompt_fit: { type: 'score', score: 4, probabilities: {}, legend: {}, confidence: 0.95 },
            has_red_flags: { type: 'noul', noul: 0.01, confidence: 0.99 },
            visible_photo_damage: { type: 'noul', noul: 0.01, confidence: 0.99 },
          },
          usage: { inputTokens: 200, outputTokens: 0, byModality: [] },
          modelId: 'gemini-decision-1',
          blockedBySafety: false,
        };
      },
    };

    const scanRes = await runHuntScan({
      db,
      huntId: hunt.id,
      adapters: [ananasAdapter, gigatronAdapter],
      decisionClient: mockDecisionClient,
      generativeClient: null,
    });

    expect(ananasQueriesCalled).toEqual(['Elegoo Centauri Carbon 2']);
    expect(gigatronQueriesCalled).toEqual(['Elegoo Centauri Carbon 2']);
    expect(scanRes.runSummaries).toHaveLength(2);

    const ananasSummary = scanRes.runSummaries.find((s) => s.sourceId === 'ananas');
    expect(ananasSummary?.queryStats).toHaveLength(1);
    expect(ananasSummary?.queryStats[0]?.cardsFound).toBe(2);
    expect(ananasSummary?.queryStats[0]?.tier0Skipped).toBe(1);
    expect(ananasSummary?.queryStats[0]?.stage3Inspected).toBe(1);
    expect(ananasSummary?.queryStats[0]?.topRejectedTerms).toContain('filament');

    const storedRuns = await listRecentSourceRunsByHunt(db, hunt.id, 10);
    const storedAnanasRun = storedRuns.find((r) => r.sourceId === 'ananas');
    expect(storedAnanasRun?.queryStatsJson?.[0]?.query).toBe(
      'Elegoo Centauri Carbon 2',
    );
    const storedGigatronRun = storedRuns.find((r) => r.sourceId === 'gigatron');
    expect(storedGigatronRun?.queryStatsJson?.[0]?.cardsFound).toBe(0);
  });

  it('analyzeHuntQueryHealth ignores sources excluded by hunt.enabledSourcesJson', async () => {
    const hunt = await createHunt(db, {
      title: 'Scoped Query Health Hunt',
      userPrompt: 'Looking for Sony A6700 on KP only',
      goalProfile: 'like_new_open_box',
      searchDepth: 'focused',
      enabledSourcesJson: ['kp'],
      status: 'active',
    });
    createdHuntIds.push(hunt.id);

    const [target] = await createHuntTargets(db, [
      {
        huntId: hunt.id,
        slug: 'target_a6700',
        modelName: 'Sony A6700',
        role: 'primary',
        sourceQueriesJson: {
          kp: { keywords: ['sony a6700'] },
          ananas: { keywords: ['Sony A6700 NonExistent'] },
        },
        enabled: true,
      },
    ]);

    // Seed healthy KP run + 3 dead runs on excluded source "ananas"
    const kpRun = await startSourceRun(db, {
      sourceId: 'kp',
      huntId: hunt.id,
      runType: 'search',
    });
    await finishSourceRun(db, kpRun.id, {
      status: 'success',
      cardsFound: 6,
      tier0Skipped: 1,
      stage2Triaged: 5,
      stage3Inspected: 4,
      queryStatsJson: [
        {
          targetId: target!.id,
          targetSlug: target!.slug,
          query: 'sony a6700',
          runType: 'search',
          cardsFound: 6,
          newCards: 6,
          tier0Skipped: 1,
          stage2Rejected: 1,
          stage3Inspected: 4,
          topRejectedTerms: [],
        },
      ],
    });

    for (let i = 0; i < 3; i++) {
      const excludedRun = await startSourceRun(db, {
        sourceId: 'ananas',
        huntId: hunt.id,
        runType: 'search',
      });
      await finishSourceRun(db, excludedRun.id, {
        status: 'success',
        cardsFound: 0,
        tier0Skipped: 0,
        stage2Triaged: 0,
        stage3Inspected: 0,
        queryStatsJson: [
          {
            targetId: target!.id,
            targetSlug: target!.slug,
            query: 'Sony A6700 NonExistent',
            runType: 'search',
            cardsFound: 0,
            newCards: 0,
            tier0Skipped: 0,
            stage2Rejected: 0,
            stage3Inspected: 0,
            topRejectedTerms: [],
          },
        ],
      });
    }

    const report = await analyzeHuntQueryHealth({ db, huntId: hunt.id });
    expect(report.evaluatedRuns).toBe(1);
    expect(report.overallHealth).toBe('healthy');
    expect(report.queries).toHaveLength(1);
    expect(report.queries[0]?.sourceId).toBe('kp');
    expect(report.queries.some((q) => q.sourceId === 'ananas')).toBe(false);
  });
});
