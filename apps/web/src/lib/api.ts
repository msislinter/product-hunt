import type { AppType } from '@product-hunt/api/app';
import type {
  FeedbackRule,
  Hunt,
  HuntTarget,
  Offer,
  OfferPriceHistoryRow,
  SourceRun,
} from '@product-hunt/db/schema';
import type {
  CompiledRubric,
  EuBenchmarkSnapshot,
  FeedbackScope,
  HuntGoalProfile,
  HuntStatus,
  SearchDepth,
  SellerPreference,
  SellerType,
  SourceQueries,
  TargetOrigin,
  TargetRole,
} from '@product-hunt/db/types';
import { hc } from 'hono/client';

export const rpc = hc<AppType>('');

async function parseJson<T>(res: Response): Promise<T> {
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }
  if (!res.ok) {
    const errMsg =
      typeof data === 'object' && data !== null && 'error' in data
        ? String((data as { error: unknown }).error)
        : `Request failed (${res.status})`;
    throw new Error(errMsg);
  }
  return data as T;
}

// ---------------------------------------------------------------------------
// Shared Wire Types (serialized Dates as ISO strings)
// ---------------------------------------------------------------------------
export type Serialized<T> = {
  [K in keyof T]: T[K] extends Date
    ? string
    : T[K] extends Date | null
      ? string | null
      : T[K];
};

export type HuntDto = Serialized<Hunt>;
export type HuntTargetDto = Serialized<HuntTarget>;
export type OfferDto = Serialized<Offer> & {
  discoveredByQuery?: string | null;
};
export type FeedbackRuleDto = Serialized<FeedbackRule>;
export type SourceRunDto = Serialized<SourceRun>;
export type PriceHistoryRowDto = Serialized<OfferPriceHistoryRow>;

export interface CloneSiblingSummaryDto {
  id: string;
  sourceId: string;
  title: string;
  url: string;
  priceEur: number | null;
  priceRaw: number | null;
  currency: string | null;
  location: string | null;
  sellerType: SellerType;
  hasStalePriceWarning: boolean;
  sellerJson: OfferDto['sellerJson'];
  huntUtilityScore: number | null;
  status: OfferDto['status'];
  lastSeenAt: string;
  lastCheckedAt: string | null;
}

export interface EnrichedOfferDto extends OfferDto {
  targetRole: TargetRole | null;
  targetModelName: string | null;
  targetReferencePriceEur: number | null;
  targetMaxBudgetEur: number | null;
  targetAlertThreshold: number | null;
  vsMsrpPct: number | null;
  euFloorEur?: number | null;
  vsEuPct?: number | null;
  priceHistoryCount: number;
  cloneSiblings?: CloneSiblingSummaryDto[];
}

export interface SourceHealthSummaryDto {
  id: string;
  name: string;
  type: 'classifieds' | 'retail_aggregator' | 'retail_store';
  region?: 'RS' | 'DE';
  isEuReference?: boolean;
  status: 'healthy' | 'degraded' | 'failed' | 'unknown';
  lastRunAt: string | null;
  errorMessage: string | null;
}

export interface HuntListItemDto extends HuntDto {
  targets: HuntTargetDto[];
  euFloorEur?: number | null;
  bestDeal: {
    id: string;
    priceEur: number | null;
    priceRaw: number | null;
    currency: string | null;
    vsMsrpPct: number | null;
    vsEuPct?: number | null;
    referencePriceEur: number | null;
    targetRole: TargetRole | null;
    targetModelName: string | null;
    title: string;
    url: string;
    sourceId: string;
    huntUtilityScore: number | null;
    isHiddenGem: boolean;
  } | null;
  topScore: number | null;
  top5Count: number;
  totalOffersCount: number;
  funnelStats: {
    scanned: number;
    opened: number;
    filteredPct: number;
  };
  scanInProgress: boolean;
}

export interface HuntsListResponse {
  hunts: HuntListItemDto[];
  sourceHealth: SourceHealthSummaryDto[];
}

export interface CompiledTargetPlanDto {
  slug: string;
  modelName: string;
  role: TargetRole;
  origin: 'prompt' | 'ai_suggested';
  officialUrl: string | null;
  referencePriceEur: number | null;
  maxBudgetEur: number | null;
  alertThreshold: number;
  sourceQueries: SourceQueries;
  enabled?: boolean;
}

export interface CompiledHuntPlanDto {
  title: string;
  referencePriceEur: number | null;
  goalProfile: HuntGoalProfile;
  searchDepth: SearchDepth;
  patienceLevel: number;
  watchUnpricedLeads: boolean;
  enabledSources?: string[] | null;
  sellerPreference?: SellerPreference;
  rubric: CompiledRubric;
  targets: CompiledTargetPlanDto[];
}

