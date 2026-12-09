import { and, asc, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import type { Database } from './client.js';
import {
  decisionEvaluations,
  exchangeRates,
  feedbackRules,
  hunts,
  huntTargets,
  offerPriceHistory,
  offers,
  sourceCursors,
  sourceRuns,
  type DecisionEvaluation,
  type ExchangeRate,
  type FeedbackRule,
  type Hunt,
  type HuntTarget,
  type NewDecisionEvaluation,
  type NewExchangeRate,
  type NewFeedbackRule,
  type NewHunt,
  type NewHuntTarget,
  type NewOffer,
  type NewOfferPriceHistoryRow,
  type NewSourceRun,
  type Offer,
  type OfferPriceHistoryRow,
  type SourceCursor,
  type SourceRun,
} from './schema.js';
import type {
  HuntStatus,
  OfferStatus,
  QueryRunStat,
  SellerInfo,
  SourceRunStatus,
} from './types.js';

// ---------------------------------------------------------------------------
// Hunts
// ---------------------------------------------------------------------------

export async function createHunt(db: Database, input: NewHunt): Promise<Hunt> {
  const [row] = await db.insert(hunts).values(input).returning();
  if (!row) throw new Error('Failed to insert hunt');
  return row;
}

export async function getHuntById(
  db: Database,
  id: string,
): Promise<Hunt | undefined> {
  const [row] = await db.select().from(hunts).where(eq(hunts.id, id)).limit(1);
  return row;
}

export async function getHuntWithTargets(
  db: Database,
  id: string,
): Promise<(Hunt & { targets: HuntTarget[] }) | undefined> {
  return db.query.hunts.findFirst({
    where: eq(hunts.id, id),
    with: {
      targets: {
        orderBy: [asc(huntTargets.createdAt)],
      },
    },
  });
}

export async function listHunts(
  db: Database,
  options?: { statuses?: HuntStatus[] },
): Promise<Hunt[]> {
  const where =
    options?.statuses && options.statuses.length > 0
      ? inArray(hunts.status, options.statuses)
      : undefined;
  return db
    .select()
    .from(hunts)
    .where(where)
    .orderBy(desc(hunts.createdAt));
}

export async function updateHunt(
  db: Database,
  id: string,
  patch: Partial<Omit<NewHunt, 'id' | 'createdAt'>>,
): Promise<Hunt | undefined> {
  const [row] = await db
    .update(hunts)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(hunts.id, id))
    .returning();
  return row;
}

export async function deleteHunt(db: Database, id: string): Promise<boolean> {
  const deleted = await db
    .delete(hunts)
    .where(eq(hunts.id, id))
    .returning({ id: hunts.id });
  return deleted.length > 0;
}

// ---------------------------------------------------------------------------
// Hunt Targets
// ---------------------------------------------------------------------------

export async function createHuntTarget(
  db: Database,
  input: NewHuntTarget,
): Promise<HuntTarget> {
  const [row] = await db.insert(huntTargets).values(input).returning();
  if (!row) throw new Error('Failed to insert hunt target');
  return row;
}

export async function createHuntTargets(
  db: Database,
  inputs: NewHuntTarget[],
): Promise<HuntTarget[]> {
  if (inputs.length === 0) return [];
  return db.insert(huntTargets).values(inputs).returning();
}

export async function listHuntTargets(
  db: Database,
  huntId: string,
  options?: { enabledOnly?: boolean },
): Promise<HuntTarget[]> {
  const conditions = [eq(huntTargets.huntId, huntId)];
  if (options?.enabledOnly) {
    conditions.push(eq(huntTargets.enabled, true));
  }
  return db
    .select()
    .from(huntTargets)
    .where(and(...conditions))
    .orderBy(asc(huntTargets.createdAt));
}

export async function updateHuntTarget(
  db: Database,
  id: string,
  patch: Partial<Omit<NewHuntTarget, 'id' | 'huntId' | 'createdAt'>>,
): Promise<HuntTarget | undefined> {
  const [row] = await db
    .update(huntTargets)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(huntTargets.id, id))
    .returning();
  return row;
}

