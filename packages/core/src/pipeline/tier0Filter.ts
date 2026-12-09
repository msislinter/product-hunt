import type { CompiledRubric, Hunt, HuntTarget } from '@product-hunt/db';
import { convertToEur, DEFAULT_EUR_TO_RSD_RATE } from '../currency/exchangeRate.js';
import {
  buildOfferFingerprint,
  normalizeSellerKey,
  normalizeSerbianText,
} from '../fingerprinting/fingerprint.js';
import {
  detectStealthRepost,
  type BlockedPhotoHashSignal,
  type ExistingOfferForRepostCheck,
  type RejectedOfferForRepostCheck,
  type StealthRepostDetection,
} from '../fingerprinting/photoHash.js';
import type { NormalizedCard } from '../sources/types.js';

export type PriceBand =
  | 'suspiciously_cheap'
  | 'exceptional'
  | 'good'
  | 'near_retail'
  | 'over_budget'
  | 'unpriced';

export type Tier0Action = 'pass' | 'skip' | 'unpriced_lead';

export interface Tier0ComputedMetrics {
  fingerprint: string;
  photoHash?: string | null;
  stealthRepost?: StealthRepostDetection;
  priceEur: number | null;
  vsPrimaryMsrpPct: number | null;
  vsCurrentTop5WorstEur: number | null;
  priceBand: PriceBand;
  needsThumbnailCheck: boolean;
}

export interface Tier0Result {
  action: Tier0Action;
  reason?: string;
  computed: Tier0ComputedMetrics;
}

export interface Tier0Context {
  hunt: Pick<
    Hunt,
    'referencePriceEur' | 'searchDepth' | 'watchUnpricedLeads' | 'compiledRubricJson'
  >;
  targets: Array<
    Pick<
      HuntTarget,
      'id' | 'slug' | 'modelName' | 'role' | 'referencePriceEur' | 'maxBudgetEur' | 'enabled'
    >
  >;
  blockedFingerprints: Set<string>;
  blockedSellers: Set<string>;
  blockedPhotoHashes?: BlockedPhotoHashSignal[];
  rejectedOffers?: RejectedOfferForRepostCheck[];
  existingOffers?: ExistingOfferForRepostCheck[];
  photoHash?: string | null;
  eurToRsdRate?: number;
  currentTop5WorstEur?: number | null;
  localRetailFloorEur?: number | null;
}

const DEFAULT_ACCESSORY_KEYWORDS = [
  'filament',
  'mlaznica',
  'mlaznice',
  'nozzle',
  'nozzles',
  'smola',
  'resin',
  'rezervni',
  'rezervni delovi',
  'delovi za',
  'za delove',
  'usluga stampe',
  'usluge stampe',
  'usluzno stampanje',
  '3d stampa usluga',
  'hotend',
  'build plate',
  'pei plate',
  'podloga za',
  'kalem',
  'pla ',
  'petg',
  'abs filament',
  'tpu filament',
  'kabl za',
  'adapter za',
  'maska za',
  'futrola',
  'torba za',
  'kutija samo',
  'prazna kutija',
  'uputstvo',
];

const UNPRICED_TITLE_MARKERS = ['kontakt', 'dogovor', 'po dogovoru', 'pozvati'];

function hasWholeWordOrPhrase(normalizedHaystack: string, normalizedNeedle: string): boolean {
  const needle = normalizedNeedle.trim();
  if (!needle) return false;
  const paddedHaystack = ` ${normalizedHaystack} `;
  const paddedNeedle = ` ${needle} `;
  return paddedHaystack.includes(paddedNeedle);
}

function resolvePrimaryMsrp(
  hunt: Tier0Context['hunt'],
  targets: Tier0Context['targets'],
): number | null {
  const primary = targets.find((t) => t.enabled && t.role === 'primary');
  if (primary?.referencePriceEur && primary.referencePriceEur > 0) {
    return primary.referencePriceEur;
  }
  if (hunt.referencePriceEur && hunt.referencePriceEur > 0) {
    return hunt.referencePriceEur;
  }
  const anyRef = targets.find((t) => t.enabled && t.referencePriceEur && t.referencePriceEur > 0);
  return anyRef?.referencePriceEur ?? null;
}

