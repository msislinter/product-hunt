import {
  SourceRegistry,
  type AlertCandidate,
  type SourceAdapter,
} from '@product-hunt/core';
import {
  closeDb,
  createHunt,
  createHuntTargets,
  deleteHunt,
  getDb,
  type Database,
  type Hunt,
  type HuntTarget,
  type Offer,
} from '@product-hunt/db';
import { describe, expect, it, vi } from 'vitest';
import { createDefaultWorkerRegistry } from './adapters.js';
import {
  createPgBoss,
  DEFAULT_SCHEDULES,
  LIVENESS_SWEEP_QUEUE,
  QUEUE_NAMES,
  registerWorkerQueuesAndJobs,
  type BossLike,
} from './jobs/boss.js';
import { handleLivenessSweepJob } from './jobs/livenessSweepJob.js';
import { handlePollHuntJob } from './jobs/pollHuntJob.js';
import { createTelegramBot } from './telegram/bot.js';
import {
  encodeRejectCancelCallback,
  encodeRejectMenuCallback,
  encodeRejectScopeCallback,
  encodeSaveCallback,
  parseTelegramCallback,
} from './telegram/callbacks.js';
import {
  buildDealAlertKeyboard,
  buildRejectReasonKeyboard,
  formatDealAlertMessage,
  formatHealthAlertMessage,
  formatSavedExpiredMessage,
  formatSavedPriceDropMessage,
  formatWeeklyDigestMessage,
  type Notifier,
} from './telegram/notifier.js';

const SAMPLE_UUID = '123e4567-e89b-12d3-a456-426614174000';

function makeCandidate(): AlertCandidate {
  const now = new Date();
  const hunt: Hunt = {
    id: 'hunt-1',
    title: 'Enclosed 3D Printer <Pro>',
    userPrompt: 'Looking for enclosed printer',
    officialUrl: null,
    referencePriceEur: 499,
    goalProfile: 'like_new_open_box',
    searchDepth: 'deep',
    watchUnpricedLeads: false,
    patienceLevel: 3,
    enabledSourcesJson: null,
    sellerPreference: 'all',
    compiledRubricJson: null,
    euBenchmarkJson: null,
    planVersion: 1,
    status: 'active',
    createdAt: now,
    updatedAt: now,
  };
  const target: HuntTarget = {
    id: 'target-1',
    huntId: hunt.id,
    slug: 'target_bambu_p1s',
    modelName: 'Bambu Lab P1S Combo',
    role: 'stretch',
    origin: 'prompt',
    officialUrl: null,
    referencePriceEur: 850,
    maxBudgetEur: 600,
    alertThreshold: 92,
    sourceQueriesJson: null,
    euBenchmarkJson: null,
    enabled: true,
    createdAt: now,
    updatedAt: now,
  };
  const offer: Offer = {
    id: SAMPLE_UUID,
    huntId: hunt.id,
    matchedTargetId: target.id,
    sourceId: 'kp',
    externalId: 'kp-999',
    fingerprint: 'fp-999',
    url: 'https://www.kupujemprodajem.com/oglasi/999',
    title: 'Bambu Lab P1S Combo + AMS',
    description: 'Kao nov',
    priceRaw: 62116,
    currency: 'RSD',
    priceEur: 530,
    isNegotiable: false,
    conditionRaw: 'Kao novo',
    location: 'Subotica',
    sellerJson: { positiveReviews: 184, negativeReviews: 0, name: 'Jovan' },
    sellerType: 'private_owner',
    hasStalePriceWarning: false,
    cloneGroupId: null,
    isCloneRepresentative: true,
    thumbnailUrl: null,
    photoHash: null,
    imageUrlsJson: [],
    isDeepFetched: true,
    isHiddenGem: true,
    discoveredByQuery: null,
    status: 'top_ranked',
    modelDealScore: 93,
    huntUtilityScore: 99,
    scoreBreakdownJson: null,
    verdictSummary: 'Exceptional stretch upgrade 38% below MSRP from a top-rated seller.',
    verdictProsJson: ['38% below MSRP', '184+ positive reviews'],
    verdictConsJson: ['Private classifieds listing'],
    lastAlertedAt: null,
    lastCheckedAt: null,
    expiredAt: null,
    expiredReason: null,
    firstSeenAt: now,
    lastSeenAt: now,
    updatedAt: now,
  };

  return {
    hunt,
    target,
    offer,
    rank: 1,
    gate: {
      shouldAlert: true,
      reason: 'alert_entered_top5',
      triggerKind: 'entered_top5',
      priceDropPct: null,
    },
  };
}