export async function deleteHuntTarget(
  db: Database,
  id: string,
): Promise<boolean> {
  const deleted = await db
    .delete(huntTargets)
    .where(eq(huntTargets.id, id))
    .returning({ id: huntTargets.id });
  return deleted.length > 0;
}

// ---------------------------------------------------------------------------
// Offers & Price History
// ---------------------------------------------------------------------------

function pickNonEmptyString(
  existing: string | null | undefined,
  incoming: string | null | undefined,
): string | null | undefined {
  if (typeof incoming === 'string' && incoming.trim().length > 0) {
    return incoming;
  }
  if (typeof existing === 'string' && existing.trim().length > 0) {
    return existing;
  }
  return incoming !== undefined ? incoming : existing;
}

function pickFiniteNumber(
  existing: number | null | undefined,
  incoming: number | null | undefined,
): number | null | undefined {
  if (typeof incoming === 'number' && Number.isFinite(incoming)) {
    return incoming;
  }
  if (typeof existing === 'number' && Number.isFinite(existing)) {
    return existing;
  }
  return incoming !== undefined ? incoming : existing;
}

function pickBoolean(
  existing: boolean | null | undefined,
  incoming: boolean | null | undefined,
): boolean | null | undefined {
  if (typeof incoming === 'boolean') {
    return incoming;
  }
  if (typeof existing === 'boolean') {
    return existing;
  }
  return incoming !== undefined ? incoming : existing;
}

/**
 * Merges an incoming `SellerInfo` (which may come from a sparse KP search list card)
 * onto an existing `SellerInfo` (which may already be hydrated from a detail page).
 * Non-null / non-empty incoming fields win, while null / empty incoming fields
 * NEVER overwrite already-hydrated existing seller details.
 */
export function mergeSellerInfo(
  existing: SellerInfo | null | undefined,
  incoming: SellerInfo | null | undefined,
): SellerInfo | null {
  if (!incoming) return existing ?? null;
  if (!existing) return incoming;

  const incomingHasHydratedProfile =
    (typeof incoming.name === 'string' && incoming.name.trim().length > 0) ||
    (typeof incoming.positiveReviews === 'number' &&
      Number.isFinite(incoming.positiveReviews)) ||
    (typeof incoming.negativeReviews === 'number' &&
      Number.isFinite(incoming.negativeReviews));

  const isShop =
    incoming.isShop === true
      ? true
      : incoming.isShop === false &&
          existing.isShop === true &&
          !incomingHasHydratedProfile
        ? true
        : pickBoolean(existing.isShop, incoming.isShop);

  const merged: SellerInfo = {};

  const id = pickNonEmptyString(existing.id, incoming.id);
  if (id !== undefined) merged.id = id;

  const name = pickNonEmptyString(existing.name, incoming.name);
  if (name !== undefined) merged.name = name;

  const profileUrl = pickNonEmptyString(existing.profileUrl, incoming.profileUrl);
  if (profileUrl !== undefined) merged.profileUrl = profileUrl;

  const positiveReviews = pickFiniteNumber(
    existing.positiveReviews,
    incoming.positiveReviews,
  );
  if (positiveReviews !== undefined) merged.positiveReviews = positiveReviews;

  const negativeReviews = pickFiniteNumber(
    existing.negativeReviews,
    incoming.negativeReviews,
  );
  if (negativeReviews !== undefined) merged.negativeReviews = negativeReviews;

  const memberSince = pickNonEmptyString(
    existing.memberSince,
    incoming.memberSince,
  );
  if (memberSince !== undefined) merged.memberSince = memberSince;

  const isVerified = pickBoolean(existing.isVerified, incoming.isVerified);
  if (isVerified !== undefined) merged.isVerified = isVerified;

  if (isShop !== undefined) merged.isShop = isShop;

  const city = pickNonEmptyString(existing.city, incoming.city);
  if (city !== undefined) merged.city = city;

  if (existing.raw || incoming.raw) {
    merged.raw = { ...(existing.raw ?? {}), ...(incoming.raw ?? {}) };
  }

  return merged;
}

