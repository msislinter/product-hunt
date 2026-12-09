import {
  finishSourceRun,
  getHuntWithTargets,
  startSourceRun,
  updateHunt,
  updateHuntTarget,
  type Database,
  type EuBenchmarkSnapshot,
  type EuReferenceOffer,
  type HuntTarget,
} from '@product-hunt/db';
import { deriveShortModelTag } from '../ai/promptCompiler.js';
import type { NormalizedCard, SourceAdapter } from '../sources/types.js';

export const EU_REFERENCE_SOURCE_IDS = new Set<string>([
  'idealo_de',
  'amazon_de',
]);

export const EU_BENCHMARK_TTL_MS = 6 * 60 * 60 * 1000;

export function isEuReferenceSource(sourceId: string): boolean {
  return EU_REFERENCE_SOURCE_IDS.has(sourceId);
}

export function isEuBenchmarkFresh(
  snapshot: EuBenchmarkSnapshot | null | undefined,
  now: Date = new Date(),
  ttlMs: number = EU_BENCHMARK_TTL_MS,
): boolean {
  if (!snapshot?.fetchedAt) return false;
  const fetchedMs = Date.parse(snapshot.fetchedAt);
  if (!Number.isFinite(fetchedMs)) return false;
  return now.getTime() - fetchedMs < ttlMs;
}

const DEFAULT_ACCESSORY_STOPWORDS = [
  'ersatz',
  'ersatzteil',
  'ersatzteile',
  'zubehör',
  'zubehoer',
  'filter',
  'hepa',
  'staubbeutel',
  'beutel',
  'bürste',
  'buerste',
  'rolle',
  'walze',
  'netzteil',
  'ladegerät',
  'ladegeraet',
  'ladestation',
  'wandhalterung',
  'halterung',
  'nozzle',
  'düse',
  'duese',
  'hotend',
  'bauplatte',
  'druckplatte',
  'filament',
  'hülle',
  'huelle',
  'tasche',
  'kabel',
  'adapter',
  'schutzfolie',
  'case',
  'bag',
  'cover',
  'replacement',
  'spare',
  'parts',
];

const QUERY_STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'pro',
  'new',
  'neu',
  'mit',
  'und',
  'für',
  'fur',
  'der',
  'die',
  'das',
  'vacuum',
  'cleaner',
  'cordless',
  'stick',
  'robot',
  'printer',
  '3d',
  'akku',
  'staubsauger',
  'drucker',
]);

