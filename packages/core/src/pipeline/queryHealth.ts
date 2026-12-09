import { createHash } from 'node:crypto';
import { Type, type Schema } from '@google/genai';
import {
  getHuntWithTargets,
  listRecentSourceRunsByHunt,
  updateHunt,
  updateHuntTarget,
  type CompiledRubric,
  type Database,
  type Hunt,
  type HuntTarget,
  type QueryRunStat,
  type SourceQueries,
  type SourceQuerySpec,
} from '@product-hunt/db';
import {
  createGenerativeClient,
  type GenerativeClient,
} from '../ai/generativeClient.js';
import { getAiModelConfig } from '../env.js';
import { normalizeSerbianText } from '../fingerprinting/fingerprint.js';

export type OverallQueryHealth = 'healthy' | 'noisy' | 'needs_attention';
export type QueryHealthStatus =
  | 'healthy'
  | 'high_noise'
  | 'dead_query'
  | 'low_sample';

export type QueryHealthSuggestionKind =
  | 'add_negative_keywords'
  | 'tighten_query'
  | 'narrow_price_filter'
  | 'disable_query';

export interface AddNegativeKeywordsPatch {
  kind: 'add_negative_keywords';
  negativeKeywordsToAdd: string[];
}

export interface TightenQueryPatch {
  kind: 'tighten_query';
  targetId: string;
  sourceId: string;
  oldQuery: string;
  newQuery: string;
}

export interface NarrowPriceFilterPatch {
  kind: 'narrow_price_filter';
  targetId: string;
  sourceId: string;
  priceFromEur?: number | null;
  priceToEur?: number | null;
}

export interface DisableQueryPatch {
  kind: 'disable_query';
  targetId: string;
  sourceId: string;
  query: string;
}

export type QueryHealthSuggestionPatch =
  | AddNegativeKeywordsPatch
  | TightenQueryPatch
  | NarrowPriceFilterPatch
  | DisableQueryPatch;

export interface QueryHealthSuggestion {
  id: string;
  kind: QueryHealthSuggestionKind;
  severity: 'warning' | 'info';
  title: string;
  reason: string;
  patch: QueryHealthSuggestionPatch;
}

export interface QueryHealthItem {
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
  status: QueryHealthStatus;
  topNoiseTerms: string[];
  suggestions: QueryHealthSuggestion[];
}

export interface HuntQueryHealthReport {
  huntId: string;
  overallHealth: OverallQueryHealth;
  evaluatedRuns: number;
  queries: QueryHealthItem[];
}

export interface AnalyzeHuntQueryHealthInput {
  db: Database;
  huntId: string;
  useAiSuggestions?: boolean;
  generativeClient?: GenerativeClient | null;
  maxRuns?: number;
}

export interface ApplyQueryHealthSuggestionInput {
  db: Database;
  huntId: string;
  suggestion: QueryHealthSuggestion;
}

export interface ApplyQueryHealthSuggestionResult {
  hunt: Hunt;
  updatedTarget: HuntTarget | null;
  appliedKind: QueryHealthSuggestionKind;
}

const NOISE_TERM_STOPWORDS = new Set([
  // Serbian common words & classifieds boilerplate
  'za',
  'na',
  'sa',
  'od',
  'do',
  'po',
  'ili',
  'kao',
  'kod',
  'bez',
  'sve',
  'svi',
  'samo',
  'novo',
  'nov',
  'nova',
  'nove',
  'novi',
  'polovno',
  'polovan',
  'polovna',
  'stanje',
  'stanju',
  'odlicno',
  'odlican',
  'odlicna',
  'super',
  'hitno',
  'cena',
  'fixno',
  'fiksno',
  'dogovor',
  'kontakt',
  'prodajem',
  'prodaja',
  'kupujem',
  'akcija',
  'snizenje',
  'snizeno',
  'garancija',
  'original',
  'originalna',
  'originalni',
  'beograd',
  'novi',
  'sad',
  'nis',
  'srbija',
  'oglas',
  'razno',
  'razni',
  'model',
  'modeli',
  'kom',
  'komad',
  'komada',
  'set',
  'komplet',
  'eur',
  'rsd',
  'din',
  // English generic words
  'the',
  'and',
  'for',
  'with',
  'from',
  'new',
  'used',
  'like',
  'good',
  'best',
  'pro',
  'max',
  'plus',
  'mini',
  'combo',
  'edition',
  'series',
  'kit',
  'pcs',
  'pack',
]);