export interface UpsertOfferCardResult {
  offer: Offer;
  isNew: boolean;
  priceChanged: boolean;
  priceDropped: boolean;
  previousPriceEur: number | null;
}

export async function upsertOfferCard(
  db: Database,
  input: NewOffer,
): Promise<UpsertOfferCardResult> {
  const existing = await getOfferByExternalId(
    db,
    input.huntId,
    input.sourceId,
    input.externalId,
  );

  const now = new Date();

  if (!existing) {
    const [created] = await db
      .insert(offers)
      .values({
        ...input,
        firstSeenAt: input.firstSeenAt ?? now,
        lastSeenAt: input.lastSeenAt ?? now,
        updatedAt: now,
      })
      .returning();

    if (!created) throw new Error('Failed to insert offer');

    if (created.priceEur !== null || created.priceRaw !== null) {
      await recordOfferPrice(db, {
        offerId: created.id,
        priceEur: created.priceEur,
        priceRaw: created.priceRaw,
        currency: created.currency,
        recordedAt: now,
      });
    }

    return {
      offer: created,
      isNew: true,
      priceChanged: false,
      priceDropped: false,
      previousPriceEur: null,
    };
  }

  const nextPriceEur = input.priceEur ?? existing.priceEur;
  const nextPriceRaw = input.priceRaw ?? existing.priceRaw;
  const nextCurrency = input.currency ?? existing.currency;

  const priceChanged =
    nextPriceEur !== existing.priceEur || nextPriceRaw !== existing.priceRaw;
  const priceDropped =
    existing.priceEur !== null &&
    nextPriceEur !== null &&
    nextPriceEur < existing.priceEur;

  const nextSellerType =
    input.sellerType !== undefined
      ? existing.isDeepFetched && input.sellerType === 'unknown'
        ? existing.sellerType
        : input.sellerType
      : existing.sellerType;

  const nextHasStalePriceWarning =
    input.hasStalePriceWarning !== undefined
      ? existing.isDeepFetched
        ? existing.hasStalePriceWarning || input.hasStalePriceWarning
        : input.hasStalePriceWarning
      : existing.hasStalePriceWarning;

  const [updated] = await db
    .update(offers)
    .set({
      title: input.title,
      url: input.url,
      fingerprint: input.fingerprint,
      priceRaw: nextPriceRaw,
      currency: nextCurrency,
      priceEur: nextPriceEur,
      isNegotiable: input.isNegotiable ?? existing.isNegotiable,
      conditionRaw: input.conditionRaw ?? existing.conditionRaw,
      location: input.location ?? existing.location,
      thumbnailUrl: input.thumbnailUrl ?? existing.thumbnailUrl,
      photoHash: input.photoHash ?? existing.photoHash,
      sellerJson: mergeSellerInfo(existing.sellerJson, input.sellerJson),
      sellerType: nextSellerType,
      hasStalePriceWarning: nextHasStalePriceWarning,
      discoveredByQuery: existing.discoveredByQuery ?? input.discoveredByQuery ?? null,
      cloneGroupId:
        input.cloneGroupId !== undefined
          ? input.cloneGroupId
          : existing.cloneGroupId,
      isCloneRepresentative:
        input.isCloneRepresentative !== undefined
          ? input.isCloneRepresentative
          : existing.isCloneRepresentative,
      lastCheckedAt:
        input.lastCheckedAt !== undefined
          ? input.lastCheckedAt
          : existing.lastCheckedAt,
      expiredAt:
        input.expiredAt !== undefined ? input.expiredAt : existing.expiredAt,
      expiredReason:
        input.expiredReason !== undefined
          ? input.expiredReason
          : existing.expiredReason,
      lastSeenAt: now,
      updatedAt: now,
    })
    .where(eq(offers.id, existing.id))
    .returning();

  if (!updated) throw new Error('Failed to update offer');

  if (priceChanged) {
    await recordOfferPrice(db, {
      offerId: updated.id,
      priceEur: updated.priceEur,
      priceRaw: updated.priceRaw,
      currency: updated.currency,
      recordedAt: now,
    });
  }

  return {
    offer: updated,
    isNew: false,
    priceChanged,
    priceDropped,
    previousPriceEur: existing.priceEur,
  };
}

