import {
  SourceRegistry,
  type HuntQueryHealthReport,
  type SourceAdapter,
} from '@product-hunt/core';
import {
  closeDb,
  eq,
  finishSourceRun,
  getDb,
  logDecisionEvaluation,
  sourceRuns,
  startSourceRun,
  updateOffer,
  upsertOfferCard,
} from '@product-hunt/db';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { createApiSourceRegistry } from './registry.js';

function createMockAdapter(id: string, name: string): SourceAdapter {
  return {
    id,
    name,
    type:
      id === 'kp'
        ? 'classifieds'
        : id === 'eponuda'
          ? 'retail_aggregator'
          : 'retail_store',
    defaultIntervalMinutes: 45,
    capabilities: {
      requiresBrowser: false,
      supportsCategorySweep: id === 'kp',
      supportsPriceFilter: true,
      hasCardThumbnails: true,
    },
    async search(input) {
      return [
        {
          sourceId: id,
          externalId: `${id}-mock-1`,
          url: `https://example.test/${id}/1`,
          title: `${input.query} Combo Test Listing`,
          priceRaw: 420,
          currency: 'EUR',
          priceEur: 420,
          isNegotiable: false,
          conditionRaw: 'Novo',
          location: 'Beograd',
          thumbnailUrl: null,
        },
      ];
    },
    async sweepCategory() {
      return [
        {
          sourceId: id,
          externalId: `${id}-sweep-1`,
          url: `https://example.test/${id}/sweep-1`,
          title: '3D stampac zatvoren hitno',
          priceRaw: 380,
          currency: 'EUR',
          priceEur: 380,
          isNegotiable: false,
          conditionRaw: 'Polovno',
          location: 'Novi Sad',
          discoveredVia: 'category_sweep',
        },
      ];
    },
    async fetchDetails(url, externalId) {
      return {
        sourceId: id,
        externalId,
        url,
        description: 'Test listing detail',
        imageUrls: [],
      };
    },
    async healthCheck() {
      return {
        sourceId: id,
        ok: true,
        status: 'healthy',
        latencyMs: 42,
        message: 'Mock healthy',
        checkedAt: new Date(),
      };
    },
  };
}

