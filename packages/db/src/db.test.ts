import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  createDb,
  createFeedbackRule,
  createHunt,
  createHuntTarget,
  createHuntTargets,
  decisionEvaluations,
  deleteHunt,
  deleteHuntTarget,
  eq,
  exchangeRates,
  feedbackRules,
  finishSourceRun,
  getBlockedFingerprintsAndSellers,
  getBlockedSignalsForHunt,
  getExchangeRate,
  getHuntById,
  getHuntWithTargets,
  getOfferById,
  getSourceCursor,
  getTokenUsageSummary,
  huntTargets,
  inArray,
  listActiveFeedbackRules,
  listEvaluationsForOffer,
  listHunts,
  listOfferPriceHistory,
  listOfferPhotoHashesByHunt,
  listOffersByHunt,
  listOffersForLivenessSweep,
  listRecentSourceRuns,
  listRecentSourceRunsByHunt,
  listTopRankedOffers,
  logDecisionEvaluation,
  offerPriceHistory,
  offers,
  runMigrations,
  setFeedbackRuleActive,
  sourceCursors,
  sourceRuns,
  startSourceRun,
  updateHunt,
  updateHuntTarget,
  updateOffer,
  upsertExchangeRate,
  upsertOfferCard,
  upsertSourceCursor,
  type DbConnection,
} from './index.js';

