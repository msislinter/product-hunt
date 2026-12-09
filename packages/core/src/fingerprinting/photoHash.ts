import sharp from 'sharp';
import { normalizeSellerKey, normalizeSerbianText } from './fingerprint.js';

export const DEFAULT_PHOTO_HASH_TIMEOUT_MS = 5_000;
export const DEFAULT_PHOTO_HASH_MAX_BYTES = 4 * 1024 * 1024; // 4 MB
export const DEFAULT_BLOCKED_PHOTO_MAX_DISTANCE = 8;
export const DEFAULT_DUPLICATE_PHOTO_MAX_DISTANCE = 6;
export const DEFAULT_FUZZY_TITLE_MIN_SIMILARITY = 0.75;

const DHASH_HEX_RE = /^[0-9a-f]{16}$/i;

const SERBIAN_TITLE_STOPWORDS = new Set([
  'za',
  'na',
  'sa',
  'od',
  'do',
  'po',
  'u',
  'i',
  'ili',
  'je',
  'su',
  'kao',
  'prodajem',
  'prodaja',
  'kupujem',
  'hitno',
  'akcija',
  'snizenje',
  'snizeno',
  'cena',
  'fixno',
  'fiksno',
  'dogovor',
  'kontakt',
  'odlicno',
  'odlican',
  'stanje',
  'stanju',
  'novo',
  'nov',
  'nova',
  'nove',
  'polovno',
  'polovan',
  'polovna',
  'oglas',
  'beograd',
  'srbija',
]);

export function isValidDHash(hash: string | null | undefined): hash is string {
  return typeof hash === 'string' && DHASH_HEX_RE.test(hash.trim());
}

/**
 * Computes a 64-bit horizontal gradient difference hash (dHash) from an image buffer.
 * Resizes the image to 9x8 grayscale and compares adjacent horizontal pixel luminances,
 * returning a 16-character lowercase hex string.
 */
export async function computeDHashFromBuffer(
  buffer: Buffer | Uint8Array,
): Promise<string> {
  if (!buffer || buffer.byteLength === 0) {
    throw new Error('Cannot compute dHash from empty buffer');
  }

  const { data, info } = await sharp(buffer)
    .rotate()
    .grayscale()
    .removeAlpha()
    .resize(9, 8, { fit: 'fill', kernel: sharp.kernel.lanczos3 })
    .raw()
    .toBuffer({ resolveWithObject: true });

  const width = info.width;
  const height = info.height;
  const channels = info.channels;

  if (width !== 9 || height !== 8 || data.length < 9 * 8 * channels) {
    throw new Error(
      `Unexpected resized image dimensions: ${width}x${height}x${channels}`,
    );
  }

  let hash = 0n;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const leftIdx = (y * 9 + x) * channels;
      const rightIdx = (y * 9 + x + 1) * channels;
      const left = data[leftIdx] ?? 0;
      const right = data[rightIdx] ?? 0;
      hash = (hash << 1n) | (left < right ? 1n : 0n);
    }
  }

  return hash.toString(16).padStart(16, '0');
}

function isSafeRemoteImageUrl(rawUrl: string, allowPrivate: boolean): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return false;
    }
    if (allowPrivate) return true;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '0.0.0.0' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      /^169\.254\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function readResponseWithCap(
  resp: Response,
  maxBytes: number,
): Promise<Buffer | null> {
  const contentLengthHeader = resp.headers.get('content-length');
  if (contentLengthHeader) {
    const declared = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return null;
    }
  }

  if (!resp.body) {
    const arr = await resp.arrayBuffer();
    if (arr.byteLength === 0 || arr.byteLength > maxBytes) return null;
    return Buffer.from(arr);
  }

  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  if (total === 0) return null;
  return Buffer.concat(chunks, total);
}

export interface ComputeDHashFromUrlOptions {
  timeoutMs?: number;
  maxBytes?: number;
  fetchFn?: typeof fetch;
}

/**
 * Safely fetches an image URL with timeout and size limits and computes its 64-bit dHash.
 * Returns `null` gracefully on network, timeout, size-cap, or unsupported format errors.
 */
