import { relations } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  DECISION_STAGES,
  FEEDBACK_SCOPES,
  HUNT_GOAL_PROFILES,
  HUNT_STATUSES,
  OFFER_STATUSES,
  SEARCH_DEPTHS,
  SELLER_PREFERENCES,
  SELLER_TYPES,
  SOURCE_RUN_STATUSES,
  SOURCE_RUN_TYPES,
  TARGET_ORIGINS,
  TARGET_ROLES,
  type CompiledRubric,
  type DecisionAnswersPayload,
  type EuBenchmarkSnapshot,
  type QueryRunStat,
  type ScoreBreakdown,
  type SellerInfo,
  type SellerPreference,
  type SellerType,
  type SourceQueries,
} from './types.js';

export const hunts = pgTable('hunts', {
  id: uuid('id').defaultRandom().primaryKey(),
  title: text('title').notNull(),
  userPrompt: text('user_prompt').notNull(),
  officialUrl: text('official_url'),
  referencePriceEur: numeric('reference_price_eur', {
    precision: 12,
    scale: 2,
    mode: 'number',
  }),
  goalProfile: text('goal_profile', { enum: HUNT_GOAL_PROFILES })
    .notNull()
    .default('best_new_deal'),
  searchDepth: text('search_depth', { enum: SEARCH_DEPTHS })
    .notNull()
    .default('focused'),
  watchUnpricedLeads: boolean('watch_unpriced_leads').notNull().default(false),
  patienceLevel: integer('patience_level').notNull().default(3),
  enabledSourcesJson: jsonb('enabled_sources_json')
    .$type<string[] | null>()
    .default(null),
  sellerPreference: text('seller_preference', { enum: SELLER_PREFERENCES })
    .$type<SellerPreference>()
    .notNull()
    .default('all'),
  compiledRubricJson: jsonb('compiled_rubric_json').$type<CompiledRubric | null>(),
  euBenchmarkJson: jsonb('eu_benchmark_json')
    .$type<EuBenchmarkSnapshot | null>()
    .default(null),
  planVersion: integer('plan_version').notNull().default(1),
  status: text('status', { enum: HUNT_STATUSES }).notNull().default('draft'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const huntTargets = pgTable(
  'hunt_targets',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    huntId: uuid('hunt_id')
      .notNull()
      .references(() => hunts.id, { onDelete: 'cascade' }),
    slug: text('slug').notNull(),
    modelName: text('model_name').notNull(),
    role: text('role', { enum: TARGET_ROLES }).notNull().default('primary'),
    origin: text('origin', { enum: TARGET_ORIGINS }).notNull().default('prompt'),
    officialUrl: text('official_url'),
    referencePriceEur: numeric('reference_price_eur', {
      precision: 12,
      scale: 2,
      mode: 'number',
    }),
    maxBudgetEur: numeric('max_budget_eur', {
      precision: 12,
      scale: 2,
      mode: 'number',
    }),
    alertThreshold: integer('alert_threshold').notNull().default(80),
    sourceQueriesJson: jsonb('source_queries_json').$type<SourceQueries | null>(),
    euBenchmarkJson: jsonb('eu_benchmark_json')
      .$type<EuBenchmarkSnapshot | null>()
      .default(null),
    enabled: boolean('enabled').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('hunt_targets_hunt_slug_uidx').on(table.huntId, table.slug),
    index('hunt_targets_hunt_enabled_idx').on(table.huntId, table.enabled),
  ],
);

export const offers = pgTable(
  'offers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    huntId: uuid('hunt_id')
      .notNull()
      .references(() => hunts.id, { onDelete: 'cascade' }),
    matchedTargetId: uuid('matched_target_id').references(() => huntTargets.id, {
      onDelete: 'set null',
    }),
    sourceId: text('source_id').notNull(),
    externalId: text('external_id').notNull(),
    fingerprint: text('fingerprint').notNull(),
    url: text('url').notNull(),
    title: text('title').notNull(),
    description: text('description'),
    priceRaw: numeric('price_raw', {
      precision: 14,
      scale: 2,
      mode: 'number',
    }),
    currency: text('currency'),
    priceEur: numeric('price_eur', {
      precision: 12,
      scale: 2,
      mode: 'number',
    }),
    isNegotiable: boolean('is_negotiable').notNull().default(false),
    conditionRaw: text('condition_raw'),
    location: text('location'),
    sellerJson: jsonb('seller_json').$type<SellerInfo | null>(),
    sellerType: text('seller_type', { enum: SELLER_TYPES })
      .$type<SellerType>()
      .notNull()
      .default('unknown'),
    hasStalePriceWarning: boolean('has_stale_price_warning')
      .notNull()
      .default(false),
    cloneGroupId: text('clone_group_id'),
    isCloneRepresentative: boolean('is_clone_representative')
      .notNull()
      .default(true),
    thumbnailUrl: text('thumbnail_url'),
    photoHash: text('photo_hash'),
    imageUrlsJson: jsonb('image_urls_json').$type<string[] | null>(),
    isDeepFetched: boolean('is_deep_fetched').notNull().default(false),
    isHiddenGem: boolean('is_hidden_gem').notNull().default(false),
    discoveredByQuery: text('discovered_by_query'),
    status: text('status', { enum: OFFER_STATUSES }).notNull().default('discovered'),
    modelDealScore: numeric('model_deal_score', {
      precision: 6,
      scale: 2,
      mode: 'number',
    }),
    huntUtilityScore: numeric('hunt_utility_score', {
      precision: 6,
      scale: 2,
      mode: 'number',
    }),
    scoreBreakdownJson: jsonb('score_breakdown_json').$type<ScoreBreakdown | null>(),
    verdictSummary: text('verdict_summary'),
    verdictProsJson: jsonb('verdict_pros_json').$type<string[] | null>(),
    verdictConsJson: jsonb('verdict_cons_json').$type<string[] | null>(),
    lastAlertedAt: timestamp('last_alerted_at', { withTimezone: true }),
    lastCheckedAt: timestamp('last_checked_at', { withTimezone: true }),
    expiredAt: timestamp('expired_at', { withTimezone: true }),
    expiredReason: text('expired_reason'),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('offers_hunt_source_external_uidx').on(
      table.huntId,
      table.sourceId,
      table.externalId,
    ),
    index('offers_hunt_fingerprint_idx').on(table.huntId, table.fingerprint),
    index('offers_hunt_photo_hash_idx').on(table.huntId, table.photoHash),
    index('offers_hunt_clone_group_idx').on(table.huntId, table.cloneGroupId),
    index('offers_hunt_status_utility_idx').on(
      table.huntId,
      table.status,
      table.huntUtilityScore,
    ),
    index('offers_matched_target_idx').on(table.matchedTargetId),
  ],
);

export const offerPriceHistory = pgTable(
  'offer_price_history',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    offerId: uuid('offer_id')
      .notNull()
      .references(() => offers.id, { onDelete: 'cascade' }),
    priceEur: numeric('price_eur', {
      precision: 12,
      scale: 2,
      mode: 'number',
    }),
    priceRaw: numeric('price_raw', {
      precision: 14,
      scale: 2,
      mode: 'number',
    }),
    currency: text('currency'),
    recordedAt: timestamp('recorded_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index('offer_price_history_offer_recorded_idx').on(
      table.offerId,
      table.recordedAt,
    ),
  ],
);