export async function getOfferById(
  db: Database,
  id: string,
): Promise<Offer | undefined> {
  const [row] = await db
    .select()
    .from(offers)
    .where(eq(offers.id, id))
    .limit(1);
  return row;
}

export async function getOfferByExternalId(
  db: Database,
  huntId: string,
  sourceId: string,
  externalId: string,
): Promise<Offer | undefined> {
  const [row] = await db
    .select()
    .from(offers)
    .where(
      and(
        eq(offers.huntId, huntId),
        eq(offers.sourceId, sourceId),
        eq(offers.externalId, externalId),
      ),
    )
    .limit(1);
  return row;
}

export async function listOffersByHunt(
  db: Database,
  huntId: string,
  options?: {
    statuses?: OfferStatus[];
    sourceId?: string;
    limit?: number;
  },
): Promise<Offer[]> {
  const conditions = [eq(offers.huntId, huntId)];
  if (options?.statuses && options.statuses.length > 0) {
    conditions.push(inArray(offers.status, options.statuses));
  }
  if (options?.sourceId) {
    conditions.push(eq(offers.sourceId, options.sourceId));
  }

  const query = db
    .select()
    .from(offers)
    .where(and(...conditions))
    .orderBy(
      sql`${offers.huntUtilityScore} DESC NULLS LAST`,
      desc(offers.lastSeenAt),
    );

  if (options?.limit) {
    return query.limit(options.limit);
  }
  return query;
}

export async function listTopRankedOffers(
  db: Database,
  huntId: string,
  limit = 5,
): Promise<Offer[]> {
  return db
    .select()
    .from(offers)
    .where(and(eq(offers.huntId, huntId), eq(offers.status, 'top_ranked')))
    .orderBy(
      sql`${offers.huntUtilityScore} DESC NULLS LAST`,
      asc(offers.priceEur),
    )
    .limit(limit);
}

/**
 * Returns active saved, top_ranked, and top inspected offers for liveness checks
 * (excluding expired, rejected_by_user, triaged_skip, discovered, unpriced_lead),
 * ordered so saved and highest-ranked offers come first.
 * Includes ALL saved offers plus up to `topLimit` top_ranked/inspected offers.
 */
export async function listOffersForLivenessSweep(
  db: Database,
  huntId: string,
  topLimit = 10,
): Promise<Offer[]> {
  const rows = await db
    .select()
    .from(offers)
    .where(
      and(
        eq(offers.huntId, huntId),
        inArray(offers.status, ['saved', 'top_ranked', 'inspected']),
      ),
    )
    .orderBy(
      sql`CASE ${offers.status} WHEN 'saved' THEN 0 WHEN 'top_ranked' THEN 1 ELSE 2 END ASC`,
      sql`${offers.huntUtilityScore} DESC NULLS LAST`,
      desc(offers.lastSeenAt),
    );

  const saved: Offer[] = [];
  const rankedAndInspected: Offer[] = [];
  for (const row of rows) {
    if (row.status === 'saved') {
      saved.push(row);
    } else if (rankedAndInspected.length < topLimit) {
      rankedAndInspected.push(row);
    }
  }
  return [...saved, ...rankedAndInspected];
}

export async function updateOffer(
  db: Database,
  id: string,
  patch: Partial<Omit<NewOffer, 'id' | 'huntId' | 'firstSeenAt'>>,
): Promise<Offer | undefined> {
  const [row] = await db
    .update(offers)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(offers.id, id))
    .returning();
  return row;
}

export async function recordOfferPrice(
  db: Database,
  input: NewOfferPriceHistoryRow,
): Promise<OfferPriceHistoryRow> {
  const [row] = await db.insert(offerPriceHistory).values(input).returning();
  if (!row) throw new Error('Failed to record offer price history');
  return row;
}