export interface CompilePlanResponse {
  plan: CompiledHuntPlanDto;
  modelId: string;
  inputTokens: number;
  outputTokens: number;
}

export interface HuntDetailResponse {
  hunt: HuntDto;
  targets: HuntTargetDto[];
  top5: EnrichedOfferDto[];
  evaluatedOffers: EnrichedOfferDto[];
  unpricedLeads: EnrichedOfferDto[];
  rejectedOffers: EnrichedOfferDto[];
  expiredOffers: EnrichedOfferDto[];
  feedbackRules: FeedbackRuleDto[];
  recentRuns: SourceRunDto[];
  scanState: {
    running: boolean;
    startedAt: string | null;
    lastFinishedAt: string | null;
    lastError: string | null;
  };
  marketPulse: {
    referencePriceEur: number | null;
    median60dEur: number | null;
    lowestSeenEur: number | null;
    euFloorEur?: number | null;
    idealoLowEur?: number | null;
    amazonLowEur?: number | null;
    euFetchedAt?: string | null;
    funnelSavingsPct: number;
    totalScanned: number;
    totalOpened: number;
    expiredCount: number;
    lastLivenessCheckedAt: string | null;
  };
}

export interface RefreshEuBenchmarkResponse {
  huntId: string;
  refreshed: boolean;
  primarySnapshot: EuBenchmarkSnapshot | null;
  targetSnapshots: Record<string, EuBenchmarkSnapshot>;
}

export interface LivenessCheckResponse {
  huntsChecked: number;
  offersChecked: number;
  expiredOffers: Array<{
    huntId: string;
    huntTitle: string;
    offer: OfferDto;
    expiredReason: string;
    wasSaved: boolean;
    wasTopRanked: boolean;
  }>;
  priceDrops: Array<{
    huntId: string;
    huntTitle: string;
    offer: OfferDto;
    previousPriceEur: number;
    newPriceEur: number;
    dropPct: number;
    wasSaved: boolean;
    wasTopRanked: boolean;
  }>;
  savedPriceDropAlerts: Array<{
    huntId: string;
    huntTitle: string;
    offer: OfferDto;
    previousPriceEur: number;
    newPriceEur: number;
    dropPct: number;
    wasSaved: boolean;
    wasTopRanked: boolean;
  }>;
  promotedOffers: Array<{
    huntId: string;
    huntTitle: string;
    offer: OfferDto;
    newRank: number;
  }>;
  errors: Array<{
    huntId: string;
    offerId: string;
    sourceId: string;
    message: string;
  }>;
}

export interface TrendResponse {
  huntId: string;
  referencePriceEur: number | null;
  median60dEur: number | null;
  lowestSeenEur: number | null;
  points: Array<{
    timestamp: string;
    dateKey: string;
    priceEur: number;
    offerId: string;
    title: string;
    sourceId: string;
    targetModelName: string | null;
    targetRole: TargetRole | null;
    status: string;
    isHiddenGem: boolean;
    url: string;
  }>;
  dailySeries: Array<{
    date: string;
    dayMedianEur: number | null;
    rollingMedianEur: number | null;
    minEur: number | null;
    maxEur: number | null;
    count: number;
  }>;
}

export interface SourcesResponse {
  sources: Array<{
    id: string;
    name: string;
    type: 'classifieds' | 'retail_aggregator' | 'retail_store';
    region?: 'RS' | 'DE';
    isEuReference?: boolean;
    defaultIntervalMinutes: number;
    capabilities: {
      requiresBrowser: boolean;
      supportsCategorySweep: boolean;
      supportsPriceFilter: boolean;
      hasCardThumbnails: boolean;
    };
    latestStatus: 'healthy' | 'degraded' | 'failed' | 'unknown';
    latestRunAt: string | null;
    latestRunType: string | null;
    latestError: string | null;
    recentRunCount: number;
    totalCardsFound: number;
    totalStage3Inspected: number;
  }>;
  recentRuns: SourceRunDto[];
}

export interface TestQueryCardDto {
  sourceId: string;
  externalId: string;
  url: string;
  title: string;
  priceRaw: number | null;
  currency: string | null;
  priceEur?: number | null;
  isNegotiable: boolean;
  conditionRaw?: string | null;
  location?: string | null;
  thumbnailUrl?: string | null;
  isPromoted?: boolean;
}

export interface TestQueryResponse {
  sourceId: string;
  mode: 'search' | 'category_sweep';
  latencyMs: number;
  count: number;
  cards: TestQueryCardDto[];
}