export const decisionEvaluations = pgTable(
  'decision_evaluations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    offerId: uuid('offer_id').references(() => offers.id, { onDelete: 'cascade' }),
    huntId: uuid('hunt_id')
      .notNull()
      .references(() => hunts.id, { onDelete: 'cascade' }),
    stage: text('stage', { enum: DECISION_STAGES }).notNull(),
    planVersion: integer('plan_version').notNull().default(1),
    modelId: text('model_id').notNull(),
    answersJson: jsonb('answers_json').$type<DecisionAnswersPayload>().notNull(),
    inputTokens: integer('input_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('decision_evaluations_offer_stage_idx').on(table.offerId, table.stage),
    index('decision_evaluations_hunt_created_idx').on(table.huntId, table.createdAt),
  ],
);

export const feedbackRules = pgTable(
  'feedback_rules',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    huntId: uuid('hunt_id')
      .notNull()
      .references(() => hunts.id, { onDelete: 'cascade' }),
    sourceOfferId: uuid('source_offer_id').references(() => offers.id, {
      onDelete: 'set null',
    }),
    scope: text('scope', { enum: FEEDBACK_SCOPES }).notNull(),
    reasonCode: text('reason_code'),
    userNote: text('user_note'),
    decisionQuestion: text('decision_question'),
    blockedFingerprint: text('blocked_fingerprint'),
    blockedSeller: text('blocked_seller'),
    blockedPhotoHash: text('blocked_photo_hash'),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('feedback_rules_hunt_active_idx').on(table.huntId, table.active),
    index('feedback_rules_hunt_fingerprint_idx').on(
      table.huntId,
      table.blockedFingerprint,
    ),
  ],
);

export const sourceRuns = pgTable(
  'source_runs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    sourceId: text('source_id').notNull(),
    huntId: uuid('hunt_id').references(() => hunts.id, { onDelete: 'set null' }),
    runType: text('run_type', { enum: SOURCE_RUN_TYPES }).notNull(),
    status: text('status', { enum: SOURCE_RUN_STATUSES })
      .notNull()
      .default('running'),
    cardsFound: integer('cards_found').notNull().default(0),
    tier0Skipped: integer('tier0_skipped').notNull().default(0),
    stage2Triaged: integer('stage2_triaged').notNull().default(0),
    stage3Inspected: integer('stage3_inspected').notNull().default(0),
    queryStatsJson: jsonb('query_stats_json').$type<QueryRunStat[] | null>(),
    errorMessage: text('error_message'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (table) => [
    index('source_runs_source_started_idx').on(table.sourceId, table.startedAt),
    index('source_runs_hunt_started_idx').on(table.huntId, table.startedAt),
  ],
);

export const sourceCursors = pgTable(
  'source_cursors',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    sourceId: text('source_id').notNull(),
    huntId: uuid('hunt_id')
      .notNull()
      .references(() => hunts.id, { onDelete: 'cascade' }),
    cursorKey: text('cursor_key').notNull(),
    lastSeenExternalId: text('last_seen_external_id').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('source_cursors_source_hunt_key_uidx').on(
      table.sourceId,
      table.huntId,
      table.cursorKey,
    ),
  ],
);