export async function computeDHashFromUrl(
  url: string,
  options: ComputeDHashFromUrlOptions = {},
): Promise<string | null> {
  const trimmed = url?.trim();
  if (!trimmed) return null;

  const hasCustomFetch = typeof options.fetchFn === 'function';
  if (!isSafeRemoteImageUrl(trimmed, hasCustomFetch)) {
    return null;
  }

  const fetchImpl = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_PHOTO_HASH_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? DEFAULT_PHOTO_HASH_MAX_BYTES;

  try {
    const resp = await fetchImpl(trimmed, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; product-hunt/1.0; +https://github.com/msislinter/product-hunt)',
        Accept: 'image/avif,image/webp,image/apng,image/jpeg,image/png,image/*;q=0.8',
      },
    });
    if (!resp.ok) return null;

    const contentType = resp.headers.get('content-type')?.toLowerCase() ?? '';
    if (
      contentType &&
      !contentType.startsWith('image/') &&
      !contentType.includes('octet-stream')
    ) {
      return null;
    }

    const buf = await readResponseWithCap(resp, maxBytes);
    if (!buf) return null;

    return await computeDHashFromBuffer(buf);
  } catch {
    return null;
  }
}

export interface ComputeDHashBatchOptions extends ComputeDHashFromUrlOptions {
  concurrency?: number;
  cache?: Map<string, string | null>;
}

/**
 * Computes dHashes for a list of URLs with bounded concurrency and shared URL caching.
 */
export async function computeDHashBatch(
  urls: Array<string | null | undefined>,
  options: ComputeDHashBatchOptions = {},
): Promise<Map<string, string | null>> {
  const cache = options.cache ?? new Map<string, string | null>();
  const concurrency = Math.max(1, Math.min(16, options.concurrency ?? 4));
  const pending = Array.from(
    new Set(
      urls
        .map((u) => u?.trim())
        .filter((u): u is string => typeof u === 'string' && u.length > 0 && !cache.has(u)),
    ),
  );

  let cursor = 0;
  async function worker(): Promise<void> {
    while (cursor < pending.length) {
      const idx = cursor++;
      const url = pending[idx];
      if (!url) continue;
      const hash = await computeDHashFromUrl(url, options);
      cache.set(url, hash);
    }
  }

  const workers = Array.from(
    { length: Math.min(concurrency, pending.length) },
    () => worker(),
  );
  await Promise.all(workers);

  return cache;
}

/**
 * Computes the exact bitwise Hamming distance (0..64) between two 16-char hex 64-bit hashes.
 */
export function hammingDistance64(hashA: string, hashB: string): number {
  const aNorm = hashA.trim();
  const bNorm = hashB.trim();
  if (!DHASH_HEX_RE.test(aNorm) || !DHASH_HEX_RE.test(bNorm)) {
    throw new RangeError(
      `Expected two 16-char hex 64-bit hashes, got "${hashA}" and "${hashB}"`,
    );
  }

  let xor = BigInt(`0x${aNorm}`) ^ BigInt(`0x${bNorm}`);
  let dist = 0;
  while (xor > 0n) {
    xor &= xor - 1n;
    dist++;
  }
  return dist;
}

/**
 * Returns true when both hashes are valid 64-bit hex dHashes within `maxDistance` (default 8).
 */
export function isPerceptualMatch(
  hashA: string | null | undefined,
  hashB: string | null | undefined,
  maxDistance = DEFAULT_BLOCKED_PHOTO_MAX_DISTANCE,
): boolean {
  if (!isValidDHash(hashA) || !isValidDHash(hashB)) return false;
  return hammingDistance64(hashA, hashB) <= maxDistance;
}

function tokenizeTitleForSimilarity(title: string): Set<string> {
  const normalized = normalizeSerbianText(title);
  if (!normalized) return new Set();
  const rawTokens = normalized.split(' ').filter(Boolean);
  const meaningful = rawTokens.filter(
    (tok) =>
      (tok.length >= 2 || /^\d+$/.test(tok)) && !SERBIAN_TITLE_STOPWORDS.has(tok),
  );
  return new Set(meaningful.length > 0 ? meaningful : rawTokens);
}

/**
 * Computes normalized Jaccard token similarity (0..1) on Serbian-normalized title tokens.
 */