export async function listOfferPriceHistory(
  db: Database,
  offerId: string,
): Promise<OfferPriceHistoryRow[]> {
  return db
    .select()
    .from(offerPriceHistory)
    .where(eq(offerPriceHistory.offerId, offerId))
    .orderBy(asc(offerPriceHistory.recordedAt));
}

// ---------------------------------------------------------------------------
// Decision Evaluations & AI Token Usage
// ---------------------------------------------------------------------------

export async function logDecisionEvaluation(
  db: Database,
  input: NewDecisionEvaluation,
): Promise<DecisionEvaluation> {
  const [row] = await db
    .insert(decisionEvaluations)
    .values(input)
    .returning();
  if (!row) throw new Error('Failed to log decision evaluation');
  return row;
}

export async function listEvaluationsForOffer(
  db: Database,
  offerId: string,
): Promise<DecisionEvaluation[]> {
  return db
    .select()
    .from(decisionEvaluations)
    .where(eq(decisionEvaluations.offerId, offerId))
    .orderBy(desc(decisionEvaluations.createdAt));
}

export interface TokenUsageSummaryRow {
  modelId: string;
  stage: DecisionEvaluation['stage'];
  callCount: number;
  inputTokens: number;
  outputTokens: number;
}

export async function getTokenUsageSummary(
  db: Database,
  huntId?: string,
): Promise<TokenUsageSummaryRow[]> {
  const where = huntId ? eq(decisionEvaluations.huntId, huntId) : undefined;
  const rows = await db
    .select({
      modelId: decisionEvaluations.modelId,
      stage: decisionEvaluations.stage,
      callCount: sql<number>`count(*)::int`,
      inputTokens: sql<number>`coalesce(sum(${decisionEvaluations.inputTokens}), 0)::int`,
      outputTokens: sql<number>`coalesce(sum(${decisionEvaluations.outputTokens}), 0)::int`,
    })
    .from(decisionEvaluations)
    .where(where)
    .groupBy(decisionEvaluations.modelId, decisionEvaluations.stage);

  return rows;
}

// ---------------------------------------------------------------------------
// Feedback Rules
// ---------------------------------------------------------------------------

export async function createFeedbackRule(
  db: Database,
  input: NewFeedbackRule,
): Promise<FeedbackRule> {
  const [row] = await db.insert(feedbackRules).values(input).returning();
  if (!row) throw new Error('Failed to insert feedback rule');
  return row;
}

export async function listFeedbackRulesByHunt(
  db: Database,
  huntId: string,
  options?: { activeOnly?: boolean },
): Promise<FeedbackRule[]> {
  const conditions = [eq(feedbackRules.huntId, huntId)];
  if (options?.activeOnly) {
    conditions.push(eq(feedbackRules.active, true));
  }
  return db
    .select()
    .from(feedbackRules)
    .where(and(...conditions))
    .orderBy(desc(feedbackRules.createdAt));
}

export async function listActiveFeedbackRules(
  db: Database,
  huntId: string,
): Promise<FeedbackRule[]> {
  return listFeedbackRulesByHunt(db, huntId, { activeOnly: true });
}

export async function setFeedbackRuleActive(
  db: Database,
  id: string,
  active: boolean,
): Promise<FeedbackRule | undefined> {
  const [row] = await db
    .update(feedbackRules)
    .set({ active })
    .where(eq(feedbackRules.id, id))
    .returning();
  return row;
}

export interface BlockedPhotoHashEntry {
  hash: string;
  ruleId: string;
  reasonCode: string | null;
}

export interface RejectedOfferSignal {
  ruleId: string;
  offerId: string;
  title: string;
  sellerJson: SellerInfo | null;
  photoHash: string | null;
  reasonCode: string | null;
}

export interface BlockedSignalsForHunt {
  fingerprints: Set<string>;
  sellers: Set<string>;
  blockedPhotoHashes: BlockedPhotoHashEntry[];
  rejectedOffers: RejectedOfferSignal[];
}

