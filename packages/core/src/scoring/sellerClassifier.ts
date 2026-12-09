import { createHash } from 'node:crypto';
import type {
  OfferStatus,
  SellerInfo,
  SellerPreference,
  SellerType,
} from '@product-hunt/db';
import {
  normalizeSellerKey,
  normalizeSerbianText,
} from '../fingerprinting/fingerprint.js';
import {
  computeTitleSimilarity,
  hammingDistance64,
  isValidDHash,
} from '../fingerprinting/photoHash.js';
import type { SourceType } from '../sources/types.js';

export const OFFICIAL_RETAIL_SOURCE_IDS = new Set([
  'eponuda',
  'ananas',
  'gigatron',
]);

export interface ClassifySellerInput {
  sourceId: string;
  sourceType?: SourceType;
  seller?: SellerInfo | null;
  title: string;
  description?: string | null;
  descriptionSnippet?: string | null;
  conditionRaw?: string | null;
  raw?: Record<string, unknown>;
}

export interface SellerClassificationResult {
  sellerType: SellerType;
  hasStalePriceWarning: boolean;
  stalePriceSignals: string[];
  sellerSignals: string[];
}

const STALE_PRICE_PHRASES: readonly string[] = [
  'pitajte za cenu',
  'pitajte za trenutnu cenu',
  'proveriti cenu',
  'proverite cenu',
  'cena nije azurna',
  'cena na upit',
  'cene su podlozne promeni',
  'pre porucivanja',
  'molimo vas da nam se javite porukom',
  'po porudzbini',
  'rok isporuke',
  'ceka se nabavka',
  'nije na stanju',
  'trenutno nema na stanju',
  'proveriti dostupnost',
  'proverite dostupnost',
];

const KP_IMPORT_BOILERPLATE_PHRASES: readonly string[] = [
  'svi nasi proizvodi su potpuno novi',
  'potpuno novi i neotpakovani',
  'potpuno novo i neotpakovano',
  'fabricki zapakovani',
  'fabricki zapakovano',
  'veliki izbor tehnike',
  'najpovoljnije cene na trzistu',
  'nabavka iz madjarske',
  'uvoz iz madjarske',
  'pre porucivanja',
  'mogucnost kupovine',
  'garancija na svaki artikal',
  'slanje kurirskom sluzbom za sve artikle',
  'kupujte sigurno',
];

const KP_IMPORT_BOILERPLATE_WORDS: readonly string[] = ['nabavka'];

const SELLER_NAME_SHOP_PATTERNS: ReadonlyArray<{
  token: string;
  pattern: RegExp;
}> = [
  { token: 'shop', pattern: /\bshop\b|[a-z0-9]+shop\b|\bshop[a-z0-9]+/ },
  { token: 'tehnika', pattern: /tehnika/ },
  { token: 'pc', pattern: /\bpc\b|[a-z]{3,}pc\b|\bpc\d+/ },
  { token: 'store', pattern: /\bstore\b|[a-z0-9]+store\b|\bstore[a-z0-9]+/ },
  { token: 'market', pattern: /market/ },
  { token: 'trgovina', pattern: /trgovina/ },
  { token: 'elektronika', pattern: /elektronika/ },
  { token: 'import', pattern: /import/ },
  { token: 'prodaja', pattern: /prodaja/ },
  { token: 'centar', pattern: /centar/ },
  { token: 'd.o.o', pattern: /\bd o o\b|\bdoo\b/ },
  { token: 'online', pattern: /online/ },
  { token: 'kompjuteri', pattern: /kompjuteri/ },
  { token: 'balkan', pattern: /balkan/ },
];

const NEW_CONDITION_MARKERS: readonly string[] = [
  'novo',
  'as new',
  'nekorisceno',
  'neotpakovano',
  'fabricki',
];

const PRIVATE_PHRASES: readonly string[] = [
  'polovno',
  'polovan',
  'polovna',
  'used',
  'koriscen',
  'korisceno',
  'koriscena',
  'licno',
  'kupljen',
  'kupljeno',
  'prodajem svoj',
  'prodajem moj',
  'razlog prodaje',
  'kratko koriscen',
  'malo koriscen',
];

const PRIVATE_WORDS: readonly string[] = ['moj', 'moja', 'moje'];

function hasPhrase(normalizedText: string, phrase: string): boolean {
  if (!normalizedText || !phrase) return false;
  return ` ${normalizedText} `.includes(` ${phrase} `);
}