export function computeTitleSimilarity(titleA: string, titleB: string): number {
  const setA = tokenizeTitleForSimilarity(titleA);
  const setB = tokenizeTitleForSimilarity(titleB);

  if (setA.size === 0 || setB.size === 0) return 0;

  let intersection = 0;
  for (const tok of setA) {
    if (setB.has(tok)) intersection++;
  }
  const union = setA.size + setB.size - intersection;
  if (union === 0) return 0;

  return Math.round((intersection / union) * 10_000) / 10_000;
}

export interface BlockedPhotoHashSignal {
  hash: string;
  ruleId: string;
  reasonCode?: string | null;
}

export interface RejectedOfferForRepostCheck {
  ruleId?: string;
  offerId?: string;
  title: string;
  sellerId?: string | null;
  sellerName?: string | null;
  photoHash?: string | null;
  reasonCode?: string | null;
}

export interface ExistingOfferForRepostCheck {
  id: string;
  externalId?: string | null;
  sourceId?: string | null;
  title: string;
  priceEur?: number | null;
  photoHash?: string | null;
  sellerId?: string | null;
  sellerName?: string | null;
  status?: string;
}

export interface StealthRepostCandidate {
  offerId?: string | null;
  externalId?: string | null;
  sourceId?: string | null;
  title: string;
  priceEur?: number | null;
  photoHash?: string | null;
  sellerId?: string | null;
  sellerName?: string | null;
}

export interface DetectStealthRepostInput {
  candidate: StealthRepostCandidate;
  blockedPhotoHashes?: BlockedPhotoHashSignal[];
  rejectedOffers?: RejectedOfferForRepostCheck[];
  existingOffers?: ExistingOfferForRepostCheck[];
  maxBlockedPhotoDistance?: number;
  maxDuplicatePhotoDistance?: number;
  minFuzzyTitleSimilarity?: number;
}

export type StealthRepostKind =
  | 'blocked_photo_hash'
  | 'same_seller_fuzzy_title'
  | 'in_hunt_duplicate_photo';

export interface StealthRepostDetection {
  isStealthRepost: boolean;
  kind?: StealthRepostKind;
  reason?: string;
  matchedRuleId?: string;
  matchedOfferId?: string;
  hammingDistance?: number;
  titleSimilarity?: number;
}

/**
 * Detects stealth reposts across three signals:
 * 1. Perceptual photo hash matching an active blocked feedback rule (distance <= 8).
 * 2. Same seller reposting a rejected offer with a tweaked title (token similarity >= 0.75).
 * 3. In-hunt duplicate perceptual repost (distance <= 6) strictly from the SAME seller on the
 *    same source (unless the newer listing is cheaper) so manufacturer stock photos shared by
 *    distinct sellers or retail stores are never suppressed.
 */