function resolveHardStretchCeiling(
  hunt: Tier0Context['hunt'],
  targets: Tier0Context['targets'],
): number | null {
  const rubric = hunt.compiledRubricJson as CompiledRubric | null;
  const budgets = targets
    .filter((t) => t.enabled && typeof t.maxBudgetEur === 'number' && t.maxBudgetEur > 0)
    .map((t) => t.maxBudgetEur as number);

  const maxTargetBudget = budgets.length > 0 ? Math.max(...budgets) : null;
  const rubricMax =
    rubric && typeof rubric.hardStretchMaxEur === 'number' && rubric.hardStretchMaxEur > 0
      ? rubric.hardStretchMaxEur
      : null;

  if (rubricMax !== null && maxTargetBudget !== null) {
    return Math.max(rubricMax, maxTargetBudget);
  }
  return rubricMax ?? maxTargetBudget;
}

function computePriceBand(
  priceEur: number | null,
  referenceMsrpEur: number | null,
  hardCeilingEur: number | null,
): { band: PriceBand; vsPrimaryMsrpPct: number | null } {
  if (priceEur === null) {
    return { band: 'unpriced', vsPrimaryMsrpPct: null };
  }

  const vsPrimaryMsrpPct =
    referenceMsrpEur && referenceMsrpEur > 0
      ? Math.round(((priceEur - referenceMsrpEur) / referenceMsrpEur) * 1000) / 10
      : null;

  if (hardCeilingEur !== null && priceEur > hardCeilingEur) {
    return { band: 'over_budget', vsPrimaryMsrpPct };
  }

  if (referenceMsrpEur && referenceMsrpEur > 0) {
    const ratio = priceEur / referenceMsrpEur;
    if (ratio < 0.25) {
      return { band: 'suspiciously_cheap', vsPrimaryMsrpPct };
    }
    if (ratio <= 0.72) {
      return { band: 'exceptional', vsPrimaryMsrpPct };
    }
    if (ratio <= 0.92) {
      return { band: 'good', vsPrimaryMsrpPct };
    }
    return { band: 'near_retail', vsPrimaryMsrpPct };
  }

  if (hardCeilingEur && hardCeilingEur > 0) {
    const ratio = priceEur / hardCeilingEur;
    if (ratio < 0.2) return { band: 'suspiciously_cheap', vsPrimaryMsrpPct };
    if (ratio <= 0.75) return { band: 'exceptional', vsPrimaryMsrpPct };
    if (ratio <= 0.95) return { band: 'good', vsPrimaryMsrpPct };
    return { band: 'near_retail', vsPrimaryMsrpPct };
  }

  return { band: 'good', vsPrimaryMsrpPct };
}

function shouldCheckThumbnail(
  card: NormalizedCard,
  normalizedTitle: string,
  targets: Tier0Context['targets'],
  searchDepth: Hunt['searchDepth'],
): boolean {
  if (!card.thumbnailUrl) return false;
  if (card.discoveredVia === 'category_sweep') return true;

  const words = normalizedTitle.split(' ').filter(Boolean);
  if (words.length <= 3) return true;

  // Check if the title mentions at least one meaningful brand/model token from enabled targets
  const targetTokens = new Set<string>();
  for (const t of targets) {
    if (!t.enabled) continue;
    for (const token of normalizeSerbianText(t.modelName).split(' ')) {
      if (token.length >= 3 && !['the', 'and', 'pro', 'max', 'combo', 'plus', 'mini'].includes(token)) {
        targetTokens.add(token);
      }
    }
  }

  const hasTargetMention = Array.from(targetTokens).some((tok) =>
    normalizedTitle.includes(tok),
  );

  if (!hasTargetMention && searchDepth === 'deep') {
    return true;
  }

  return !hasTargetMention;
}

/**
 * Tier 0 deterministic pre-filter & numeric price math (0 AI calls).
 * Eliminates ~75-85% of noise before invoking Gemini Decision 1.
 */