describe('Telegram callback encoding & parsing', () => {
  it('encodes and parses all inline button callbacks within Telegram 64-byte limit', () => {
    const save = encodeSaveCallback(SAMPLE_UUID);
    expect(Buffer.byteLength(save, 'utf8')).toBeLessThanOrEqual(64);
    expect(parseTelegramCallback(save)).toEqual({ type: 'save', offerId: SAMPLE_UUID });

    const menu = encodeRejectMenuCallback(SAMPLE_UUID);
    expect(Buffer.byteLength(menu, 'utf8')).toBeLessThanOrEqual(64);
    expect(parseTelegramCallback(menu)).toEqual({
      type: 'reject_menu',
      offerId: SAMPLE_UUID,
    });

    for (const scope of ['listing_only', 'tighten_target', 'drop_target', 'general_rule'] as const) {
      const encoded = encodeRejectScopeCallback(scope, SAMPLE_UUID);
      expect(Buffer.byteLength(encoded, 'utf8')).toBeLessThanOrEqual(64);
      expect(parseTelegramCallback(encoded)).toEqual({
        type: 'reject_confirm',
        scope,
        offerId: SAMPLE_UUID,
      });
    }

    const cancel = encodeRejectCancelCallback(SAMPLE_UUID);
    expect(parseTelegramCallback(cancel)).toEqual({
      type: 'reject_cancel',
      offerId: SAMPLE_UUID,
    });

    expect(parseTelegramCallback('unknown:xyz')).toBeNull();
    expect(parseTelegramCallback('')).toBeNull();
  });
});

describe('Telegram alert formatting & keyboards', () => {
  it('formats HTML-safe deal alerts with price, % vs MSRP, seller, verdict, pros/cons, and inline buttons', () => {
    const candidate = makeCandidate();
    const html = formatDealAlertMessage(candidate);
    expect(html).toContain('Enclosed 3D Printer &lt;Pro&gt;');
    expect(html).toContain('STRETCH UPGRADE | HIDDEN GEM');
    expect(html).toContain('€530');
    expect(html).toContain('62,116 RSD');
    expect(html).toContain('-38%');
    expect(html).toContain('Seller: 184+ / 0-');
    expect(html).toContain('Exceptional stretch upgrade');
    expect(html).toContain('38% below MSRP');

    const kb = buildDealAlertKeyboard(candidate.offer);
    const row = kb.inline_keyboard[0] ?? [];
    expect(row).toHaveLength(3);
    expect(row[0]?.text).toBe('Open Ad');
    expect(row[1]?.text).toBe('Save');
    expect(row[2]?.text).toBe('Not Good');

    const rejectKb = buildRejectReasonKeyboard(SAMPLE_UUID);
    expect(rejectKb.inline_keyboard).toHaveLength(2);
  });

  it('formats weekly digest and degraded health alerts cleanly', () => {
    const candidate = makeCandidate();
    const digest = formatWeeklyDigestMessage([
      {
        hunt: candidate.hunt,
        topOffer: candidate.offer,
        median60dEur: 455,
        newOffers7d: 42,
        inspected7d: 4,
      },
    ]);
    expect(digest).toContain('Weekly Quiet Digest');
    expect(digest).toContain('€530');
    expect(digest).toContain('60d median €455');

    const healthMsg = formatHealthAlertMessage([
      {
        sourceId: 'kp',
        ok: false,
        status: 'degraded',
        latencyMs: 3200,
        message: '0 cards returned on 3 consecutive scans',
        checkedAt: new Date(),
      },
    ]);
    expect(healthMsg).toContain('KP');
    expect(healthMsg).toContain('DEGRADED');

    const dropMsg = formatSavedPriceDropMessage({
      huntId: candidate.hunt.id,
      huntTitle: candidate.hunt.title,
      offer: { ...candidate.offer, priceEur: 470, status: 'saved' },
      previousPriceEur: 530,
      newPriceEur: 470,
      dropPct: 11.3,
      wasSaved: true,
      wasTopRanked: false,
    });
    expect(dropMsg).toContain('Price Drop Alert');
    expect(dropMsg).toContain('SAVED LISTING');
    expect(dropMsg).toContain('€530 → <b>€470</b>');
    expect(dropMsg).toContain('-11.3%');

    const expMsg = formatSavedExpiredMessage({
      huntId: candidate.hunt.id,
      huntTitle: candidate.hunt.title,
      offer: { ...candidate.offer, status: 'expired', expiredReason: 'kp_deleted' },
      expiredReason: 'kp_deleted',
      wasSaved: true,
      wasTopRanked: false,
    });
    expect(expMsg).toContain('Saved Listing Sold / Expired');
    expect(expMsg).toContain('KP_DELETED');
    expect(expMsg).toContain('Bambu Lab P1S Combo + AMS');
  });

  it('gracefully skips Telegram bot initialization when token is unset', () => {
    const warnSpy = vi.fn();
    const bot = createTelegramBot({
      db: {} as Database,
      botToken: '',
      logger: { info: vi.fn(), warn: warnSpy, error: vi.fn() },
    });
    expect(bot).toBeNull();
    expect(warnSpy).toHaveBeenCalled();
  });
});