function isNewOrAsNewCondition(
  normCondition: string,
  normTitle: string,
): boolean {
  if (normCondition) {
    // Exclude "kao novo" (like-new used) if explicitly marked used, otherwise "novo" / "as-new"
    if (
      hasPhrase(normCondition, 'polovno') ||
      hasPhrase(normCondition, 'used') ||
      hasPhrase(normCondition, 'osteceno')
    ) {
      return false;
    }
    if (
      NEW_CONDITION_MARKERS.some((marker) => hasPhrase(normCondition, marker))
    ) {
      return true;
    }
  }
  return hasPhrase(normTitle, 'novo') || hasPhrase(normTitle, 'neotpakovano');
}

/**
 * Classifies a listing's seller into official_retail, kp_import_shop, private_owner, or unknown,
 * and flags Serbian stale-price / order-on-request disclaimers.
 */
export function classifySeller(
  input: ClassifySellerInput,
): SellerClassificationResult {
  const sourceIdLower = input.sourceId.trim().toLowerCase();
  const normTitle = normalizeSerbianText(input.title);
  const normDesc = normalizeSerbianText(input.description ?? '');
  const rawSnippet =
    input.descriptionSnippet ??
    (typeof input.raw?.descriptionSnippet === 'string'
      ? input.raw.descriptionSnippet
      : '');
  const normSnippet = normalizeSerbianText(rawSnippet);
  const normCondition = normalizeSerbianText(input.conditionRaw ?? '');
  const normSellerName = normalizeSerbianText(input.seller?.name ?? '');

  const combinedBody = [normDesc, normSnippet].filter(Boolean).join(' ');
  const combinedAll = [normTitle, normDesc, normSnippet]
    .filter(Boolean)
    .join(' ');

  // 1. Detect Serbian stale-price / order-on-request disclaimers
  const stalePriceSignals: string[] = [];
  for (const phrase of STALE_PRICE_PHRASES) {
    if (hasPhrase(combinedAll, phrase)) {
      stalePriceSignals.push(phrase);
    }
  }
  const hasStalePriceWarning = stalePriceSignals.length > 0;

  const sellerSignals: string[] = [];

  // 2. Official retail sources
  if (
    OFFICIAL_RETAIL_SOURCE_IDS.has(sourceIdLower) ||
    input.sourceType === 'retail_store' ||
    input.sourceType === 'retail_aggregator'
  ) {
    sellerSignals.push(`official_retail_source:${sourceIdLower}`);
    return {
      sellerType: 'official_retail',
      hasStalePriceWarning,
      stalePriceSignals,
      sellerSignals,
    };
  }

  // 3. KP Import Shop detection via weighted signals
  let shopWeight = 0;

  if (input.seller?.isShop === true) {
    shopWeight += 3;
    sellerSignals.push('kp_izlog_shop');
  }

  if (
    typeof input.raw?.traderWarning === 'string' &&
    input.raw.traderWarning.trim().length > 0
  ) {
    shopWeight += 3;
    sellerSignals.push('kp_trader_badge');
  }

  if (normSellerName) {
    const matchedNameTokens: string[] = [];
    for (const { token, pattern } of SELLER_NAME_SHOP_PATTERNS) {
      if (pattern.test(normSellerName)) {
        matchedNameTokens.push(token);
      }
    }
    if (matchedNameTokens.length > 0) {
      shopWeight += matchedNameTokens.length >= 2 ? 3 : 2;
      for (const tok of matchedNameTokens) {
        sellerSignals.push(`seller_name_token:${tok}`);
      }
    }
  }

  const matchedBoilerplate: string[] = [];
  for (const phrase of KP_IMPORT_BOILERPLATE_PHRASES) {
    if (hasPhrase(combinedBody, phrase)) {
      matchedBoilerplate.push(phrase);
    }
  }
  for (const word of KP_IMPORT_BOILERPLATE_WORDS) {
    if (
      hasPhrase(combinedBody, word) &&
      !matchedBoilerplate.some((p) => p.includes(word))
    ) {
      matchedBoilerplate.push(word);
    }
  }
  if (matchedBoilerplate.length > 0) {
    shopWeight += matchedBoilerplate.length >= 2 ? 3 : 2;
    for (const phrase of matchedBoilerplate) {
      sellerSignals.push(`shop_boilerplate:${phrase}`);
    }
  }

  const posReviews =
    typeof input.seller?.positiveReviews === 'number'
      ? input.seller.positiveReviews
      : null;
  const newCondition = isNewOrAsNewCondition(normCondition, normTitle);
  if (posReviews !== null && posReviews >= 350 && newCondition) {
    shopWeight += 2;
    sellerSignals.push(`high_reviews_new:${posReviews}`);
  }

  if (shopWeight >= 2) {
    return {
      sellerType: 'kp_import_shop',
      hasStalePriceWarning,
      stalePriceSignals,
      sellerSignals,
    };
  }

  // 4. Private Owner detection
  const privateSignals: string[] = [];
  const privateText = [normCondition, normTitle, normDesc, normSnippet]
    .filter(Boolean)
    .join(' ');
  for (const phrase of PRIVATE_PHRASES) {
    if (hasPhrase(privateText, phrase)) {
      privateSignals.push(`private_phrase:${phrase}`);
    }
  }
  for (const word of PRIVATE_WORDS) {
    if (hasPhrase(combinedAll, word)) {
      privateSignals.push(`private_word:${word}`);
    }
  }
  if (
    posReviews !== null &&
    posReviews < 150 &&
    input.seller?.isShop !== true
  ) {
    privateSignals.push(`modest_reviews:${posReviews}`);
  }

  if (privateSignals.length > 0) {
    sellerSignals.push(...privateSignals);
    return {
      sellerType: 'private_owner',
      hasStalePriceWarning,
      stalePriceSignals,
      sellerSignals,
    };
  }

  return {
    sellerType: 'unknown',
    hasStalePriceWarning,
    stalePriceSignals,
    sellerSignals,
  };
}

