import { createHash } from 'node:crypto';

const SERBIAN_DIACRITIC_MAP: Record<string, string> = {
  š: 's',
  Š: 's',
  đ: 'd',
  Đ: 'd',
  č: 'c',
  Č: 'c',
  ć: 'c',
  Ć: 'c',
  ž: 'z',
  Ž: 'z',
};

const CYRILLIC_TO_LATIN_MAP: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', ђ: 'd', е: 'e', ж: 'z', з: 'z',
  и: 'i', ј: 'j', к: 'k', л: 'l', љ: 'lj', м: 'm', н: 'n', њ: 'nj', о: 'o',
  п: 'p', р: 'r', с: 's', т: 't', ћ: 'c', у: 'u', ф: 'f', х: 'h', ц: 'c',
  ч: 'c', џ: 'dz', ш: 's',
};

/**
 * Normalizes Serbian Latin diacritics, Serbian Cyrillic, punctuation, and whitespace
 * into a clean lowercase ASCII string suitable for deduplication and keyword matching.
 */
export function normalizeSerbianText(input: string): string {
  let out = '';
  for (const ch of input) {
    const lower = ch.toLowerCase();
    if (ch in SERBIAN_DIACRITIC_MAP) {
      out += SERBIAN_DIACRITIC_MAP[ch];
    } else if (lower in CYRILLIC_TO_LATIN_MAP) {
      out += CYRILLIC_TO_LATIN_MAP[lower];
    } else {
      out += lower;
    }
  }
  return out
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export function normalizeSellerKey(
  sellerId?: string | null,
  sellerName?: string | null,
): string {
  if (sellerId && sellerId.trim().length > 0) {
    return `id:${normalizeSerbianText(sellerId)}`;
  }
  if (sellerName && sellerName.trim().length > 0) {
    return `name:${normalizeSerbianText(sellerName)}`;
  }
  return 'unknown';
}

export function extractThumbnailKey(thumbnailUrl?: string | null): string {
  if (!thumbnailUrl) return '';
  try {
    const parsed = new URL(thumbnailUrl);
    const segments = parsed.pathname.split('/').filter(Boolean);
    const file = segments[segments.length - 1] ?? '';
    return file.toLowerCase().replace(/\?.*$/, '');
  } catch {
    return thumbnailUrl.trim().toLowerCase().slice(-48);
  }
}

export interface FingerprintInput {
  sourceId: string;
  sellerId?: string | null;
  sellerName?: string | null;
  title: string;
  thumbnailUrl?: string | null;
}

/**
 * Generates a deterministic repost-resistant fingerprint from
 * (sourceId + seller + normalizedTitle + optional thumbnailKey).
 */
export function buildOfferFingerprint(input: FingerprintInput): string {
  const source = input.sourceId.trim().toLowerCase();
  const seller = normalizeSellerKey(input.sellerId, input.sellerName);
  const title = normalizeSerbianText(input.title);
  const thumb = extractThumbnailKey(input.thumbnailUrl);

  const payload = `${source}|${seller}|${title}|${thumb}`;
  return createHash('sha256').update(payload).digest('hex').slice(0, 32);
}