export async function getBlockedFingerprintsAndSellers(
  db: Database,
  huntId: string,
): Promise<{
  fingerprints: Set<string>;
  sellers: Set<string>;
  blockedPhotoHashes: BlockedPhotoHashEntry[];
}> {
  const rules = await listActiveFeedbackRules(db, huntId);
  const fingerprints = new Set<string>();
  const sellers = new Set<string>();
  const blockedPhotoHashes: BlockedPhotoHashEntry[] = [];
  for (const rule of rules) {
    if (rule.blockedFingerprint) fingerprints.add(rule.blockedFingerprint);
    if (rule.blockedSeller) sellers.add(rule.blockedSeller);
    if (rule.blockedPhotoHash) {
      blockedPhotoHashes.push({
        hash: rule.blockedPhotoHash,
        ruleId: rule.id,
        reasonCode: rule.reasonCode,
      });
    }
  }
  return { fingerprints, sellers, blockedPhotoHashes };
}

export async function getBlockedSignalsForHunt(
  db: Database,
  huntId: string,
): Promise<BlockedSignalsForHunt> {
  const rules = await listActiveFeedbackRules(db, huntId);
  const fingerprints = new Set<string>();
  const sellers = new Set<string>();
  const blockedPhotoHashes: BlockedPhotoHashEntry[] = [];
  const sourceOfferIds: string[] = [];

  for (const rule of rules) {
    if (rule.blockedFingerprint) fingerprints.add(rule.blockedFingerprint);
    if (rule.blockedSeller) sellers.add(rule.blockedSeller);
    if (rule.blockedPhotoHash) {
      blockedPhotoHashes.push({
        hash: rule.blockedPhotoHash,
        ruleId: rule.id,
        reasonCode: rule.reasonCode,
      });
    }
    if (rule.sourceOfferId) {
      sourceOfferIds.push(rule.sourceOfferId);
    }
  }

  const rejectedOffers: RejectedOfferSignal[] = [];
  if (sourceOfferIds.length > 0) {
    const uniqueOfferIds = Array.from(new Set(sourceOfferIds));
    const offerRows = await db
      .select({
        id: offers.id,
        title: offers.title,
        sellerJson: offers.sellerJson,
        photoHash: offers.photoHash,
      })
      .from(offers)
      .where(and(eq(offers.huntId, huntId), inArray(offers.id, uniqueOfferIds)));
    const offerById = new Map(offerRows.map((o) => [o.id, o]));

    for (const rule of rules) {
      if (!rule.sourceOfferId) continue;
      const src = offerById.get(rule.sourceOfferId);
      if (!src) continue;
      rejectedOffers.push({
        ruleId: rule.id,
        offerId: src.id,
        title: src.title,
        sellerJson: src.sellerJson,
        photoHash: rule.blockedPhotoHash ?? src.photoHash,
        reasonCode: rule.reasonCode,
      });
    }
  }

  return { fingerprints, sellers, blockedPhotoHashes, rejectedOffers };
}

export interface OfferPhotoHashEntry {
  id: string;
  externalId: string;
  sourceId: string;
  title: string;
  priceEur: number | null;
  status: OfferStatus;
  photoHash: string;
  sellerJson: SellerInfo | null;
  firstSeenAt: Date;
  matchedTargetId: string | null;
}

export async function listOfferPhotoHashesByHunt(
  db: Database,
  huntId: string,
): Promise<OfferPhotoHashEntry[]> {
  const rows = await db
    .select({
      id: offers.id,
      externalId: offers.externalId,
      sourceId: offers.sourceId,
      title: offers.title,
      priceEur: offers.priceEur,
      status: offers.status,
      photoHash: offers.photoHash,
      sellerJson: offers.sellerJson,
      firstSeenAt: offers.firstSeenAt,
      matchedTargetId: offers.matchedTargetId,
    })
    .from(offers)
    .where(and(eq(offers.huntId, huntId), isNotNull(offers.photoHash)))
    .orderBy(asc(offers.firstSeenAt));

  return rows.filter((r): r is OfferPhotoHashEntry => r.photoHash !== null);
}