/**
 * Checks whether a sellerType is permitted by a hunt's sellerPreference.
 */
export function isOfferAllowedBySellerPreference(
  sellerType: SellerType,
  preference: SellerPreference,
): boolean {
  if (preference === 'all' || preference === 'prefer_private') {
    return true;
  }
  if (preference === 'private_only') {
    return sellerType !== 'kp_import_shop' && sellerType !== 'official_retail';
  }
  if (preference === 'official_retail_only') {
    return sellerType === 'official_retail';
  }
  return true;
}

export interface CloneClusterOfferInput {
  id: string;
  sourceId: string;
  title: string;
  priceEur: number | null;
  photoHash: string | null;
  status: OfferStatus;
  sellerType: SellerType;
  sellerJson?: SellerInfo | null;
  huntUtilityScore: number | null;
  firstSeenAt: Date;
}

export interface CloneAssignment {
  offerId: string;
  cloneGroupId: string | null;
  isCloneRepresentative: boolean;
  clusterSize: number;
  representativeOfferId: string;
}

const EXCLUDED_CLONE_STATUSES = new Set<OfferStatus>([
  'rejected_by_user',
  'expired',
  'triaged_skip',
]);

const SELLER_TYPE_PRIORITY: Record<SellerType, number> = {
  private_owner: 0,
  official_retail: 1,
  unknown: 2,
  kp_import_shop: 3,
};

function arePricesWithinPct(
  priceA: number | null,
  priceB: number | null,
  maxDeltaPct: number,
): boolean {
  if (priceA === null && priceB === null) return true;
  if (priceA === null || priceB === null) return false;
  if (priceA <= 0 || priceB <= 0) return false;
  const maxVal = Math.max(priceA, priceB);
  return Math.abs(priceA - priceB) / maxVal <= maxDeltaPct;
}

function isInspectedAndScored(offer: CloneClusterOfferInput): boolean {
  return (
    offer.huntUtilityScore !== null &&
    (offer.status === 'inspected' ||
      offer.status === 'top_ranked' ||
      offer.status === 'saved')
  );
}

function compareCloneRepresentative(
  a: CloneClusterOfferInput,
  b: CloneClusterOfferInput,
): number {
  // Strongly prefer inspected/scored Top-5-eligible offers over unscored/uninspected offers
  const aScored = isInspectedAndScored(a);
  const bScored = isInspectedAndScored(b);
  if (aScored !== bScored) {
    return aScored ? -1 : 1;
  }

  const scoreA = a.huntUtilityScore ?? Number.NEGATIVE_INFINITY;
  const scoreB = b.huntUtilityScore ?? Number.NEGATIVE_INFINITY;
  if (scoreA !== scoreB) {
    if (!Number.isFinite(scoreA) || !Number.isFinite(scoreB)) {
      return scoreB - scoreA;
    }
    const scoreDiff = scoreB - scoreA;
    if (Math.abs(scoreDiff) > 0.001) return scoreDiff;
  }

  const priceA = a.priceEur ?? Number.POSITIVE_INFINITY;
  const priceB = b.priceEur ?? Number.POSITIVE_INFINITY;
  if (priceA !== priceB) {
    if (!Number.isFinite(priceA) || !Number.isFinite(priceB)) {
      return priceA - priceB;
    }
    const priceDiff = priceA - priceB;
    if (Math.abs(priceDiff) > 0.001) return priceDiff;
  }

  const sellerDiff =
    SELLER_TYPE_PRIORITY[a.sellerType] - SELLER_TYPE_PRIORITY[b.sellerType];
  if (sellerDiff !== 0) return sellerDiff;

  const timeDiff = a.firstSeenAt.getTime() - b.firstSeenAt.getTime();
  if (timeDiff !== 0) return timeDiff;

  return a.id.localeCompare(b.id);
}