function deterministicSuggestionId(parts: string[]): string {
  return (
    'qhs_' +
    createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 16)
  );
}

function buildExcludedTokenSet(texts: Array<string | null | undefined>): Set<string> {
  const excluded = new Set<string>();
  for (const raw of texts) {
    if (!raw) continue;
    for (const tok of normalizeSerbianText(raw).split(' ')) {
      if (tok) excluded.add(tok);
    }
  }
  return excluded;
}

/**
 * Extracts top recurring non-target noise tokens from rejected card titles.
 * Counts document frequency (distinct titles containing a token) so single noisy
 * titles cannot skew the ranking.
 */
export function extractTopRejectedTerms(
  rejectedTitles: string[],
  excludeTexts: Array<string | null | undefined> = [],
  limit = 8,
): string[] {
  if (rejectedTitles.length === 0) return [];

  const excluded = buildExcludedTokenSet(excludeTexts);
  const docFreq = new Map<string, number>();

  for (const title of rejectedTitles) {
    const normalized = normalizeSerbianText(title);
    if (!normalized) continue;
    const uniqueTokens = new Set(normalized.split(' ').filter(Boolean));
    for (const tok of uniqueTokens) {
      if (tok.length < 3) continue;
      if (/^\d+$/.test(tok)) continue;
      if (NOISE_TERM_STOPWORDS.has(tok)) continue;
      if (excluded.has(tok)) continue;
      docFreq.set(tok, (docFreq.get(tok) ?? 0) + 1);
    }
  }

  const ranked = Array.from(docFreq.entries())
    .sort((a, b) => {
      if (b[1] !== a[1]) return b[1] - a[1];
      return a[0].localeCompare(b[0]);
    })
    .map(([term]) => term);

  return ranked.slice(0, limit);
}

interface AggregatedQueryBucket {
  sourceId: string;
  targetId: string | null;
  targetSlug: string | null;
  query: string;
  runType: 'search' | 'category_sweep';
  runsCount: number;
  totalCards: number;
  newCards: number;
  tier0Skipped: number;
  stage2Rejected: number;
  stage3Inspected: number;
  termCounts: Map<string, number>;
}

const AI_QUERY_REWRITE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    rewrittenQuery: { type: Type.STRING },
    negativeKeywordsToAdd: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
    reason: { type: Type.STRING },
  },
  required: ['rewrittenQuery', 'reason'],
};

async function generateAiQueryRewrite(
  item: QueryHealthItem,
  hunt: Hunt,
  target: HuntTarget,
  generativeClient: GenerativeClient,
): Promise<{
  rewrittenQuery: string;
  negativeKeywordsToAdd?: string[];
  reason: string;
} | null> {
  try {
    const cfg = getAiModelConfig();
    const res = await generativeClient.generateStructuredJson<{
      rewrittenQuery?: string;
      negativeKeywordsToAdd?: string[];
      reason?: string;
    }>({
      model: cfg.copywriterModel,
      systemInstruction:
        'You optimize Serbian marketplace search queries (KupujemProdajem, ePonuda, Ananas, Gigatron). Given a noisy or zero-result query, return a sharper, practical search query (2-5 words, no boolean syntax) and optional Serbian/English negative keywords.',
      prompt: JSON.stringify({
        hunt_title: hunt.title,
        user_prompt: hunt.userPrompt,
        source_id: item.sourceId,
        target_model: target.modelName,
        current_query: item.query,
        status: item.status,
        noise_ratio: item.noiseRatio,
        total_cards: item.totalCards,
        runs_count: item.runsCount,
        top_noise_terms: item.topNoiseTerms,
      }),
      responseSchema: AI_QUERY_REWRITE_SCHEMA,
      temperature: 0.2,
      timeoutMs: 12_000,
    });
    const rewritten = res.data.rewrittenQuery?.trim();
    if (!rewritten || normalizeSerbianText(rewritten) === normalizeSerbianText(item.query)) {
      return null;
    }
    return {
      rewrittenQuery: rewritten,
      negativeKeywordsToAdd: res.data.negativeKeywordsToAdd,
      reason: res.data.reason?.trim() || 'AI-suggested localized query rewrite.',
    };
  } catch {
    return null;
  }
}