export const exchangeRates = pgTable('exchange_rates', {
  currencyPair: text('currency_pair').primaryKey(),
  rate: numeric('rate', {
    precision: 16,
    scale: 8,
    mode: 'number',
  }).notNull(),
  source: text('source').notNull(),
  fetchedAt: timestamp('fetched_at', { withTimezone: true }).notNull().defaultNow(),
});

// Drizzle Relations
export const huntsRelations = relations(hunts, ({ many }) => ({
  targets: many(huntTargets),
  offers: many(offers),
  decisionEvaluations: many(decisionEvaluations),
  feedbackRules: many(feedbackRules),
  sourceRuns: many(sourceRuns),
  sourceCursors: many(sourceCursors),
}));

export const huntTargetsRelations = relations(huntTargets, ({ one, many }) => ({
  hunt: one(hunts, {
    fields: [huntTargets.huntId],
    references: [hunts.id],
  }),
  offers: many(offers),
}));

export const offersRelations = relations(offers, ({ one, many }) => ({
  hunt: one(hunts, {
    fields: [offers.huntId],
    references: [hunts.id],
  }),
  matchedTarget: one(huntTargets, {
    fields: [offers.matchedTargetId],
    references: [huntTargets.id],
  }),
  priceHistory: many(offerPriceHistory),
  decisionEvaluations: many(decisionEvaluations),
  feedbackRules: many(feedbackRules),
}));

export const offerPriceHistoryRelations = relations(
  offerPriceHistory,
  ({ one }) => ({
    offer: one(offers, {
      fields: [offerPriceHistory.offerId],
      references: [offers.id],
    }),
  }),
);

export const decisionEvaluationsRelations = relations(
  decisionEvaluations,
  ({ one }) => ({
    hunt: one(hunts, {
      fields: [decisionEvaluations.huntId],
      references: [hunts.id],
    }),
    offer: one(offers, {
      fields: [decisionEvaluations.offerId],
      references: [offers.id],
    }),
  }),
);

export const feedbackRulesRelations = relations(feedbackRules, ({ one }) => ({
  hunt: one(hunts, {
    fields: [feedbackRules.huntId],
    references: [hunts.id],
  }),
  sourceOffer: one(offers, {
    fields: [feedbackRules.sourceOfferId],
    references: [offers.id],
  }),
}));

export const sourceRunsRelations = relations(sourceRuns, ({ one }) => ({
  hunt: one(hunts, {
    fields: [sourceRuns.huntId],
    references: [hunts.id],
  }),
}));

export const sourceCursorsRelations = relations(sourceCursors, ({ one }) => ({
  hunt: one(hunts, {
    fields: [sourceCursors.huntId],
    references: [hunts.id],
  }),
}));

// Inferred Row & Insert Types
export type Hunt = typeof hunts.$inferSelect;
export type NewHunt = typeof hunts.$inferInsert;

export type HuntTarget = typeof huntTargets.$inferSelect;
export type NewHuntTarget = typeof huntTargets.$inferInsert;

export type Offer = typeof offers.$inferSelect;
export type NewOffer = typeof offers.$inferInsert;

export type OfferPriceHistoryRow = typeof offerPriceHistory.$inferSelect;
export type NewOfferPriceHistoryRow = typeof offerPriceHistory.$inferInsert;

export type DecisionEvaluation = typeof decisionEvaluations.$inferSelect;
export type NewDecisionEvaluation = typeof decisionEvaluations.$inferInsert;

export type FeedbackRule = typeof feedbackRules.$inferSelect;
export type NewFeedbackRule = typeof feedbackRules.$inferInsert;

export type SourceRun = typeof sourceRuns.$inferSelect;
export type NewSourceRun = typeof sourceRuns.$inferInsert;

export type SourceCursor = typeof sourceCursors.$inferSelect;
export type NewSourceCursor = typeof sourceCursors.$inferInsert;

export type ExchangeRate = typeof exchangeRates.$inferSelect;
export type NewExchangeRate = typeof exchangeRates.$inferInsert;

export const schema = {
  hunts,
  huntTargets,
  offers,
  offerPriceHistory,
  decisionEvaluations,
  feedbackRules,
  sourceRuns,
  sourceCursors,
  exchangeRates,
  huntsRelations,
  huntTargetsRelations,
  offersRelations,
  offerPriceHistoryRelations,
  decisionEvaluationsRelations,
  feedbackRulesRelations,
  sourceRunsRelations,
  sourceCursorsRelations,
};