/**
 * Groups duplicate same-source clones within a hunt using union-find connected components.
 * Two active offers A and B belong to the same clone group when:
 * 1. Same sourceId (NEVER cross-source), AND
 * 2. Either:
 *    - Both have valid photoHash with hammingDistance64 <= 6 AND prices within 12% (or both null)
 *      AND (both are kp_import_shop OR same normalized seller OR both are official_retail on the same source), OR
 *    - Normalized title similarity >= 0.85 AND prices within 8% (or both null) AND at least one is kp_import_shop.
 */
export function clusterOfferClones(
  offers: CloneClusterOfferInput[],
): Map<string, CloneAssignment> {
  const result = new Map<string, CloneAssignment>();
  const active: CloneClusterOfferInput[] = [];

  for (const offer of offers) {
    if (EXCLUDED_CLONE_STATUSES.has(offer.status)) {
      result.set(offer.id, {
        offerId: offer.id,
        cloneGroupId: null,
        isCloneRepresentative: true,
        clusterSize: 1,
        representativeOfferId: offer.id,
      });
    } else {
      active.push(offer);
    }
  }

  const n = active.length;
  if (n === 0) return result;

  const parent = Array.from({ length: n }, (_, i) => i);
  const rank = new Array<number>(n).fill(0);

  function find(x: number): number {
    let root = x;
    while (parent[root] !== root) {
      root = parent[root]!;
    }
    let curr = x;
    while (parent[curr] !== root) {
      const next = parent[curr]!;
      parent[curr] = root;
      curr = next;
    }
    return root;
  }

  function union(a: number, b: number): void {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    if (rank[ra]! < rank[rb]!) {
      parent[ra] = rb;
    } else if (rank[ra]! > rank[rb]!) {
      parent[rb] = ra;
    } else {
      parent[rb] = ra;
      rank[ra] = rank[ra]! + 1;
    }
  }

  for (let i = 0; i < n; i++) {
    const a = active[i]!;
    const aValidHash = isValidDHash(a.photoHash);
    const aSellerKey = normalizeSellerKey(a.sellerJson?.id, a.sellerJson?.name);
    for (let j = i + 1; j < n; j++) {
      const b = active[j]!;
      if (a.sourceId !== b.sourceId) continue;

      let isClone = false;

      if (
        aValidHash &&
        isValidDHash(b.photoHash) &&
        arePricesWithinPct(a.priceEur, b.priceEur, 0.12) &&
        hammingDistance64(a.photoHash!, b.photoHash) <= 6
      ) {
        const bSellerKey = normalizeSellerKey(
          b.sellerJson?.id,
          b.sellerJson?.name,
        );
        const sameSeller =
          aSellerKey !== 'unknown' &&
          bSellerKey !== 'unknown' &&
          aSellerKey === bSellerKey;
        const bothKpImportShops =
          a.sellerType === 'kp_import_shop' && b.sellerType === 'kp_import_shop';
        const bothSameSourceRetail =
          a.sellerType === 'official_retail' && b.sellerType === 'official_retail';

        if (sameSeller || bothKpImportShops || bothSameSourceRetail) {
          isClone = true;
        }
      }

      if (
        !isClone &&
        (a.sellerType === 'kp_import_shop' ||
          b.sellerType === 'kp_import_shop') &&
        arePricesWithinPct(a.priceEur, b.priceEur, 0.08) &&
        computeTitleSimilarity(a.title, b.title) >= 0.85
      ) {
        isClone = true;
      }

      if (isClone) {
        union(i, j);
      }
    }
  }

  const groups = new Map<number, CloneClusterOfferInput[]>();
  for (let i = 0; i < n; i++) {
    const root = find(i);
    const list = groups.get(root) ?? [];
    list.push(active[i]!);
    groups.set(root, list);
  }

  for (const members of groups.values()) {
    if (members.length === 1) {
      const only = members[0]!;
      result.set(only.id, {
        offerId: only.id,
        cloneGroupId: null,
        isCloneRepresentative: true,
        clusterSize: 1,
        representativeOfferId: only.id,
      });
      continue;
    }

    const sortedByWinner = [...members].sort(compareCloneRepresentative);
    const representative = sortedByWinner[0]!;
    const sortedIds = members.map((m) => m.id).sort();
    const cloneGroupId =
      'cg_' +
      createHash('sha256').update(sortedIds.join('|')).digest('hex').slice(0, 12);

    for (const member of members) {
      result.set(member.id, {
        offerId: member.id,
        cloneGroupId,
        isCloneRepresentative: member.id === representative.id,
        clusterSize: members.length,
        representativeOfferId: representative.id,
      });
    }
  }

  return result;
}