function buildHeuristicTighterQuery(
  oldQuery: string,
  target: HuntTarget,
): string | null {
  const normOld = normalizeSerbianText(oldQuery);
  const normModel = normalizeSerbianText(target.modelName);
  if (!normModel || normOld === normModel) return null;

  const oldTokens = normOld.split(' ').filter(Boolean);
  const modelTokens = normModel.split(' ').filter(Boolean);

  // If current query is too broad (fewer tokens than modelName), tighten toward canonical model name
  if (oldTokens.length < modelTokens.length) {
    return target.modelName.trim();
  }
  return null;
}

function buildHeuristicBroaderQueryForDead(
  oldQuery: string,
  target: HuntTarget,
): string | null {
  const normOld = normalizeSerbianText(oldQuery);
  const oldTokens = normOld.split(' ').filter(Boolean);
  if (oldTokens.length >= 3) {
    // Drop trailing qualifier (e.g. "Combo", "Pro", "EU", "2026") to broaden dead query
    const shortened = oldQuery.trim().split(/\s+/).slice(0, Math.max(2, oldTokens.length - 1)).join(' ');
    if (normalizeSerbianText(shortened) !== normOld) {
      return shortened;
    }
  }
  const modelTokens = target.modelName.trim().split(/\s+/);
  if (modelTokens.length >= 2) {
    const candidate = modelTokens.slice(0, 2).join(' ');
    if (normalizeSerbianText(candidate) !== normOld) {
      return candidate;
    }
  }
  return null;
}

function resolvePriceFloorSuggestion(target: HuntTarget): {
  priceFromEur: number;
  priceToEur: number | null;
} | null {
  const anchor = target.referencePriceEur ?? target.maxBudgetEur;
  if (!anchor || anchor <= 40) return null;
  const priceFromEur = Math.max(15, Math.round(anchor * 0.25));
  const priceToEur = target.maxBudgetEur ?? null;
  return { priceFromEur, priceToEur };
}

/**
 * Analyzes per-query telemetry across recent source runs for a hunt,
 * classifying queries (`healthy` | `high_noise` | `dead_query` | `low_sample`)
 * and generating structured actionable optimization suggestions.
 */
