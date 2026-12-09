import {
  FEEDBACK_SCOPES,
  HUNT_GOAL_PROFILES,
  HUNT_STATUSES,
  SEARCH_DEPTHS,
  SELLER_PREFERENCES,
  TARGET_ORIGINS,
  TARGET_ROLES,
} from '@product-hunt/db';
import { z } from 'zod';

export const sellerPreferenceSchema = z.enum(SELLER_PREFERENCES);

export const sourceQuerySpecSchema = z.object({
  keywords: z.array(z.string().min(1)).default([]),
  negativeKeywords: z.array(z.string()).optional(),
  categoryIds: z.array(z.string()).optional(),
  categoryUrls: z.array(z.string()).optional(),
  priceFromEur: z.number().nonnegative().nullable().optional(),
  priceToEur: z.number().positive().nullable().optional(),
  extraParams: z
    .record(z.union([z.string(), z.number(), z.boolean()]))
    .optional(),
});

export const sourceQueriesSchema = z.record(sourceQuerySpecSchema);

export const enabledSourcesSchema = z
  .array(z.string().trim().min(1))
  .min(1, 'Select at least one marketplace source, or use null for all sources')
  .nullable()
  .optional();

export const compiledRubricSchema = z.object({
  summary: z.string().optional(),
  mustHaves: z.array(z.string()).default([]),
  niceToHaves: z.array(z.string()).default([]),
  dealBreakers: z.array(z.string()).default([]),
  negativeKeywords: z.array(z.string()).default([]),
  hardStretchMaxEur: z.number().positive().nullable().optional(),
  categoryHints: z.record(z.array(z.string())).optional(),
  decisionCriteria: z.record(z.unknown()).optional(),
});

export const compiledTargetPlanSchema = z.object({
  slug: z.string().min(1).max(80),
  modelName: z.string().min(1).max(160),
  role: z.enum(TARGET_ROLES),
  origin: z.enum(['prompt', 'ai_suggested']).default('prompt'),
  officialUrl: z.string().url().nullable().optional().default(null),
  referencePriceEur: z.number().positive().nullable().optional().default(null),
  maxBudgetEur: z.number().positive().nullable().optional().default(null),
  alertThreshold: z.number().int().min(40).max(99).default(80),
  sourceQueries: sourceQueriesSchema.default({}),
  enabled: z.boolean().optional().default(true),
});

export const compiledHuntPlanSchema = z.object({
  title: z.string().min(2).max(160),
  referencePriceEur: z.number().positive().nullable().optional().default(null),
  goalProfile: z.enum(HUNT_GOAL_PROFILES).default('best_new_deal'),
  searchDepth: z.enum(SEARCH_DEPTHS).default('focused'),
  patienceLevel: z.number().int().min(1).max(5).default(3),
  watchUnpricedLeads: z.boolean().default(false),
  enabledSources: enabledSourcesSchema,
  sellerPreference: sellerPreferenceSchema.default('all'),
  rubric: compiledRubricSchema,
  targets: z.array(compiledTargetPlanSchema).min(1),
});

export const compileHuntRequestSchema = z.object({
  userPrompt: z.string().trim().min(5, 'Prompt must be at least 5 characters'),
  officialUrl: z
    .string()
    .trim()
    .url('Invalid URL')
    .nullable()
    .optional()
    .or(z.literal('').transform(() => null)),
  referencePriceEur: z.number().positive().nullable().optional(),
  goalProfile: z.enum(HUNT_GOAL_PROFILES).optional(),
  searchDepth: z.enum(SEARCH_DEPTHS).optional(),
  patienceLevel: z.number().int().min(1).max(5).optional(),
  watchUnpricedLeads: z.boolean().optional(),
  enabledSources: enabledSourcesSchema,
  sellerPreference: sellerPreferenceSchema.optional(),
});

export const refineHuntRequestSchema = z.object({
  currentPlan: compiledHuntPlanSchema,
  feedback: z.string().trim().min(3, 'Refinement instructions are required'),
});

