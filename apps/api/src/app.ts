import { zValidator } from '@hono/zod-validator';
import {
  analyzeHuntQueryHealth,
  applyOfferFeedback,
  applyQueryHealthSuggestion,
  compileHuntPrompt,
  createGenerativeClient,
  distillRuleDecisionQuestion,
  deriveShortModelTag,
  enrichShortModelTags,
  ensureEnvLoaded,
  fetchEuBenchmarkForHunt,
  getAiModelConfig,
  isEuReferenceSource,
  normalizeSerbianText,
  recomputeHuntTop5,
  reEvaluateHuntOffers,
  refineHuntPlan,
  runHuntScan,
  runLivenessSweep,
  type GenerativeClient,
  type QueryHealthSuggestion,
  type SourceRegistry,
} from '@product-hunt/core';
import {
  and,
  asc,
  createFeedbackRule,
  createHunt,
  createHuntTarget,
  createHuntTargets,
  deleteHunt,
  deleteHuntTarget,
  desc,
  eq,
  finishSourceRun,
  getDb,
  getHuntById,
  getHuntWithTargets,
  getOfferById,
  getTokenUsageSummary,
  huntTargets,
  inArray,
  listFeedbackRulesByHunt,
  listHunts,
  listHuntTargets,
  listOfferPriceHistory,
  listOffersByHunt,
  listRecentSourceRuns,
  logDecisionEvaluation,
  offerPriceHistory,
  offers,
  setFeedbackRuleActive,
  sourceRuns,
  sql,
  startSourceRun,
  updateHunt,
  updateHuntTarget,
  updateOffer,
  type CompiledRubric,
  type Database,
  type Hunt,
  type HuntTarget,
  type Offer,
  type SourceQueries,
} from '@product-hunt/db';
import { KLEINANZEIGEN_DEFAULT_3D_PRINTERS_CATEGORY_URL } from '@product-hunt/source-kleinanzeigen';
import { KP_DEFAULT_3D_PRINTERS_CATEGORY_URL } from '@product-hunt/source-kp';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { z } from 'zod';
import { createApiSourceRegistry } from './registry.js';
import {
  applyQueryHealthSuggestionRequestSchema,
  checkLivenessRequestSchema,
  compileHuntRequestSchema,
  createFeedbackRuleRequestSchema,
  createHuntRequestSchema,
  createHuntTargetInputSchema,
  reevaluateHuntRequestSchema,
  refineHuntRequestSchema,
  refreshEuBenchmarkRequestSchema,
  rejectOfferRequestSchema,
  scanHuntRequestSchema,
  stopHuntRequestSchema,
  testSourceQuerySchema,
  toggleFeedbackRuleRequestSchema,
  updateHuntRequestSchema,
  updateTargetRequestSchema,
} from './schemas.js';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value: string): boolean {
  return UUID_REGEX.test(value);
}

function validateRegisteredSources(
  sourceIds: string[] | null | undefined,
  registry: SourceRegistry,
):
  | { ok: true; value: string[] | null | undefined }
  | { ok: false; error: string } {
  if (sourceIds === undefined) return { ok: true, value: undefined };
  if (sourceIds === null) return { ok: true, value: null };
  const known = new Set(registry.ids());
  const unique = Array.from(new Set(sourceIds));
  const unknown = unique.filter((id) => !known.has(id));
  if (unknown.length > 0) {
    return {
      ok: false,
      error: `Unknown source ID(s): ${unknown.join(', ')}. Available sources: ${registry.ids().join(', ')}.`,
    };
  }
  return { ok: true, value: unique };
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid] ?? null;
  }
  const left = sorted[mid - 1] ?? 0;
  const right = sorted[mid] ?? 0;
  return Math.round(((left + right) / 2) * 100) / 100;
}

function computeVsMsrpPct(
  priceEur: number | null,
  referencePriceEur: number | null,
): number | null {
  if (
    priceEur === null ||
    referencePriceEur === null ||
    referencePriceEur <= 0
  ) {
    return null;
  }
  return Math.round(((priceEur - referencePriceEur) / referencePriceEur) * 1000) / 10;
}

function slugifyModel(modelName: string, existingSlugs: Set<string>): string {
  const base =
    normalizeSerbianText(modelName)
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'target';
  if (!existingSlugs.has(base)) return base;
  let i = 2;
  while (existingSlugs.has(`${base}-${i}`)) i += 1;
  return `${base}-${i}`;
}

function defaultQueriesForModel(
  modelName: string,
  maxBudgetEur?: number | null,
): SourceQueries {
  const trimmed = modelName.trim();
  const normalized = normalizeSerbianText(trimmed);
  const kpBase = Array.from(
    new Set([trimmed, ...(normalized && normalized !== trimmed.toLowerCase() ? [normalized] : [])]),
  );
  const kpKeywords = enrichShortModelTags(trimmed, kpBase, { maxTags: 8 });
  const retailKeywords = enrichShortModelTags(trimmed, [trimmed], { maxTags: 8 });
  return {
    kp: {
      keywords: kpKeywords,
      priceToEur: maxBudgetEur ?? null,
    },
    eponuda: {
      keywords: retailKeywords,
      priceToEur: maxBudgetEur ?? null,
    },
    ananas: {
      keywords: retailKeywords,
      priceToEur: maxBudgetEur ?? null,
    },
    gigatron: {
      keywords: retailKeywords,
      priceToEur: maxBudgetEur ?? null,
    },
    idealo_de: {
      keywords: enrichShortModelTags(trimmed, [deriveShortModelTag(trimmed) ?? trimmed], {
        maxTags: 3,
      }),
      priceToEur: maxBudgetEur ?? null,
    },
    amazon_de: {
      keywords: enrichShortModelTags(trimmed, [deriveShortModelTag(trimmed) ?? trimmed], {
        maxTags: 3,
      }),
      priceToEur: maxBudgetEur ?? null,
    },
    kleinanzeigen: {
      keywords: retailKeywords,
      priceToEur: maxBudgetEur ?? null,
    },
  };
}

export interface ScanState {
  running: boolean;
  startedAt: string | null;
  lastFinishedAt: string | null;
  lastError: string | null;
}

export interface CloneSiblingSummary {
  id: string;
  sourceId: string;
  title: string;
  url: string;
  priceEur: number | null;
  priceRaw: number | null;
  currency: string | null;
  location: string | null;
  sellerType: Offer['sellerType'];
  hasStalePriceWarning: boolean;
  sellerJson: Offer['sellerJson'];
  huntUtilityScore: number | null;
  status: Offer['status'];
  lastSeenAt: Date;
  lastCheckedAt: Date | null;
}

export interface EnrichedOffer extends Offer {
  targetRole: HuntTarget['role'] | null;
  targetModelName: string | null;
  targetReferencePriceEur: number | null;
  targetMaxBudgetEur: number | null;
  targetAlertThreshold: number | null;
  vsMsrpPct: number | null;
  euFloorEur: number | null;
  vsEuPct: number | null;
  priceHistoryCount: number;
  cloneSiblings: CloneSiblingSummary[];
}

function toCloneSiblingSummary(offer: Offer): CloneSiblingSummary {
  return {
    id: offer.id,
    sourceId: offer.sourceId,
    title: offer.title,
    url: offer.url,
    priceEur: offer.priceEur,
    priceRaw: offer.priceRaw,
    currency: offer.currency,
    location: offer.location,
    sellerType: offer.sellerType,
    hasStalePriceWarning: offer.hasStalePriceWarning,
    sellerJson: offer.sellerJson,
    huntUtilityScore: offer.huntUtilityScore,
    status: offer.status,
    lastSeenAt: offer.lastSeenAt,
    lastCheckedAt: offer.lastCheckedAt,
  };
}

function enrichOffer(
  offer: Offer,
  hunt: Hunt,
  targetById: Map<string, HuntTarget>,
  historyCountByOfferId: Map<string, number>,
  cloneSiblings: CloneSiblingSummary[] = [],
): EnrichedOffer {
  const target = offer.matchedTargetId
    ? targetById.get(offer.matchedTargetId) ?? null
    : null;
  const refPrice = target?.referencePriceEur ?? hunt.referencePriceEur ?? null;
  const euFloorEur =
    target?.euBenchmarkJson?.lowestEur ??
    hunt.euBenchmarkJson?.lowestEur ??
    null;
  const vsEuPct = isEuReferenceSource(offer.sourceId)
    ? null
    : computeVsMsrpPct(offer.priceEur, euFloorEur);
  return {
    ...offer,
    targetRole: target?.role ?? null,
    targetModelName: target?.modelName ?? null,
    targetReferencePriceEur: target?.referencePriceEur ?? null,
    targetMaxBudgetEur: target?.maxBudgetEur ?? null,
    targetAlertThreshold: target?.alertThreshold ?? null,
    vsMsrpPct: computeVsMsrpPct(offer.priceEur, refPrice),
    euFloorEur,
    vsEuPct,
    priceHistoryCount: historyCountByOfferId.get(offer.id) ?? 0,
    cloneSiblings,
  };
}