export async function analyzeHuntQueryHealth(
  input: AnalyzeHuntQueryHealthInput,
): Promise<HuntQueryHealthReport> {
  const { db, huntId } = input;
  const hunt = await getHuntWithTargets(db, huntId);
  if (!hunt) {
    throw new Error(`Hunt not found: ${huntId}`);
  }

  const recentRuns = await listRecentSourceRunsByHunt(
    db,
    huntId,
    input.maxRuns ?? 50,
  );
  const enabledSourceSet = Array.isArray(hunt.enabledSourcesJson)
    ? new Set(hunt.enabledSourcesJson)
    : null;
  const runsWithStats = recentRuns.filter(
    (r) =>
      Array.isArray(r.queryStatsJson) &&
      r.queryStatsJson.length > 0 &&
      (!enabledSourceSet || enabledSourceSet.has(r.sourceId)),
  );

  const targetById = new Map<string, HuntTarget>(
    hunt.targets.map((t) => [t.id, t]),
  );
  const targetBySlug = new Map<string, HuntTarget>(
    hunt.targets.map((t) => [t.slug, t]),
  );

  const existingNegativeSet = new Set(
    (hunt.compiledRubricJson?.negativeKeywords ?? [])
      .map((kw) => normalizeSerbianText(kw))
      .filter(Boolean),
  );

  const buckets = new Map<string, AggregatedQueryBucket>();

  for (const run of runsWithStats) {
    const stats = run.queryStatsJson as QueryRunStat[];
    for (const stat of stats) {
      const target =
        (stat.targetId ? targetById.get(stat.targetId) : undefined) ??
        (stat.targetSlug ? targetBySlug.get(stat.targetSlug) : undefined) ??
        null;
      const resolvedTargetId = stat.targetId ?? target?.id ?? null;
      const resolvedTargetSlug = stat.targetSlug ?? target?.slug ?? null;
      const key = `${run.sourceId}|${stat.runType}|${resolvedTargetId ?? ''}|${stat.query}`;

      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = {
          sourceId: run.sourceId,
          targetId: resolvedTargetId,
          targetSlug: resolvedTargetSlug,
          query: stat.query,
          runType: stat.runType,
          runsCount: 0,
          totalCards: 0,
          newCards: 0,
          tier0Skipped: 0,
          stage2Rejected: 0,
          stage3Inspected: 0,
          termCounts: new Map(),
        };
        buckets.set(key, bucket);
      }

      bucket.runsCount += 1;
      bucket.totalCards += stat.cardsFound;
      bucket.newCards += stat.newCards;
      bucket.tier0Skipped += stat.tier0Skipped;
      bucket.stage2Rejected += stat.stage2Rejected;
      bucket.stage3Inspected += stat.stage3Inspected;

      for (const term of stat.topRejectedTerms ?? []) {
        const norm = normalizeSerbianText(term);
        if (!norm || norm.length < 3 || NOISE_TERM_STOPWORDS.has(norm)) continue;
        bucket.termCounts.set(norm, (bucket.termCounts.get(norm) ?? 0) + 1);
      }
    }
  }

  let generativeClient: GenerativeClient | null =
    input.generativeClient ?? null;
  if (input.useAiSuggestions && !generativeClient) {
    try {
      const cfg = getAiModelConfig();
      if (cfg.apiKey) {
        generativeClient = createGenerativeClient({
          defaultModel: cfg.copywriterModel,
        });
      }
    } catch {
      generativeClient = null;
    }
  }

  const items: QueryHealthItem[] = [];

  for (const bucket of buckets.values()) {
    const target = bucket.targetId
      ? targetById.get(bucket.targetId) ?? null
      : null;

    const targetExcluded = buildExcludedTokenSet([
      target?.modelName,
      bucket.query,
      ...hunt.targets.map((t) => t.modelName),
    ]);

    const topNoiseTerms = Array.from(bucket.termCounts.entries())
      .filter(([term]) => !targetExcluded.has(term))
      .sort((a, b) => {
        if (b[1] !== a[1]) return b[1] - a[1];
        return a[0].localeCompare(b[0]);
      })
      .map(([term]) => term)
      .slice(0, 8);

    const evaluatedCount = Math.max(
      bucket.newCards,
      bucket.tier0Skipped + bucket.stage2Rejected + bucket.stage3Inspected,
    );
    const rejectedCount = bucket.tier0Skipped + bucket.stage2Rejected;
    const noiseRatio =
      evaluatedCount > 0
        ? Math.min(1, Math.round((rejectedCount / evaluatedCount) * 1000) / 1000)
        : 0;

    let status: QueryHealthStatus;
    if (bucket.runsCount >= 3 && bucket.totalCards === 0) {
      status = 'dead_query';
    } else if (
      (bucket.totalCards >= 5 || evaluatedCount >= 5) &&
      noiseRatio >= 0.85
    ) {
      status = 'high_noise';
    } else if (bucket.totalCards === 0 || (bucket.runsCount < 2 && evaluatedCount < 5)) {
      status = 'low_sample';
    } else {
      status = 'healthy';
    }

    const suggestions: QueryHealthSuggestion[] = [];
    const baseItem: QueryHealthItem = {
      targetId: bucket.targetId,
      targetSlug: bucket.targetSlug,
      targetModelName: target?.modelName ?? null,
      sourceId: bucket.sourceId,
      query: bucket.query,
      runType: bucket.runType,
      runsCount: bucket.runsCount,
      totalCards: bucket.totalCards,
      newCards: bucket.newCards,
      tier0Skipped: bucket.tier0Skipped,
      stage2Rejected: bucket.stage2Rejected,
      stage3Inspected: bucket.stage3Inspected,
      noiseRatio,
      status,
      topNoiseTerms,
      suggestions,
    };

    if (status === 'high_noise') {
      const candidateNegatives = topNoiseTerms
        .filter((term) => !existingNegativeSet.has(term))
        .slice(0, 5);

      if (candidateNegatives.length > 0) {
        suggestions.push({
          id: deterministicSuggestionId([
            huntId,
            bucket.sourceId,
            bucket.targetId ?? '',
            bucket.query,
            'add_negative_keywords',
            candidateNegatives.join(','),
          ]),
          kind: 'add_negative_keywords',
          severity: 'warning',
          title: `Add ${candidateNegatives.length} negative keyword${candidateNegatives.length === 1 ? '' : 's'}`,
          reason: `Query "${bucket.query}" on ${bucket.sourceId} had ${Math.round(noiseRatio * 100)}% noise (${rejectedCount}/${evaluatedCount} rejected). Top recurring noise terms: ${candidateNegatives.join(', ')}.`,
          patch: {
            kind: 'add_negative_keywords',
            negativeKeywordsToAdd: candidateNegatives,
          },
        });
      }

      if (target && bucket.runType === 'search') {
        let tightenedQuery = buildHeuristicTighterQuery(bucket.query, target);
        let tightenReason = `Query "${bucket.query}" is broader than target "${target.modelName}" and returned ${Math.round(noiseRatio * 100)}% noise.`;

        if (input.useAiSuggestions && generativeClient) {
          const aiRewrite = await generateAiQueryRewrite(
            baseItem,
            hunt,
            target,
            generativeClient,
          );
          if (aiRewrite) {
            tightenedQuery = aiRewrite.rewrittenQuery;
            tightenReason = aiRewrite.reason;
          }
        }

        if (tightenedQuery) {
          suggestions.push({
            id: deterministicSuggestionId([
              huntId,
              bucket.sourceId,
              target.id,
              bucket.query,
              'tighten_query',
              tightenedQuery,
            ]),
            kind: 'tighten_query',
            severity: 'warning',
            title: `Tighten query to "${tightenedQuery}"`,
            reason: tightenReason,
            patch: {
              kind: 'tighten_query',
              targetId: target.id,
              sourceId: bucket.sourceId,
              oldQuery: bucket.query,
              newQuery: tightenedQuery,
            },
          });
        }

        const currentSpec = target.sourceQueriesJson?.[bucket.sourceId];
        if (!currentSpec?.priceFromEur) {
          const floor = resolvePriceFloorSuggestion(target);
          if (floor) {
            suggestions.push({
              id: deterministicSuggestionId([
                huntId,
                bucket.sourceId,
                target.id,
                bucket.query,
                'narrow_price_filter',
                String(floor.priceFromEur),
              ]),
              kind: 'narrow_price_filter',
              severity: 'info',
              title: `Set minimum price floor to €${floor.priceFromEur}`,
              reason: `Adding a €${floor.priceFromEur} minimum price filter on ${bucket.sourceId} prevents cheap accessories from flooding "${bucket.query}".`,
              patch: {
                kind: 'narrow_price_filter',
                targetId: target.id,
                sourceId: bucket.sourceId,
                priceFromEur: floor.priceFromEur,
                priceToEur: floor.priceToEur,
              },
            });
          }
        }
      }
    } else if (status === 'dead_query' && target && bucket.runType === 'search') {
      let rewriteQuery = buildHeuristicBroaderQueryForDead(bucket.query, target);
      let rewriteReason = `Query "${bucket.query}" on ${bucket.sourceId} returned 0 listings across ${bucket.runsCount} runs. Broadening the phrase can catch real ads.`;

      if (input.useAiSuggestions && generativeClient) {
        const aiRewrite = await generateAiQueryRewrite(
          baseItem,
          hunt,
          target,
          generativeClient,
        );
        if (aiRewrite) {
          rewriteQuery = aiRewrite.rewrittenQuery;
          rewriteReason = aiRewrite.reason;
        }
      }

      if (rewriteQuery) {
        suggestions.push({
          id: deterministicSuggestionId([
            huntId,
            bucket.sourceId,
            target.id,
            bucket.query,
            'tighten_query',
            rewriteQuery,
          ]),
          kind: 'tighten_query',
          severity: 'warning',
          title: `Rewrite dead query to "${rewriteQuery}"`,
          reason: rewriteReason,
          patch: {
            kind: 'tighten_query',
            targetId: target.id,
            sourceId: bucket.sourceId,
            oldQuery: bucket.query,
            newQuery: rewriteQuery,
          },
        });
      }

      suggestions.push({
        id: deterministicSuggestionId([
          huntId,
          bucket.sourceId,
          target.id,
          bucket.query,
          'disable_query',
        ]),
        kind: 'disable_query',
        severity: 'info',
        title: `Disable dead query "${bucket.query}"`,
        reason: `Query "${bucket.query}" on ${bucket.sourceId} returned 0 listings across ${bucket.runsCount} runs and wastes crawl budget.`,
        patch: {
          kind: 'disable_query',
          targetId: target.id,
          sourceId: bucket.sourceId,
          query: bucket.query,
        },
      });
    }

    items.push(baseItem);
  }

  // Sort problem queries first (dead_query, high_noise, low_sample, healthy)
  const statusRank: Record<QueryHealthStatus, number> = {
    dead_query: 0,
    high_noise: 1,
    low_sample: 2,
    healthy: 3,
  };
  items.sort((a, b) => {
    const rDiff = statusRank[a.status] - statusRank[b.status];
    if (rDiff !== 0) return rDiff;
    return b.noiseRatio - a.noiseRatio;
  });

  const deadCount = items.filter((q) => q.status === 'dead_query').length;
  const noisyCount = items.filter((q) => q.status === 'high_noise').length;

  let overallHealth: OverallQueryHealth = 'healthy';
  if (
    deadCount > 0 ||
    (noisyCount >= 2 && items.length > 0 && noisyCount >= items.length / 2)
  ) {
    overallHealth = 'needs_attention';
  } else if (noisyCount > 0) {
    overallHealth = 'noisy';
  }

  return {
    huntId,
    overallHealth,
    evaluatedRuns: runsWithStats.length,
    queries: items,
  };
}