export const createHuntTargetInputSchema = z.object({
  slug: z.string().trim().min(1).max(80).optional(),
  modelName: z.string().trim().min(1).max(160),
  role: z.enum(TARGET_ROLES).default('primary'),
  origin: z.enum(TARGET_ORIGINS).default('prompt'),
  officialUrl: z
    .string()
    .trim()
    .url()
    .nullable()
    .optional()
    .or(z.literal('').transform(() => null)),
  referencePriceEur: z.number().positive().nullable().optional(),
  maxBudgetEur: z.number().positive().nullable().optional(),
  alertThreshold: z.number().int().min(40).max(99).default(80),
  sourceQueriesJson: sourceQueriesSchema.nullable().optional(),
  sourceQueries: sourceQueriesSchema.nullable().optional(),
  enabled: z.boolean().default(true),
});

export const createHuntRequestSchema = z.object({
  title: z.string().trim().min(2).max(160),
  userPrompt: z.string().trim().min(5),
  officialUrl: z
    .string()
    .trim()
    .url()
    .nullable()
    .optional()
    .or(z.literal('').transform(() => null)),
  referencePriceEur: z.number().positive().nullable().optional(),
  goalProfile: z.enum(HUNT_GOAL_PROFILES).default('best_new_deal'),
  searchDepth: z.enum(SEARCH_DEPTHS).default('focused'),
  watchUnpricedLeads: z.boolean().default(false),
  patienceLevel: z.number().int().min(1).max(5).default(3),
  enabledSources: enabledSourcesSchema,
  sellerPreference: sellerPreferenceSchema.default('all'),
  compiledRubricJson: compiledRubricSchema.nullable().optional(),
  status: z.enum(HUNT_STATUSES).default('active'),
  targets: z.array(createHuntTargetInputSchema).default([]),
  runInitialScan: z.boolean().default(false),
  compileMeta: z
    .object({
      modelId: z.string(),
      inputTokens: z.number().int().nonnegative(),
      outputTokens: z.number().int().nonnegative(),
    })
    .optional(),
});

export const updateHuntRequestSchema = z.object({
  title: z.string().trim().min(2).max(160).optional(),
  status: z.enum(HUNT_STATUSES).optional(),
  userPrompt: z.string().trim().min(5).optional(),
  officialUrl: z
    .string()
    .trim()
    .url()
    .nullable()
    .optional()
    .or(z.literal('').transform(() => null)),
  referencePriceEur: z.number().positive().nullable().optional(),
  goalProfile: z.enum(HUNT_GOAL_PROFILES).optional(),
  searchDepth: z.enum(SEARCH_DEPTHS).optional(),
  patienceLevel: z.number().int().min(1).max(5).optional(),
  watchUnpricedLeads: z.boolean().optional(),
  enabledSources: enabledSourcesSchema,
  sellerPreference: sellerPreferenceSchema.optional(),
  compiledRubricJson: compiledRubricSchema.nullable().optional(),
  reevaluate: z.boolean().optional(),
  reRunDecision1: z.boolean().optional(),
});

export const updateTargetRequestSchema = z.object({
  modelName: z.string().trim().min(1).max(160).optional(),
  role: z.enum(TARGET_ROLES).optional(),
  origin: z.enum(TARGET_ORIGINS).optional(),
  officialUrl: z
    .string()
    .trim()
    .url()
    .nullable()
    .optional()
    .or(z.literal('').transform(() => null)),
  referencePriceEur: z.number().positive().nullable().optional(),
  maxBudgetEur: z.number().positive().nullable().optional(),
  alertThreshold: z.number().int().min(40).max(99).optional(),
  sourceQueriesJson: sourceQueriesSchema.nullable().optional(),
  enabled: z.boolean().optional(),
});