// ---------------------------------------------------------------------------
// Source Runs
// ---------------------------------------------------------------------------

export async function startSourceRun(
  db: Database,
  input: Omit<NewSourceRun, 'status' | 'finishedAt'>,
): Promise<SourceRun> {
  const [row] = await db
    .insert(sourceRuns)
    .values({ ...input, status: 'running' })
    .returning();
  if (!row) throw new Error('Failed to start source run');
  return row;
}

export async function finishSourceRun(
  db: Database,
  id: string,
  patch: {
    status: Exclude<SourceRunStatus, 'running'>;
    cardsFound?: number;
    tier0Skipped?: number;
    stage2Triaged?: number;
    stage3Inspected?: number;
    queryStatsJson?: QueryRunStat[] | null;
    errorMessage?: string | null;
  },
): Promise<SourceRun | undefined> {
  const [row] = await db
    .update(sourceRuns)
    .set({
      ...patch,
      finishedAt: new Date(),
    })
    .where(eq(sourceRuns.id, id))
    .returning();
  return row;
}

export async function listRecentSourceRuns(
  db: Database,
  options?: { sourceId?: string; huntId?: string; limit?: number },
): Promise<SourceRun[]> {
  const conditions = [];
  if (options?.sourceId) {
    conditions.push(eq(sourceRuns.sourceId, options.sourceId));
  }
  if (options?.huntId) {
    conditions.push(eq(sourceRuns.huntId, options.huntId));
  }
  return db
    .select()
    .from(sourceRuns)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(sourceRuns.startedAt))
    .limit(options?.limit ?? 50);
}

export async function listRecentSourceRunsByHunt(
  db: Database,
  huntId: string,
  limit = 50,
): Promise<SourceRun[]> {
  return listRecentSourceRuns(db, { huntId, limit });
}

// ---------------------------------------------------------------------------
// Source Cursors
// ---------------------------------------------------------------------------

export async function getSourceCursor(
  db: Database,
  sourceId: string,
  huntId: string,
  cursorKey: string,
): Promise<SourceCursor | undefined> {
  const [row] = await db
    .select()
    .from(sourceCursors)
    .where(
      and(
        eq(sourceCursors.sourceId, sourceId),
        eq(sourceCursors.huntId, huntId),
        eq(sourceCursors.cursorKey, cursorKey),
      ),
    )
    .limit(1);
  return row;
}

export async function upsertSourceCursor(
  db: Database,
  input: {
    sourceId: string;
    huntId: string;
    cursorKey: string;
    lastSeenExternalId: string;
  },
): Promise<SourceCursor> {
  const now = new Date();
  const [row] = await db
    .insert(sourceCursors)
    .values({
      ...input,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [
        sourceCursors.sourceId,
        sourceCursors.huntId,
        sourceCursors.cursorKey,
      ],
      set: {
        lastSeenExternalId: input.lastSeenExternalId,
        updatedAt: now,
      },
    })
    .returning();
  if (!row) throw new Error('Failed to upsert source cursor');
  return row;
}

// ---------------------------------------------------------------------------
// Exchange Rates
// ---------------------------------------------------------------------------

export async function getExchangeRate(
  db: Database,
  currencyPair: string,
): Promise<ExchangeRate | undefined> {
  const [row] = await db
    .select()
    .from(exchangeRates)
    .where(eq(exchangeRates.currencyPair, currencyPair))
    .limit(1);
  return row;
}

export async function upsertExchangeRate(
  db: Database,
  input: NewExchangeRate,
): Promise<ExchangeRate> {
  const fetchedAt = input.fetchedAt ?? new Date();
  const [row] = await db
    .insert(exchangeRates)
    .values({
      ...input,
      fetchedAt,
    })
    .onConflictDoUpdate({
      target: exchangeRates.currencyPair,
      set: {
        rate: input.rate,
        source: input.source,
        fetchedAt,
      },
    })
    .returning();
  if (!row) throw new Error('Failed to upsert exchange rate');
  return row;
}