describe('@product-hunt/api endpoints', () => {
  const db = getDb();
  const registry = new SourceRegistry([
    createMockAdapter('kp', 'KupujemProdajem'),
    createMockAdapter('eponuda', 'ePonuda'),
    createMockAdapter('ananas', 'Ananas'),
    createMockAdapter('gigatron', 'Gigatron'),
  ]);
  const app = createApp({ db, registry, generativeClient: null });

  const createdHuntIds: string[] = [];
  const createdRunIds: string[] = [];

  afterAll(async () => {
    for (const huntId of createdHuntIds) {
      await app.request(`/api/hunts/${huntId}`, { method: 'DELETE' });
    }
    for (const runId of createdRunIds) {
      await db.delete(sourceRuns).where(eq(sourceRuns.id, runId));
    }
    await closeDb();
  });

  it('GET /api/health returns DB connectivity and boolean flags without leaking secrets', async () => {
    const res = await app.request('/api/health');
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      status: string;
      dbConnected: boolean;
      sources: string[];
      geminiConfigured: boolean;
      telegramConfigured: boolean;
    };
    expect(body.status).toBe('ok');
    expect(body.dbConnected).toBe(true);
    expect(body.sources).toEqual(['kp', 'eponuda', 'ananas', 'gigatron']);
    expect(typeof body.geminiConfigured).toBe('boolean');
    expect(typeof body.telegramConfigured).toBe('boolean');
    expect(JSON.stringify(body)).not.toContain('AIza');
  });

  it('supports Hunts CRUD, Targets CRUD, Offers save/reject/history, Trend, Feedback Rules, and Re-evaluation', async () => {
    // 1. Create Hunt with targets
    const createRes = await app.request('/api/hunts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'API Test 3D Printer Hunt',
        userPrompt: 'Looking for Elegoo Centauri Carbon 2 Combo around 420 EUR.',
        referencePriceEur: 499,
        goalProfile: 'best_new_deal',
        searchDepth: 'deep',
        watchUnpricedLeads: true,
        patienceLevel: 3,
        status: 'active',
        runInitialScan: false,
        targets: [
          {
            slug: 'centauri-carbon-2',
            modelName: 'Elegoo Centauri Carbon 2 Combo',
            role: 'primary',
            origin: 'prompt',
            referencePriceEur: 499,
            maxBudgetEur: 460,
            alertThreshold: 78,
            enabled: true,
          },
          {
            slug: 'bambu-p1s-combo',
            modelName: 'Bambu Lab P1S Combo',
            role: 'stretch',
            origin: 'prompt',
            referencePriceEur: 850,
            maxBudgetEur: 600,
            alertThreshold: 92,
            enabled: true,
          },
        ],
      }),
    });

    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      hunt: { id: string; title: string; planVersion: number };
      targets: Array<{ id: string; slug: string; maxBudgetEur: number | null }>;
      initialScanStarted: boolean;
    };
    createdHuntIds.push(created.hunt.id);
    expect(created.hunt.title).toBe('API Test 3D Printer Hunt');
    expect(created.targets).toHaveLength(2);
    expect(created.initialScanStarted).toBe(false);

    const huntId = created.hunt.id;
    const primaryTarget = created.targets.find(
      (t) => t.slug === 'centauri-carbon-2',
    )!;

    // 2. Seed two offers + a price drop into Postgres to test enrichment, save, reject, trend, and history
    const { offer: offer1 } = await upsertOfferCard(db, {
      huntId,
      matchedTargetId: primaryTarget.id,
      sourceId: 'kp',
      externalId: 'api-test-offer-1',
      fingerprint: 'fp-api-test-1',
      url: 'https://www.kupujemprodajem.com/test/1',
      title: 'Elegoo Centauri Carbon 2 Combo Novo',
      priceRaw: 430,
      currency: 'EUR',
      priceEur: 430,
      isNegotiable: false,
      conditionRaw: 'Novo',
      location: 'Subotica',
      sellerJson: { name: 'ShopTest', positiveReviews: 120, negativeReviews: 0 },
      isDeepFetched: true,
      status: 'top_ranked',
      modelDealScore: 86,
      huntUtilityScore: 86,
      scoreBreakdownJson: {
        priceValue: 34,
        conditionAndFit: 22,
        sellerTrust: 18,
        completenessAndRisk: 12,
        tierAdjustment: 0,
      },
      verdictSummary: 'Strong price below MSRP from a top-rated seller.',
      verdictProsJson: ['14% below MSRP', '120+ reviews'],
      verdictConsJson: [],
    });

    // Record a price drop on offer1
    await upsertOfferCard(db, {
      huntId,
      matchedTargetId: primaryTarget.id,
      sourceId: 'kp',
      externalId: 'api-test-offer-1',
      fingerprint: 'fp-api-test-1',
      url: 'https://www.kupujemprodajem.com/test/1',
      title: 'Elegoo Centauri Carbon 2 Combo Novo',
      priceRaw: 410,
      currency: 'EUR',
      priceEur: 410,
      isNegotiable: false,
    });

    const { offer: offer2 } = await upsertOfferCard(db, {
      huntId,
      matchedTargetId: primaryTarget.id,
      sourceId: 'kp',
      externalId: 'api-test-offer-2',
      fingerprint: 'fp-api-test-2',
      url: 'https://www.kupujemprodajem.com/test/2',
      title: 'Elegoo Centauri Carbon without AMS',
      priceRaw: 455,
      currency: 'EUR',
      priceEur: 455,
      isNegotiable: false,
      isDeepFetched: true,
      status: 'top_ranked',
      modelDealScore: 79,
      huntUtilityScore: 79,
    });

    // 3. GET /api/hunts lists enriched hunt
    const listRes = await app.request('/api/hunts');
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      hunts: Array<{
        id: string;
        topScore: number | null;
        top5Count: number;
        bestDeal: { priceEur: number | null } | null;
      }>;
      sourceHealth: Array<{ id: string }>;
    };
    const listed = listBody.hunts.find((h) => h.id === huntId);
    expect(listed).toBeDefined();
    expect(listed!.topScore).toBe(86);
    expect(listed!.bestDeal?.priceEur).toBe(410);
    expect(listBody.sourceHealth.map((s) => s.id)).toEqual([
      'kp',
      'eponuda',
      'ananas',
      'gigatron',
    ]);

    // 4. GET /api/hunts/:id returns full workspace payload
    const detailRes = await app.request(`/api/hunts/${huntId}`);
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as {
      hunt: { id: string };
      top5: Array<{ id: string; priceHistoryCount: number; targetRole: string | null }>;
      marketPulse: { lowestSeenEur: number | null; referencePriceEur: number | null };
    };
    expect(detail.top5.length).toBe(2);
    expect(detail.top5[0]!.id).toBe(offer1.id);
    expect(detail.top5[0]!.priceHistoryCount).toBe(2);
    expect(detail.top5[0]!.targetRole).toBe('primary');
    expect(detail.marketPulse.lowestSeenEur).toBe(410);
    expect(detail.marketPulse.referencePriceEur).toBe(499);

    // 5. GET /api/offers/:id/price-history
    const histRes = await app.request(`/api/offers/${offer1.id}/price-history`);
    expect(histRes.status).toBe(200);
    const hist = (await histRes.json()) as { history: Array<{ priceEur: number | null }> };
    expect(hist.history.map((h) => h.priceEur)).toEqual([430, 410]);

    // 6. POST /api/offers/:id/save toggles saved state
    const saveRes = await app.request(`/api/offers/${offer1.id}/save`, {
      method: 'POST',
    });
    expect(saveRes.status).toBe(200);
    const savedBody = (await saveRes.json()) as { saved: boolean; offer: { status: string } };
    expect(savedBody.saved).toBe(true);
    expect(savedBody.offer.status).toBe('saved');

    const unsaveRes = await app.request(`/api/offers/${offer1.id}/save`, {
      method: 'POST',
    });
    expect(unsaveRes.status).toBe(200);
    const unsavedBody = (await unsaveRes.json()) as { saved: boolean; offer: { status: string } };
    expect(unsavedBody.saved).toBe(false);
    expect(unsavedBody.offer.status).toBe('top_ranked');

    // 7. POST /api/offers/:id/reject with tighten_target
    const rejectRes = await app.request(`/api/offers/${offer2.id}/reject`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scope: 'tighten_target',
        targetBudgetEur: 440,
        reasonCode: 'overpriced',
      }),
    });
    expect(rejectRes.status).toBe(200);
    const rejected = (await rejectRes.json()) as {
      offer: { status: string };
      updatedTarget: { maxBudgetEur: number | null } | null;
      top5: Array<{ id: string }>;
    };
    expect(rejected.offer.status).toBe('rejected_by_user');
    expect(rejected.updatedTarget?.maxBudgetEur).toBe(440);
    expect(rejected.top5.map((o) => o.id)).toEqual([offer1.id]);

    // 8. Standalone feedback rule + toggle active
    const addRuleRes = await app.request(`/api/hunts/${huntId}/feedback-rules`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userNote: 'Must include multi-color AMS unit',
      }),
    });
    expect(addRuleRes.status).toBe(201);
    const addedRule = (await addRuleRes.json()) as {
      rule: { id: string; active: boolean; decisionQuestion: string | null };
    };
    expect(addedRule.rule.active).toBe(true);
    expect(addedRule.rule.decisionQuestion).toBeTruthy();

    const toggleRuleRes = await app.request(
      `/api/feedback-rules/${addedRule.rule.id}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ active: false }),
      },
    );
    expect(toggleRuleRes.status).toBe(200);
    const toggledRule = (await toggleRuleRes.json()) as { rule: { active: boolean } };
    expect(toggledRule.rule.active).toBe(false);

    // 9. GET /api/hunts/:id/trend
    const trendRes = await app.request(`/api/hunts/${huntId}/trend`);
    expect(trendRes.status).toBe(200);
    const trend = (await trendRes.json()) as {
      referencePriceEur: number | null;
      points: Array<{ priceEur: number }>;
      dailySeries: Array<{ date: string }>;
    };
    expect(trend.referencePriceEur).toBe(499);
    expect(trend.points.length).toBeGreaterThanOrEqual(2);
    expect(trend.dailySeries.length).toBeGreaterThanOrEqual(1);

    // 10. PATCH /api/hunts/:id increments planVersion on prompt change
    const patchRes = await app.request(`/api/hunts/${huntId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userPrompt: 'Updated prompt: Elegoo Centauri Carbon 2 Combo under 440 EUR only.',
        status: 'paused',
      }),
    });
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as {
      hunt: { planVersion: number; status: string };
    };
    expect(patched.hunt.planVersion).toBe(2);
    expect(patched.hunt.status).toBe('paused');

    // 11. Target CRUD (add, update, delete)
    const addTargetRes = await app.request(`/api/hunts/${huntId}/targets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        modelName: 'Qidi Plus 4',
        role: 'alternative',
        origin: 'discovered',
        referencePriceEur: 699,
        maxBudgetEur: 520,
      }),
    });
    expect(addTargetRes.status).toBe(201);
    const addedTarget = (await addTargetRes.json()) as { target: { id: string; slug: string } };
    expect(addedTarget.target.slug).toBe('qidi-plus-4');

    const patchTargetRes = await app.request(
      `/api/hunts/${huntId}/targets/${addedTarget.target.id}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ maxBudgetEur: 500, enabled: false }),
      },
    );
    expect(patchTargetRes.status).toBe(200);

    const delTargetRes = await app.request(
      `/api/hunts/${huntId}/targets/${addedTarget.target.id}`,
      { method: 'DELETE' },
    );
    expect(delTargetRes.status).toBe(200);

    // 12. Re-evaluate hunt
    const reevalRes = await app.request(`/api/hunts/${huntId}/reevaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reRunDecision1: false }),
    });
    expect(reevalRes.status).toBe(200);

    // 13. AI Usage aggregation scoped to this hunt
    await logDecisionEvaluation(db, {
      huntId,
      offerId: offer1.id,
      stage: 'stage3_evaluate',
      planVersion: 1,
      modelId: 'gemini-decision-1',
      answersJson: { test: true },
      inputTokens: 1500,
      outputTokens: 0,
    });

    const usageRes = await app.request(`/api/ai/usage?huntId=${huntId}`);
    expect(usageRes.status).toBe(200);
    const usage = (await usageRes.json()) as {
      decision1: { inputTokens: number; outputTokens: number };
      totals: { inputTokens: number; outputTokens: number };
    };
    expect(usage.decision1.inputTokens).toBe(1500);
    expect(usage.decision1.outputTokens).toBe(0);
    expect(usage.totals.outputTokens).toBe(0);

    // 14. Invalid UUID returns 404 cleanly
    const badRes = await app.request('/api/hunts/not-a-uuid');
    expect(badRes.status).toBe(404);
  });

  it('supports GET /api/sources, POST /api/sources/:id/health-check, and Live Query Tester', async () => {
    const listRes = await app.request('/api/sources');
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      sources: Array<{ id: string; capabilities: { supportsCategorySweep: boolean } }>;
    };
    expect(listBody.sources.map((s) => s.id)).toEqual([
      'kp',
      'eponuda',
      'ananas',
      'gigatron',
    ]);
    expect(listBody.sources[0]!.capabilities.supportsCategorySweep).toBe(true);

    const defaultRegistry = createApiSourceRegistry();
    expect(defaultRegistry.ids()).toEqual([
      'kp',
      'eponuda',
      'ananas',
      'gigatron',
      'idealo_de',
      'amazon_de',
      'kleinanzeigen',
    ]);
    expect(defaultRegistry.get('kleinanzeigen')?.type).toBe('classifieds');
    expect(defaultRegistry.get('kleinanzeigen')?.capabilities.supportsCategorySweep).toBe(true);

    const hcRes = await app.request('/api/sources/kp/health-check', {
      method: 'POST',
    });
    expect(hcRes.status).toBe(200);
    const hcBody = (await hcRes.json()) as {
      health: { ok: boolean; status: string };
      run: { id: string };
    };
    createdRunIds.push(hcBody.run.id);
    expect(hcBody.health.ok).toBe(true);
    expect(hcBody.health.status).toBe('healthy');

    const testSearchRes = await app.request('/api/sources/kp/test-query', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'search',
        query: 'Elegoo Centauri Carbon',
        maxPages: 1,
        maxResults: 10,
      }),
    });
    expect(testSearchRes.status).toBe(200);
    const testSearchBody = (await testSearchRes.json()) as {
      count: number;
      cards: Array<{ title: string }>;
    };
    expect(testSearchBody.count).toBe(1);
    expect(testSearchBody.cards[0]!.title).toContain('Elegoo Centauri Carbon');

    const testSweepRes = await app.request('/api/sources/kp/test-query', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'category_sweep',
        maxPages: 1,
        maxResults: 10,
      }),
    });
    expect(testSweepRes.status).toBe(200);
    const testSweepBody = (await testSweepRes.json()) as { count: number };
    expect(testSweepBody.count).toBe(1);
  });

  it('supports Query Health analysis, 1-click patch application, 4-source queries, and blockedPhotoHash exposure', async () => {
    const createRes = await app.request('/api/hunts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'API Query Health & Photo Hash Hunt',
        userPrompt: 'Looking for Elegoo Centauri Carbon 2 Combo across KP, ePonuda, Ananas, and Gigatron.',
        referencePriceEur: 499,
        goalProfile: 'best_new_deal',
        searchDepth: 'focused',
        watchUnpricedLeads: false,
        patienceLevel: 3,
        status: 'active',
        runInitialScan: false,
        compiledRubricJson: {
          mustHaves: ['Working condition'],
          niceToHaves: ['Warranty'],
          dealBreakers: ['Parts only'],
          negativeKeywords: ['delovi'],
        },
        targets: [
          {
            slug: 'centauri-carbon-2',
            modelName: 'Elegoo Centauri Carbon 2 Combo',
            role: 'primary',
            origin: 'prompt',
            referencePriceEur: 499,
            maxBudgetEur: 460,
            alertThreshold: 80,
            sourceQueriesJson: {
              kp: { keywords: ['3d stampac'], priceToEur: 460 },
              eponuda: { keywords: ['Elegoo Centauri Carbon'], priceToEur: 460 },
              ananas: { keywords: ['Elegoo Centauri Carbon 2 Pro EU'], priceToEur: 460 },
              gigatron: { keywords: ['Elegoo Centauri Carbon'], priceToEur: 460 },
            },
            enabled: true,
          },
        ],
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      hunt: { id: string; planVersion: number };
      targets: Array<{
        id: string;
        slug: string;
        sourceQueriesJson: Record<string, { keywords: string[] }> | null;
      }>;
    };
    const huntId = created.hunt.id;
    const target = created.targets[0]!;
    createdHuntIds.push(huntId);

    // Verify 4-source queries persisted cleanly
    expect(target.sourceQueriesJson?.ananas?.keywords).toEqual([
      'Elegoo Centauri Carbon 2 Pro EU',
    ]);
    expect(target.sourceQueriesJson?.gigatron?.keywords).toEqual([
      'Elegoo Centauri Carbon',
    ]);

    // Seed high-noise run on KP + 3 dead runs on Ananas
    const kpRun = await startSourceRun(db, {
      sourceId: 'kp',
      huntId,
      runType: 'search',
    });
    createdRunIds.push(kpRun.id);
    await finishSourceRun(db, kpRun.id, {
      status: 'success',
      cardsFound: 15,
      tier0Skipped: 10,
      stage2Triaged: 5,
      stage3Inspected: 1,
      queryStatsJson: [
        {
          targetId: target.id,
          targetSlug: target.slug,
          query: '3d stampac',
          runType: 'search',
          cardsFound: 15,
          newCards: 15,
          tier0Skipped: 10,
          stage2Rejected: 4,
          stage3Inspected: 1,
          topRejectedTerms: ['filament', 'dizna', 'ploca'],
        },
      ],
    });

    for (let i = 0; i < 3; i += 1) {
      const deadRun = await startSourceRun(db, {
        sourceId: 'ananas',
        huntId,
        runType: 'search',
      });
      createdRunIds.push(deadRun.id);
      await finishSourceRun(db, deadRun.id, {
        status: 'success',
        cardsFound: 0,
        tier0Skipped: 0,
        stage2Triaged: 0,
        stage3Inspected: 0,
        queryStatsJson: [
          {
            targetId: target.id,
            targetSlug: target.slug,
            query: 'Elegoo Centauri Carbon 2 Pro EU',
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

    // 1. GET /api/hunts/:id/query-health detects high-noise and dead queries
    const healthRes = await app.request(`/api/hunts/${huntId}/query-health`);
    expect(healthRes.status).toBe(200);
    const report = (await healthRes.json()) as HuntQueryHealthReport;
    expect(report.huntId).toBe(huntId);
    expect(report.overallHealth).toBe('needs_attention');
    expect(report.evaluatedRuns).toBe(4);

    const noisyQuery = report.queries.find(
      (q) => q.sourceId === 'kp' && q.query === '3d stampac',
    );
    expect(noisyQuery?.status).toBe('high_noise');
    expect(noisyQuery?.topNoiseTerms).toContain('filament');

    const deadQuery = report.queries.find(
      (q) => q.sourceId === 'ananas' && q.query === 'Elegoo Centauri Carbon 2 Pro EU',
    );
    expect(deadQuery?.status).toBe('dead_query');

    const addNegSuggestion = noisyQuery?.suggestions.find(
      (s) => s.kind === 'add_negative_keywords',
    );
    const tightenSuggestion = noisyQuery?.suggestions.find(
      (s) => s.kind === 'tighten_query',
    );
    expect(addNegSuggestion).toBeDefined();
    expect(tightenSuggestion).toBeDefined();

    // 2. Apply add_negative_keywords patch and verify planVersion bump
    const applyNegRes = await app.request(
      `/api/hunts/${huntId}/query-health/apply`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ suggestion: addNegSuggestion }),
      },
    );
    expect(applyNegRes.status).toBe(200);
    const applyNegBody = (await applyNegRes.json()) as {
      hunt: { planVersion: number; compiledRubricJson: { negativeKeywords: string[] } | null };
      updatedTarget: unknown;
      appliedKind: string;
    };
    expect(applyNegBody.appliedKind).toBe('add_negative_keywords');
    expect(applyNegBody.hunt.planVersion).toBe(2);
    expect(applyNegBody.hunt.compiledRubricJson?.negativeKeywords).toEqual(
      expect.arrayContaining(['delovi', 'filament', 'dizna', 'ploca']),
    );

    // 3. Apply tighten_query patch and verify planVersion bump & target update
    const applyTightenRes = await app.request(
      `/api/hunts/${huntId}/query-health/apply`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ suggestion: tightenSuggestion }),
      },
    );
    expect(applyTightenRes.status).toBe(200);
    const applyTightenBody = (await applyTightenRes.json()) as {
      hunt: { planVersion: number };
      updatedTarget: {
        sourceQueriesJson: Record<string, { keywords: string[] }> | null;
      } | null;
      appliedKind: string;
    };
    expect(applyTightenBody.appliedKind).toBe('tighten_query');
    expect(applyTightenBody.hunt.planVersion).toBe(3);
    expect(applyTightenBody.updatedTarget?.sourceQueriesJson?.kp?.keywords).toContain(
      'Elegoo Centauri Carbon 2 Combo',
    );

    // 4. Verify photoHash on offer & blockedPhotoHash on feedback rule
    const { offer: hashedOffer } = await upsertOfferCard(db, {
      huntId,
      matchedTargetId: target.id,
      sourceId: 'kp',
      externalId: 'kp-photo-hash-1',
      fingerprint: 'fp-photo-hash-1',
      url: 'https://www.kupujemprodajem.com/test/photo-hash-1',
      title: 'Suspicious Repost 3D Printer',
      priceRaw: 410,
      currency: 'EUR',
      priceEur: 410,
      isNegotiable: false,
      photoHash: '9a4f8b2c1d0e5f7a',
      isDeepFetched: true,
      status: 'top_ranked',
      modelDealScore: 82,
      huntUtilityScore: 82,
    });

    const rejectHashRes = await app.request(`/api/offers/${hashedOffer.id}/reject`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scope: 'listing_only',
        reasonCode: 'stealth_repost',
        userNote: 'Reposted spam ad',
      }),
    });
    expect(rejectHashRes.status).toBe(200);
    const rejectHashBody = (await rejectHashRes.json()) as {
      rule: { blockedPhotoHash: string | null };
    };
    expect(rejectHashBody.rule.blockedPhotoHash).toBe('9a4f8b2c1d0e5f7a');

    const detailRes = await app.request(`/api/hunts/${huntId}`);
    expect(detailRes.status).toBe(200);
    const detailBody = (await detailRes.json()) as {
      rejectedOffers: Array<{ id: string; photoHash: string | null }>;
      feedbackRules: Array<{ blockedPhotoHash: string | null }>;
    };
    expect(detailBody.rejectedOffers[0]?.photoHash).toBe('9a4f8b2c1d0e5f7a');
    expect(
      detailBody.feedbackRules.some((r) => r.blockedPhotoHash === '9a4f8b2c1d0e5f7a'),
    ).toBe(true);
  });

  it('validates, persists, updates, and enforces per-hunt enabledSources across CRUD and scan endpoints', async () => {
    // 1. Reject empty enabledSources array with 400
    const emptyRes = await app.request('/api/hunts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Invalid Empty Sources',
        userPrompt: 'Looking for Sony A6700 camera',
        enabledSources: [],
      }),
    });
    expect(emptyRes.status).toBe(400);

    // 2. Reject unknown source IDs with 400
    const unknownCreateRes = await app.request('/api/hunts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Invalid Unknown Source',
        userPrompt: 'Looking for Sony A6700 camera',
        enabledSources: ['kp', 'fake_market'],
      }),
    });
    expect(unknownCreateRes.status).toBe(400);
    const unknownCreateBody = (await unknownCreateRes.json()) as { error: string };
    expect(unknownCreateBody.error).toContain('fake_market');

    const unknownCompileRes = await app.request('/api/hunts/compile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userPrompt: 'Looking for Sony A6700 camera',
        enabledSources: ['nonexistent'],
      }),
    });
    expect(unknownCompileRes.status).toBe(400);

    // 3. Create hunt restricted to ['kp']
    const createRes = await app.request('/api/hunts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'API KP-Only Hunt',
        userPrompt: 'Looking for Sony A6700 on KP only',
        enabledSources: ['kp'],
        runInitialScan: false,
        targets: [
          {
            slug: 'sony-a6700',
            modelName: 'Sony A6700',
            role: 'primary',
            enabled: true,
          },
        ],
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      hunt: { id: string; enabledSourcesJson: string[] | null };
    };
    const huntId = created.hunt.id;
    createdHuntIds.push(huntId);
    expect(created.hunt.enabledSourcesJson).toEqual(['kp']);

    // Verify GET /api/hunts and GET /api/hunts/:id expose enabledSourcesJson
    const listRes = await app.request('/api/hunts');
    const listBody = (await listRes.json()) as {
      hunts: Array<{ id: string; enabledSourcesJson: string[] | null }>;
    };
    expect(listBody.hunts.find((h) => h.id === huntId)?.enabledSourcesJson).toEqual(['kp']);

    const detailRes = await app.request(`/api/hunts/${huntId}`);
    const detailBody = (await detailRes.json()) as {
      hunt: { enabledSourcesJson: string[] | null };
    };
    expect(detailBody.hunt.enabledSourcesJson).toEqual(['kp']);

    // 4. PATCH /api/hunts/:id rejects [] and unknown IDs with 400
    const patchEmpty = await app.request(`/api/hunts/${huntId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabledSources: [] }),
    });
    expect(patchEmpty.status).toBe(400);

    const patchUnknown = await app.request(`/api/hunts/${huntId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabledSources: ['kp', 'bogus'] }),
    });
    expect(patchUnknown.status).toBe(400);

    // 5. POST /api/hunts/:id/scan respects hunt.enabledSourcesJson using zero-card spy adapters
    const scannedSources: string[] = [];
    const makeSpyAdapter = (id: string): SourceAdapter => ({
      ...createMockAdapter(id, id),
      async search() {
        scannedSources.push(id);
        return [];
      },
      async sweepCategory() {
        scannedSources.push(`${id}:sweep`);
        return [];
      },
    });
    const spyApp = createApp({
      db,
      registry: new SourceRegistry([
        makeSpyAdapter('kp'),
        makeSpyAdapter('eponuda'),
        makeSpyAdapter('ananas'),
        makeSpyAdapter('gigatron'),
      ]),
    });

    // Reject unknown sourceIds on scan with 400
    const badScanRes = await spyApp.request(`/api/hunts/${huntId}/scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sourceIds: ['nope'] }),
    });
    expect(badScanRes.status).toBe(400);

    // Scan while hunt is ['kp'] -> ONLY kp runs
    const scanKpRes = await spyApp.request(`/api/hunts/${huntId}/scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'steady' }),
    });
    expect(scanKpRes.status).toBe(200);
    const scanKpBody = (await scanKpRes.json()) as {
      runSummaries: Array<{ sourceId: string }>;
    };
    expect(scanKpBody.runSummaries.map((r) => r.sourceId)).toEqual(['kp']);
    expect(scannedSources).toEqual(['kp']);

    // 6. Update hunt to ['kp', 'ananas'] via PATCH, scan -> ONLY kp + ananas run
    const patchSubset = await spyApp.request(`/api/hunts/${huntId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabledSources: ['kp', 'ananas'] }),
    });
    expect(patchSubset.status).toBe(200);
    const patchSubsetBody = (await patchSubset.json()) as {
      hunt: { enabledSourcesJson: string[] | null };
    };
    expect(patchSubsetBody.hunt.enabledSourcesJson).toEqual(['kp', 'ananas']);

    scannedSources.length = 0;
    const scanSubsetRes = await spyApp.request(`/api/hunts/${huntId}/scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'steady' }),
    });
    expect(scanSubsetRes.status).toBe(200);
    const scanSubsetBody = (await scanSubsetRes.json()) as {
      runSummaries: Array<{ sourceId: string }>;
    };
    expect(scanSubsetBody.runSummaries.map((r) => r.sourceId)).toEqual(['kp', 'ananas']);
    expect(scannedSources).toEqual(['kp', 'ananas']);

    // Intersected scan with sourceIds: ['ananas', 'gigatron'] -> ONLY ananas runs
    scannedSources.length = 0;
    const scanIntersectRes = await spyApp.request(`/api/hunts/${huntId}/scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'steady', sourceIds: ['ananas', 'gigatron'] }),
    });
    expect(scanIntersectRes.status).toBe(200);
    const scanIntersectBody = (await scanIntersectRes.json()) as {
      runSummaries: Array<{ sourceId: string }>;
    };
    expect(scanIntersectBody.runSummaries.map((r) => r.sourceId)).toEqual(['ananas']);
    expect(scannedSources).toEqual(['ananas']);

    // 7. Reset hunt back to null (All sources) via PATCH, scan -> all 4 run
    const patchAll = await spyApp.request(`/api/hunts/${huntId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabledSources: null }),
    });
    expect(patchAll.status).toBe(200);
    const patchAllBody = (await patchAll.json()) as {
      hunt: { enabledSourcesJson: string[] | null };
    };
    expect(patchAllBody.hunt.enabledSourcesJson).toBeNull();

    scannedSources.length = 0;
    const scanAllRes = await spyApp.request(`/api/hunts/${huntId}/scan`, {
      method: 'POST',
    });
    expect(scanAllRes.status).toBe(200);
    const scanAllBody = (await scanAllRes.json()) as {
      runSummaries: Array<{ sourceId: string }>;
    };
    expect(scanAllBody.runSummaries.map((r) => r.sourceId)).toEqual([
      'kp',
      'eponuda',
      'ananas',
      'gigatron',
    ]);
    expect(scannedSources).toEqual(['kp', 'eponuda', 'ananas', 'gigatron']);
  });

  it('persists sellerPreference, auto-reevaluates on PATCH, attaches cloneSiblings, and exposes seller/stale-price/expired metadata', async () => {
    const createRes = await app.request('/api/hunts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Seller Intelligence & Clone Grouping Hunt',
        userPrompt: 'Looking for Elegoo Centauri Carbon 2 Combo around 420 EUR.',
        referencePriceEur: 499,
        goalProfile: 'best_new_deal',
        sellerPreference: 'all',
        runInitialScan: false,
        targets: [
          {
            slug: 'centauri-carbon-2',
            modelName: 'Elegoo Centauri Carbon 2 Combo',
            role: 'primary',
            origin: 'prompt',
            referencePriceEur: 499,
            maxBudgetEur: 480,
            alertThreshold: 75,
            enabled: true,
          },
        ],
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      hunt: { id: string; sellerPreference: string };
      targets: Array<{ id: string }>;
    };
    const huntId = created.hunt.id;
    const targetId = created.targets[0]!.id;
    createdHuntIds.push(huntId);
    expect(created.hunt.sellerPreference).toBe('all');

    // Seed 4 offers: 1 private owner, 2 KP import shop clones (same photo hash + stale price disclaimer), 1 official retail
    const { offer: privateOffer } = await upsertOfferCard(db, {
      huntId,
      matchedTargetId: targetId,
      sourceId: 'kp',
      externalId: 'seller-test-private-1',
      fingerprint: 'fp-seller-private-1',
      url: 'https://www.kupujemprodajem.com/test/private-1',
      title: 'Elegoo Centauri Carbon 2 Combo licno kupljen, kao nov',
      priceRaw: 430,
      currency: 'EUR',
      priceEur: 430,
      conditionRaw: 'Kao novo',
      location: 'Beograd',
      description: 'Prodajem svoj stampac, koriscen 2 meseca, licno preuzimanje.',
      sellerJson: { name: 'Marko P.', positiveReviews: 18, negativeReviews: 0, isShop: false, city: 'Beograd' },
      photoHash: '1111222233334444',
      status: 'inspected',
    });

    const { offer: shopCloneA } = await upsertOfferCard(db, {
      huntId,
      matchedTargetId: targetId,
      sourceId: 'kp',
      externalId: 'seller-test-shop-clone-1',
      fingerprint: 'fp-seller-shop-clone-1',
      url: 'https://www.kupujemprodajem.com/test/shop-clone-1',
      title: 'Elegoo Centauri Carbon 2 Combo NOVO GARANCIJA',
      priceRaw: 395,
      currency: 'EUR',
      priceEur: 395,
      conditionRaw: 'Novo',
      location: 'Subotica',
      description: 'Novo iz Madjarske, pitajte za cenu i dostupnost pre porucivanja.',
      sellerJson: { name: 'Subotica Tehnika Shop', positiveReviews: 1450, negativeReviews: 2, isShop: true, city: 'Subotica' },
      photoHash: 'aaaa5555bbbb6666',
      status: 'inspected',
    });

    const { offer: shopCloneB } = await upsertOfferCard(db, {
      huntId,
      matchedTargetId: targetId,
      sourceId: 'kp',
      externalId: 'seller-test-shop-clone-2',
      fingerprint: 'fp-seller-shop-clone-2',
      url: 'https://www.kupujemprodajem.com/test/shop-clone-2',
      title: 'Elegoo Centauri Carbon 2 Combo NOVO GARANCIJA',
      priceRaw: 410,
      currency: 'EUR',
      priceEur: 410,
      conditionRaw: 'Novo',
      location: 'Subotica',
      description: 'Novo iz Madjarske po porudzbini, proverite cenu pre kupovine.',
      sellerJson: { name: 'HU Import 024', positiveReviews: 980, negativeReviews: 1, isShop: true, city: 'Subotica' },
      photoHash: 'aaaa5555bbbb6666',
      status: 'inspected',
    });

    const { offer: retailOffer } = await upsertOfferCard(db, {
      huntId,
      matchedTargetId: targetId,
      sourceId: 'gigatron',
      externalId: 'seller-test-retail-1',
      fingerprint: 'fp-seller-retail-1',
      url: 'https://gigatron.rs/test/retail-1',
      title: 'Elegoo Centauri Carbon 2 Combo',
      priceRaw: 465,
      currency: 'EUR',
      priceEur: 465,
      conditionRaw: 'Novo',
      location: 'Beograd',
      description: 'Zvanicna prodaja i garancija 24 meseca.',
      sellerJson: { name: 'Gigatron', isShop: true },
      photoHash: '9999888877776666',
      status: 'inspected',
    });

    for (const o of [privateOffer, shopCloneA, shopCloneB, retailOffer]) {
      await logDecisionEvaluation(db, {
        huntId,
        offerId: o.id,
        stage: 'stage3_evaluate',
        planVersion: 1,
        modelId: 'mock-decision-1',
        answersJson: {
          is_exact_variant: { noul: 0.95, confidence: 0.9 },
          condition_fit: { score: 4, confidence: 0.9 },
          seller_trust: { score: 4, confidence: 0.9 },
          prompt_fit: { score: 4, confidence: 0.9 },
          has_red_flags: { noul: 0.05, confidence: 0.9 },
          visible_photo_damage: { noul: 0.05, confidence: 0.9 },
        },
        inputTokens: 100,
        outputTokens: 0,
      });
      await updateOffer(db, o.id, {
        huntUtilityScore: 80,
        verdictSummary: 'Seeded offer verdict.',
        scoreBreakdownJson: {
          priceValue: 32,
          conditionAndFit: 20,
          sellerTrust: 16,
          completenessAndRisk: 12,
          tierAdjustment: 0,
        },
      });
    }

    // Trigger deterministic re-evaluate so classifier + clone clustering run under sellerPreference = 'all'
    const reevalRes = await app.request(`/api/hunts/${huntId}/reevaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reRunDecision1: false }),
    });
    expect(reevalRes.status).toBe(200);

    const detailAllRes = await app.request(`/api/hunts/${huntId}`);
    expect(detailAllRes.status).toBe(200);
    const detailAll = (await detailAllRes.json()) as {
      hunt: { sellerPreference: string };
      top5: Array<{
        id: string;
        sellerType: string;
        hasStalePriceWarning: boolean;
        cloneGroupId: string | null;
        isCloneRepresentative: boolean;
        cloneSiblings: Array<{ id: string; sellerType: string; priceEur: number | null }>;
      }>;
      evaluatedOffers: Array<{
        id: string;
        sellerType: string;
        hasStalePriceWarning: boolean;
        cloneSiblings: Array<{ id: string }>;
      }>;
      expiredOffers: Array<{ id: string }>;
      marketPulse: { expiredCount: number; lastLivenessCheckedAt: string | null };
    };

    expect(detailAll.hunt.sellerPreference).toBe('all');
    // Only 1 representative from the clone pair should occupy Top 5, plus private + retail = 3 offers
    expect(detailAll.top5).toHaveLength(3);
    const shopRep = detailAll.top5.find(
      (o) => o.id === shopCloneA.id || o.id === shopCloneB.id,
    );
    expect(shopRep).toBeDefined();
    expect(shopRep?.sellerType).toBe('kp_import_shop');
    expect(shopRep?.hasStalePriceWarning).toBe(true);
    expect(shopRep?.cloneGroupId).toBeTruthy();
    expect(shopRep?.isCloneRepresentative).toBe(true);
    expect(shopRep?.cloneSiblings).toHaveLength(1);
    expect(shopRep?.cloneSiblings[0]?.id).toBe(
      shopRep?.id === shopCloneA.id ? shopCloneB.id : shopCloneA.id,
    );
    expect(detailAll.expiredOffers).toEqual([]);
    expect(detailAll.marketPulse.expiredCount).toBe(0);

    // PATCH sellerPreference -> 'prefer_private' (auto re-evaluates without needing reevaluate: true!)
    const patchPreferRes = await app.request(`/api/hunts/${huntId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sellerPreference: 'prefer_private' }),
    });
    expect(patchPreferRes.status).toBe(200);
    const patchPrefer = (await patchPreferRes.json()) as {
      hunt: { sellerPreference: string };
      reevaluation: { evaluatedCount: number } | null;
    };
    expect(patchPrefer.hunt.sellerPreference).toBe('prefer_private');
    expect(patchPrefer.reevaluation).not.toBeNull();

    // PATCH sellerPreference -> 'private_only' -> ONLY private_owner remains in Top 5
    const patchPrivateRes = await app.request(`/api/hunts/${huntId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sellerPreference: 'private_only' }),
    });
    expect(patchPrivateRes.status).toBe(200);
    const detailPrivate = (await (
      await app.request(`/api/hunts/${huntId}`)
    ).json()) as {
      hunt: { sellerPreference: string };
      top5: Array<{ id: string; sellerType: string }>;
    };
    expect(detailPrivate.hunt.sellerPreference).toBe('private_only');
    expect(detailPrivate.top5.map((o) => o.id)).toEqual([privateOffer.id]);
    expect(detailPrivate.top5[0]?.sellerType).toBe('private_owner');

    // PATCH sellerPreference -> 'official_retail_only' -> ONLY official_retail remains in Top 5
    const patchRetailRes = await app.request(`/api/hunts/${huntId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sellerPreference: 'official_retail_only' }),
    });
    expect(patchRetailRes.status).toBe(200);
    const detailRetail = (await (
      await app.request(`/api/hunts/${huntId}`)
    ).json()) as {
      hunt: { sellerPreference: string };
      top5: Array<{ id: string; sellerType: string }>;
    };
    expect(detailRetail.hunt.sellerPreference).toBe('official_retail_only');
    expect(detailRetail.top5.map((o) => o.id)).toEqual([retailOffer.id]);
    expect(detailRetail.top5[0]?.sellerType).toBe('official_retail');

    // PATCH back to 'all' -> all 3 distinct representatives return to Top 5
    const patchBackRes = await app.request(`/api/hunts/${huntId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sellerPreference: 'all' }),
    });
    expect(patchBackRes.status).toBe(200);
    const detailBack = (await (
      await app.request(`/api/hunts/${huntId}`)
    ).json()) as { top5: Array<{ id: string }> };
    expect(detailBack.top5).toHaveLength(3);
  }, 30_000);

  it('POST /api/hunts/:id/check-liveness expires deleted listings, records saved price drops, and promotes #6 into Top 5', async () => {
    const livenessAdapter: SourceAdapter = {
      ...createMockAdapter('kp', 'KupujemProdajem'),
      async fetchDetails(url, externalId) {
        if (externalId === 'live-ext-1') {
          return {
            sourceId: 'kp',
            externalId,
            url,
            description: null,
            isAvailable: false,
            imageUrls: [],
            raw: { expiredReason: 'kp_deleted' },
          };
        }
        if (externalId === 'live-ext-2') {
          return {
            sourceId: 'kp',
            externalId,
            url,
            isAvailable: true,
            priceRaw: 380,
            currency: 'EUR',
            description: 'Snizena cena na 380 EUR, licno preuzimanje.',
            imageUrls: [],
          };
        }
        return {
          sourceId: 'kp',
          externalId,
          url,
          isAvailable: true,
          description: 'Still available listing',
          imageUrls: [],
        };
      },
    };

    const livenessApp = createApp({
      db,
      registry: new SourceRegistry([livenessAdapter]),
    });

    const createRes = await livenessApp.request('/api/hunts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'API Liveness Sweep Test Hunt',
        userPrompt: 'Looking for Elegoo Centauri Carbon 2 Combo under 480 EUR.',
        referencePriceEur: 499,
        goalProfile: 'best_new_deal',
        runInitialScan: false,
        targets: [
          {
            slug: 'centauri-carbon-2',
            modelName: 'Elegoo Centauri Carbon 2 Combo',
            role: 'primary',
            origin: 'prompt',
            referencePriceEur: 499,
            maxBudgetEur: 480,
            alertThreshold: 75,
            enabled: true,
          },
        ],
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      hunt: { id: string };
      targets: Array<{ id: string }>;
    };
    const huntId = created.hunt.id;
    const targetId = created.targets[0]!.id;
    createdHuntIds.push(huntId);

    // Seed 6 distinct offers (5 in Top 5 including 1 saved, plus 1 inspected #6 waiting to be promoted)
    const seededIds: string[] = [];
    const distinctHashes = [
      '0000000000000000',
      'ffffffffffffffff',
      '0f0f0f0f0f0f0f0f',
      'f0f0f0f0f0f0f0f0',
      'aaaa5555aaaa5555',
      '5555aaaa5555aaaa',
    ];
    const specs = [
      { ext: 'live-ext-1', price: 420, score: 91, status: 'top_ranked' as const, title: 'Centauri Carbon 2 #1 Deleted' },
      { ext: 'live-ext-2', price: 440, score: 88, status: 'saved' as const, title: 'Centauri Carbon 2 #2 Saved Price Drop' },
      { ext: 'live-ext-3', price: 445, score: 85, status: 'top_ranked' as const, title: 'Centauri Carbon 2 #3 Active' },
      { ext: 'live-ext-4', price: 450, score: 83, status: 'top_ranked' as const, title: 'Centauri Carbon 2 #4 Active' },
      { ext: 'live-ext-5', price: 455, score: 81, status: 'top_ranked' as const, title: 'Centauri Carbon 2 #5 Active' },
      { ext: 'live-ext-6', price: 460, score: 79, status: 'inspected' as const, title: 'Centauri Carbon 2 #6 Backup Waiting' },
    ];

    for (let i = 0; i < specs.length; i++) {
      const s = specs[i]!;
      const { offer } = await upsertOfferCard(db, {
        huntId,
        matchedTargetId: targetId,
        sourceId: 'kp',
        externalId: s.ext,
        fingerprint: `fp-${s.ext}`,
        url: `https://www.kupujemprodajem.com/test/${s.ext}`,
        title: s.title,
        priceRaw: s.price,
        currency: 'EUR',
        priceEur: s.price,
        conditionRaw: 'Kao novo',
        location: 'Beograd',
        sellerJson: { name: `Seller ${i + 1}`, positiveReviews: 15, negativeReviews: 0, isShop: false },
        photoHash: distinctHashes[i]!,
        status: s.status,
      });
      await updateOffer(db, offer.id, {
        huntUtilityScore: s.score,
        sellerType: 'private_owner',
        scoreBreakdownJson: {
          priceValue: 30,
          conditionAndFit: 20,
          sellerTrust: 16,
          completenessAndRisk: 13,
          tierAdjustment: 0,
          decisionScores: {
            isExactVariantProb: 0.95,
            conditionFitScore: 4,
            sellerTrustScore: 4,
            promptFitScore: 4,
            hasRedFlagsProb: 0.05,
            visiblePhotoDamageProb: 0.05,
          },
        },
      });
      seededIds.push(offer.id);
    }

    const sweepRes = await livenessApp.request(`/api/hunts/${huntId}/check-liveness`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ topLimit: 10 }),
    });
    expect(sweepRes.status).toBe(200);
    const sweepBody = (await sweepRes.json()) as {
      huntsChecked: number;
      offersChecked: number;
      expiredOffers: Array<{ offer: { id: string; status: string; expiredReason: string | null }; expiredReason: string }>;
      priceDrops: Array<{ offer: { id: string }; previousPriceEur: number; newPriceEur: number }>;
      savedPriceDropAlerts: Array<{ offer: { id: string }; newPriceEur: number }>;
      promotedOffers: Array<{ offer: { id: string }; newRank: number }>;
      errors: Array<unknown>;
    };

    expect(sweepBody.huntsChecked).toBe(1);
    expect(sweepBody.offersChecked).toBe(6);
    expect(sweepBody.errors).toHaveLength(0);
    expect(sweepBody.expiredOffers).toHaveLength(1);
    expect(sweepBody.expiredOffers[0]?.offer.id).toBe(seededIds[0]);
    expect(sweepBody.expiredOffers[0]?.offer.status).toBe('expired');
    expect(sweepBody.expiredOffers[0]?.expiredReason).toBe('kp_deleted');

    expect(sweepBody.priceDrops).toHaveLength(1);
    expect(sweepBody.priceDrops[0]?.offer.id).toBe(seededIds[1]);
    expect(sweepBody.priceDrops[0]?.previousPriceEur).toBe(440);
    expect(sweepBody.priceDrops[0]?.newPriceEur).toBe(380);
    expect(sweepBody.savedPriceDropAlerts).toHaveLength(1);

    // #6 backup offer should now be promoted into Top 5!
    expect(sweepBody.promotedOffers.some((p) => p.offer.id === seededIds[5])).toBe(true);

    // Verify GET /api/hunts/:id exposes expiredOffers, lastCheckedAt, expiredAt, expiredReason, and marketPulse metrics
    const detailRes = await livenessApp.request(`/api/hunts/${huntId}`);
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as {
      top5: Array<{ id: string; lastCheckedAt: string | null }>;
      expiredOffers: Array<{
        id: string;
        status: string;
        expiredAt: string | null;
        expiredReason: string | null;
        lastCheckedAt: string | null;
      }>;
      marketPulse: {
        expiredCount: number;
        lastLivenessCheckedAt: string | null;
      };
    };

    expect(detail.top5).toHaveLength(5);
    expect(detail.top5.some((o) => o.id === seededIds[0])).toBe(false);
    expect(detail.top5.some((o) => o.id === seededIds[5])).toBe(true);
    expect(detail.top5.every((o) => Boolean(o.lastCheckedAt))).toBe(true);

    expect(detail.expiredOffers).toHaveLength(1);
    expect(detail.expiredOffers[0]?.id).toBe(seededIds[0]);
    expect(detail.expiredOffers[0]?.status).toBe('expired');
    expect(detail.expiredOffers[0]?.expiredReason).toBe('kp_deleted');
    expect(detail.expiredOffers[0]?.expiredAt).toBeTruthy();
    expect(detail.expiredOffers[0]?.lastCheckedAt).toBeTruthy();

    expect(detail.marketPulse.expiredCount).toBe(1);
    expect(detail.marketPulse.lastLivenessCheckedAt).toBeTruthy();
  });

  it('POST /api/hunts/:id/stop pauses a hunt and aborts any active scan; DELETE /api/hunts/:id aborts active scan and deletes hunt', async () => {
    let releaseFirstSearch: () => void = () => {};
    let firstSearchStartedResolve: () => void = () => {};
    let secondAdapterCalled = false;

    const firstSearchStarted = new Promise<void>((resolve) => {
      firstSearchStartedResolve = resolve;
    });

    const slowKpAdapter: SourceAdapter = {
      id: 'kp',
      name: 'Slow KP',
      type: 'classifieds',
      defaultIntervalMinutes: 30,
      capabilities: {
        requiresBrowser: false,
        supportsCategorySweep: false,
        supportsPriceFilter: true,
        hasCardThumbnails: false,
      },
      async search() {
        firstSearchStartedResolve();
        await new Promise<void>((resolve) => {
          releaseFirstSearch = resolve;
          setTimeout(resolve, 2000);
        });
        return [];
      },
      async fetchDetails(url, externalId) {
        return { sourceId: 'kp', externalId, url, description: '', imageUrls: [] };
      },
      async healthCheck() {
        return { sourceId: 'kp', ok: true, status: 'healthy', latencyMs: 1, checkedAt: new Date() };
      },
    };

    const secondAdapter: SourceAdapter = {
      id: 'eponuda',
      name: 'Second ePonuda',
      type: 'retail_aggregator',
      defaultIntervalMinutes: 60,
      capabilities: {
        requiresBrowser: false,
        supportsCategorySweep: false,
        supportsPriceFilter: true,
        hasCardThumbnails: false,
      },
      async search() {
        secondAdapterCalled = true;
        return [];
      },
      async fetchDetails(url, externalId) {
        return { sourceId: 'eponuda', externalId, url, description: '', imageUrls: [] };
      },
      async healthCheck() {
        return { sourceId: 'eponuda', ok: true, status: 'healthy', latencyMs: 1, checkedAt: new Date() };
      },
    };

    const stopRegistry = new SourceRegistry();
    stopRegistry.register(slowKpAdapter);
    stopRegistry.register(secondAdapter);
    const stopApp = createApp({ registry: stopRegistry, generativeClient: null });

    // Create hunt
    const createRes = await stopApp.request('/api/hunts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Stop & Delete Test Hunt',
        userPrompt: 'Looking for Xiaomi Vacuum Cleaner G30 Max under 280 EUR',
        goalProfile: 'best_new_deal',
        searchDepth: 'focused',
        targets: [
          {
            modelName: 'Xiaomi Vacuum Cleaner G30 Max',
            role: 'primary',
            maxBudgetEur: 280,
            alertThreshold: 78,
            enabled: true,
          },
        ],
        runInitialScan: false,
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      hunt: { id: string; status: string };
      targets: Array<{ id: string; sourceQueriesJson: Record<string, { keywords: string[] }> }>;
    };
    const huntId = created.hunt.id;
    createdHuntIds.push(huntId);

    // Default target queries should include enriched short model tag
    expect(created.targets[0]?.sourceQueriesJson?.kp?.keywords).toContain('Xiaomi G30 Max');
    expect(created.targets[0]?.sourceQueriesJson?.eponuda?.keywords).toContain('Xiaomi G30 Max');

    // 1. Stop when no scan is running -> pauses hunt, scanStopped: false
    const idleStopRes = await stopApp.request(`/api/hunts/${huntId}/stop`, {
      method: 'POST',
    });
    expect(idleStopRes.status).toBe(200);
    const idleStop = (await idleStopRes.json()) as {
      hunt: { id: string; status: string };
      scanStopped: boolean;
    };
    expect(idleStop.hunt.status).toBe('paused');
    expect(idleStop.scanStopped).toBe(false);

    // Resume to active
    const resumeRes = await stopApp.request(`/api/hunts/${huntId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'active' }),
    });
    expect(resumeRes.status).toBe(200);

    // 2. Start async scan, wait until slowKpAdapter.search is running, then call POST /stop with { pauseHunt: true }
    const startScanRes = await stopApp.request(`/api/hunts/${huntId}/scan?async=1`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'steady' }),
    });
    expect(startScanRes.status).toBe(202);
    await firstSearchStarted;

    const activeStopRes = await stopApp.request(`/api/hunts/${huntId}/stop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pauseHunt: true }),
    });
    expect(activeStopRes.status).toBe(200);
    const activeStop = (await activeStopRes.json()) as {
      hunt: { id: string; status: string };
      scanStopped: boolean;
    };
    expect(activeStop.scanStopped).toBe(true);
    expect(activeStop.hunt.status).toBe('paused');

    // Release the pending mock search and wait briefly so runHuntScan settles
    releaseFirstSearch();
    await new Promise((r) => setTimeout(r, 120));
    expect(secondAdapterCalled).toBe(false);

    // 3. Delete hunt via DELETE /api/hunts/:id and verify 404 on subsequent GET
    const delRes = await stopApp.request(`/api/hunts/${huntId}`, {
      method: 'DELETE',
    });
    expect(delRes.status).toBe(200);
    const delBody = (await delRes.json()) as { deleted: boolean; id: string };
    expect(delBody.deleted).toBe(true);
    expect(delBody.id).toBe(huntId);

    const getAfterDel = await stopApp.request(`/api/hunts/${huntId}`);
    expect(getAfterDel.status).toBe(404);
  });

  it('exposes region/isEuReference on /api/sources and refreshes EU benchmarks via POST /api/hunts/:id/eu-benchmark', async () => {
    const idealoMock: SourceAdapter = {
      ...createMockAdapter('idealo_de', 'idealo.de'),
      type: 'retail_aggregator',
      async search() {
        return [
          {
            sourceId: 'idealo_de',
            externalId: '205001',
            url: 'https://www.idealo.de/preisvergleich/OffersOfProduct/205001.html',
            title: 'Xiaomi Vacuum Cleaner G30 Max',
            priceRaw: 301.9,
            currency: 'EUR',
            priceEur: 301.9,
            isNegotiable: false,
            conditionRaw: 'Neu',
            discoveredVia: 'search',
            raw: { offerCount: 14 },
          },
        ];
      },
    };
    const amazonMock: SourceAdapter = {
      ...createMockAdapter('amazon_de', 'Amazon.de'),
      type: 'retail_store',
      async search() {
        return [
          {
            sourceId: 'amazon_de',
            externalId: 'B0XIAOMI30',
            url: 'https://www.amazon.de/dp/B0XIAOMI30',
            title: 'Xiaomi Vacuum Cleaner G30 Max Akku-Staubsauger',
            priceRaw: 329,
            currency: 'EUR',
            priceEur: 329,
            isNegotiable: false,
            conditionRaw: 'Neu',
            discoveredVia: 'search',
          },
        ];
      },
    };

    const euApp = createApp({
      db,
      registry: new SourceRegistry([
        createMockAdapter('kp', 'KupujemProdajem'),
        createMockAdapter('eponuda', 'ePonuda'),
        idealoMock,
        amazonMock,
      ]),
    });

    const sourcesRes = await euApp.request('/api/sources');
    expect(sourcesRes.status).toBe(200);
    const sourcesBody = (await sourcesRes.json()) as {
      sources: Array<{ id: string; region: 'RS' | 'DE'; isEuReference: boolean }>;
    };
    const kpMeta = sourcesBody.sources.find((s) => s.id === 'kp');
    const idealoMeta = sourcesBody.sources.find((s) => s.id === 'idealo_de');
    const amazonMeta = sourcesBody.sources.find((s) => s.id === 'amazon_de');
    expect(kpMeta).toMatchObject({ region: 'RS', isEuReference: false });
    expect(idealoMeta).toMatchObject({ region: 'DE', isEuReference: true });
    expect(amazonMeta).toMatchObject({ region: 'DE', isEuReference: true });

    const createRes = await euApp.request('/api/hunts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'EU Benchmark API Hunt',
        userPrompt: 'Looking for Xiaomi Vacuum Cleaner G30 Max',
        referencePriceEur: 340,
        runInitialScan: false,
        targets: [
          {
            slug: 'xiaomi-g30-max',
            modelName: 'Xiaomi Vacuum Cleaner G30 Max',
            role: 'primary',
            referencePriceEur: 340,
            enabled: true,
          },
        ],
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      hunt: { id: string };
      targets: Array<{ id: string }>;
    };
    const huntId = created.hunt.id;
    const targetId = created.targets[0]!.id;
    createdHuntIds.push(huntId);

    // Seed a Serbian KP offer at €285 (-6% vs EU floor €301.90)
    await upsertOfferCard(db, {
      huntId,
      matchedTargetId: targetId,
      sourceId: 'kp',
      externalId: 'kp-g30-eu-cmp',
      fingerprint: 'fp-g30-eu-cmp',
      url: 'https://www.kupujemprodajem.com/test/g30-eu-cmp',
      title: 'Xiaomi G30 Max Novo',
      priceRaw: 285,
      currency: 'EUR',
      priceEur: 285,
      status: 'top_ranked',
      modelDealScore: 90,
      huntUtilityScore: 90,
    });

    const benchRes = await euApp.request(`/api/hunts/${huntId}/eu-benchmark`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ forceRefresh: true }),
    });
    expect(benchRes.status).toBe(200);
    const benchBody = (await benchRes.json()) as {
      refreshed: boolean;
      primarySnapshot: {
        lowestEur: number;
        idealoLowEur: number;
        amazonLowEur: number;
        offers: Array<{ sourceId: string }>;
      };
    };
    expect(benchBody.refreshed).toBe(true);
    expect(benchBody.primarySnapshot.lowestEur).toBe(301.9);
    expect(benchBody.primarySnapshot.idealoLowEur).toBe(301.9);
    expect(benchBody.primarySnapshot.amazonLowEur).toBe(329);

    const detailRes = await euApp.request(`/api/hunts/${huntId}`);
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as {
      hunt: { euBenchmarkJson: { lowestEur: number } | null };
      top5: Array<{ euFloorEur: number | null; vsEuPct: number | null }>;
      marketPulse: {
        euFloorEur: number | null;
        idealoLowEur: number | null;
        amazonLowEur: number | null;
        euFetchedAt: string | null;
      };
    };
    expect(detail.hunt.euBenchmarkJson?.lowestEur).toBe(301.9);
    expect(detail.marketPulse.euFloorEur).toBe(301.9);
    expect(detail.marketPulse.idealoLowEur).toBe(301.9);
    expect(detail.marketPulse.amazonLowEur).toBe(329);
    expect(detail.marketPulse.euFetchedAt).toBeTruthy();
    expect(detail.top5[0]?.euFloorEur).toBe(301.9);
    expect(detail.top5[0]?.vsEuPct).toBeCloseTo(-5.6, 1);

    const listRes = await euApp.request('/api/hunts');
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      hunts: Array<{
        id: string;
        euFloorEur: number | null;
        bestDeal: { vsEuPct: number | null } | null;
      }>;
    };
    const listed = listBody.hunts.find((h) => h.id === huntId);
    expect(listed?.euFloorEur).toBe(301.9);
    expect(listed?.bestDeal?.vsEuPct).toBeCloseTo(-5.6, 1);
  });
});