function getOrInitSourceSpec(
  target: HuntTarget,
  sourceId: string,
): { queries: SourceQueries; spec: SourceQuerySpec } {
  const queries: SourceQueries = { ...(target.sourceQueriesJson ?? {}) };
  const existing = queries[sourceId];
  const fallbackKeywords =
    existing?.keywords ??
    (sourceId === 'ananas' || sourceId === 'gigatron'
      ? queries.eponuda?.keywords
      : undefined) ?? [target.modelName];

  const spec: SourceQuerySpec = existing
    ? { ...existing, keywords: [...existing.keywords] }
    : {
        keywords: [...fallbackKeywords],
        priceToEur: target.maxBudgetEur ?? null,
      };
  return { queries, spec };
}

/**
 * Applies a structured QueryHealthSuggestion atomically to `hunts.compiledRubricJson`
 * or `hunt_targets.sourceQueriesJson` and increments `hunts.planVersion`.
 */
export async function applyQueryHealthSuggestion(
  input: ApplyQueryHealthSuggestionInput,
): Promise<ApplyQueryHealthSuggestionResult> {
  const { db, huntId, suggestion } = input;
  const hunt = await getHuntWithTargets(db, huntId);
  if (!hunt) {
    throw new Error(`Hunt not found: ${huntId}`);
  }

  const patch = suggestion.patch;

  return db.transaction(async (tx) => {
    const txDb = tx as unknown as Database;
    let updatedTarget: HuntTarget | null = null;
    let nextRubric: CompiledRubric | null = hunt.compiledRubricJson;

    if (patch.kind === 'add_negative_keywords') {
    const currentRubric: CompiledRubric = hunt.compiledRubricJson ?? {
      mustHaves: [],
      niceToHaves: [],
      dealBreakers: [],
      negativeKeywords: [],
    };
    const existingNormalized = new Set(
      currentRubric.negativeKeywords.map((kw) => normalizeSerbianText(kw)),
    );
    const nextNegatives = [...currentRubric.negativeKeywords];
    for (const term of patch.negativeKeywordsToAdd) {
      const cleaned = term.trim();
      const norm = normalizeSerbianText(cleaned);
      if (!cleaned || !norm || existingNormalized.has(norm)) continue;
      existingNormalized.add(norm);
      nextNegatives.push(cleaned);
    }
    nextRubric = {
      ...currentRubric,
      negativeKeywords: nextNegatives,
    };
  } else {
    const target = hunt.targets.find((t) => t.id === patch.targetId);
    if (!target) {
      throw new Error(
        `Target ${patch.targetId} not found on hunt ${huntId}`,
      );
    }

    const { queries, spec } = getOrInitSourceSpec(target, patch.sourceId);

    if (patch.kind === 'tighten_query') {
      const oldNorm = normalizeSerbianText(patch.oldQuery);
      const newTrimmed = patch.newQuery.trim();
      const newNorm = normalizeSerbianText(newTrimmed);
      if (!newTrimmed) {
        throw new Error('newQuery cannot be empty');
      }

      let replaced = false;
      const nextKeywords: string[] = [];
      const seen = new Set<string>();

      for (const kw of spec.keywords) {
        const kwNorm = normalizeSerbianText(kw);
        if (kwNorm === oldNorm) {
          replaced = true;
          if (!seen.has(newNorm)) {
            seen.add(newNorm);
            nextKeywords.push(newTrimmed);
          }
        } else if (!seen.has(kwNorm)) {
          seen.add(kwNorm);
          nextKeywords.push(kw);
        }
      }

      if (!replaced && !seen.has(newNorm)) {
        nextKeywords.push(newTrimmed);
      }

      queries[patch.sourceId] = { ...spec, keywords: nextKeywords };
    } else if (patch.kind === 'narrow_price_filter') {
      queries[patch.sourceId] = {
        ...spec,
        ...(patch.priceFromEur !== undefined
          ? { priceFromEur: patch.priceFromEur }
          : {}),
        ...(patch.priceToEur !== undefined
          ? { priceToEur: patch.priceToEur }
          : {}),
      };
    } else if (patch.kind === 'disable_query') {
      const targetNorm = normalizeSerbianText(patch.query);
      const filtered = spec.keywords.filter(
        (kw) => normalizeSerbianText(kw) !== targetNorm,
      );
      queries[patch.sourceId] = { ...spec, keywords: filtered };
    }

      updatedTarget =
        (await updateHuntTarget(txDb, target.id, {
          sourceQueriesJson: queries,
        })) ?? null;
    }

    const updatedHunt = await updateHunt(txDb, hunt.id, {
      ...(nextRubric !== hunt.compiledRubricJson
        ? { compiledRubricJson: nextRubric }
        : {}),
      planVersion: hunt.planVersion + 1,
    });

    if (!updatedHunt) {
      throw new Error(`Failed to update hunt ${huntId}`);
    }

    return {
      hunt: updatedHunt,
      updatedTarget,
      appliedKind: suggestion.kind,
    };
  });
}