export interface AiUsageResponse {
  totals: {
    inputTokens: number;
    outputTokens: number;
    calls: number;
    estimatedCostUsd: number;
  };
  decision1: {
    inputTokens: number;
    outputTokens: number;
    calls: number;
    estimatedCostUsd: number;
    ratePerMillionInputUsd: number;
  };
  generative: {
    inputTokens: number;
    outputTokens: number;
    calls: number;
    estimatedCostUsd: number;
  };
  byStage: Array<{
    modelId: string;
    stage: string;
    callCount: number;
    inputTokens: number;
    outputTokens: number;
    isDecision: boolean;
    estimatedCostUsd: number;
  }>;
  funnel: {
    runCount: number;
    cardsFound: number;
    tier0Skipped: number;
    tier0Passed: number;
    stage2Triaged: number;
    stage3Inspected: number;
    funnelSavingsPct: number;
  };
}

export type OverallQueryHealthDto = 'healthy' | 'noisy' | 'needs_attention';
export type QueryHealthStatusDto =
  | 'healthy'
  | 'high_noise'
  | 'dead_query'
  | 'low_sample';
export type QueryHealthSuggestionKindDto =
  | 'add_negative_keywords'
  | 'tighten_query'
  | 'narrow_price_filter'
  | 'disable_query';

export type QueryHealthSuggestionPatchDto =
  | {
      kind: 'add_negative_keywords';
      negativeKeywordsToAdd: string[];
    }
  | {
      kind: 'tighten_query';
      targetId: string;
      sourceId: string;
      oldQuery: string;
      newQuery: string;
    }
  | {
      kind: 'narrow_price_filter';
      targetId: string;
      sourceId: string;
      priceFromEur?: number | null;
      priceToEur?: number | null;
    }
  | {
      kind: 'disable_query';
      targetId: string;
      sourceId: string;
      query: string;
    };

export interface QueryHealthSuggestionDto {
  id: string;
  kind: QueryHealthSuggestionKindDto;
  severity: 'warning' | 'info';
  title: string;
  reason: string;
  patch: QueryHealthSuggestionPatchDto;
}

export interface QueryHealthItemDto {
  targetId: string | null;
  targetSlug: string | null;
  targetModelName: string | null;
  sourceId: string;
  query: string;
  runType: 'search' | 'category_sweep';
  runsCount: number;
  totalCards: number;
  newCards: number;
  tier0Skipped: number;
  stage2Rejected: number;
  stage3Inspected: number;
  noiseRatio: number;
  status: QueryHealthStatusDto;
  topNoiseTerms: string[];
  suggestions: QueryHealthSuggestionDto[];
}

export interface HuntQueryHealthReportDto {
  huntId: string;
  overallHealth: OverallQueryHealthDto;
  evaluatedRuns: number;
  queries: QueryHealthItemDto[];
}

export interface ApplyQueryHealthSuggestionResponse {
  hunt: HuntDto;
  updatedTarget: HuntTargetDto | null;
  appliedKind: QueryHealthSuggestionKindDto;
}

export interface HealthResponse {
  status: string;
  dbConnected: boolean;
  sources: string[];
  geminiConfigured: boolean;
  telegramConfigured: boolean;
  timestamp: string;
}