export interface CreateAppOptions {
  db?: Database;
  registry?: SourceRegistry;
  generativeClient?: GenerativeClient | null;
}

export function createApp(options: CreateAppOptions = {}) {
  ensureEnvLoaded();

  const resolveDb = (): Database => options.db ?? getDb();
  let cachedRegistry: SourceRegistry | null = options.registry ?? null;
  const resolveRegistry = (): SourceRegistry => {
    if (!cachedRegistry) {
      cachedRegistry = createApiSourceRegistry();
    }
    return cachedRegistry;
  };

  const scanStates = new Map<string, ScanState>();
  const activeScans = new Map<
    string,
    { startedAt: string; controller: AbortController }
  >();
  const livenessInProgress = new Set<string>();

  const getScanState = (huntId: string): ScanState =>
    scanStates.get(huntId) ?? {
      running: false,
      startedAt: null,
      lastFinishedAt: null,
      lastError: null,
    };

  const allowedOrigins = new Set<string>([
    'http://localhost:5173',
    'http://127.0.0.1:5173',
  ]);
  if (process.env.WEB_ORIGIN) {
    for (const o of process.env.WEB_ORIGIN.split(',')) {
      const trimmed = o.trim();
      if (trimmed) allowedOrigins.add(trimmed);
    }
  }

  const baseApp = new Hono();

  baseApp.use(
    '/api/*',
    cors({
      origin: (origin) => {
        if (!origin) return 'http://localhost:5173';
        return allowedOrigins.has(origin) ? origin : 'http://localhost:5173';
      },
      allowMethods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Content-Type', 'Authorization'],
    }),
  );

  baseApp.onError((err, c) => {
    const message =
      err instanceof Error ? err.message : 'Unexpected server error';
    console.error(`[api:error] ${c.req.method} ${c.req.path}: ${message}`);
    return c.json({ error: message }, 500);
  });

  const routes = baseApp
    .basePath('/api')
    // -----------------------------------------------------------------------
    // Health
    // -----------------------------------------------------------------------
    .get('/health', async (c) => {
      const db = resolveDb();
      const registry = resolveRegistry();
      let dbConnected = false;
      try {
        await db.execute(sql`SELECT 1`);
        dbConnected = true;
      } catch {
        dbConnected = false;
      }

      const aiConfig = getAiModelConfig();
      const status = dbConnected ? 'ok' : 'degraded';

      return c.json(
        {
          status,
          dbConnected,
          sources: registry.ids(),
          geminiConfigured: Boolean(aiConfig.apiKey),
          telegramConfigured: Boolean(process.env.TELEGRAM_BOT_TOKEN),
          timestamp: new Date().toISOString(),
        },
        dbConnected ? 200 : 503,
      );
    })

    // -----------------------------------------------------------------------
    // Hunts List
    // -----------------------------------------------------------------------
    .get('/hunts', async (c) => {
      const db = resolveDb();
      const registry = resolveRegistry();

      const [allHunts, allTargets, allOffers, recentRuns] = await Promise.all([
        listHunts(db),
        db.select().from(huntTargets).orderBy(asc(huntTargets.createdAt)),
        db
          .select()
          .from(offers)
          .orderBy(sql`${offers.huntUtilityScore} DESC NULLS LAST`, asc(offers.priceEur)),
        listRecentSourceRuns(db, { limit: 250 }),
      ]);

      const targetsByHunt = new Map<string, HuntTarget[]>();
      const targetById = new Map<string, HuntTarget>();
      for (const t of allTargets) {
        targetById.set(t.id, t);
        const list = targetsByHunt.get(t.huntId) ?? [];
        list.push(t);
        targetsByHunt.set(t.huntId, list);
      }

      const offersByHunt = new Map<string, Offer[]>();
      for (const o of allOffers) {
        const list = offersByHunt.get(o.huntId) ?? [];
        list.push(o);
        offersByHunt.set(o.huntId, list);
      }

      const funnelByHunt = new Map<string, { scanned: number; opened: number }>();
      const latestRunBySource = new Map<string, (typeof recentRuns)[number]>();
      for (const run of recentRuns) {
        if (!latestRunBySource.has(run.sourceId)) {
          latestRunBySource.set(run.sourceId, run);
        }
        if (
          run.huntId &&
          run.runType !== 'health_check' &&
          run.runType !== 'liveness_sweep' &&
          run.runType !== 'eu_benchmark'
        ) {
          const prev = funnelByHunt.get(run.huntId) ?? { scanned: 0, opened: 0 };
          prev.scanned += run.cardsFound;
          prev.opened += run.stage3Inspected;
          funnelByHunt.set(run.huntId, prev);
        }
      }

      const enrichedHunts = allHunts.map((hunt) => {
        const hTargets = targetsByHunt.get(hunt.id) ?? [];
        const hOffers = offersByHunt.get(hunt.id) ?? [];
        const topEligible = hOffers
          .filter(
            (o) =>
              (o.status === 'top_ranked' || o.status === 'saved') &&
              o.huntUtilityScore !== null &&
              o.priceEur !== null,
          )
          .sort((a, b) => (b.huntUtilityScore ?? 0) - (a.huntUtilityScore ?? 0))
          .slice(0, 5);

        const fallbackBest =
          topEligible[0] ??
          hOffers.find(
            (o) =>
              o.status === 'inspected' &&
              o.huntUtilityScore !== null &&
              o.priceEur !== null,
          ) ??
          null;

        const bestTarget = fallbackBest?.matchedTargetId
          ? targetById.get(fallbackBest.matchedTargetId) ?? null
          : null;
        const primaryTarget =
          hTargets.find((t) => t.role === 'primary') ?? hTargets[0] ?? null;
        const refPrice =
          bestTarget?.referencePriceEur ??
          hunt.referencePriceEur ??
          primaryTarget?.referencePriceEur ??
          null;

        const funnel = funnelByHunt.get(hunt.id) ?? { scanned: 0, opened: 0 };
        const filteredPct =
          funnel.scanned > 0
            ? Math.max(
                0,
                Math.min(
                  100,
                  Math.round(
                    ((funnel.scanned - funnel.opened) / funnel.scanned) * 100,
                  ),
                ),
              )
            : 0;

        const euFloorEur =
          bestTarget?.euBenchmarkJson?.lowestEur ??
          hunt.euBenchmarkJson?.lowestEur ??
          primaryTarget?.euBenchmarkJson?.lowestEur ??
          null;
        return {
          ...hunt,
          targets: hTargets,
          euFloorEur,
          bestDeal: fallbackBest
            ? {
                id: fallbackBest.id,
                priceEur: fallbackBest.priceEur,
                priceRaw: fallbackBest.priceRaw,
                currency: fallbackBest.currency,
                vsMsrpPct: computeVsMsrpPct(fallbackBest.priceEur, refPrice),
                vsEuPct: isEuReferenceSource(fallbackBest.sourceId)
                  ? null
                  : computeVsMsrpPct(fallbackBest.priceEur, euFloorEur),
                referencePriceEur: refPrice,
                targetRole: bestTarget?.role ?? null,
                targetModelName: bestTarget?.modelName ?? null,
                title: fallbackBest.title,
                url: fallbackBest.url,
                sourceId: fallbackBest.sourceId,
                huntUtilityScore: fallbackBest.huntUtilityScore,
                isHiddenGem: fallbackBest.isHiddenGem,
              }
            : null,
          topScore: fallbackBest?.huntUtilityScore ?? null,
          top5Count: topEligible.length,
          totalOffersCount: hOffers.length,
          funnelStats: {
            scanned: funnel.scanned,
            opened: funnel.opened,
            filteredPct,
          },
          scanInProgress: getScanState(hunt.id).running,
        };
      });

      const sourceHealth = registry.list().map((adapter) => {
        const last = latestRunBySource.get(adapter.id) ?? null;
        const healthStatus: 'healthy' | 'degraded' | 'failed' | 'unknown' =
          !last
            ? 'unknown'
            : last.status === 'success'
              ? 'healthy'
              : last.status === 'degraded'
                ? 'degraded'
                : last.status === 'failed'
                  ? 'failed'
                  : 'healthy';
        const isEu = isEuReferenceSource(adapter.id);
        return {
          id: adapter.id,
          name: adapter.name,
          type: adapter.type,
          region: isEu ? ('DE' as const) : ('RS' as const),
          isEuReference: isEu,
          status: healthStatus,
          lastRunAt: last?.startedAt ?? null,
          errorMessage: last?.errorMessage ?? null,
        };
      });

      return c.json({
        hunts: enrichedHunts,
        sourceHealth,
      });
    })

    // -----------------------------------------------------------------------
    // Stage 0: Compile & Refine Hunt Plan
    // -----------------------------------------------------------------------
    .post(
      '/hunts/compile',
      zValidator('json', compileHuntRequestSchema),
      async (c) => {
        const registry = resolveRegistry();
        const body = c.req.valid('json');
        const sourceCheck = validateRegisteredSources(body.enabledSources, registry);
        if (!sourceCheck.ok) {
          return c.json({ error: sourceCheck.error }, 400);
        }
        const result = await compileHuntPrompt({
          userPrompt: body.userPrompt,
          officialUrl: body.officialUrl ?? null,
          referencePriceEur: body.referencePriceEur ?? null,
          goalProfile: body.goalProfile,
          searchDepth: body.searchDepth,
          patienceLevel: body.patienceLevel,
          watchUnpricedLeads: body.watchUnpricedLeads,
          enabledSources: sourceCheck.value ?? null,
          sellerPreference: body.sellerPreference,
        });
        return c.json(result);
      },
    )

    .post(
      '/hunts/refine',
      zValidator('json', refineHuntRequestSchema),
      async (c) => {
        const registry = resolveRegistry();
        const body = c.req.valid('json');
        const sourceCheck = validateRegisteredSources(
          body.currentPlan.enabledSources,
          registry,
        );
        if (!sourceCheck.ok) {
          return c.json({ error: sourceCheck.error }, 400);
        }
        const currentPlan = {
          ...body.currentPlan,
          referencePriceEur: body.currentPlan.referencePriceEur ?? null,
          enabledSources: sourceCheck.value ?? null,
          sellerPreference: body.currentPlan.sellerPreference,
          rubric: body.currentPlan.rubric as CompiledRubric,
          targets: body.currentPlan.targets.map((t) => ({
            slug: t.slug,
            modelName: t.modelName,
            role: t.role,
            origin: t.origin,
            officialUrl: t.officialUrl ?? null,
            referencePriceEur: t.referencePriceEur ?? null,
            maxBudgetEur: t.maxBudgetEur ?? null,
            alertThreshold: t.alertThreshold,
            sourceQueries: t.sourceQueries as SourceQueries,
          })),
        };
        const result = await refineHuntPlan(currentPlan, body.feedback);
        return c.json(result);
      },
    )

    // -----------------------------------------------------------------------
    // Create Hunt (+ optional async baseline scan)
    // -----------------------------------------------------------------------
    .post(
      '/hunts',
      zValidator('json', createHuntRequestSchema),
      async (c) => {
        const db = resolveDb();
        const registry = resolveRegistry();
        const body = c.req.valid('json');
        const sourceCheck = validateRegisteredSources(body.enabledSources, registry);
        if (!sourceCheck.ok) {
          return c.json({ error: sourceCheck.error }, 400);
        }

        const hunt = await createHunt(db, {
          title: body.title,
          userPrompt: body.userPrompt,
          officialUrl: body.officialUrl ?? null,
          referencePriceEur: body.referencePriceEur ?? null,
          goalProfile: body.goalProfile,
          searchDepth: body.searchDepth,
          watchUnpricedLeads: body.watchUnpricedLeads,
          patienceLevel: body.patienceLevel,
          enabledSourcesJson: sourceCheck.value ?? null,
          sellerPreference: body.sellerPreference,
          compiledRubricJson: (body.compiledRubricJson as CompiledRubric | null) ?? null,
          planVersion: 1,
          status: body.status,
        });

        const existingSlugs = new Set<string>();
        const targetRows = body.targets.map((t) => {
          const slug = t.slug
            ? existingSlugs.has(t.slug)
              ? slugifyModel(t.slug, existingSlugs)
              : t.slug
            : slugifyModel(t.modelName, existingSlugs);
          existingSlugs.add(slug);
          const queries =
            t.sourceQueriesJson ??
            t.sourceQueries ??
            defaultQueriesForModel(t.modelName, t.maxBudgetEur);
          return {
            huntId: hunt.id,
            slug,
            modelName: t.modelName,
            role: t.role,
            origin: t.origin,
            officialUrl: t.officialUrl ?? null,
            referencePriceEur: t.referencePriceEur ?? null,
            maxBudgetEur: t.maxBudgetEur ?? null,
            alertThreshold: t.alertThreshold,
            sourceQueriesJson: queries as SourceQueries,
            enabled: t.enabled,
          };
        });

        const createdTargets = await createHuntTargets(db, targetRows);

        if (body.compileMeta) {
          await logDecisionEvaluation(db, {
            huntId: hunt.id,
            offerId: null,
            stage: 'stage0_compile',
            planVersion: 1,
            modelId: body.compileMeta.modelId,
            answersJson: {
              compiledTitle: hunt.title,
              targetCount: createdTargets.length,
            },
            inputTokens: body.compileMeta.inputTokens,
            outputTokens: body.compileMeta.outputTokens,
          });
        }

        let initialScanStarted = false;
        if (body.runInitialScan) {
          initialScanStarted = true;
          const startedAt = new Date().toISOString();
          const controller = new AbortController();
          activeScans.set(hunt.id, { startedAt, controller });
          scanStates.set(hunt.id, {
            running: true,
            startedAt,
            lastFinishedAt: null,
            lastError: null,
          });
          void runHuntScan({
            db,
            huntId: hunt.id,
            adapters: registry.list(),
            mode: 'baseline',
            signal: controller.signal,
          })
            .then(() => {
              if (activeScans.get(hunt.id)?.controller === controller) {
                activeScans.delete(hunt.id);
                scanStates.set(hunt.id, {
                  running: false,
                  startedAt,
                  lastFinishedAt: new Date().toISOString(),
                  lastError: null,
                });
              }
            })
            .catch((err) => {
              if (activeScans.get(hunt.id)?.controller === controller) {
                activeScans.delete(hunt.id);
                scanStates.set(hunt.id, {
                  running: false,
                  startedAt,
                  lastFinishedAt: new Date().toISOString(),
                  lastError: err instanceof Error ? err.message : String(err),
                });
              }
            });
        }

        return c.json(
          {
            hunt,
            targets: createdTargets,
            initialScanStarted,
          },
          201,
        );
      },
    )

    // -----------------------------------------------------------------------
    // Hunt Detail Workspace
    // -----------------------------------------------------------------------
    .get('/hunts/:id', async (c) => {
      const id = c.req.param('id');
      if (!isUuid(id)) {
        return c.json({ error: 'Hunt not found' }, 404);
      }
      const db = resolveDb();
      const huntWithTargets = await getHuntWithTargets(db, id);
      if (!huntWithTargets) {
        return c.json({ error: 'Hunt not found' }, 404);
      }

      const { targets, ...hunt } = huntWithTargets;
      const [allOffers, rules, recentRuns] = await Promise.all([
        listOffersByHunt(db, id),
        listFeedbackRulesByHunt(db, id),
        listRecentSourceRuns(db, { huntId: id, limit: 30 }),
      ]);

      const offerIds = allOffers.map((o) => o.id);
      const historyCountByOfferId = new Map<string, number>();
      if (offerIds.length > 0) {
        const countRows = await db
          .select({
            offerId: offerPriceHistory.offerId,
            count: sql<number>`count(*)::int`,
          })
          .from(offerPriceHistory)
          .where(inArray(offerPriceHistory.offerId, offerIds))
          .groupBy(offerPriceHistory.offerId);
        for (const r of countRows) {
          historyCountByOfferId.set(r.offerId, r.count);
        }
      }

      const targetById = new Map<string, HuntTarget>(
        targets.map((t) => [t.id, t]),
      );

      const cloneSiblingsByGroupId = new Map<string, Offer[]>();
      for (const o of allOffers) {
        if (
          o.cloneGroupId &&
          o.status !== 'expired' &&
          o.status !== 'rejected_by_user' &&
          o.status !== 'triaged_skip'
        ) {
          const list = cloneSiblingsByGroupId.get(o.cloneGroupId) ?? [];
          list.push(o);
          cloneSiblingsByGroupId.set(o.cloneGroupId, list);
        }
      }

      const getCloneSiblings = (offer: Offer): CloneSiblingSummary[] => {
        if (!offer.cloneGroupId) return [];
        const group = cloneSiblingsByGroupId.get(offer.cloneGroupId);
        if (!group || group.length <= 1) return [];
        return group
          .filter((other) => other.id !== offer.id)
          .sort((a, b) => {
            const priceDiff =
              (a.priceEur ?? Number.MAX_SAFE_INTEGER) -
              (b.priceEur ?? Number.MAX_SAFE_INTEGER);
            if (Math.abs(priceDiff) > 0.001) return priceDiff;
            return (b.huntUtilityScore ?? -1) - (a.huntUtilityScore ?? -1);
          })
          .map(toCloneSiblingSummary);
      };

      const enrichedAll = allOffers.map((o) =>
        enrichOffer(
          o,
          hunt,
          targetById,
          historyCountByOfferId,
          getCloneSiblings(o),
        ),
      );

      const top5 = enrichedAll
        .filter(
          (o) =>
            (o.status === 'top_ranked' || o.status === 'saved') &&
            o.huntUtilityScore !== null &&
            o.priceEur !== null,
        )
        .sort((a, b) => {
          const diff = (b.huntUtilityScore ?? 0) - (a.huntUtilityScore ?? 0);
          if (Math.abs(diff) > 0.001) return diff;
          return (
            (a.priceEur ?? Number.MAX_SAFE_INTEGER) -
            (b.priceEur ?? Number.MAX_SAFE_INTEGER)
          );
        })
        .slice(0, 5);

      const evaluatedOffers = enrichedAll.filter(
        (o) =>
          o.status !== 'rejected_by_user' && o.status !== 'unpriced_lead',
      );
      const unpricedLeads = enrichedAll.filter(
        (o) => o.status === 'unpriced_lead',
      );
      const rejectedOffers = enrichedAll.filter(
        (o) => o.status === 'rejected_by_user',
      );
      const expiredOffers = enrichedAll
        .filter((o) => o.status === 'expired')
        .sort((a, b) => {
          const aTime = (a.expiredAt ?? a.updatedAt).getTime();
          const bTime = (b.expiredAt ?? b.updatedAt).getTime();
          return bTime - aTime;
        });

      // Market Pulse calculations
      const cutoffMs = Date.now() - 60 * 24 * 60 * 60 * 1000;
      const validPriced = allOffers.filter(
        (o) =>
          o.status !== 'rejected_by_user' &&
          o.status !== 'triaged_skip' &&
          o.priceEur !== null &&
          o.priceEur > 2,
      );
      const recent60dPrices = validPriced
        .filter((o) => o.lastSeenAt.getTime() >= cutoffMs)
        .map((o) => o.priceEur!);
      const allValidPrices = validPriced.map((o) => o.priceEur!);

      const primaryTarget =
        targets.find((t) => t.role === 'primary') ?? targets[0] ?? null;
      const referencePriceEur =
        hunt.referencePriceEur ?? primaryTarget?.referencePriceEur ?? null;
      const median60dEur = median(
        recent60dPrices.length > 0 ? recent60dPrices : allValidPrices,
      );
      const lowestSeenEur =
        allValidPrices.length > 0 ? Math.min(...allValidPrices) : null;

      let totalScanned = 0;
      let totalOpened = 0;
      let lastLivenessMs: number | null = null;
      for (const r of recentRuns) {
        if (r.runType === 'liveness_sweep') {
          const ts = (r.finishedAt ?? r.startedAt).getTime();
          if (lastLivenessMs === null || ts > lastLivenessMs) {
            lastLivenessMs = ts;
          }
          continue;
        }
        if (r.runType === 'health_check' || r.runType === 'eu_benchmark') continue;
        totalScanned += r.cardsFound;
        totalOpened += r.stage3Inspected;
      }
      for (const o of allOffers) {
        if (o.lastCheckedAt) {
          const ts = o.lastCheckedAt.getTime();
          if (lastLivenessMs === null || ts > lastLivenessMs) {
            lastLivenessMs = ts;
          }
        }
      }
      const lastLivenessCheckedAt =
        lastLivenessMs !== null ? new Date(lastLivenessMs).toISOString() : null;
      const funnelSavingsPct =
        totalScanned > 0
          ? Math.max(
              0,
              Math.min(
                100,
                Math.round(((totalScanned - totalOpened) / totalScanned) * 100),
              ),
            )
          : 0;

      return c.json({
        hunt,
        targets,
        top5,
        evaluatedOffers,
        unpricedLeads,
        rejectedOffers,
        expiredOffers,
        feedbackRules: rules,
        recentRuns,
        scanState: getScanState(id),
        marketPulse: {
          referencePriceEur,
          median60dEur,
          lowestSeenEur,
          euFloorEur:
            hunt.euBenchmarkJson?.lowestEur ??
            primaryTarget?.euBenchmarkJson?.lowestEur ??
            null,
          idealoLowEur:
            hunt.euBenchmarkJson?.idealoLowEur ??
            primaryTarget?.euBenchmarkJson?.idealoLowEur ??
            null,
          amazonLowEur:
            hunt.euBenchmarkJson?.amazonLowEur ??
            primaryTarget?.euBenchmarkJson?.amazonLowEur ??
            null,
          euFetchedAt:
            hunt.euBenchmarkJson?.fetchedAt ??
            primaryTarget?.euBenchmarkJson?.fetchedAt ??
            null,
          funnelSavingsPct,
          totalScanned,
          totalOpened,
          expiredCount: expiredOffers.length,
          lastLivenessCheckedAt,
        },
      });
    })

    // -----------------------------------------------------------------------
    // Update / Delete Hunt
    // -----------------------------------------------------------------------
    .patch(
      '/hunts/:id',
      zValidator('json', updateHuntRequestSchema),
      async (c) => {
        const id = c.req.param('id');
        if (!isUuid(id)) {
          return c.json({ error: 'Hunt not found' }, 404);
        }
        const db = resolveDb();
        const registry = resolveRegistry();
        const existing = await getHuntById(db, id);
        if (!existing) {
          return c.json({ error: 'Hunt not found' }, 404);
        }

        const body = c.req.valid('json');
        const sourceCheck = validateRegisteredSources(body.enabledSources, registry);
        if (!sourceCheck.ok) {
          return c.json({ error: sourceCheck.error }, 400);
        }

        const promptOrRubricChanged =
          (body.userPrompt !== undefined &&
            body.userPrompt !== existing.userPrompt) ||
          body.compiledRubricJson !== undefined;

        const sellerPreferenceChanged =
          body.sellerPreference !== undefined &&
          body.sellerPreference !== existing.sellerPreference;

        const updated = await updateHunt(db, id, {
          ...(body.title !== undefined ? { title: body.title } : {}),
          ...(body.status !== undefined ? { status: body.status } : {}),
          ...(body.userPrompt !== undefined
            ? { userPrompt: body.userPrompt }
            : {}),
          ...(body.officialUrl !== undefined
            ? { officialUrl: body.officialUrl }
            : {}),
          ...(body.referencePriceEur !== undefined
            ? { referencePriceEur: body.referencePriceEur }
            : {}),
          ...(body.goalProfile !== undefined
            ? { goalProfile: body.goalProfile }
            : {}),
          ...(body.searchDepth !== undefined
            ? { searchDepth: body.searchDepth }
            : {}),
          ...(body.patienceLevel !== undefined
            ? { patienceLevel: body.patienceLevel }
            : {}),
          ...(body.watchUnpricedLeads !== undefined
            ? { watchUnpricedLeads: body.watchUnpricedLeads }
            : {}),
          ...(sourceCheck.value !== undefined
            ? { enabledSourcesJson: sourceCheck.value }
            : {}),
          ...(body.sellerPreference !== undefined
            ? { sellerPreference: body.sellerPreference }
            : {}),
          ...(body.compiledRubricJson !== undefined
            ? {
                compiledRubricJson: body.compiledRubricJson as CompiledRubric | null,
              }
            : {}),
          ...(promptOrRubricChanged
            ? { planVersion: existing.planVersion + 1 }
            : {}),
        });

        let reevaluation = null;
        if (body.reevaluate || sellerPreferenceChanged) {
          reevaluation = await reEvaluateHuntOffers({
            db,
            huntId: id,
            reRunDecision1: body.reRunDecision1 ?? false,
            ...(options.generativeClient !== undefined
              ? { generativeClient: options.generativeClient }
              : {}),
          });
        }

        return c.json({
          hunt: updated ?? existing,
          reevaluation,
        });
      },
    )

    .delete('/hunts/:id', async (c) => {
      const id = c.req.param('id');
      if (!isUuid(id)) {
        return c.json({ error: 'Hunt not found' }, 404);
      }
      const active = activeScans.get(id);
      if (active) {
        active.controller.abort('Hunt deleted');
        activeScans.delete(id);
      }
      scanStates.delete(id);
      livenessInProgress.delete(id);
      const db = resolveDb();
      const deleted = await deleteHunt(db, id);
      if (!deleted) {
        return c.json({ error: 'Hunt not found' }, 404);
      }
      return c.json({ deleted: true, id });
    })

    // -----------------------------------------------------------------------
    // Targets CRUD (+ Hidden Gem promotion)
    // -----------------------------------------------------------------------
    .post(
      '/hunts/:id/targets',
      zValidator(
        'json',
        createHuntTargetInputSchema.extend({
          promoteOfferId: z.string().uuid().optional(),
        }),
      ),
      async (c) => {
        const huntId = c.req.param('id');
        if (!isUuid(huntId)) {
          return c.json({ error: 'Hunt not found' }, 404);
        }
        const db = resolveDb();
        const hunt = await getHuntById(db, huntId);
        if (!hunt) {
          return c.json({ error: 'Hunt not found' }, 404);
        }

        const body = c.req.valid('json');
        const existingTargets = await listHuntTargets(db, huntId);
        const existingSlugs = new Set(existingTargets.map((t) => t.slug));
        const slug =
          body.slug && !existingSlugs.has(body.slug)
            ? body.slug
            : slugifyModel(body.slug ?? body.modelName, existingSlugs);

        const queries =
          body.sourceQueriesJson ??
          body.sourceQueries ??
          defaultQueriesForModel(body.modelName, body.maxBudgetEur);

        const target = await createHuntTarget(db, {
          huntId,
          slug,
          modelName: body.modelName,
          role: body.role,
          origin: body.origin,
          officialUrl: body.officialUrl ?? null,
          referencePriceEur: body.referencePriceEur ?? null,
          maxBudgetEur: body.maxBudgetEur ?? null,
          alertThreshold: body.alertThreshold,
          sourceQueriesJson: queries as SourceQueries,
          enabled: body.enabled,
        });

        if (body.promoteOfferId) {
          const offer = await getOfferById(db, body.promoteOfferId);
          if (offer && offer.huntId === huntId) {
            await updateOffer(db, offer.id, { matchedTargetId: target.id });
          }
        }

        const { top5 } = await recomputeHuntTop5(db, huntId, 5);
        return c.json({ target, top5 }, 201);
      },
    )

    .patch(
      '/hunts/:id/targets/:targetId',
      zValidator('json', updateTargetRequestSchema),
      async (c) => {
        const huntId = c.req.param('id');
        const targetId = c.req.param('targetId');
        if (!isUuid(huntId) || !isUuid(targetId)) {
          return c.json({ error: 'Target not found' }, 404);
        }
        const db = resolveDb();
        const targets = await listHuntTargets(db, huntId);
        const target = targets.find((t) => t.id === targetId);
        if (!target) {
          return c.json({ error: 'Target not found' }, 404);
        }

        const body = c.req.valid('json');
        const updated = await updateHuntTarget(db, targetId, {
          ...(body.modelName !== undefined
            ? { modelName: body.modelName }
            : {}),
          ...(body.role !== undefined ? { role: body.role } : {}),
          ...(body.origin !== undefined ? { origin: body.origin } : {}),
          ...(body.officialUrl !== undefined
            ? { officialUrl: body.officialUrl }
            : {}),
          ...(body.referencePriceEur !== undefined
            ? { referencePriceEur: body.referencePriceEur }
            : {}),
          ...(body.maxBudgetEur !== undefined
            ? { maxBudgetEur: body.maxBudgetEur }
            : {}),
          ...(body.alertThreshold !== undefined
            ? { alertThreshold: body.alertThreshold }
            : {}),
          ...(body.sourceQueriesJson !== undefined
            ? {
                sourceQueriesJson: body.sourceQueriesJson as SourceQueries | null,
              }
            : {}),
          ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
        });

        const { top5 } = await recomputeHuntTop5(db, huntId, 5);
        return c.json({ target: updated ?? target, top5 });
      },
    )

    .delete('/hunts/:id/targets/:targetId', async (c) => {
      const huntId = c.req.param('id');
      const targetId = c.req.param('targetId');
      if (!isUuid(huntId) || !isUuid(targetId)) {
        return c.json({ error: 'Target not found' }, 404);
      }
      const db = resolveDb();
      const targets = await listHuntTargets(db, huntId);
      if (!targets.some((t) => t.id === targetId)) {
        return c.json({ error: 'Target not found' }, 404);
      }
      await deleteHuntTarget(db, targetId);
      const { top5 } = await recomputeHuntTop5(db, huntId, 5);
      return c.json({ deleted: true, targetId, top5 });
    })

    // -----------------------------------------------------------------------
    // Manual Scan & Re-evaluation
    // -----------------------------------------------------------------------
    .post('/hunts/:id/scan', async (c) => {
      const huntId = c.req.param('id');
      if (!isUuid(huntId)) {
        return c.json({ error: 'Hunt not found' }, 404);
      }
      const db = resolveDb();
      const registry = resolveRegistry();
      const hunt = await getHuntById(db, huntId);
      if (!hunt) {
        return c.json({ error: 'Hunt not found' }, 404);
      }

      const currentState = getScanState(huntId);
      if (currentState.running) {
        return c.json(
          { error: 'A scan is already running for this hunt', scanState: currentState },
          409,
        );
      }

      let rawBody: unknown = {};
      try {
        const textBody = await c.req.text();
        if (textBody.trim()) {
          rawBody = JSON.parse(textBody);
        }
      } catch {
        return c.json({ error: 'Invalid JSON body' }, 400);
      }
      const parsed = scanHuntRequestSchema.safeParse(rawBody);
      if (!parsed.success) {
        return c.json({ error: parsed.error.message }, 400);
      }

      const { mode, sourceIds, maxStage3PerRun } = parsed.data;
      const sourceCheck = validateRegisteredSources(sourceIds, registry);
      if (!sourceCheck.ok) {
        return c.json({ error: sourceCheck.error }, 400);
      }

      const isAsync = c.req.query('async') === '1';
      const startedAt = new Date().toISOString();
      const controller = new AbortController();
      activeScans.set(huntId, { startedAt, controller });
      scanStates.set(huntId, {
        running: true,
        startedAt,
        lastFinishedAt: currentState.lastFinishedAt,
        lastError: null,
      });

      const runPromise = runHuntScan({
        db,
        huntId,
        adapters: registry.list(),
        sourceIds: sourceCheck.value ?? null,
        mode,
        maxStage3PerRun,
        signal: controller.signal,
      });

      if (isAsync) {
        void runPromise
          .then(() => {
            if (activeScans.get(huntId)?.controller === controller) {
              activeScans.delete(huntId);
              scanStates.set(huntId, {
                running: false,
                startedAt,
                lastFinishedAt: new Date().toISOString(),
                lastError: null,
              });
            }
          })
          .catch((err) => {
            if (activeScans.get(huntId)?.controller === controller) {
              activeScans.delete(huntId);
              scanStates.set(huntId, {
                running: false,
                startedAt,
                lastFinishedAt: new Date().toISOString(),
                lastError: err instanceof Error ? err.message : String(err),
              });
            }
          });
        return c.json({ started: true, huntId, mode }, 202);
      }

      try {
        const result = await runPromise;
        if (activeScans.get(huntId)?.controller === controller) {
          activeScans.delete(huntId);
          scanStates.set(huntId, {
            running: false,
            startedAt,
            lastFinishedAt: new Date().toISOString(),
            lastError: null,
          });
        }
        return c.json({
          huntId: result.huntId,
          runSummaries: result.runSummaries,
          top5: result.top5,
          alertCount: result.alertCandidates.length,
          aborted: Boolean(result.aborted),
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (activeScans.get(huntId)?.controller === controller) {
          activeScans.delete(huntId);
          scanStates.set(huntId, {
            running: false,
            startedAt,
            lastFinishedAt: new Date().toISOString(),
            lastError: msg,
          });
        }
        return c.json({ error: msg }, 500);
      }
    })

    .post('/hunts/:id/stop', async (c) => {
      const huntId = c.req.param('id');
      if (!isUuid(huntId)) {
        return c.json({ error: 'Hunt not found' }, 404);
      }
      const db = resolveDb();
      const existing = await getHuntById(db, huntId);
      if (!existing) {
        return c.json({ error: 'Hunt not found' }, 404);
      }

      let rawBody: unknown = undefined;
      try {
        const textBody = await c.req.text();
        if (textBody.trim()) {
          rawBody = JSON.parse(textBody);
        }
      } catch {
        return c.json({ error: 'Invalid JSON body' }, 400);
      }
      const parsed = stopHuntRequestSchema.safeParse(rawBody);
      if (!parsed.success) {
        return c.json({ error: parsed.error.message }, 400);
      }

      const pauseHunt = parsed.data?.pauseHunt !== false;
      let scanStopped = false;

      const active = activeScans.get(huntId);
      if (active) {
        active.controller.abort('Stopped by user');
        activeScans.delete(huntId);
        scanStates.set(huntId, {
          running: false,
          startedAt: active.startedAt,
          lastFinishedAt: new Date().toISOString(),
          lastError: null,
        });
        scanStopped = true;
      }

      let hunt = existing;
      if (pauseHunt && existing.status !== 'paused') {
        const updated = await updateHunt(db, huntId, { status: 'paused' });
        if (updated) {
          hunt = updated;
        }
      }

      return c.json({ hunt, scanStopped });
    })

    .post(
      '/hunts/:id/reevaluate',
      zValidator('json', reevaluateHuntRequestSchema),
      async (c) => {
        const huntId = c.req.param('id');
        if (!isUuid(huntId)) {
          return c.json({ error: 'Hunt not found' }, 404);
        }
        const db = resolveDb();
        const hunt = await getHuntById(db, huntId);
        if (!hunt) {
          return c.json({ error: 'Hunt not found' }, 404);
        }
        const body = c.req.valid('json');
        const result = await reEvaluateHuntOffers({
          db,
          huntId,
          reRunDecision1: body.reRunDecision1,
          ...(options.generativeClient !== undefined
            ? { generativeClient: options.generativeClient }
            : {}),
        });
        return c.json(result);
      },
    )

    .post('/hunts/:id/check-liveness', async (c) => {
      const huntId = c.req.param('id');
      if (!isUuid(huntId)) {
        return c.json({ error: 'Hunt not found' }, 404);
      }
      const db = resolveDb();
      const registry = resolveRegistry();
      const hunt = await getHuntById(db, huntId);
      if (!hunt) {
        return c.json({ error: 'Hunt not found' }, 404);
      }

      if (getScanState(huntId).running) {
        return c.json(
          { error: 'A scan is currently running for this hunt' },
          409,
        );
      }
      if (livenessInProgress.has(huntId)) {
        return c.json(
          { error: 'An availability check is already running for this hunt' },
          409,
        );
      }

      let rawBody: unknown = undefined;
      try {
        const textBody = await c.req.text();
        if (textBody.trim()) {
          rawBody = JSON.parse(textBody);
        }
      } catch {
        return c.json({ error: 'Invalid JSON body' }, 400);
      }
      const parsed = checkLivenessRequestSchema.safeParse(rawBody);
      if (!parsed.success) {
        return c.json({ error: parsed.error.message }, 400);
      }

      livenessInProgress.add(huntId);
      try {
        const result = await runLivenessSweep({
          db,
          huntId,
          adapters: registry.list(),
          topLimit: parsed.data?.topLimit,
          maxAgeMinutes: parsed.data?.maxAgeMinutes,
        });
        return c.json({
          huntsChecked: result.huntsChecked,
          offersChecked: result.offersChecked,
          expiredOffers: result.expiredOffers,
          priceDrops: result.priceDrops,
          savedPriceDropAlerts: result.savedPriceDropAlerts,
          promotedOffers: result.promotedOffers,
          errors: result.errors,
        });
      } finally {
        livenessInProgress.delete(huntId);
      }
    })

    .post('/hunts/:id/eu-benchmark', async (c) => {
      const huntId = c.req.param('id');
      if (!isUuid(huntId)) {
        return c.json({ error: 'Hunt not found' }, 404);
      }
      const db = resolveDb();
      const registry = resolveRegistry();
      const hunt = await getHuntById(db, huntId);
      if (!hunt) {
        return c.json({ error: 'Hunt not found' }, 404);
      }

      let rawBody: unknown = undefined;
      try {
        const textBody = await c.req.text();
        if (textBody.trim()) {
          rawBody = JSON.parse(textBody);
        }
      } catch {
        return c.json({ error: 'Invalid JSON body' }, 400);
      }

      const parsed = refreshEuBenchmarkRequestSchema.safeParse(rawBody);
      if (!parsed.success) {
        return c.json({ error: parsed.error.message }, 400);
      }

      try {
        const result = await fetchEuBenchmarkForHunt({
          db,
          huntId,
          adapters: registry.list(),
          targetId: parsed.data?.targetId ?? null,
          forceRefresh: parsed.data?.forceRefresh ?? true,
        });
        return c.json(result);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('not found')) {
          return c.json({ error: msg }, 404);
        }
        return c.json({ error: msg }, 500);
      }
    })

    // -----------------------------------------------------------------------
    // Market Trend Chart Data
    // -----------------------------------------------------------------------
    .get('/hunts/:id/trend', async (c) => {
      const huntId = c.req.param('id');
      if (!isUuid(huntId)) {
        return c.json({ error: 'Hunt not found' }, 404);
      }
      const db = resolveDb();
      const huntWithTargets = await getHuntWithTargets(db, huntId);
      if (!huntWithTargets) {
        return c.json({ error: 'Hunt not found' }, 404);
      }

      const { targets, ...hunt } = huntWithTargets;
      const targetById = new Map(targets.map((t) => [t.id, t]));
      const allOffers = await listOffersByHunt(db, huntId);
      const validOffers = allOffers.filter(
        (o) =>
          o.status !== 'rejected_by_user' &&
          o.status !== 'triaged_skip' &&
          o.status !== 'unpriced_lead',
      );
      const offerById = new Map(validOffers.map((o) => [o.id, o]));
      const validOfferIds = validOffers.map((o) => o.id);

      const historyRows =
        validOfferIds.length > 0
          ? await db
              .select()
              .from(offerPriceHistory)
              .where(inArray(offerPriceHistory.offerId, validOfferIds))
              .orderBy(asc(offerPriceHistory.recordedAt))
          : [];

      const offersWithHistory = new Set<string>();
      const points: Array<{
        timestamp: string;
        dateKey: string;
        priceEur: number;
        offerId: string;
        title: string;
        sourceId: string;
        targetModelName: string | null;
        targetRole: HuntTarget['role'] | null;
        status: Offer['status'];
        isHiddenGem: boolean;
        url: string;
      }> = [];

      for (const row of historyRows) {
        if (row.priceEur === null || row.priceEur <= 2) continue;
        const offer = offerById.get(row.offerId);
        if (!offer) continue;
        offersWithHistory.add(offer.id);
        const target = offer.matchedTargetId
          ? targetById.get(offer.matchedTargetId) ?? null
          : null;
        const iso = row.recordedAt.toISOString();
        points.push({
          timestamp: iso,
          dateKey: iso.slice(0, 10),
          priceEur: row.priceEur,
          offerId: offer.id,
          title: offer.title,
          sourceId: offer.sourceId,
          targetModelName: target?.modelName ?? null,
          targetRole: target?.role ?? null,
          status: offer.status,
          isHiddenGem: offer.isHiddenGem,
          url: offer.url,
        });
      }

      // Include any priced offer that lacks price_history rows yet
      for (const offer of validOffers) {
        if (
          offersWithHistory.has(offer.id) ||
          offer.priceEur === null ||
          offer.priceEur <= 2
        ) {
          continue;
        }
        const target = offer.matchedTargetId
          ? targetById.get(offer.matchedTargetId) ?? null
          : null;
        const iso = offer.firstSeenAt.toISOString();
        points.push({
          timestamp: iso,
          dateKey: iso.slice(0, 10),
          priceEur: offer.priceEur,
          offerId: offer.id,
          title: offer.title,
          sourceId: offer.sourceId,
          targetModelName: target?.modelName ?? null,
          targetRole: target?.role ?? null,
          status: offer.status,
          isHiddenGem: offer.isHiddenGem,
          url: offer.url,
        });
      }

      points.sort((a, b) => a.timestamp.localeCompare(b.timestamp));

      // Group daily series with rolling median
      const byDay = new Map<string, number[]>();
      for (const p of points) {
        const list = byDay.get(p.dateKey) ?? [];
        list.push(p.priceEur);
        byDay.set(p.dateKey, list);
      }

      const sortedDays = Array.from(byDay.keys()).sort();
      const cumulative: number[] = [];
      const dailySeries = sortedDays.map((date) => {
        const dayPrices = byDay.get(date) ?? [];
        cumulative.push(...dayPrices);
        return {
          date,
          dayMedianEur: median(dayPrices),
          rollingMedianEur: median(cumulative),
          minEur: dayPrices.length > 0 ? Math.min(...dayPrices) : null,
          maxEur: dayPrices.length > 0 ? Math.max(...dayPrices) : null,
          count: dayPrices.length,
        };
      });

      const primaryTarget =
        targets.find((t) => t.role === 'primary') ?? targets[0] ?? null;
      const referencePriceEur =
        hunt.referencePriceEur ?? primaryTarget?.referencePriceEur ?? null;
      const allPrices = points.map((p) => p.priceEur);

      return c.json({
        huntId,
        referencePriceEur,
        median60dEur: median(allPrices),
        lowestSeenEur: allPrices.length > 0 ? Math.min(...allPrices) : null,
        points,
        dailySeries,
      });
    })

    // -----------------------------------------------------------------------
    // Query Health Analysis & 1-Click Suggestion Application
    // -----------------------------------------------------------------------
    .get('/hunts/:id/query-health', async (c) => {
      const huntId = c.req.param('id');
      if (!isUuid(huntId)) {
        return c.json({ error: 'Hunt not found' }, 404);
      }
      const db = resolveDb();
      const hunt = await getHuntById(db, huntId);
      if (!hunt) {
        return c.json({ error: 'Hunt not found' }, 404);
      }
      const aiParam = c.req.query('ai');
      const useAiSuggestions = aiParam === '1' || aiParam === 'true';

      const report = await analyzeHuntQueryHealth({
        db,
        huntId,
        useAiSuggestions,
      });
      return c.json(report);
    })

    .post(
      '/hunts/:id/query-health/apply',
      zValidator('json', applyQueryHealthSuggestionRequestSchema),
      async (c) => {
        const huntId = c.req.param('id');
        if (!isUuid(huntId)) {
          return c.json({ error: 'Hunt not found' }, 404);
        }
        const db = resolveDb();
        const hunt = await getHuntById(db, huntId);
        if (!hunt) {
          return c.json({ error: 'Hunt not found' }, 404);
        }

        const { suggestion } = c.req.valid('json');
        if (suggestion.kind !== suggestion.patch.kind) {
          return c.json(
            { error: 'Suggestion kind must match patch.kind' },
            400,
          );
        }

        try {
          const result = await applyQueryHealthSuggestion({
            db,
            huntId,
            suggestion: suggestion as QueryHealthSuggestion,
          });
          return c.json(result);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          if (message.includes('not found')) {
            return c.json({ error: message }, 404);
          }
          return c.json({ error: message }, 400);
        }
      },
    )

    // -----------------------------------------------------------------------
    // Offers: Price History, Save, Reject ("Not Good")
    // -----------------------------------------------------------------------
    .get('/offers/:id/price-history', async (c) => {
      const id = c.req.param('id');
      if (!isUuid(id)) {
        return c.json({ error: 'Offer not found' }, 404);
      }
      const db = resolveDb();
      const offer = await getOfferById(db, id);
      if (!offer) {
        return c.json({ error: 'Offer not found' }, 404);
      }
      const history = await listOfferPriceHistory(db, id);
      return c.json({ offer, history });
    })

    .post('/offers/:id/save', async (c) => {
      const id = c.req.param('id');
      if (!isUuid(id)) {
        return c.json({ error: 'Offer not found' }, 404);
      }
      const db = resolveDb();
      const offer = await getOfferById(db, id);
      if (!offer) {
        return c.json({ error: 'Offer not found' }, 404);
      }

      const nextStatus = offer.status === 'saved' ? 'inspected' : 'saved';
      await updateOffer(db, offer.id, { status: nextStatus });
      const { top5 } = await recomputeHuntTop5(db, offer.huntId, 5);
      const refreshed = (await getOfferById(db, offer.id)) ?? {
        ...offer,
        status: nextStatus,
      };

      return c.json({
        offer: refreshed,
        saved: refreshed.status === 'saved',
        top5,
      });
    })

    .post(
      '/offers/:id/reject',
      zValidator('json', rejectOfferRequestSchema),
      async (c) => {
        const id = c.req.param('id');
        if (!isUuid(id)) {
          return c.json({ error: 'Offer not found' }, 404);
        }
        const db = resolveDb();
        const existing = await getOfferById(db, id);
        if (!existing) {
          return c.json({ error: 'Offer not found' }, 404);
        }
        const body = c.req.valid('json');
        const aiCfg = getAiModelConfig();
        const generativeClient =
          body.scope === 'general_rule' && aiCfg.apiKey
            ? createGenerativeClient({ defaultModel: aiCfg.copywriterModel })
            : null;

        const result = await applyOfferFeedback({
          db,
          offerId: id,
          scope: body.scope,
          reasonCode: body.reasonCode ?? null,
          userNote: body.userNote ?? null,
          targetBudgetEur: body.targetBudgetEur ?? null,
          blockSeller: body.blockSeller,
          generativeClient,
        });

        return c.json(result);
      },
    )

    // -----------------------------------------------------------------------
    // Learned Feedback Rules
    // -----------------------------------------------------------------------
    .post(
      '/hunts/:id/feedback-rules',
      zValidator('json', createFeedbackRuleRequestSchema),
      async (c) => {
        const huntId = c.req.param('id');
        if (!isUuid(huntId)) {
          return c.json({ error: 'Hunt not found' }, 404);
        }
        const db = resolveDb();
        const hunt = await getHuntById(db, huntId);
        if (!hunt) {
          return c.json({ error: 'Hunt not found' }, 404);
        }

        const body = c.req.valid('json');
        const aiCfg = getAiModelConfig();
        const generativeClient =
          options.generativeClient !== undefined
            ? options.generativeClient
            : aiCfg.apiKey
              ? createGenerativeClient({ defaultModel: aiCfg.copywriterModel })
              : null;

        const decisionQuestion = await distillRuleDecisionQuestion(
          body.userNote,
          body.reasonCode ?? null,
          generativeClient,
        );

        const rule = await createFeedbackRule(db, {
          huntId,
          sourceOfferId: null,
          scope: 'general_rule',
          reasonCode: body.reasonCode ?? 'custom_rule',
          userNote: body.userNote,
          decisionQuestion,
          blockedFingerprint: null,
          blockedSeller: null,
          active: true,
        });

        return c.json({ rule }, 201);
      },
    )

    .patch(
      '/feedback-rules/:id',
      zValidator('json', toggleFeedbackRuleRequestSchema),
      async (c) => {
        const id = c.req.param('id');
        if (!isUuid(id)) {
          return c.json({ error: 'Feedback rule not found' }, 404);
        }
        const db = resolveDb();
        const body = c.req.valid('json');
        const updated = await setFeedbackRuleActive(db, id, body.active);
        if (!updated) {
          return c.json({ error: 'Feedback rule not found' }, 404);
        }
        const { top5 } = await recomputeHuntTop5(db, updated.huntId, 5);
        return c.json({ rule: updated, top5 });
      },
    )

    // -----------------------------------------------------------------------
    // Sources, Health & Live Query Tester
    // -----------------------------------------------------------------------
    .get('/sources', async (c) => {
      const db = resolveDb();
      const registry = resolveRegistry();

      const recentRuns = await listRecentSourceRuns(db, { limit: 60 });
      const runsBySource = new Map<string, typeof recentRuns>();
      for (const r of recentRuns) {
        const list = runsBySource.get(r.sourceId) ?? [];
        list.push(r);
        runsBySource.set(r.sourceId, list);
      }

      const sources = registry.list().map((adapter) => {
        const sRuns = runsBySource.get(adapter.id) ?? [];
        const latest = sRuns[0] ?? null;
        const totalCardsFound = sRuns.reduce((sum, r) => sum + r.cardsFound, 0);
        const totalStage3 = sRuns.reduce((sum, r) => sum + r.stage3Inspected, 0);
        const healthStatus: 'healthy' | 'degraded' | 'failed' | 'unknown' =
          !latest
            ? 'unknown'
            : latest.status === 'success'
              ? 'healthy'
              : latest.status === 'degraded'
                ? 'degraded'
                : latest.status === 'failed'
                  ? 'failed'
                  : 'healthy';

        const isEu = isEuReferenceSource(adapter.id);
        return {
          id: adapter.id,
          name: adapter.name,
          type: adapter.type,
          region: isEu ? ('DE' as const) : ('RS' as const),
          isEuReference: isEu,
          defaultIntervalMinutes: adapter.defaultIntervalMinutes,
          capabilities: adapter.capabilities,
          latestStatus: healthStatus,
          latestRunAt: latest?.startedAt ?? null,
          latestRunType: latest?.runType ?? null,
          latestError: latest?.errorMessage ?? null,
          recentRunCount: sRuns.length,
          totalCardsFound,
          totalStage3Inspected: totalStage3,
        };
      });

      return c.json({
        sources,
        recentRuns,
      });
    })

    .post('/sources/:sourceId/health-check', async (c) => {
      const sourceId = c.req.param('sourceId');
      const db = resolveDb();
      const registry = resolveRegistry();
      const adapter = registry.get(sourceId);
      if (!adapter) {
        return c.json({ error: `Unknown source adapter: ${sourceId}` }, 404);
      }

      const run = await startSourceRun(db, {
        sourceId: adapter.id,
        huntId: null,
        runType: 'health_check',
      });

      try {
        const health = await adapter.healthCheck();
        const finished = await finishSourceRun(db, run.id, {
          status:
            health.status === 'healthy'
              ? 'success'
              : health.status === 'degraded'
                ? 'degraded'
                : 'failed',
          errorMessage: health.ok ? null : health.message ?? 'Health check failed',
        });
        return c.json({
          health: {
            ...health,
            checkedAt: health.checkedAt.toISOString(),
          },
          run: finished ?? run,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const finished = await finishSourceRun(db, run.id, {
          status: 'failed',
          errorMessage: message,
        });
        return c.json(
          {
            health: {
              sourceId: adapter.id,
              ok: false,
              status: 'down' as const,
              latencyMs: 0,
              message,
              checkedAt: new Date().toISOString(),
            },
            run: finished ?? run,
          },
          200,
        );
      }
    })

    .post(
      '/sources/:sourceId/test-query',
      zValidator('json', testSourceQuerySchema),
      async (c) => {
        const sourceId = c.req.param('sourceId');
        const registry = resolveRegistry();
        const adapter = registry.get(sourceId);
        if (!adapter) {
          return c.json({ error: `Unknown source adapter: ${sourceId}` }, 404);
        }

        const body = c.req.valid('json');
        const started = Date.now();

        if (body.mode === 'category_sweep') {
          if (!adapter.sweepCategory) {
            return c.json(
              {
                error: `Adapter "${sourceId}" does not support category sweep`,
              },
              400,
            );
          }
          const categoryUrl =
            body.categoryUrl ||
            (adapter.id === 'kp'
              ? KP_DEFAULT_3D_PRINTERS_CATEGORY_URL
              : adapter.id === 'kleinanzeigen'
                ? KLEINANZEIGEN_DEFAULT_3D_PRINTERS_CATEGORY_URL
                : undefined);
          const cards = await adapter.sweepCategory({
            categoryUrl,
            categoryId: body.categoryId,
            priceFromEur: body.priceFromEur ?? null,
            priceToEur: body.priceToEur ?? null,
            maxPages: body.maxPages,
            maxResults: body.maxResults,
          });
          return c.json({
            sourceId: adapter.id,
            mode: body.mode,
            latencyMs: Date.now() - started,
            count: cards.length,
            cards,
          });
        }

        if (!body.query) {
          return c.json({ error: 'Search query is required' }, 400);
        }

        const cards = await adapter.search({
          query: body.query,
          categoryUrl: body.categoryUrl,
          categoryId: body.categoryId,
          priceFromEur: body.priceFromEur ?? null,
          priceToEur: body.priceToEur ?? null,
          maxPages: body.maxPages,
          maxResults: body.maxResults,
        });

        return c.json({
          sourceId: adapter.id,
          mode: body.mode,
          latencyMs: Date.now() - started,
          count: cards.length,
          cards,
        });
      },
    )

    // -----------------------------------------------------------------------
    // AI Usage & Funnel Efficiency Metrics
    // -----------------------------------------------------------------------
    .get('/ai/usage', async (c) => {
      const db = resolveDb();
      const huntIdParam = c.req.query('huntId');
      const huntId = huntIdParam && isUuid(huntIdParam) ? huntIdParam : undefined;

      const [usageRows, funnelRows] = await Promise.all([
        getTokenUsageSummary(db, huntId),
        db
          .select({
            runCount: sql<number>`count(*)::int`,
            cardsFound: sql<number>`coalesce(sum(${sourceRuns.cardsFound}), 0)::int`,
            tier0Skipped: sql<number>`coalesce(sum(${sourceRuns.tier0Skipped}), 0)::int`,
            stage2Triaged: sql<number>`coalesce(sum(${sourceRuns.stage2Triaged}), 0)::int`,
            stage3Inspected: sql<number>`coalesce(sum(${sourceRuns.stage3Inspected}), 0)::int`,
          })
          .from(sourceRuns)
          .where(
            huntId
              ? and(
                  eq(sourceRuns.huntId, huntId),
                  sql`${sourceRuns.runType} NOT IN ('health_check', 'liveness_sweep', 'eu_benchmark')`,
                )
              : sql`${sourceRuns.runType} NOT IN ('health_check', 'liveness_sweep', 'eu_benchmark')`,
          ),
      ]);

      const DECISION1_INPUT_PER_M = 0.1;
      const GEN_INPUT_PER_M = 0.1;
      const GEN_OUTPUT_PER_M = 0.4;

      let totalInputTokens = 0;
      let totalOutputTokens = 0;
      let totalCalls = 0;

      let decision1InputTokens = 0;
      let decision1OutputTokens = 0;
      let decision1Calls = 0;

      let generativeInputTokens = 0;
      let generativeOutputTokens = 0;
      let generativeCalls = 0;

      const byStage = usageRows.map((row) => {
        totalInputTokens += row.inputTokens;
        totalOutputTokens += row.outputTokens;
        totalCalls += row.callCount;

        const isDecision =
          row.modelId.includes('decision') ||
          row.stage === 'stage2_triage' ||
          row.stage === 'stage3_evaluate';

        let estimatedCostUsd = 0;
        if (isDecision) {
          decision1InputTokens += row.inputTokens;
          decision1OutputTokens += row.outputTokens;
          decision1Calls += row.callCount;
          estimatedCostUsd = (row.inputTokens / 1_000_000) * DECISION1_INPUT_PER_M;
        } else {
          generativeInputTokens += row.inputTokens;
          generativeOutputTokens += row.outputTokens;
          generativeCalls += row.callCount;
          estimatedCostUsd =
            (row.inputTokens / 1_000_000) * GEN_INPUT_PER_M +
            (row.outputTokens / 1_000_000) * GEN_OUTPUT_PER_M;
        }

        return {
          ...row,
          isDecision,
          estimatedCostUsd: Math.round(estimatedCostUsd * 1_000_000) / 1_000_000,
        };
      });

      const decision1CostUsd =
        Math.round(((decision1InputTokens / 1_000_000) * DECISION1_INPUT_PER_M) * 1_000_000) /
        1_000_000;
      const generativeCostUsd =
        Math.round(
          ((generativeInputTokens / 1_000_000) * GEN_INPUT_PER_M +
            (generativeOutputTokens / 1_000_000) * GEN_OUTPUT_PER_M) *
            1_000_000,
        ) / 1_000_000;
      const estimatedTotalCostUsd =
        Math.round((decision1CostUsd + generativeCostUsd) * 1_000_000) /
        1_000_000;

      const f = funnelRows[0] ?? {
        runCount: 0,
        cardsFound: 0,
        tier0Skipped: 0,
        stage2Triaged: 0,
        stage3Inspected: 0,
      };
      const tier0Passed = Math.max(0, f.cardsFound - f.tier0Skipped);
      const funnelSavingsPct =
        f.cardsFound > 0
          ? Math.max(
              0,
              Math.min(
                100,
                Math.round(((f.cardsFound - f.stage3Inspected) / f.cardsFound) * 100),
              ),
            )
          : 0;

      return c.json({
        totals: {
          inputTokens: totalInputTokens,
          outputTokens: totalOutputTokens,
          calls: totalCalls,
          estimatedCostUsd: estimatedTotalCostUsd,
        },
        decision1: {
          inputTokens: decision1InputTokens,
          outputTokens: decision1OutputTokens,
          calls: decision1Calls,
          estimatedCostUsd: decision1CostUsd,
          ratePerMillionInputUsd: DECISION1_INPUT_PER_M,
        },
        generative: {
          inputTokens: generativeInputTokens,
          outputTokens: generativeOutputTokens,
          calls: generativeCalls,
          estimatedCostUsd: generativeCostUsd,
        },
        byStage,
        funnel: {
          runCount: f.runCount,
          cardsFound: f.cardsFound,
          tier0Skipped: f.tier0Skipped,
          tier0Passed,
          stage2Triaged: f.stage2Triaged,
          stage3Inspected: f.stage3Inspected,
          funnelSavingsPct,
        },
      });
    });

  return routes;
}

export const app = createApp();
export type AppType = typeof app;