export const scanHuntRequestSchema = z.object({
  mode: z.enum(['steady', 'baseline']).default('steady'),
  sourceIds: z.array(z.string().trim().min(1)).min(1).optional(),
  maxStage3PerRun: z.number().int().min(1).max(40).optional(),
});

export const stopHuntRequestSchema = z
  .object({
    pauseHunt: z.boolean().optional(),
  })
  .optional();

export const reevaluateHuntRequestSchema = z.object({
  reRunDecision1: z.boolean().default(false),
});

export const checkLivenessRequestSchema = z
  .object({
    topLimit: z.number().int().min(1).max(30).optional(),
    maxAgeMinutes: z.number().int().min(0).max(1440).optional(),
  })
  .optional();

export const refreshEuBenchmarkRequestSchema = z
  .object({
    targetId: z.string().uuid().optional(),
    forceRefresh: z.boolean().default(true),
  })
  .optional();

export const rejectOfferRequestSchema = z.object({
  scope: z.enum(FEEDBACK_SCOPES).default('listing_only'),
  reasonCode: z.string().trim().max(80).nullable().optional(),
  userNote: z.string().trim().max(500).nullable().optional(),
  targetBudgetEur: z.number().positive().nullable().optional(),
  blockSeller: z.boolean().optional().default(false),
});

export const createFeedbackRuleRequestSchema = z.object({
  userNote: z.string().trim().min(3, 'Rule description must be at least 3 characters').max(400),
  reasonCode: z.string().trim().max(80).nullable().optional(),
});

export const toggleFeedbackRuleRequestSchema = z.object({
  active: z.boolean(),
});

export const testSourceQuerySchema = z.object({
  mode: z.enum(['search', 'category_sweep']).default('search'),
  query: z.string().trim().optional().default(''),
  categoryUrl: z.string().trim().url().optional().or(z.literal('').transform(() => undefined)),
  categoryId: z.string().trim().optional(),
  priceFromEur: z.number().nonnegative().nullable().optional(),
  priceToEur: z.number().positive().nullable().optional(),
  maxPages: z.number().int().min(1).max(3).default(1),
  maxResults: z.number().int().min(1).max(40).default(20),
});

export const addNegativeKeywordsPatchSchema = z.object({
  kind: z.literal('add_negative_keywords'),
  negativeKeywordsToAdd: z.array(z.string().trim().min(1)).min(1),
});

export const tightenQueryPatchSchema = z.object({
  kind: z.literal('tighten_query'),
  targetId: z.string().uuid(),
  sourceId: z.string().trim().min(1),
  oldQuery: z.string().trim().min(1),
  newQuery: z.string().trim().min(1),
});

export const narrowPriceFilterPatchSchema = z.object({
  kind: z.literal('narrow_price_filter'),
  targetId: z.string().uuid(),
  sourceId: z.string().trim().min(1),
  priceFromEur: z.number().nonnegative().nullable().optional(),
  priceToEur: z.number().positive().nullable().optional(),
});

export const disableQueryPatchSchema = z.object({
  kind: z.literal('disable_query'),
  targetId: z.string().uuid(),
  sourceId: z.string().trim().min(1),
  query: z.string().trim().min(1),
});

export const queryHealthSuggestionPatchSchema = z.discriminatedUnion('kind', [
  addNegativeKeywordsPatchSchema,
  tightenQueryPatchSchema,
  narrowPriceFilterPatchSchema,
  disableQueryPatchSchema,
]);

export const queryHealthSuggestionSchema = z.object({
  id: z.string().trim().min(1),
  kind: z.enum([
    'add_negative_keywords',
    'tighten_query',
    'narrow_price_filter',
    'disable_query',
  ]),
  severity: z.enum(['warning', 'info']),
  title: z.string().trim().min(1),
  reason: z.string().trim().min(1),
  patch: queryHealthSuggestionPatchSchema,
});

export const applyQueryHealthSuggestionRequestSchema = z.object({
  suggestion: queryHealthSuggestionSchema,
});