describe('pg-boss v12 queue, worker & schedule registration', () => {
  it('creates all 5 queues, registers 5 array workers, and schedules 4 recurring jobs including liveness-sweep', async () => {
    const createdQueues: string[] = [];
    const registeredWorkers: string[] = [];
    const scheduledJobs: Array<{ name: string; cron: string; tz?: string }> = [];

    const mockBoss: BossLike = {
      async createQueue(name) {
        createdQueues.push(name);
      },
      async work(name) {
        registeredWorkers.push(name);
        return `worker-${name}`;
      },
      async schedule(name, cron, _data, options) {
        scheduledJobs.push({
          name,
          cron,
          tz: typeof options?.tz === 'string' ? options.tz : undefined,
        });
      },
    };

    await registerWorkerQueuesAndJobs(mockBoss, {
      db: {} as Database,
      registry: new SourceRegistry(),
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });

    expect(LIVENESS_SWEEP_QUEUE).toBe('liveness-sweep');
    expect(createdQueues).toEqual([
      QUEUE_NAMES.POLL_HUNT,
      QUEUE_NAMES.RE_EVALUATE_HUNT,
      QUEUE_NAMES.WEEKLY_DIGEST,
      QUEUE_NAMES.HEALTH_CHECK,
      QUEUE_NAMES.LIVENESS_SWEEP,
    ]);
    expect(registeredWorkers).toEqual(createdQueues);
    expect(scheduledJobs).toEqual([
      { name: QUEUE_NAMES.POLL_HUNT, cron: DEFAULT_SCHEDULES.pollCron, tz: 'Europe/Belgrade' },
      { name: QUEUE_NAMES.HEALTH_CHECK, cron: DEFAULT_SCHEDULES.healthCheckCron, tz: 'Europe/Belgrade' },
      { name: QUEUE_NAMES.WEEKLY_DIGEST, cron: DEFAULT_SCHEDULES.weeklyDigestCron, tz: 'Europe/Belgrade' },
      { name: QUEUE_NAMES.LIVENESS_SWEEP, cron: '0 */3 * * *', tz: 'Europe/Belgrade' },
    ]);
  });

  it('registers default Serbian + EU reference + EU marketplace source adapters cleanly', () => {
    const registry = createDefaultWorkerRegistry({
      logger: { info: vi.fn(), warn: vi.fn() },
    });
    expect(registry.ids()).toEqual([
      'kp',
      'eponuda',
      'ananas',
      'gigatron',
      'idealo_de',
      'amazon_de',
      'kleinanzeigen',
    ]);
    expect(registry.get('kp')?.type).toBe('classifieds');
    expect(registry.get('kp')?.capabilities.supportsCategorySweep).toBe(true);
    expect(registry.get('kleinanzeigen')?.type).toBe('classifieds');
    expect(registry.get('kleinanzeigen')?.name).toBe('Kleinanzeigen');
    expect(registry.get('kleinanzeigen')?.capabilities.requiresBrowser).toBe(false);
    expect(registry.get('kleinanzeigen')?.capabilities.supportsCategorySweep).toBe(true);
    expect(registry.get('kleinanzeigen')?.capabilities.supportsPriceFilter).toBe(true);
    expect(registry.get('eponuda')?.type).toBe('retail_aggregator');
    expect(registry.get('ananas')?.type).toBe('retail_store');
    expect(registry.get('ananas')?.capabilities.requiresBrowser).toBe(false);
    expect(registry.get('ananas')?.capabilities.supportsPriceFilter).toBe(true);
    expect(registry.get('gigatron')?.type).toBe('retail_store');
    expect(registry.get('gigatron')?.capabilities.requiresBrowser).toBe(false);
    expect(registry.get('gigatron')?.capabilities.supportsPriceFilter).toBe(true);
    expect(registry.get('idealo_de')?.type).toBe('retail_aggregator');
    expect(registry.get('idealo_de')?.capabilities.requiresBrowser).toBe(false);
    expect(registry.get('amazon_de')?.type).toBe('retail_store');
    expect(registry.get('amazon_de')?.capabilities.requiresBrowser).toBe(false);
  });

  it('starts pg-boss v12 against local Postgres, creates queues/schedules, and stops cleanly', async () => {
    const boss = createPgBoss();
    const db = getDb();
    try {
      await boss.start();
      await registerWorkerQueuesAndJobs(boss, {
        db,
        registry: new SourceRegistry(),
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      });
      const queues = await boss.getQueues();
      const names = queues.map((q) => q.name);
      expect(names).toContain(QUEUE_NAMES.POLL_HUNT);
      expect(names).toContain(QUEUE_NAMES.RE_EVALUATE_HUNT);
      expect(names).toContain(QUEUE_NAMES.WEEKLY_DIGEST);
      expect(names).toContain(QUEUE_NAMES.HEALTH_CHECK);
      expect(names).toContain(QUEUE_NAMES.LIVENESS_SWEEP);
    } finally {
      await boss.stop({ graceful: false });
      await closeDb();
    }
  }, 20_000);

  it('handlePollHuntJob respects hunt.enabledSourcesJson and intersects with payload.sourceIds', async () => {
    const db = getDb();
    const called: string[] = [];
    const makeStub = (id: string): SourceAdapter => ({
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
        called.push(id);
        return [];
      },
      async fetchDetails(url, externalId) {
        return { sourceId: id, externalId, url, description: '', imageUrls: [] };
      },
      async healthCheck() {
        return { sourceId: id, ok: true, status: 'healthy', latencyMs: 1, checkedAt: new Date() };
      },
    });

    const registry = new SourceRegistry([
      makeStub('kp'),
      makeStub('eponuda'),
      makeStub('ananas'),
      makeStub('gigatron'),
    ]);

    const createdIds: string[] = [];
    try {
      const hunt1 = await createHunt(db, {
        title: 'Worker Scoped KP Only',
        userPrompt: 'Looking for Elegoo Centauri Carbon 2',
        enabledSourcesJson: ['kp'],
        status: 'active',
      });
      createdIds.push(hunt1.id);
      await createHuntTargets(db, [
        {
          huntId: hunt1.id,
          slug: 'target_elegoo',
          modelName: 'Elegoo Centauri Carbon 2',
          role: 'primary',
          enabled: true,
        },
      ]);

      const res1 = await handlePollHuntJob(
        { huntId: hunt1.id },
        { db, registry, logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } },
      );
      expect(res1).toHaveLength(1);
      expect(res1[0]?.runSummaries.map((r) => r.sourceId)).toEqual(['kp']);
      expect(called).toEqual(['kp']);

      // Intersect hunt.enabledSourcesJson (['kp', 'ananas']) with payload.sourceIds (['ananas', 'eponuda']) -> ['ananas']
      called.length = 0;
      const hunt2 = await createHunt(db, {
        title: 'Worker Scoped Subset',
        userPrompt: 'Looking for Sony A6700',
        enabledSourcesJson: ['kp', 'ananas'],
        status: 'active',
      });
      createdIds.push(hunt2.id);
      await createHuntTargets(db, [
        {
          huntId: hunt2.id,
          slug: 'target_sony',
          modelName: 'Sony A6700',
          role: 'primary',
          enabled: true,
        },
      ]);

      const res2 = await handlePollHuntJob(
        { huntId: hunt2.id, sourceIds: ['ananas', 'eponuda'] },
        { db, registry, logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } },
      );
      expect(res2).toHaveLength(1);
      expect(res2[0]?.runSummaries.map((r) => r.sourceId)).toEqual(['ananas']);
      expect(called).toEqual(['ananas']);
    } finally {
      for (const id of createdIds) {
        await deleteHunt(db, id);
      }
      await closeDb();
    }
  });

  it('handleLivenessSweepJob dispatches Telegram notifications for saved price drop and saved expired offers', async () => {
    const db = getDb();
    const { upsertOfferCard } = await import('@product-hunt/db');
    const createdIds: string[] = [];

    const stubKp: SourceAdapter = {
      id: 'kp',
      name: 'Mock KP',
      type: 'classifieds',
      defaultIntervalMinutes: 45,
      capabilities: {
        requiresBrowser: false,
        supportsCategorySweep: true,
        supportsPriceFilter: true,
        hasCardThumbnails: true,
      },
      async search() {
        return [];
      },
      async fetchDetails(url, externalId) {
        if (externalId === 'w-saved-exp') {
          return {
            sourceId: 'kp',
            externalId,
            url,
            description: null,
            imageUrls: [],
            isAvailable: false,
            raw: { expiredReason: 'kp_parked' },
          };
        }
        return {
          sourceId: 'kp',
          externalId,
          url,
          description: 'Snizeno!',
          priceRaw: 310,
          currency: 'EUR',
          priceEur: 310,
          imageUrls: [],
          isAvailable: true,
        };
      },
      async healthCheck() {
        return { sourceId: 'kp', ok: true, status: 'healthy', latencyMs: 1, checkedAt: new Date() };
      },
    };

    const sendSavedPriceDropAlert = vi.fn().mockResolvedValue(true);
    const sendSavedExpiredAlert = vi.fn().mockResolvedValue(true);
    const mockNotifier: Notifier = {
      isConfigured: () => true,
      sendDealAlert: vi.fn().mockResolvedValue(true),
      sendWeeklyDigest: vi.fn().mockResolvedValue(true),
      sendHealthAlert: vi.fn().mockResolvedValue(true),
      sendSavedPriceDropAlert,
      sendSavedExpiredAlert,
    };

    try {
      const hunt = await createHunt(db, {
        title: 'Worker Liveness Sweep Test',
        userPrompt: 'Elegoo printer',
        referencePriceEur: 499,
        status: 'active',
      });
      createdIds.push(hunt.id);

      await upsertOfferCard(db, {
        huntId: hunt.id,
        sourceId: 'kp',
        externalId: 'w-saved-drop',
        fingerprint: 'fp-w-saved-drop',
        url: 'https://kp.example/w-saved-drop',
        title: 'Elegoo Saved Drop',
        priceRaw: 400,
        currency: 'EUR',
        priceEur: 400,
        status: 'saved',
        modelDealScore: 80,
        huntUtilityScore: 80,
      });

      await upsertOfferCard(db, {
        huntId: hunt.id,
        sourceId: 'kp',
        externalId: 'w-saved-exp',
        fingerprint: 'fp-w-saved-exp',
        url: 'https://kp.example/w-saved-exp',
        title: 'Elegoo Saved Expired',
        priceRaw: 380,
        currency: 'EUR',
        priceEur: 380,
        status: 'saved',
        modelDealScore: 85,
        huntUtilityScore: 85,
      });

      const res = await handleLivenessSweepJob(
        { huntId: hunt.id },
        {
          db,
          registry: new SourceRegistry([stubKp]),
          notifier: mockNotifier,
          logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        },
      );

      expect(res.offersChecked).toBe(2);
      expect(res.expiredOffers).toHaveLength(1);
      expect(res.savedPriceDropAlerts).toHaveLength(1);
      expect(sendSavedPriceDropAlert).toHaveBeenCalledTimes(1);
      expect(sendSavedExpiredAlert).toHaveBeenCalledTimes(1);
    } finally {
      for (const id of createdIds) {
        await deleteHunt(db, id);
      }
      await closeDb();
    }
  });
});