export function detectStealthRepost(
  input: DetectStealthRepostInput,
): StealthRepostDetection {
  const { candidate } = input;
  const maxBlockedDist =
    input.maxBlockedPhotoDistance ?? DEFAULT_BLOCKED_PHOTO_MAX_DISTANCE;
  const maxDupDist =
    input.maxDuplicatePhotoDistance ?? DEFAULT_DUPLICATE_PHOTO_MAX_DISTANCE;
  const minTitleSim =
    input.minFuzzyTitleSimilarity ?? DEFAULT_FUZZY_TITLE_MIN_SIMILARITY;

  // 1. Check against active blocked photo hashes (distance <= 8)
  if (isValidDHash(candidate.photoHash) && input.blockedPhotoHashes?.length) {
    let bestMatch: {
      ruleId: string;
      distance: number;
      reasonCode?: string | null;
    } | null = null;

    for (const blocked of input.blockedPhotoHashes) {
      if (!isValidDHash(blocked.hash)) continue;
      const dist = hammingDistance64(candidate.photoHash, blocked.hash);
      if (dist <= maxBlockedDist && (!bestMatch || dist < bestMatch.distance)) {
        bestMatch = {
          ruleId: blocked.ruleId,
          distance: dist,
          reasonCode: blocked.reasonCode,
        };
      }
    }

    if (bestMatch) {
      return {
        isStealthRepost: true,
        kind: 'blocked_photo_hash',
        matchedRuleId: bestMatch.ruleId,
        hammingDistance: bestMatch.distance,
        reason: `blocked_photo_hash:d=${bestMatch.distance}`,
      };
    }
  }

  const candidateSellerKey = normalizeSellerKey(
    candidate.sellerId,
    candidate.sellerName,
  );

  // 2. Same-seller fuzzy title repost against previously rejected offers
  if (candidateSellerKey !== 'unknown' && input.rejectedOffers?.length) {
    let bestMatch: {
      ruleId?: string;
      offerId?: string;
      similarity: number;
    } | null = null;

    for (const rej of input.rejectedOffers) {
      if (candidate.offerId && rej.offerId && candidate.offerId === rej.offerId) {
        continue;
      }
      const rejSellerKey = normalizeSellerKey(rej.sellerId, rej.sellerName);
      if (rejSellerKey === 'unknown' || rejSellerKey !== candidateSellerKey) {
        continue;
      }
      const sim = computeTitleSimilarity(candidate.title, rej.title);
      if (sim >= minTitleSim && (!bestMatch || sim > bestMatch.similarity)) {
        bestMatch = {
          ruleId: rej.ruleId,
          offerId: rej.offerId,
          similarity: sim,
        };
      }
    }

    if (bestMatch) {
      return {
        isStealthRepost: true,
        kind: 'same_seller_fuzzy_title',
        matchedRuleId: bestMatch.ruleId,
        matchedOfferId: bestMatch.offerId,
        titleSimilarity: bestMatch.similarity,
        reason: `same_seller_fuzzy_title:sim=${bestMatch.similarity.toFixed(2)}`,
      };
    }
  }

  // 3. In-hunt duplicate perceptual repost (distance <= 6) — strictly same seller on same source
  if (
    candidateSellerKey !== 'unknown' &&
    isValidDHash(candidate.photoHash) &&
    input.existingOffers?.length
  ) {
    let bestDup: {
      offerId: string;
      distance: number;
    } | null = null;

    for (const existing of input.existingOffers) {
      // Never match self or expired offers
      if (existing.status === 'expired') continue;
      if (candidate.offerId && existing.id === candidate.offerId) continue;
      if (
        candidate.externalId &&
        existing.externalId &&
        candidate.externalId === existing.externalId &&
        (!candidate.sourceId ||
          !existing.sourceId ||
          candidate.sourceId === existing.sourceId)
      ) {
        continue;
      }

      const sameSource =
        !candidate.sourceId ||
        !existing.sourceId ||
        candidate.sourceId === existing.sourceId;
      if (!sameSource) continue;

      const existingSellerKey = normalizeSellerKey(
        existing.sellerId,
        existing.sellerName,
      );
      const sameSeller =
        existingSellerKey !== 'unknown' &&
        candidateSellerKey === existingSellerKey;
      // Never suppress a different seller (or unknown retail merchant) sharing a stock photo!
      if (!sameSeller) continue;

      if (!isValidDHash(existing.photoHash)) continue;
      const dist = hammingDistance64(candidate.photoHash, existing.photoHash);
      if (dist > maxDupDist) continue;

      const isCheaperListing =
        candidate.priceEur !== null &&
        candidate.priceEur !== undefined &&
        existing.priceEur !== null &&
        existing.priceEur !== undefined &&
        candidate.priceEur > 0 &&
        existing.priceEur > 0 &&
        candidate.priceEur < existing.priceEur;

      // If the same seller posted a genuinely cheaper ad than their existing active ad, let it through!
      if (isCheaperListing && existing.status !== 'rejected_by_user') {
        continue;
      }

      if (!bestDup || dist < bestDup.distance) {
        bestDup = { offerId: existing.id, distance: dist };
      }
    }

    if (bestDup) {
      return {
        isStealthRepost: true,
        kind: 'in_hunt_duplicate_photo',
        matchedOfferId: bestDup.offerId,
        hammingDistance: bestDup.distance,
        reason: `in_hunt_duplicate_photo:d=${bestDup.distance}`,
      };
    }
  }

  return { isStealthRepost: false };
}