export function runTier0Filter(
  card: NormalizedCard,
  ctx: Tier0Context,
): Tier0Result {
  const eurToRsdRate = ctx.eurToRsdRate ?? DEFAULT_EUR_TO_RSD_RATE;
  const fingerprint = buildOfferFingerprint({
    sourceId: card.sourceId,
    sellerId: card.seller?.id,
    sellerName: card.seller?.name,
    title: card.title,
    thumbnailUrl: card.thumbnailUrl,
  });

  const normalizedTitle = normalizeSerbianText(card.title);
  const priceEur =
    card.priceEur !== undefined && card.priceEur !== null
      ? Math.round(card.priceEur * 100) / 100
      : convertToEur(card.priceRaw, card.currency, eurToRsdRate);

  const primaryMsrp = resolvePrimaryMsrp(ctx.hunt, ctx.targets);
  const hardCeiling = resolveHardStretchCeiling(ctx.hunt, ctx.targets);
  const { band, vsPrimaryMsrpPct } = computePriceBand(
    priceEur,
    primaryMsrp,
    hardCeiling,
  );
  const vsCurrentTop5WorstEur =
    priceEur !== null &&
    ctx.currentTop5WorstEur !== null &&
    ctx.currentTop5WorstEur !== undefined
      ? Math.round((priceEur - ctx.currentTop5WorstEur) * 100) / 100
      : null;

  const needsThumbnailCheck = shouldCheckThumbnail(
    card,
    normalizedTitle,
    ctx.targets,
    ctx.hunt.searchDepth,
  );

  const computed: Tier0ComputedMetrics = {
    fingerprint,
    photoHash: ctx.photoHash ?? null,
    priceEur,
    vsPrimaryMsrpPct,
    vsCurrentTop5WorstEur,
    priceBand: band,
    needsThumbnailCheck,
  };

  // 1. Repost fingerprint suppression
  if (ctx.blockedFingerprints.has(fingerprint)) {
    return { action: 'skip', reason: 'blocked_fingerprint', computed };
  }

  // 2. Blocked seller check
  const sellerKey = normalizeSellerKey(card.seller?.id, card.seller?.name);
  const rawSellerName = card.seller?.name ? normalizeSerbianText(card.seller.name) : null;
  if (
    (sellerKey !== 'unknown' && ctx.blockedSellers.has(sellerKey)) ||
    (card.seller?.id && ctx.blockedSellers.has(card.seller.id)) ||
    (rawSellerName && ctx.blockedSellers.has(rawSellerName))
  ) {
    return { action: 'skip', reason: 'blocked_seller', computed };
  }

  // 2b. Stealth repost check (blocked perceptual photo hash, same-seller fuzzy title, in-hunt duplicate photo)
  if (
    (ctx.blockedPhotoHashes && ctx.blockedPhotoHashes.length > 0) ||
    (ctx.rejectedOffers && ctx.rejectedOffers.length > 0) ||
    (ctx.existingOffers && ctx.existingOffers.length > 0)
  ) {
    const stealth = detectStealthRepost({
      candidate: {
        externalId: card.externalId,
        sourceId: card.sourceId,
        title: card.title,
        priceEur,
        photoHash: ctx.photoHash ?? null,
        sellerId: card.seller?.id,
        sellerName: card.seller?.name,
      },
      blockedPhotoHashes: ctx.blockedPhotoHashes,
      rejectedOffers: ctx.rejectedOffers,
      existingOffers: ctx.existingOffers,
    });
    if (stealth.isStealthRepost) {
      return {
        action: 'skip',
        reason: stealth.reason ?? 'stealth_repost',
        computed: { ...computed, stealthRepost: stealth },
      };
    }
  }

  // 3. Hard accessory/junk keyword match (excluding terms explicitly requested in mustHaves)
  const rubric = ctx.hunt.compiledRubricJson as CompiledRubric | null;
  const mustHavesNormalized = normalizeSerbianText(
    (rubric?.mustHaves ?? []).join(' '),
  );
  const negativeKeywords = [
    ...DEFAULT_ACCESSORY_KEYWORDS,
    ...(rubric?.negativeKeywords ?? []),
  ];

  for (const kw of negativeKeywords) {
    const normKw = normalizeSerbianText(kw);
    if (!normKw) continue;
    // Do not filter out a default accessory word if the buyer's own mustHaves explicitly asks for it
    if (mustHavesNormalized && hasWholeWordOrPhrase(mustHavesNormalized, normKw)) {
      continue;
    }
    if (hasWholeWordOrPhrase(normalizedTitle, normKw)) {
      return {
        action: 'skip',
        reason: `negative_keyword:${normKw}`,
        computed,
      };
    }
  }

  // 4. "1 EUR" / "1 RSD" multi-item catalog bait detection (classifieds only — never fixed-price retail stores)
  const isClassifiedsSource = card.sourceId === 'kp';
  const isCatalogBait =
    isClassifiedsSource &&
    ((card.priceRaw !== null &&
      card.priceRaw > 0 &&
      card.priceRaw <= 2 &&
      (card.currency?.toUpperCase() === 'EUR' || card.currency?.toUpperCase() === 'RSD')) ||
      (priceEur !== null && priceEur > 0 && priceEur <= 2));

  if (isCatalogBait) {
    if (ctx.hunt.watchUnpricedLeads) {
      return {
        action: 'unpriced_lead',
        reason: 'catalog_bait_price',
        computed: { ...computed, priceBand: 'unpriced' },
      };
    }
    return { action: 'skip', reason: 'catalog_bait_price', computed };
  }

  // 4b. Lightweight off-topic retail filter: retail stores never post vague titles, so a
  // retail search result sharing zero distinctive brand/model tokens with enabled targets
  // (especially suspiciously cheap trinkets or focused searches) is store OR-fallback noise.
  if (!isClassifiedsSource && card.discoveredVia !== 'category_sweep') {
    const genericTokens = new Set([
      'the',
      'and',
      'for',
      'with',
      'pro',
      'max',
      'combo',
      'plus',
      'mini',
      'lite',
      'ultra',
      'new',
      'novo',
      'gen',
      'series',
      'edition',
      '3d',
      'v2',
      'v3',
    ]);
    const distinctiveTargetTokens = new Set<string>();
    for (const t of ctx.targets) {
      if (!t.enabled) continue;
      for (const tok of normalizeSerbianText(t.modelName).split(' ')) {
        if (!tok || genericTokens.has(tok) || /^\d{1,2}$/.test(tok)) continue;
        const isModelCode = /[a-z]/.test(tok) && /\d/.test(tok);
        if (tok.length >= 3 || (isModelCode && tok.length >= 2)) {
          distinctiveTargetTokens.add(tok);
        }
      }
    }

    if (distinctiveTargetTokens.size > 0) {
      const brandText = typeof card.raw?.brand === 'string' ? card.raw.brand : '';
      const retailHaystack = normalizeSerbianText(`${card.title} ${brandText}`);
      const retailTokens = new Set(retailHaystack.split(' ').filter(Boolean));
      const hasAnyTargetToken = Array.from(distinctiveTargetTokens).some((tok) =>
        retailTokens.has(tok) ||
        (tok.length >= 4 && Array.from(retailTokens).some((rt) => rt.startsWith(tok))),
      );

      if (
        !hasAnyTargetToken &&
        (band === 'suspiciously_cheap' || ctx.hunt.searchDepth === 'focused')
      ) {
        return {
          action: 'skip',
          reason: 'off_topic_retail',
          computed,
        };
      }
    }
  }

  // 5. "Kontakt" / "Dogovor" / unpriced listings
  const titleLooksUnpriced = UNPRICED_TITLE_MARKERS.some((m) =>
    hasWholeWordOrPhrase(normalizedTitle, m),
  );
  const isUnpriced =
    priceEur === null || (card.isNegotiable && (card.priceRaw === null || card.priceRaw <= 0));

  if (isUnpriced || (titleLooksUnpriced && priceEur === null)) {
    if (ctx.hunt.watchUnpricedLeads) {
      return {
        action: 'unpriced_lead',
        reason: 'unpriced_negotiable',
        computed: { ...computed, priceBand: 'unpriced' },
      };
    }
    return { action: 'skip', reason: 'unpriced_disabled', computed };
  }

  // 6. Hard stretch ceiling check
  if (hardCeiling !== null && priceEur > hardCeiling) {
    return {
      action: 'skip',
      reason: `over_hard_budget:${priceEur}>${hardCeiling}`,
      computed,
    };
  }

  return { action: 'pass', computed };
}