// ---------------------------------------------------------------------------
// API Calls (backed by typed Hono RPC client)
// ---------------------------------------------------------------------------
export const api = {
  getHealth: async () =>
    parseJson<HealthResponse>(await rpc.api.health.$get()),

  listHunts: async () =>
    parseJson<HuntsListResponse>(await rpc.api.hunts.$get()),

  compileHunt: async (input: {
    userPrompt: string;
    officialUrl?: string | null;
    referencePriceEur?: number | null;
    goalProfile?: HuntGoalProfile;
    searchDepth?: SearchDepth;
    patienceLevel?: number;
    watchUnpricedLeads?: boolean;
    enabledSources?: string[] | null;
    sellerPreference?: SellerPreference;
  }) =>
    parseJson<CompilePlanResponse>(
      await rpc.api.hunts.compile.$post({ json: input }),
    ),

  refineHunt: async (input: {
    currentPlan: CompiledHuntPlanDto;
    feedback: string;
  }) =>
    parseJson<CompilePlanResponse>(
      await rpc.api.hunts.refine.$post({
        json: {
          currentPlan: {
            ...input.currentPlan,
            rubric: input.currentPlan.rubric as unknown as Record<string, unknown>,
            targets: input.currentPlan.targets.map((t) => ({
              ...t,
              enabled: t.enabled ?? true,
            })),
          } as Parameters<typeof rpc.api.hunts.refine.$post>[0]['json']['currentPlan'],
          feedback: input.feedback,
        },
      }),
    ),

  createHunt: async (input: {
    title: string;
    userPrompt: string;
    officialUrl?: string | null;
    referencePriceEur?: number | null;
    goalProfile: HuntGoalProfile;
    searchDepth: SearchDepth;
    watchUnpricedLeads: boolean;
    patienceLevel: number;
    enabledSources?: string[] | null;
    sellerPreference?: SellerPreference;
    compiledRubricJson?: CompiledRubric | null;
    status?: HuntStatus;
    targets: Array<{
      slug?: string;
      modelName: string;
      role: TargetRole;
      origin?: TargetOrigin;
      officialUrl?: string | null;
      referencePriceEur?: number | null;
      maxBudgetEur?: number | null;
      alertThreshold: number;
      sourceQueriesJson?: SourceQueries | null;
      enabled: boolean;
    }>;
    runInitialScan: boolean;
    compileMeta?: {
      modelId: string;
      inputTokens: number;
      outputTokens: number;
    };
  }) =>
    parseJson<{
      hunt: HuntDto;
      targets: HuntTargetDto[];
      initialScanStarted: boolean;
    }>(
      await fetch('/api/hunts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      }),
    ),

  getHuntDetail: async (id: string) =>
    parseJson<HuntDetailResponse>(
      await rpc.api.hunts[':id'].$get({ param: { id } }),
    ),

  updateHunt: async (
    id: string,
    patch: {
      title?: string;
      status?: HuntStatus;
      userPrompt?: string;
      officialUrl?: string | null;
      referencePriceEur?: number | null;
      goalProfile?: HuntGoalProfile;
      searchDepth?: SearchDepth;
      patienceLevel?: number;
      watchUnpricedLeads?: boolean;
      enabledSources?: string[] | null;
      sellerPreference?: SellerPreference;
      compiledRubricJson?: CompiledRubric | null;
      reevaluate?: boolean;
      reRunDecision1?: boolean;
    },
  ) =>
    parseJson<{ hunt: HuntDto }>(
      await fetch(`/api/hunts/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      }),
    ),

  stopHunt: async (id: string, options?: { pauseHunt?: boolean }) =>
    parseJson<{ hunt: HuntDto; scanStopped: boolean }>(
      await fetch(`/api/hunts/${encodeURIComponent(id)}/stop`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pauseHunt: options?.pauseHunt ?? true,
        }),
      }),
    ),

  deleteHunt: async (id: string) =>
    parseJson<{ deleted: boolean; id: string }>(
      await rpc.api.hunts[':id'].$delete({ param: { id } }),
    ),

  createTarget: async (
    huntId: string,
    input: {
      modelName: string;
      role: TargetRole;
      origin?: TargetOrigin;
      referencePriceEur?: number | null;
      maxBudgetEur?: number | null;
      alertThreshold?: number;
      enabled?: boolean;
      promoteOfferId?: string;
    },
  ) =>
    parseJson<{ target: HuntTargetDto }>(
      await fetch(`/api/hunts/${huntId}/targets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      }),
    ),

  updateTarget: async (
    huntId: string,
    targetId: string,
    patch: {
      modelName?: string;
      role?: TargetRole;
      referencePriceEur?: number | null;
      maxBudgetEur?: number | null;
      alertThreshold?: number;
      enabled?: boolean;
      sourceQueriesJson?: SourceQueries | null;
    },
  ) =>
    parseJson<{ target: HuntTargetDto }>(
      await fetch(`/api/hunts/${huntId}/targets/${targetId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      }),
    ),

  deleteTarget: async (huntId: string, targetId: string) =>
    parseJson<{ deleted: boolean }>(
      await rpc.api.hunts[':id'].targets[':targetId'].$delete({
        param: { id: huntId, targetId },
      }),
    ),

  scanHunt: async (
    huntId: string,
    options?: { mode?: 'steady' | 'baseline'; sourceIds?: string[]; async?: boolean },
  ) =>
    parseJson<{
      huntId: string;
      started?: boolean;
      runSummaries?: Array<{
        sourceId: string;
        status: string;
        cardsFound: number;
        stage3Inspected: number;
      }>;
      alertCount?: number;
    }>(
      await fetch(
        `/api/hunts/${huntId}/scan${options?.async ? '?async=1' : ''}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mode: options?.mode ?? 'steady',
            ...(options?.sourceIds && options.sourceIds.length > 0
              ? { sourceIds: options.sourceIds }
              : {}),
          }),
        },
      ),
    ),

  reevaluateHunt: async (huntId: string, reRunDecision1 = false) =>
    parseJson<{ huntId: string; evaluatedCount: number }>(
      await rpc.api.hunts[':id'].reevaluate.$post({
        param: { id: huntId },
        json: { reRunDecision1 },
      }),
    ),

  checkHuntLiveness: async (
    huntId: string,
    body?: { topLimit?: number; maxAgeMinutes?: number },
  ) =>
    parseJson<LivenessCheckResponse>(
      await fetch(`/api/hunts/${encodeURIComponent(huntId)}/check-liveness`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body ?? {}),
      }),
    ),

  refreshEuBenchmark: async (
    huntId: string,
    body?: { targetId?: string; forceRefresh?: boolean },
  ) =>
    parseJson<RefreshEuBenchmarkResponse>(
      await fetch(`/api/hunts/${encodeURIComponent(huntId)}/eu-benchmark`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          forceRefresh: body?.forceRefresh ?? true,
          ...(body?.targetId ? { targetId: body.targetId } : {}),
        }),
      }),
    ),

  getHuntTrend: async (huntId: string) =>
    parseJson<TrendResponse>(
      await rpc.api.hunts[':id'].trend.$get({ param: { id: huntId } }),
    ),

  getHuntQueryHealth: async (
    huntId: string,
    options?: { ai?: boolean },
  ) =>
    parseJson<HuntQueryHealthReportDto>(
      await fetch(
        `/api/hunts/${encodeURIComponent(huntId)}/query-health${options?.ai ? '?ai=1' : ''}`,
      ),
    ),

  applyQueryHealthSuggestion: async (
    huntId: string,
    suggestion: QueryHealthSuggestionDto,
  ) =>
    parseJson<ApplyQueryHealthSuggestionResponse>(
      await fetch(
        `/api/hunts/${encodeURIComponent(huntId)}/query-health/apply`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ suggestion }),
        },
      ),
    ),

  getOfferPriceHistory: async (offerId: string) =>
    parseJson<{ offer: OfferDto; history: PriceHistoryRowDto[] }>(
      await rpc.api.offers[':id']['price-history'].$get({
        param: { id: offerId },
      }),
    ),

  toggleSaveOffer: async (offerId: string) =>
    parseJson<{ offer: OfferDto; saved: boolean }>(
      await rpc.api.offers[':id'].save.$post({ param: { id: offerId } }),
    ),

  rejectOffer: async (
    offerId: string,
    input: {
      scope: FeedbackScope;
      reasonCode?: string | null;
      userNote?: string | null;
      targetBudgetEur?: number | null;
      blockSeller?: boolean;
    },
  ) =>
    parseJson<{
      offer: OfferDto;
      rule: FeedbackRuleDto;
      updatedTarget?: HuntTargetDto | null;
    }>(
      await rpc.api.offers[':id'].reject.$post({
        param: { id: offerId },
        json: input,
      }),
    ),

  addFeedbackRule: async (huntId: string, userNote: string) =>
    parseJson<{ rule: FeedbackRuleDto }>(
      await rpc.api.hunts[':id']['feedback-rules'].$post({
        param: { id: huntId },
        json: { userNote },
      }),
    ),

  toggleFeedbackRule: async (ruleId: string, active: boolean) =>
    parseJson<{ rule: FeedbackRuleDto }>(
      await rpc.api['feedback-rules'][':id'].$patch({
        param: { id: ruleId },
        json: { active },
      }),
    ),

  getSources: async () =>
    parseJson<SourcesResponse>(await rpc.api.sources.$get()),

  runSourceHealthCheck: async (sourceId: string) =>
    parseJson<{
      health: {
        sourceId: string;
        ok: boolean;
        status: 'healthy' | 'degraded' | 'down';
        latencyMs: number;
        message?: string;
        checkedAt: string;
      };
      run: SourceRunDto;
    }>(
      await rpc.api.sources[':sourceId']['health-check'].$post({
        param: { sourceId },
      }),
    ),

  testSourceQuery: async (
    sourceId: string,
    input: {
      mode: 'search' | 'category_sweep';
      query?: string;
      categoryUrl?: string;
      priceFromEur?: number | null;
      priceToEur?: number | null;
      maxPages?: number;
      maxResults?: number;
    },
  ) =>
    parseJson<TestQueryResponse>(
      await rpc.api.sources[':sourceId']['test-query'].$post({
        param: { sourceId },
        json: input,
      }),
    ),

  getAiUsage: async (huntId?: string) =>
    parseJson<AiUsageResponse>(
      await fetch(
        huntId ? `/api/ai/usage?huntId=${encodeURIComponent(huntId)}` : '/api/ai/usage',
      ),
    ),
};