function normalizeForMatch(raw: string): string {
  return raw
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function tokenizeSignificant(raw: string): string[] {
  const norm = normalizeForMatch(raw);
  if (!norm) return [];
  return Array.from(
    new Set(
      norm
        .split(/\s+/)
        .filter((tok) => tok.length >= 2 && !QUERY_STOPWORDS.has(tok)),
    ),
  );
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

function roundEur(value: number): number {
  return Math.round(value * 100) / 100;
}

export interface FilterEuBenchmarkCardsOptions {
  query: string;
  modelName?: string | null;
  referencePriceEur?: number | null;
  negativeKeywords?: string[];
  maxOffers?: number;
}

/**
 * Filters raw EU search cards down to relevant new-retail product matches,
 * rejecting accessories, spare parts, off-model noise, and extreme price outliers.
 */
export function filterEuBenchmarkCards(
  cards: NormalizedCard[],
  options: FilterEuBenchmarkCardsOptions,
): EuReferenceOffer[] {
  const queryNorm = normalizeForMatch(
    `${options.query} ${options.modelName ?? ''}`,
  );
  const significantTokens = tokenizeSignificant(
    options.modelName || options.query,
  );
  const queryTokens = tokenizeSignificant(options.query);
  const tokensToCheck =
    queryTokens.length > 0 ? queryTokens : significantTokens;

  // Model-number tokens (contain a digit and >= 2 chars, e.g. "g30", "p1s", "s1", "a6700")
  const alphanumericModelTokens = tokensToCheck.filter(
    (tok) => /\d/.test(tok) && /[a-z]/i.test(tok) && tok.length >= 2,
  );

  // Build accessory stopwords excluding any word that appears in the query itself
  const activeStopwords = new Set<string>();
  for (const sw of DEFAULT_ACCESSORY_STOPWORDS) {
    const swNorm = normalizeForMatch(sw);
    if (swNorm && !queryNorm.includes(swNorm)) {
      activeStopwords.add(swNorm);
    }
  }
  for (const neg of options.negativeKeywords ?? []) {
    const negNorm = normalizeForMatch(neg);
    if (negNorm.length >= 3 && !queryNorm.includes(negNorm)) {
      activeStopwords.add(negNorm);
    }
  }

  const refEur =
    options.referencePriceEur && options.referencePriceEur > 20
      ? options.referencePriceEur
      : null;
  const minPriceEur = refEur ? Math.max(15, refEur * 0.25) : 15;
  const maxPriceEur = refEur ? refEur * 2.6 : Number.POSITIVE_INFINITY;

  const deduped = new Map<string, EuReferenceOffer>();

  for (const card of cards) {
    if (card.sourceId !== 'idealo_de' && card.sourceId !== 'amazon_de') {
      continue;
    }
    if (
      card.priceEur === null ||
      card.priceEur === undefined ||
      !Number.isFinite(card.priceEur)
    ) {
      continue;
    }
    const priceEur = roundEur(card.priceEur);
    if (priceEur < minPriceEur || priceEur > maxPriceEur) {
      continue;
    }

    const titleNorm = normalizeForMatch(card.title);
    if (!titleNorm) continue;

    // Reject obvious accessories / spare parts
    const titleWords = new Set(titleNorm.split(/\s+/));
    let isAccessory = false;
    for (const sw of activeStopwords) {
      if (sw.includes(' ')) {
        if (titleNorm.includes(sw)) {
          isAccessory = true;
          break;
        }
      } else if (titleWords.has(sw)) {
        isAccessory = true;
        break;
      }
    }
    if (isAccessory) continue;

    // Require model token match if the query has distinctive alphanumeric model codes
    if (alphanumericModelTokens.length > 0) {
      const compactTitle = titleNorm.replace(/\s+/g, '');
      const hasModelToken = alphanumericModelTokens.some(
        (tok) => titleNorm.includes(tok) || compactTitle.includes(tok),
      );
      if (!hasModelToken) continue;
    }

    // Require sufficient token overlap with the query/model name
    if (tokensToCheck.length > 0) {
      const compactTitle = titleNorm.replace(/\s+/g, '');
      const matchedCount = tokensToCheck.filter(
        (tok) => titleNorm.includes(tok) || compactTitle.includes(tok),
      ).length;
      const ratio = matchedCount / tokensToCheck.length;
      const minRatio = tokensToCheck.length <= 2 ? 0.5 : 0.6;
      if (ratio < minRatio) continue;
    }

    const raw = (card.raw ?? {}) as Record<string, unknown>;
    const offerCount =
      typeof raw.offerCount === 'number' && Number.isFinite(raw.offerCount)
        ? raw.offerCount
        : null;
    const shippingEur =
      typeof raw.shippingCostEur === 'number' &&
      Number.isFinite(raw.shippingCostEur)
        ? roundEur(raw.shippingCostEur)
        : null;

    const key = `${card.sourceId}:${card.externalId}`;
    const existing = deduped.get(key);
    if (!existing || priceEur < existing.priceEur) {
      deduped.set(key, {
        sourceId: card.sourceId,
        externalId: card.externalId,
        title: card.title,
        priceEur,
        shippingEur,
        totalEur:
          shippingEur !== null ? roundEur(priceEur + shippingEur) : priceEur,
        offerCount,
        url: card.url,
        sellerName: card.seller?.name ?? null,
        condition: card.conditionRaw ?? 'Neu',
        thumbnailUrl: card.thumbnailUrl ?? null,
      });
    }
  }

  const allSorted = Array.from(deduped.values()).sort(
    (a, b) => a.priceEur - b.priceEur,
  );
  const maxOffers = options.maxOffers ?? 8;
  if (allSorted.length <= maxOffers) {
    return allSorted;
  }

  // Keep balanced top offers from both idealo_de and amazon_de
  const idealo = allSorted.filter((o) => o.sourceId === 'idealo_de').slice(0, 4);
  const amazon = allSorted.filter((o) => o.sourceId === 'amazon_de').slice(0, 4);
  const picked = new Map<string, EuReferenceOffer>();
  for (const o of [...idealo, ...amazon]) {
    picked.set(`${o.sourceId}:${o.externalId}`, o);
  }
  for (const o of allSorted) {
    if (picked.size >= maxOffers) break;
    picked.set(`${o.sourceId}:${o.externalId}`, o);
  }

  return Array.from(picked.values())
    .sort((a, b) => a.priceEur - b.priceEur)
    .slice(0, maxOffers);
}

export function buildEuBenchmarkSnapshot(params: {
  query: string;
  targetId?: string | null;
  targetModelName?: string | null;
  offers: EuReferenceOffer[];
  errors?: Record<string, string>;
  fetchedAt?: Date;
}): EuBenchmarkSnapshot {
  const sorted = [...params.offers].sort((a, b) => a.priceEur - b.priceEur);
  const allPrices = sorted.map((o) => o.priceEur);
  const idealoPrices = sorted
    .filter((o) => o.sourceId === 'idealo_de')
    .map((o) => o.priceEur);
  const amazonPrices = sorted
    .filter((o) => o.sourceId === 'amazon_de')
    .map((o) => o.priceEur);

  return {
    query: params.query,
    targetId: params.targetId ?? null,
    targetModelName: params.targetModelName ?? null,
    fetchedAt: (params.fetchedAt ?? new Date()).toISOString(),
    lowestEur: allPrices.length > 0 ? Math.min(...allPrices) : null,
    medianEur: median(allPrices),
    idealoLowEur: idealoPrices.length > 0 ? Math.min(...idealoPrices) : null,
    amazonLowEur: amazonPrices.length > 0 ? Math.min(...amazonPrices) : null,
    offers: sorted,
    ...(params.errors && Object.keys(params.errors).length > 0
      ? { errors: params.errors }
      : {}),
  };
}

function resolveEuQueryForTarget(
  target: HuntTarget,
  adapterId: string,
): string {
  const explicit = target.sourceQueriesJson?.[adapterId]?.keywords?.[0]?.trim();
  if (explicit) return explicit;
  const shortTag = deriveShortModelTag(target.modelName);
  return shortTag ?? target.modelName.trim();
}

export interface FetchEuBenchmarkOptions {
  db: Database;
  huntId: string;
  adapters: SourceAdapter[];
  targetId?: string | null;
  forceRefresh?: boolean;
  ttlMs?: number;
  now?: Date;
}

export interface FetchEuBenchmarkResult {
  huntId: string;
  refreshed: boolean;
  primarySnapshot: EuBenchmarkSnapshot | null;
  targetSnapshots: Record<string, EuBenchmarkSnapshot>;
}

/**
 * Fetches live EU retail reference prices from idealo.de and amazon.de for a hunt's
 * targets, caches snapshots in `hunt_targets.eu_benchmark_json` and `hunts.eu_benchmark_json`
 * (with a 6-hour TTL unless `forceRefresh: true`), and logs lightweight `eu_benchmark` source runs.
 */
export async function fetchEuBenchmarkForHunt(
  options: FetchEuBenchmarkOptions,
): Promise<FetchEuBenchmarkResult> {
  const { db, huntId, adapters } = options;
  const now = options.now ?? new Date();
  const ttlMs = options.ttlMs ?? EU_BENCHMARK_TTL_MS;
  const forceRefresh = options.forceRefresh ?? false;

  const hunt = await getHuntWithTargets(db, huntId);
  if (!hunt) {
    throw new Error(`Hunt not found: ${huntId}`);
  }

  const euAdapters = adapters.filter((a) => EU_REFERENCE_SOURCE_IDS.has(a.id));
  if (euAdapters.length === 0) {
    return {
      huntId,
      refreshed: false,
      primarySnapshot: hunt.euBenchmarkJson ?? null,
      targetSnapshots: Object.fromEntries(
        hunt.targets
          .filter((t) => Boolean(t.euBenchmarkJson))
          .map((t) => [t.id, t.euBenchmarkJson as EuBenchmarkSnapshot]),
      ),
    };
  }

  // Order targets: primary first, then alternative, stretch, discovery
  const roleRank: Record<string, number> = {
    primary: 0,
    alternative: 1,
    stretch: 2,
    discovery: 3,
  };
  const enabledTargets = hunt.targets
    .filter((t) => t.enabled)
    .sort((a, b) => (roleRank[a.role] ?? 9) - (roleRank[b.role] ?? 9));

  let targetsToCheck: HuntTarget[] = [];
  if (options.targetId) {
    const found = hunt.targets.find((t) => t.id === options.targetId);
    if (!found) {
      throw new Error(`Hunt target not found: ${options.targetId}`);
    }
    targetsToCheck = [found];
  } else {
    targetsToCheck = enabledTargets.slice(0, 4);
  }

  const targetSnapshots: Record<string, EuBenchmarkSnapshot> = {};
  for (const t of hunt.targets) {
    if (t.euBenchmarkJson) {
      targetSnapshots[t.id] = t.euBenchmarkJson;
    }
  }

  const negativeKeywords = hunt.compiledRubricJson?.negativeKeywords ?? [];
  let refreshed = false;

  // Track aggregate source_runs telemetry per EU adapter for this refresh pass
  const adapterRunStats = new Map<
    string,
    { cardsFound: number; errors: string[]; invoked: boolean }
  >();
  for (const adapter of euAdapters) {
    adapterRunStats.set(adapter.id, {
      cardsFound: 0,
      errors: [],
      invoked: false,
    });
  }

  const runEuAdaptersForQuery = async (params: {
    target: HuntTarget | null;
    fallbackQuery: string;
    referencePriceEur: number | null;
  }): Promise<EuBenchmarkSnapshot> => {
    const cards: NormalizedCard[] = [];
    const errors: Record<string, string> = {};
    let primaryQuery = params.fallbackQuery;

    const results = await Promise.allSettled(
      euAdapters.map(async (adapter) => {
        const query = params.target
          ? resolveEuQueryForTarget(params.target, adapter.id)
          : params.fallbackQuery;
        if (adapter.id === 'idealo_de') {
          primaryQuery = query;
        }
        const stat = adapterRunStats.get(adapter.id)!;
        stat.invoked = true;
        const found = await adapter.search({
          query,
          maxPages: 1,
          maxResults: 12,
        });
        stat.cardsFound += found.length;
        return { adapterId: adapter.id, found };
      }),
    );

    results.forEach((res, idx) => {
      const adapter = euAdapters[idx]!;
      if (res.status === 'fulfilled') {
        cards.push(...res.value.found);
      } else {
        const msg =
          res.reason instanceof Error
            ? res.reason.message
            : String(res.reason);
        errors[adapter.id] = msg;
        adapterRunStats.get(adapter.id)!.errors.push(msg);
      }
    });

    const filteredOffers = filterEuBenchmarkCards(cards, {
      query: primaryQuery,
      modelName: params.target?.modelName ?? params.fallbackQuery,
      referencePriceEur: params.referencePriceEur,
      negativeKeywords,
      maxOffers: 8,
    });

    return buildEuBenchmarkSnapshot({
      query: primaryQuery,
      targetId: params.target?.id ?? null,
      targetModelName: params.target?.modelName ?? null,
      offers: filteredOffers,
      errors,
      fetchedAt: now,
    });
  };

  // Edge case: hunt without any enabled targets -> benchmark hunt.title directly
  if (targetsToCheck.length === 0) {
    if (forceRefresh || !isEuBenchmarkFresh(hunt.euBenchmarkJson, now, ttlMs)) {
      const fallbackQuery = deriveShortModelTag(hunt.title) ?? hunt.title;
      const snapshot = await runEuAdaptersForQuery({
        target: null,
        fallbackQuery,
        referencePriceEur: hunt.referencePriceEur ?? null,
      });
      await updateHunt(db, huntId, { euBenchmarkJson: snapshot });
      refreshed = true;
      await persistEuBenchmarkSourceRuns(db, huntId, adapterRunStats);
      return {
        huntId,
        refreshed,
        primarySnapshot: snapshot,
        targetSnapshots,
      };
    }

    return {
      huntId,
      refreshed: false,
      primarySnapshot: hunt.euBenchmarkJson ?? null,
      targetSnapshots,
    };
  }

  for (const target of targetsToCheck) {
    if (!forceRefresh && isEuBenchmarkFresh(target.euBenchmarkJson, now, ttlMs)) {
      continue;
    }
    const fallbackQuery =
      deriveShortModelTag(target.modelName) ?? target.modelName;
    const snapshot = await runEuAdaptersForQuery({
      target,
      fallbackQuery,
      referencePriceEur:
        target.referencePriceEur ?? hunt.referencePriceEur ?? null,
    });
    await updateHuntTarget(db, target.id, { euBenchmarkJson: snapshot });
    targetSnapshots[target.id] = snapshot;
    refreshed = true;
  }

  // Select primary snapshot for hunts.euBenchmarkJson:
  // prefer the primary target's snapshot if it has a price, else first target with a price, else primary target's snapshot.
  const primaryTarget =
    enabledTargets.find((t) => t.role === 'primary') ??
    enabledTargets[0] ??
    targetsToCheck[0] ??
    null;

  let primarySnapshot: EuBenchmarkSnapshot | null = primaryTarget
    ? targetSnapshots[primaryTarget.id] ?? null
    : null;

  if (!primarySnapshot || primarySnapshot.lowestEur === null) {
    for (const t of enabledTargets) {
      const snap = targetSnapshots[t.id];
      if (snap && snap.lowestEur !== null) {
        primarySnapshot = snap;
        break;
      }
    }
  }

  if (
    refreshed ||
    (primarySnapshot &&
      hunt.euBenchmarkJson?.fetchedAt !== primarySnapshot.fetchedAt)
  ) {
    await updateHunt(db, huntId, { euBenchmarkJson: primarySnapshot });
  }

  if (refreshed) {
    await persistEuBenchmarkSourceRuns(db, huntId, adapterRunStats);
  }

  return {
    huntId,
    refreshed,
    primarySnapshot,
    targetSnapshots,
  };
}

async function persistEuBenchmarkSourceRuns(
  db: Database,
  huntId: string,
  adapterRunStats: Map<
    string,
    { cardsFound: number; errors: string[]; invoked: boolean }
  >,
): Promise<void> {
  for (const [sourceId, stat] of adapterRunStats.entries()) {
    if (!stat.invoked) continue;
    const run = await startSourceRun(db, {
      sourceId,
      huntId,
      runType: 'eu_benchmark',
    });
    const status =
      stat.errors.length === 0
        ? 'success'
        : stat.cardsFound > 0
          ? 'degraded'
          : 'failed';
    await finishSourceRun(db, run.id, {
      status,
      cardsFound: stat.cardsFound,
      errorMessage:
        stat.errors.length > 0 ? stat.errors.slice(0, 3).join('; ') : null,
    });
  }
}