describe('@product-hunt/db integration tests', () => {
  let conn: DbConnection;
  const createdHuntIds: string[] = [];
  const createdSourceRunIds: string[] = [];
  const createdCurrencyPairs: string[] = [];

  beforeAll(async () => {
    await runMigrations();
    conn = createDb();
  });

  afterEach(async () => {
    if (createdHuntIds.length > 0) {
      for (const id of createdHuntIds.splice(0)) {
        await deleteHunt(conn.db, id);
      }
    }
    if (createdSourceRunIds.length > 0) {
      await conn.db
        .delete(sourceRuns)
        .where(inArray(sourceRuns.id, createdSourceRunIds.splice(0)));
    }
    if (createdCurrencyPairs.length > 0) {
      await conn.db
        .delete(exchangeRates)
        .where(inArray(exchangeRates.currencyPair, createdCurrencyPairs.splice(0)));
    }
  });

  afterAll(async () => {
    await conn.close();
  });

  async function seedHunt(title = 'Test 3D Printer Hunt') {
    const hunt = await createHunt(conn.db, {
      title,
      userPrompt: 'Looking for Elegoo Centauri Carbon 2 Combo around 420 EUR',
      officialUrl: 'https://www.elegoo.com/products/centauri-carbon-2',
      referencePriceEur: 499.99,
      goalProfile: 'best_new_deal',
      searchDepth: 'deep',
      watchUnpricedLeads: true,
      patienceLevel: 4,
      status: 'active',
      compiledRubricJson: {
        summary: 'Enclosed multi-color CoreXY 3D printer',
        mustHaves: ['enclosed frame', 'multi-color unit'],
        niceToHaves: ['local warranty'],
        dealBreakers: ['broken for parts'],
        negativeKeywords: ['filament', 'nozzle', 'mlaznica'],
        hardStretchMaxEur: 600,
      },
    });
    createdHuntIds.push(hunt.id);
    return hunt;
  }

  it('creates, reads, updates, and lists hunts with typed JSONB and numeric values', async () => {
    const hunt = await seedHunt('Hunt CRUD Verification');

    expect(hunt.id).toBeTruthy();
    expect(hunt.referencePriceEur).toBe(499.99);
    expect(hunt.watchUnpricedLeads).toBe(true);
    expect(hunt.compiledRubricJson?.mustHaves).toEqual([
      'enclosed frame',
      'multi-color unit',
    ]);

    const fetched = await getHuntById(conn.db, hunt.id);
    expect(fetched?.title).toBe('Hunt CRUD Verification');

    const updated = await updateHunt(conn.db, hunt.id, {
      status: 'paused',
      planVersion: 2,
    });
    expect(updated?.status).toBe('paused');
    expect(updated?.planVersion).toBe(2);

    const pausedHunts = await listHunts(conn.db, { statuses: ['paused'] });
    expect(pausedHunts.some((h) => h.id === hunt.id)).toBe(true);
  });

  it('enforces unique (hunt_id, slug) on hunt_targets and supports relational queries', async () => {
    const hunt = await seedHunt();

    const targets = await createHuntTargets(conn.db, [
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
          kp: {
            keywords: ['elegoo centauri carbon', 'centauri carbon 2'],
            negativeKeywords: ['filament', 'nozzle'],
            priceToEur: 470,
          },
          eponuda: {
            keywords: ['Elegoo Centauri Carbon 2'],
          },
        },
      },
      {
        huntId: hunt.id,
        slug: 'target_bambu_p2s',
        modelName: 'Bambu Lab P2S Combo',
        role: 'stretch',
        origin: 'prompt',
        referencePriceEur: 850,
        maxBudgetEur: 600,
        alertThreshold: 92,
      },
    ]);

    expect(targets).toHaveLength(2);

    const withTargets = await getHuntWithTargets(conn.db, hunt.id);
    expect(withTargets?.targets).toHaveLength(2);
    expect(withTargets?.targets[0]?.sourceQueriesJson?.kp?.keywords).toContain(
      'elegoo centauri carbon',
    );

    await expect(
      createHuntTarget(conn.db, {
        huntId: hunt.id,
        slug: 'target_centauri_carbon_2',
        modelName: 'Duplicate Slug',
      }),
    ).rejects.toThrow();
  });

  it('upserts offers, tracks price history on drops, enforces unique external IDs, and ranks top 5', async () => {
    const hunt = await seedHunt();
    const target = await createHuntTarget(conn.db, {
      huntId: hunt.id,
      slug: 'target_primary',
      modelName: 'Elegoo Centauri Carbon 2 Combo',
      role: 'primary',
    });

    // 1. Initial insert
    const first = await upsertOfferCard(conn.db, {
      huntId: hunt.id,
      matchedTargetId: target.id,
      sourceId: 'kp',
      externalId: 'kp-10001',
      fingerprint: 'fp-seller1-centauri',
      url: 'https://www.kupujemprodajem.com/oglasi/10001',
      title: 'Elegoo Centauri Carbon 2 Combo novo',
      priceRaw: 460,
      currency: 'EUR',
      priceEur: 460,
      conditionRaw: 'Novo',
      location: 'Novi Sad',
      sellerJson: {
        name: 'Marko3D',
        positiveReviews: 120,
        negativeReviews: 0,
        city: 'Novi Sad',
      },
    });

    expect(first.isNew).toBe(true);
    expect(first.priceChanged).toBe(false);
    expect(first.priceDropped).toBe(false);

    // 2. Same price re-upsert -> no extra history row
    const second = await upsertOfferCard(conn.db, {
      huntId: hunt.id,
      sourceId: 'kp',
      externalId: 'kp-10001',
      fingerprint: 'fp-seller1-centauri',
      url: 'https://www.kupujemprodajem.com/oglasi/10001',
      title: 'Elegoo Centauri Carbon 2 Combo novo',
      priceRaw: 460,
      currency: 'EUR',
      priceEur: 460,
    });
    expect(second.isNew).toBe(false);
    expect(second.priceChanged).toBe(false);

    // 3. Price drop -> appends price history row
    const dropped = await upsertOfferCard(conn.db, {
      huntId: hunt.id,
      sourceId: 'kp',
      externalId: 'kp-10001',
      fingerprint: 'fp-seller1-centauri',
      url: 'https://www.kupujemprodajem.com/oglasi/10001',
      title: 'Elegoo Centauri Carbon 2 Combo novo - snizeno',
      priceRaw: 415.5,
      currency: 'EUR',
      priceEur: 415.5,
    });
    expect(dropped.isNew).toBe(false);
    expect(dropped.priceChanged).toBe(true);
    expect(dropped.priceDropped).toBe(true);
    expect(dropped.previousPriceEur).toBe(460);
    expect(dropped.offer.priceEur).toBe(415.5);

    const history = await listOfferPriceHistory(conn.db, first.offer.id);
    expect(history).toHaveLength(2);
    expect(history[0]?.priceEur).toBe(460);
    expect(history[1]?.priceEur).toBe(415.5);

    // 4. Direct duplicate insert fails unique index
    await expect(
      conn.db.insert(offers).values({
        huntId: hunt.id,
        sourceId: 'kp',
        externalId: 'kp-10001',
        fingerprint: 'fp-dup',
        url: 'https://example.com/dup',
        title: 'Duplicate',
      }),
    ).rejects.toThrow();

    // 5. Ranking & target ON DELETE SET NULL
    const offer2 = await upsertOfferCard(conn.db, {
      huntId: hunt.id,
      matchedTargetId: target.id,
      sourceId: 'eponuda',
      externalId: 'ep-20002',
      fingerprint: 'fp-ep-20002',
      url: 'https://www.eponuda.com/item/20002',
      title: 'Elegoo Centauri Carbon 2 Combo Retail',
      priceRaw: 52500,
      currency: 'RSD',
      priceEur: 448.72,
    });

    await updateOffer(conn.db, first.offer.id, {
      status: 'top_ranked',
      modelDealScore: 86.5,
      huntUtilityScore: 86.5,
      scoreBreakdownJson: {
        priceValue: 34,
        conditionAndFit: 22,
        sellerTrust: 18,
        completenessAndRisk: 12.5,
        tierAdjustment: 0,
        vsMsrpPct: -16.9,
      },
      verdictSummary: 'Strong discount from a high-rated local seller.',
      verdictProsJson: ['17% below MSRP', '120+ positive reviews'],
      verdictConsJson: ['No invoice mentioned'],
    });
    await updateOffer(conn.db, offer2.offer.id, {
      status: 'top_ranked',
      modelDealScore: 91.2,
      huntUtilityScore: 91.2,
    });

    const topRanked = await listTopRankedOffers(conn.db, hunt.id, 5);
    expect(topRanked.map((o) => o.externalId)).toEqual([
      'ep-20002',
      'kp-10001',
    ]);

    const allKp = await listOffersByHunt(conn.db, hunt.id, { sourceId: 'kp' });
    expect(allKp).toHaveLength(1);

    await deleteHuntTarget(conn.db, target.id);
    const reloadedOffer = await getOfferById(conn.db, first.offer.id);
    expect(reloadedOffer?.matchedTargetId).toBeNull();
  });

  it('logs decision evaluations (nullable offerId for stage0) and aggregates token usage', async () => {
    const hunt = await seedHunt();
    const { offer } = await upsertOfferCard(conn.db, {
      huntId: hunt.id,
      sourceId: 'kp',
      externalId: 'kp-eval-1',
      fingerprint: 'fp-eval-1',
      url: 'https://www.kupujemprodajem.com/oglasi/eval-1',
      title: '3D stampac hitno',
      priceEur: 380,
    });

    await logDecisionEvaluation(conn.db, {
      huntId: hunt.id,
      offerId: null,
      stage: 'stage0_compile',
      planVersion: 1,
      modelId: 'gemini-3.8-flash',
      answersJson: { targetsGenerated: 3 },
      inputTokens: 1200,
      outputTokens: 450,
    });

    await logDecisionEvaluation(conn.db, {
      huntId: hunt.id,
      offerId: offer.id,
      stage: 'stage2_triage',
      planVersion: 1,
      modelId: 'gemini-decision-1',
      answersJson: {
        is_relevant_machine: { noul: 0.88, confidence: 0.91 },
      },
      inputTokens: 850,
      outputTokens: 0,
    });

    await logDecisionEvaluation(conn.db, {
      huntId: hunt.id,
      offerId: offer.id,
      stage: 'stage3_evaluate',
      planVersion: 1,
      modelId: 'gemini-decision-1',
      answersJson: {
        condition_fit: { score: 3, confidence: 0.84 },
      },
      inputTokens: 2100,
      outputTokens: 0,
    });

    const offerEvals = await listEvaluationsForOffer(conn.db, offer.id);
    expect(offerEvals).toHaveLength(2);

    const summary = await getTokenUsageSummary(conn.db, hunt.id);
    const stage0 = summary.find((s) => s.stage === 'stage0_compile');
    const stage2 = summary.find((s) => s.stage === 'stage2_triage');
    expect(stage0).toMatchObject({
      modelId: 'gemini-3.8-flash',
      callCount: 1,
      inputTokens: 1200,
      outputTokens: 450,
    });
    expect(stage2).toMatchObject({
      modelId: 'gemini-decision-1',
      callCount: 1,
      inputTokens: 850,
      outputTokens: 0,
    });
  });

  it('manages feedback rules, active blocks, source cursors, exchange rates, and cascade deletes', async () => {
    const hunt = await seedHunt();
    const { offer } = await upsertOfferCard(conn.db, {
      huntId: hunt.id,
      sourceId: 'kp',
      externalId: 'kp-fb-1',
      fingerprint: 'fp-bad-listing',
      url: 'https://www.kupujemprodajem.com/oglasi/fb-1',
      title: '3D printer bez AMS jedinice',
      priceEur: 350,
    });

    const rule1 = await createFeedbackRule(conn.db, {
      huntId: hunt.id,
      sourceOfferId: offer.id,
      scope: 'listing_only',
      reasonCode: 'wrong_variant',
      blockedFingerprint: 'fp-bad-listing',
      blockedSeller: 'seller-bad-99',
    });

    const rule2 = await createFeedbackRule(conn.db, {
      huntId: hunt.id,
      scope: 'general_rule',
      userNote: 'Must include multi-color unit',
      decisionQuestion:
        'Does this listing explicitly include a multi-color filament unit (AMS/ACE/Combo)?',
    });

    expect(await listActiveFeedbackRules(conn.db, hunt.id)).toHaveLength(2);
    let blocks = await getBlockedFingerprintsAndSellers(conn.db, hunt.id);
    expect(blocks.fingerprints.has('fp-bad-listing')).toBe(true);
    expect(blocks.sellers.has('seller-bad-99')).toBe(true);

    await setFeedbackRuleActive(conn.db, rule1.id, false);
    blocks = await getBlockedFingerprintsAndSellers(conn.db, hunt.id);
    expect(blocks.fingerprints.size).toBe(0);
    expect(blocks.sellers.size).toBe(0);
    expect(await listActiveFeedbackRules(conn.db, hunt.id)).toHaveLength(1);
    expect((await listActiveFeedbackRules(conn.db, hunt.id))[0]?.id).toBe(
      rule2.id,
    );

    // Source cursors upsert
    const c1 = await upsertSourceCursor(conn.db, {
      sourceId: 'kp',
      huntId: hunt.id,
      cursorKey: 'cat:3d-stampaci',
      lastSeenExternalId: 'kp-500',
    });
    expect(c1.lastSeenExternalId).toBe('kp-500');

    const c2 = await upsertSourceCursor(conn.db, {
      sourceId: 'kp',
      huntId: hunt.id,
      cursorKey: 'cat:3d-stampaci',
      lastSeenExternalId: 'kp-542',
    });
    expect(c2.id).toBe(c1.id);
    expect(c2.lastSeenExternalId).toBe('kp-542');

    const fetchedCursor = await getSourceCursor(
      conn.db,
      'kp',
      hunt.id,
      'cat:3d-stampaci',
    );
    expect(fetchedCursor?.lastSeenExternalId).toBe('kp-542');

    // Exchange rates upsert
    const testPair = `RSD_EUR_TEST_${Date.now()}`;
    createdCurrencyPairs.push(testPair);
    const r1 = await upsertExchangeRate(conn.db, {
      currencyPair: testPair,
      rate: 0.00854701,
      source: 'nbs',
    });
    expect(r1.rate).toBe(0.00854701);

    const r2 = await upsertExchangeRate(conn.db, {
      currencyPair: testPair,
      rate: 0.00853242,
      source: 'ecb',
    });
    expect(r2.rate).toBe(0.00853242);
    expect((await getExchangeRate(conn.db, testPair))?.source).toBe('ecb');

    // Source runs lifecycle
    const run = await startSourceRun(conn.db, {
      sourceId: 'kp',
      huntId: hunt.id,
      runType: 'category_sweep',
    });
    createdSourceRunIds.push(run.id);
    expect(run.status).toBe('running');

    const finished = await finishSourceRun(conn.db, run.id, {
      status: 'success',
      cardsFound: 42,
      tier0Skipped: 35,
      stage2Triaged: 7,
      stage3Inspected: 2,
    });
    expect(finished?.status).toBe('success');
    expect(finished?.finishedAt).toBeInstanceOf(Date);
    expect(finished?.cardsFound).toBe(42);

    const recentRuns = await listRecentSourceRuns(conn.db, {
      huntId: hunt.id,
    });
    expect(recentRuns).toHaveLength(1);

    // Cascade delete verification on hunt
    const deleted = await deleteHunt(conn.db, hunt.id);
    expect(deleted).toBe(true);
    // Remove from cleanup list since already deleted
    const idx = createdHuntIds.indexOf(hunt.id);
    if (idx !== -1) createdHuntIds.splice(idx, 1);

    expect(
      await conn.db
        .select()
        .from(huntTargets)
        .where(eq(huntTargets.huntId, hunt.id)),
    ).toHaveLength(0);
    expect(
      await conn.db.select().from(offers).where(eq(offers.huntId, hunt.id)),
    ).toHaveLength(0);
    expect(
      await conn.db
        .select()
        .from(offerPriceHistory)
        .where(eq(offerPriceHistory.offerId, offer.id)),
    ).toHaveLength(0);
    expect(
      await conn.db
        .select()
        .from(decisionEvaluations)
        .where(eq(decisionEvaluations.huntId, hunt.id)),
    ).toHaveLength(0);
    expect(
      await conn.db
        .select()
        .from(feedbackRules)
        .where(eq(feedbackRules.huntId, hunt.id)),
    ).toHaveLength(0);
    expect(
      await conn.db
        .select()
        .from(sourceCursors)
        .where(eq(sourceCursors.huntId, hunt.id)),
    ).toHaveLength(0);

    // source_runs should survive with hunt_id = null
    const [survivingRun] = await conn.db
      .select()
      .from(sourceRuns)
      .where(eq(sourceRuns.id, run.id));
    expect(survivingRun).toBeTruthy();
    expect(survivingRun?.huntId).toBeNull();
  });

  it('persists Phase 4 photoHash, blockedPhotoHash, queryStatsJson, and ananas/gigatron sourceQueries', async () => {
    const hunt = await seedHunt('Phase 4 Schema Test Hunt');
    const target = await createHuntTarget(conn.db, {
      huntId: hunt.id,
      slug: 'target_phase4',
      modelName: 'Elegoo Centauri Carbon 2 Combo',
      role: 'primary',
      sourceQueriesJson: {
        kp: { keywords: ['elegoo centauri'] },
        eponuda: { keywords: ['Elegoo Centauri Carbon 2'] },
        ananas: { keywords: ['Elegoo Centauri Carbon 2'] },
        gigatron: { keywords: ['Elegoo Centauri Carbon 2'] },
      },
    });
    expect(target.sourceQueriesJson?.ananas?.keywords).toEqual([
      'Elegoo Centauri Carbon 2',
    ]);
    expect(target.sourceQueriesJson?.gigatron?.keywords).toEqual([
      'Elegoo Centauri Carbon 2',
    ]);

    const upserted = await upsertOfferCard(conn.db, {
      huntId: hunt.id,
      matchedTargetId: target.id,
      sourceId: 'kp',
      externalId: 'kp-p4-1',
      fingerprint: 'fp-p4-1',
      url: 'https://www.kupujemprodajem.com/oglasi/p4-1',
      title: 'Elegoo Centauri Carbon 2 Combo',
      priceEur: 420,
      photoHash: '0123456789abcdef',
      sellerJson: { id: 'seller-p4', name: 'Petar' },
    });
    expect(upserted.offer.photoHash).toBe('0123456789abcdef');

    // Re-upsert without photoHash preserves existing hash
    const reupserted = await upsertOfferCard(conn.db, {
      huntId: hunt.id,
      sourceId: 'kp',
      externalId: 'kp-p4-1',
      fingerprint: 'fp-p4-1',
      url: 'https://www.kupujemprodajem.com/oglasi/p4-1',
      title: 'Elegoo Centauri Carbon 2 Combo',
      priceEur: 420,
    });
    expect(reupserted.offer.photoHash).toBe('0123456789abcdef');

    const photoHashes = await listOfferPhotoHashesByHunt(conn.db, hunt.id);
    expect(photoHashes).toHaveLength(1);
    expect(photoHashes[0]?.photoHash).toBe('0123456789abcdef');

    const rule = await createFeedbackRule(conn.db, {
      huntId: hunt.id,
      sourceOfferId: upserted.offer.id,
      scope: 'listing_only',
      reasonCode: 'damaged',
      blockedFingerprint: upserted.offer.fingerprint,
      blockedPhotoHash: '0123456789abcdef',
    });
    expect(rule.blockedPhotoHash).toBe('0123456789abcdef');

    const blockedBasic = await getBlockedFingerprintsAndSellers(conn.db, hunt.id);
    expect(blockedBasic.blockedPhotoHashes).toEqual([
      { hash: '0123456789abcdef', ruleId: rule.id, reasonCode: 'damaged' },
    ]);

    const blockedSignals = await getBlockedSignalsForHunt(conn.db, hunt.id);
    expect(blockedSignals.blockedPhotoHashes).toHaveLength(1);
    expect(blockedSignals.rejectedOffers).toHaveLength(1);
    expect(blockedSignals.rejectedOffers[0]?.title).toBe(
      'Elegoo Centauri Carbon 2 Combo',
    );

    const run = await startSourceRun(conn.db, {
      sourceId: 'kp',
      huntId: hunt.id,
      runType: 'search',
    });
    createdSourceRunIds.push(run.id);

    const finished = await finishSourceRun(conn.db, run.id, {
      status: 'success',
      cardsFound: 25,
      tier0Skipped: 20,
      stage2Triaged: 5,
      stage3Inspected: 1,
      queryStatsJson: [
        {
          targetId: target.id,
          targetSlug: target.slug,
          query: 'elegoo centauri',
          runType: 'search',
          cardsFound: 25,
          newCards: 25,
          tier0Skipped: 20,
          stage2Rejected: 4,
          stage3Inspected: 1,
          topRejectedTerms: ['filament', 'mlaznica'],
        },
      ],
    });
    expect(finished?.queryStatsJson).toHaveLength(1);
    expect(finished?.queryStatsJson?.[0]?.topRejectedTerms).toEqual([
      'filament',
      'mlaznica',
    ]);

    const huntRuns = await listRecentSourceRunsByHunt(conn.db, hunt.id, 10);
    expect(huntRuns).toHaveLength(1);
    expect(huntRuns[0]?.queryStatsJson?.[0]?.query).toBe('elegoo centauri');
  });

  it('persists enabledSourcesJson: default null (all), single source, subset, and reset to null', async () => {
    const defaultHunt = await seedHunt('Default All Sources Hunt');
    expect(defaultHunt.enabledSourcesJson).toBeNull();

    const kpOnlyHunt = await createHunt(conn.db, {
      title: 'KP Only Hunt',
      userPrompt: 'Looking for Sony A6700 on KP only',
      enabledSourcesJson: ['kp'],
      status: 'active',
    });
    createdHuntIds.push(kpOnlyHunt.id);
    expect(kpOnlyHunt.enabledSourcesJson).toEqual(['kp']);

    const fetched = await getHuntById(conn.db, kpOnlyHunt.id);
    expect(fetched?.enabledSourcesJson).toEqual(['kp']);

    const updatedSubset = await updateHunt(conn.db, kpOnlyHunt.id, {
      enabledSourcesJson: ['kp', 'ananas'],
    });
    expect(updatedSubset?.enabledSourcesJson).toEqual(['kp', 'ananas']);

    const resetAll = await updateHunt(conn.db, kpOnlyHunt.id, {
      enabledSourcesJson: null,
    });
    expect(resetAll?.enabledSourcesJson).toBeNull();
  });

  it('persists Phase 5 seller intelligence, clone grouping, liveness fields, and listOffersForLivenessSweep ordering', async () => {
    const hunt = await createHunt(conn.db, {
      title: 'Phase 5 Seller & Liveness Hunt',
      userPrompt: 'Looking for Sony A6700 from private owner',
      sellerPreference: 'prefer_private',
      status: 'active',
    });
    createdHuntIds.push(hunt.id);
    expect(hunt.sellerPreference).toBe('prefer_private');

    const updatedHunt = await updateHunt(conn.db, hunt.id, {
      sellerPreference: 'private_only',
    });
    expect(updatedHunt?.sellerPreference).toBe('private_only');

    const now = new Date();
    const savedOffer = (
      await upsertOfferCard(conn.db, {
        huntId: hunt.id,
        sourceId: 'kp',
        externalId: 'p5-saved',
        fingerprint: 'fp-p5-saved',
        url: 'https://www.kupujemprodajem.com/oglasi/p5-saved',
        title: 'Sony A6700 licno koriscen',
        priceEur: 1100,
        status: 'saved',
        sellerType: 'private_owner',
        hasStalePriceWarning: false,
        huntUtilityScore: 81,
        lastCheckedAt: now,
      })
    ).offer;

    const topOffer = (
      await upsertOfferCard(conn.db, {
        huntId: hunt.id,
        sourceId: 'kp',
        externalId: 'p5-top',
        fingerprint: 'fp-p5-top',
        url: 'https://www.kupujemprodajem.com/oglasi/p5-top',
        title: 'Sony A6700 novo pitajte za cenu',
        priceEur: 1150,
        status: 'top_ranked',
        sellerType: 'kp_import_shop',
        hasStalePriceWarning: true,
        cloneGroupId: 'cg_abc123456789',
        isCloneRepresentative: true,
        huntUtilityScore: 90,
      })
    ).offer;

    const inspectedHigh = (
      await upsertOfferCard(conn.db, {
        huntId: hunt.id,
        sourceId: 'kp',
        externalId: 'p5-insp-high',
        fingerprint: 'fp-p5-insp-high',
        url: 'https://www.kupujemprodajem.com/oglasi/p5-insp-high',
        title: 'Sony A6700 clone sibling',
        priceEur: 1160,
        status: 'inspected',
        sellerType: 'kp_import_shop',
        cloneGroupId: 'cg_abc123456789',
        isCloneRepresentative: false,
        huntUtilityScore: 76,
      })
    ).offer;

    const inspectedLow = (
      await upsertOfferCard(conn.db, {
        huntId: hunt.id,
        sourceId: 'kp',
        externalId: 'p5-insp-low',
        fingerprint: 'fp-p5-insp-low',
        url: 'https://www.kupujemprodajem.com/oglasi/p5-insp-low',
        title: 'Sony A6700 lower ranked',
        priceEur: 1290,
        status: 'inspected',
        huntUtilityScore: 60,
      })
    ).offer;

    // Excluded statuses
    await upsertOfferCard(conn.db, {
      huntId: hunt.id,
      sourceId: 'kp',
      externalId: 'p5-expired',
      fingerprint: 'fp-p5-expired',
      url: 'https://www.kupujemprodajem.com/oglasi/p5-expired',
      title: 'Sony A6700 sold',
      priceEur: 900,
      status: 'expired',
      expiredAt: now,
      expiredReason: 'kp_deleted',
      huntUtilityScore: 95,
    });
    await upsertOfferCard(conn.db, {
      huntId: hunt.id,
      sourceId: 'kp',
      externalId: 'p5-rejected',
      fingerprint: 'fp-p5-rejected',
      url: 'https://www.kupujemprodajem.com/oglasi/p5-rejected',
      title: 'Sony A6700 rejected',
      priceEur: 950,
      status: 'rejected_by_user',
      huntUtilityScore: 92,
    });
    await upsertOfferCard(conn.db, {
      huntId: hunt.id,
      sourceId: 'kp',
      externalId: 'p5-skipped',
      fingerprint: 'fp-p5-skipped',
      url: 'https://www.kupujemprodajem.com/oglasi/p5-skipped',
      title: 'Sony A6700 skipped',
      priceEur: 950,
      status: 'triaged_skip',
    });

    expect(savedOffer.sellerType).toBe('private_owner');
    expect(topOffer.sellerType).toBe('kp_import_shop');
    expect(topOffer.hasStalePriceWarning).toBe(true);
    expect(topOffer.cloneGroupId).toBe('cg_abc123456789');
    expect(topOffer.isCloneRepresentative).toBe(true);
    expect(inspectedHigh.isCloneRepresentative).toBe(false);

    // Update liveness fields via updateOffer
    const expiredNow = await updateOffer(conn.db, inspectedLow.id, {
      status: 'expired',
      expiredAt: now,
      expiredReason: 'http_404',
      lastCheckedAt: now,
    });
    expect(expiredNow?.status).toBe('expired');
    expect(expiredNow?.expiredReason).toBe('http_404');

    // Sweep candidates with topLimit = 2 -> all saved + top 2 of (top_ranked, inspected)
    const sweepList = await listOffersForLivenessSweep(conn.db, hunt.id, 2);
    expect(sweepList.map((o) => o.externalId)).toEqual([
      'p5-saved',
      'p5-top',
      'p5-insp-high',
    ]);

    // liveness_sweep source_run type works cleanly
    const sweepRun = await startSourceRun(conn.db, {
      sourceId: 'kp',
      huntId: hunt.id,
      runType: 'liveness_sweep',
    });
    createdSourceRunIds.push(sweepRun.id);
    expect(sweepRun.runType).toBe('liveness_sweep');
    const doneSweep = await finishSourceRun(conn.db, sweepRun.id, {
      status: 'success',
      cardsFound: 3,
    });
    expect(doneSweep?.status).toBe('success');
  });

  it('preserves hydrated seller_json fields when re-upserting a sparse KP search card', async () => {
    const hunt = await seedHunt('Seller Merge Preservation Hunt');

    // 1. Seed offer with hydrated detail-page seller info
    const initial = await upsertOfferCard(conn.db, {
      huntId: hunt.id,
      sourceId: 'kp',
      externalId: 'kp-seller-merge-1',
      fingerprint: 'fp-seller-merge-1',
      url: 'https://www.kupujemprodajem.com/oglasi/seller-merge-1',
      title: 'Xiaomi Vacuum Cleaner G30 Max Novo',
      priceRaw: 289,
      currency: 'EUR',
      priceEur: 289,
      isDeepFetched: true,
      sellerType: 'kp_import_shop',
      sellerJson: {
        id: '98765',
        name: 'mobilgadget.rs',
        profileUrl: 'https://www.kupujemprodajem.com/mobilgadget-rs/izlog',
        positiveReviews: 842,
        negativeReviews: 0,
        memberSince: '14.05.2019.',
        isVerified: true,
        isShop: true,
        city: 'Beograd',
      },
    });
    expect(initial.isNew).toBe(true);
    expect(initial.offer.sellerJson?.name).toBe('mobilgadget.rs');

    // 2. Re-scan arrives with a sparse KP search card (null/empty fields + isShop: false)
    const sparseRescan = await upsertOfferCard(conn.db, {
      huntId: hunt.id,
      sourceId: 'kp',
      externalId: 'kp-seller-merge-1',
      fingerprint: 'fp-seller-merge-1',
      url: 'https://www.kupujemprodajem.com/oglasi/seller-merge-1',
      title: 'Xiaomi Vacuum Cleaner G30 Max Novo',
      priceRaw: 289,
      currency: 'EUR',
      priceEur: 289,
      sellerType: 'unknown',
      sellerJson: {
        id: '98765',
        name: null,
        profileUrl: null,
        positiveReviews: null,
        negativeReviews: null,
        memberSince: null,
        isVerified: null,
        isShop: false,
        city: 'Beograd',
      },
    });

    expect(sparseRescan.isNew).toBe(false);
    expect(sparseRescan.offer.sellerJson).toMatchObject({
      id: '98765',
      name: 'mobilgadget.rs',
      profileUrl: 'https://www.kupujemprodajem.com/mobilgadget-rs/izlog',
      positiveReviews: 842,
      negativeReviews: 0,
      memberSince: '14.05.2019.',
      isVerified: true,
      isShop: true,
      city: 'Beograd',
    });

    // 3. Re-scan arrives with empty string name and null sellerJson
    const emptyStringRescan = await upsertOfferCard(conn.db, {
      huntId: hunt.id,
      sourceId: 'kp',
      externalId: 'kp-seller-merge-1',
      fingerprint: 'fp-seller-merge-1',
      url: 'https://www.kupujemprodajem.com/oglasi/seller-merge-1',
      title: 'Xiaomi Vacuum Cleaner G30 Max Novo',
      priceRaw: 289,
      currency: 'EUR',
      priceEur: 289,
      sellerJson: {
        id: '98765',
        name: '',
        profileUrl: '   ',
        memberSince: '',
      },
    });
    expect(emptyStringRescan.offer.sellerJson).toMatchObject({
      id: '98765',
      name: 'mobilgadget.rs',
      profileUrl: 'https://www.kupujemprodajem.com/mobilgadget-rs/izlog',
      positiveReviews: 842,
      negativeReviews: 0,
      memberSince: '14.05.2019.',
      isVerified: true,
      isShop: true,
      city: 'Beograd',
    });

    const nullSellerRescan = await upsertOfferCard(conn.db, {
      huntId: hunt.id,
      sourceId: 'kp',
      externalId: 'kp-seller-merge-1',
      fingerprint: 'fp-seller-merge-1',
      url: 'https://www.kupujemprodajem.com/oglasi/seller-merge-1',
      title: 'Xiaomi Vacuum Cleaner G30 Max Novo',
      priceRaw: 289,
      currency: 'EUR',
      priceEur: 289,
      sellerJson: null,
    });
    expect(nullSellerRescan.offer.sellerJson).toMatchObject({
      id: '98765',
      name: 'mobilgadget.rs',
      positiveReviews: 842,
      negativeReviews: 0,
      memberSince: '14.05.2019.',
      profileUrl: 'https://www.kupujemprodajem.com/mobilgadget-rs/izlog',
    });

    // 4. Subsequent hydrated update with fresher review count DOES update non-null fields
    const refreshed = await upsertOfferCard(conn.db, {
      huntId: hunt.id,
      sourceId: 'kp',
      externalId: 'kp-seller-merge-1',
      fingerprint: 'fp-seller-merge-1',
      url: 'https://www.kupujemprodajem.com/oglasi/seller-merge-1',
      title: 'Xiaomi Vacuum Cleaner G30 Max Novo',
      priceRaw: 289,
      currency: 'EUR',
      priceEur: 289,
      sellerJson: {
        id: '98765',
        name: 'mobilgadget.rs',
        positiveReviews: 855,
        negativeReviews: 1,
      },
    });
    expect(refreshed.offer.sellerJson).toMatchObject({
      id: '98765',
      name: 'mobilgadget.rs',
      profileUrl: 'https://www.kupujemprodajem.com/mobilgadget-rs/izlog',
      positiveReviews: 855,
      negativeReviews: 1,
      memberSince: '14.05.2019.',
      isVerified: true,
      isShop: true,
      city: 'Beograd',
    });
  });

  it('persists euBenchmarkJson snapshots on hunts and hunt_targets', async () => {
    const hunt = await seedHunt('EU Benchmark Persistence Hunt');
    expect(hunt.euBenchmarkJson).toBeNull();

    const target = await createHuntTarget(conn.db, {
      huntId: hunt.id,
      slug: 'xiaomi-g30-max',
      modelName: 'Xiaomi Vacuum Cleaner G30 Max',
      role: 'primary',
      origin: 'prompt',
      referencePriceEur: 320,
      maxBudgetEur: 310,
      alertThreshold: 80,
      sourceQueriesJson: {
        kp: { keywords: ['Xiaomi G30 Max'] },
        idealo_de: { keywords: ['Xiaomi G30 Max'] },
        amazon_de: { keywords: ['Xiaomi G30 Max'] },
      },
    });
    expect(target.euBenchmarkJson).toBeNull();

    const snapshot = {
      query: 'Xiaomi G30 Max',
      targetId: target.id,
      targetModelName: target.modelName,
      fetchedAt: '2026-04-16T10:00:00.000Z',
      lowestEur: 289.99,
      medianEur: 299.5,
      idealoLowEur: 289.99,
      amazonLowEur: 309,
      offers: [
        {
          sourceId: 'idealo_de' as const,
          externalId: '205001',
          title: 'Xiaomi Vacuum Cleaner G30 Max',
          priceEur: 289.99,
          offerCount: 14,
          url: 'https://www.idealo.de/preisvergleich/OffersOfProduct/205001_-xiaomi-g30-max.html',
          condition: 'new',
        },
        {
          sourceId: 'amazon_de' as const,
          externalId: 'B0TEST1234',
          title: 'Xiaomi Vacuum Cleaner G30 Max Akku-Staubsauger',
          priceEur: 309,
          url: 'https://www.amazon.de/dp/B0TEST1234',
          sellerName: 'Amazon.de',
          condition: 'new',
        },
      ],
    };

    const updatedTarget = await updateHuntTarget(conn.db, target.id, {
      euBenchmarkJson: snapshot,
    });
    expect(updatedTarget?.euBenchmarkJson?.lowestEur).toBe(289.99);
    expect(updatedTarget?.euBenchmarkJson?.offers).toHaveLength(2);

    const updatedHunt = await updateHunt(conn.db, hunt.id, {
      euBenchmarkJson: snapshot,
    });
    expect(updatedHunt?.euBenchmarkJson?.idealoLowEur).toBe(289.99);
    expect(updatedHunt?.euBenchmarkJson?.amazonLowEur).toBe(309);

    const reloaded = await getHuntWithTargets(conn.db, hunt.id);
    expect(reloaded?.euBenchmarkJson?.lowestEur).toBe(289.99);
    expect(reloaded?.targets[0]?.euBenchmarkJson?.amazonLowEur).toBe(309);
  });
});
