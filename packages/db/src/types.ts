export const HUNT_GOAL_PROFILES = [
  'best_new_deal',
  'cheapest_working_used',
  'like_new_open_box',
  'category_value',
  'custom',
] as const;
export type HuntGoalProfile = (typeof HUNT_GOAL_PROFILES)[number];

export const SEARCH_DEPTHS = ['focused', 'deep'] as const;
export type SearchDepth = (typeof SEARCH_DEPTHS)[number];

export const SELLER_PREFERENCES = [
  'all',
  'prefer_private',
  'private_only',
  'official_retail_only',
] as const;
export type SellerPreference = (typeof SELLER_PREFERENCES)[number];

export const SELLER_TYPES = [
  'private_owner',
  'kp_import_shop',
  'official_retail',
  'unknown',
] as const;
export type SellerType = (typeof SELLER_TYPES)[number];

export const HUNT_STATUSES = ['active', 'paused', 'archived', 'draft'] as const;
export type HuntStatus = (typeof HUNT_STATUSES)[number];

export const TARGET_ROLES = [
  'primary',
  'alternative',
  'stretch',
  'discovery',
] as const;
export type TargetRole = (typeof TARGET_ROLES)[number];

export const TARGET_ORIGINS = [
  'prompt',
  'ai_suggested',
  'discovered',
] as const;
export type TargetOrigin = (typeof TARGET_ORIGINS)[number];

export const OFFER_STATUSES = [
  'discovered',
  'triaged_skip',
  'inspected',
  'top_ranked',
  'saved',
  'rejected_by_user',
  'expired',
  'unpriced_lead',
] as const;
export type OfferStatus = (typeof OFFER_STATUSES)[number];

export const DECISION_STAGES = [
  'stage0_compile',
  'stage2_triage',
  'stage3_evaluate',
  'stage3_verdict',
] as const;
export type DecisionStage = (typeof DECISION_STAGES)[number];

export const FEEDBACK_SCOPES = [
  'listing_only',
  'tighten_target',
  'drop_target',
  'general_rule',
] as const;
export type FeedbackScope = (typeof FEEDBACK_SCOPES)[number];

export const SOURCE_RUN_TYPES = [
  'search',
  'category_sweep',
  'detail_fetch',
  'health_check',
  'liveness_sweep',
  'eu_benchmark',
] as const;
export type SourceRunType = (typeof SOURCE_RUN_TYPES)[number];

export const SOURCE_RUN_STATUSES = [
  'running',
  'success',
  'degraded',
  'failed',
] as const;
export type SourceRunStatus = (typeof SOURCE_RUN_STATUSES)[number];

export interface DecisionCriteriaSpec {
  relevance?: {
    instructions?: string;
    trueDescription: string;
    falseDescription: string;
  };
  conditionFit?: {
    instructions: string;
    scaleDescriptions?: Record<string, string>;
  };
  promptFit?: {
    instructions: string;
    scaleDescriptions?: Record<string, string>;
  };
  sellerTrust?: {
    instructions: string;
    scaleDescriptions?: Record<string, string>;
  };
  exactVariant?: {
    instructions: string;
    trueDescription?: string;
    falseDescription?: string;
  };
  redFlags?: {
    instructions: string;
    trueDescription?: string;
    falseDescription?: string;
  };
  [key: string]: unknown;
}

export interface CompiledRubric {
  summary?: string;
  mustHaves: string[];
  niceToHaves: string[];
  dealBreakers: string[];
  negativeKeywords: string[];
  hardStretchMaxEur?: number | null;
  categoryHints?: Record<string, string[]>;
  decisionCriteria?: DecisionCriteriaSpec;
}

export interface SourceQuerySpec {
  keywords: string[];
  negativeKeywords?: string[];
  categoryIds?: string[];
  categoryUrls?: string[];
  priceFromEur?: number | null;
  priceToEur?: number | null;
  extraParams?: Record<string, string | number | boolean>;
}

export interface SourceQueries {
  kp?: SourceQuerySpec;
  eponuda?: SourceQuerySpec;
  ananas?: SourceQuerySpec;
  gigatron?: SourceQuerySpec;
  idealo_de?: SourceQuerySpec;
  amazon_de?: SourceQuerySpec;
  kleinanzeigen?: SourceQuerySpec;
  [sourceId: string]: SourceQuerySpec | undefined;
}

export interface EuReferenceOffer {
  sourceId: 'idealo_de' | 'amazon_de';
  externalId: string;
  title: string;
  priceEur: number;
  shippingEur?: number | null;
  totalEur?: number | null;
  offerCount?: number | null;
  url: string;
  sellerName?: string | null;
  condition?: string | null;
  thumbnailUrl?: string | null;
}

export interface EuBenchmarkSnapshot {
  query: string;
  targetId?: string | null;
  targetModelName?: string | null;
  fetchedAt: string;
  lowestEur: number | null;
  medianEur: number | null;
  idealoLowEur: number | null;
  amazonLowEur: number | null;
  offers: EuReferenceOffer[];
  errors?: Record<string, string>;
}

export interface QueryRunStat {
  targetId: string | null;
  targetSlug: string | null;
  query: string;
  runType: 'search' | 'category_sweep';
  cardsFound: number;
  newCards: number;
  tier0Skipped: number;
  stage2Rejected: number;
  stage3Inspected: number;
  topRejectedTerms: string[];
}

export interface SellerInfo {
  id?: string | null;
  name?: string | null;
  profileUrl?: string | null;
  positiveReviews?: number | null;
  negativeReviews?: number | null;
  memberSince?: string | null;
  isVerified?: boolean | null;
  isShop?: boolean | null;
  city?: string | null;
  raw?: Record<string, unknown>;
}

export interface ScoreBreakdown {
  priceValue: number;
  conditionAndFit: number;
  sellerTrust: number;
  completenessAndRisk: number;
  tierAdjustment: number;
  vsMsrpPct?: number | null;
  vsMedianPct?: number | null;
  triggeredRuleIds?: string[];
  decisionScores?: Record<string, number>;
  notes?: string[];
  sellerPreferenceAdjustment?: number;
  stalePricePenalty?: number;
  sellerSignals?: string[];
  stalePriceSignals?: string[];
}

export type DecisionAnswersPayload = Record<string, unknown>;
