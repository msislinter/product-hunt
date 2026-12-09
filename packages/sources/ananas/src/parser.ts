import * as cheerio from 'cheerio';
import {
  DEFAULT_EUR_TO_RSD_RATE,
  parsePrice,
  parseSerbianNumber,
  rsdToEur,
  type NormalizedCard,
  type NormalizedDetail,
} from '@product-hunt/source-sdk';

export const ANANAS_BASE_URL = 'https://ananas.rs';
export const ANANAS_STATIC_BASE_URL = 'https://static.ananas.rs';

export interface ParsedAnanasSearchPage {
  cards: NormalizedCard[];
  maxPage: number;
  rsdPerEur: number;
}

export function toAbsoluteAnanasUrl(rawUrl: string | undefined | null): string {
  if (!rawUrl) return ANANAS_BASE_URL;
  if (rawUrl.startsWith('http://') || rawUrl.startsWith('https://')) {
    return rawUrl;
  }
  return `${ANANAS_BASE_URL}${rawUrl.startsWith('/') ? '' : '/'}${rawUrl}`;
}

export function extractAnanasProductId(urlOrHref: string | undefined | null): string | null {
  if (!urlOrHref) return null;
  const match = urlOrHref.match(/\/proizvod\/[^/?#]+\/(\d+)(?:[/?#]|$)/);
  if (match?.[1]) return match[1];
  const trailingNum = urlOrHref.match(/\/(\d+)(?:[/?#]|$)/);
  return trailingNum?.[1] ?? null;
}

/**
 * Unwraps Ananas Next.js image proxy URLs (e.g. /app2/_next/image?url=https%3A%2F%2Fstatic.ananas.rs%2F...&w=1648&q=75)
 * into clean direct CDN URLs.
 */
export function normalizeAnanasImageUrl(rawUrl: string | undefined | null, assetRoot = ANANAS_STATIC_BASE_URL): string | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  if (trimmed.includes('_next/image')) {
    try {
      const parsed = new URL(trimmed, ANANAS_BASE_URL);
      const inner = parsed.searchParams.get('url');
      if (inner) {
        if (inner.startsWith('http://') || inner.startsWith('https://')) {
          return inner;
        }
        return `${ANANAS_BASE_URL}${inner.startsWith('/') ? '' : '/'}${inner}`;
      }
    } catch {
      // Fall through to standard normalization
    }
  }

  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    return trimmed;
  }
  if (trimmed.startsWith('/assets/') || trimmed.startsWith('/tmp/')) {
    return `${assetRoot.replace(/\/$/, '')}${trimmed}`;
  }
  return toAbsoluteAnanasUrl(trimmed);
}

function stripHtmlToText(rawHtml: string | null | undefined): string | null {
  if (!rawHtml) return null;
  const withBreaks = rawHtml
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n');
  const $ = cheerio.load(withBreaks);
  const cleaned = $.text()
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
  return cleaned || null;
}

function extractNextFPushStrings(html: string): string {
  const regex = /self\.__next_f\.push\(\[\d+,"((?:[^"\\]|\\.)*)"\]\)/g;
  const chunks: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = regex.exec(html)) !== null) {
    const encoded = match[1];
    if (!encoded) continue;
    try {
      chunks.push(JSON.parse(`"${encoded}"`) as string);
    } catch {
      // Ignore malformed chunk escapes
    }
  }
  return chunks.join('');
}

function extractBalancedJson(str: string, startIdx: number): string | null {
  const open = str[startIdx];
  if (open !== '{' && open !== '[') return null;
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inStr = false;
  let escaped = false;

  for (let i = startIdx; i < str.length; i++) {
    const ch = str[i];
    if (inStr) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inStr = false;
      }
      continue;
    }
    if (ch === '"') {
      inStr = true;
    } else if (ch === open) {
      depth++;
    } else if (ch === close) {
      depth--;
      if (depth === 0) {
        return str.slice(startIdx, i + 1);
      }
    }
  }
  return null;
}

function findEnclosingJsonObject(str: string, needle: string): Record<string, unknown> | null {
  const idx = str.indexOf(needle);
  if (idx === -1) return null;

  let depth = 0;
  let bracePos = -1;
  for (let i = idx; i >= 0; i--) {
    const ch = str[i];
    if (ch === '}') {
      depth++;
    } else if (ch === '{') {
      if (depth === 0) {
        bracePos = i;
        break;
      }
      depth--;
    }
  }
  if (bracePos === -1) return null;

  const rawJson = extractBalancedJson(str, bracePos);
  if (!rawJson) return null;
  try {
    return JSON.parse(rawJson) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function parseAnanasSearchPage(
  html: string,
  options: { rsdPerEur?: number } = {},
): ParsedAnanasSearchPage {
  const rsdPerEur = options.rsdPerEur ?? DEFAULT_EUR_TO_RSD_RATE;
  const $ = cheerio.load(html);

  const cards: NormalizedCard[] = [];
  const seen = new Set<string>();

  $('a[href^="/proizvod/"]').each((_, el) => {
    const $anchor = $(el);
    const href = $anchor.attr('href') ?? '';
    const $card = $anchor.find('[data-testid="product-card"]').first();
    if ($card.length === 0 && $anchor.find('[data-testid="product-card-title"]').length === 0) {
      return;
    }

    const externalId = extractAnanasProductId(href);
    if (!externalId || seen.has(externalId)) return;

    const title =
      $anchor.find('[data-testid="product-card-title"]').first().text().replace(/\s+/g, ' ').trim() ||
      ($anchor.find('[data-testid="product-card-image"]').first().attr('alt') ?? '').replace(/\s+/g, ' ').trim();
    if (!title) return;
    seen.add(externalId);

    const merchantName =
      $anchor.find('[data-testid="product-card-merchant-name"]').first().text().replace(/\s+/g, ' ').trim() || null;

    // Extract active selling price while explicitly excluding struck-through old price and 30-day lowest notice
    const oldPriceText = $anchor.find('.line-through').first().text().replace(/\s+/g, ' ').trim();
    const oldPriceRsd = oldPriceText ? parseSerbianNumber(oldPriceText) : null;

    const discountBadgeText = $anchor
      .find('[data-testid="product-card-discount-percentage"]')
      .first()
      .text()
      .replace(/\s+/g, '')
      .trim();
    const discountMatch = discountBadgeText.match(/-?(\d+)%/);
    const discountPercentage = discountMatch?.[1] ? Number.parseInt(discountMatch[1], 10) : null;

    const lowest30Text = $anchor
      .find('[data-testid="lowest-price-30-days"]')
      .first()
      .text()
      .replace(/\s+/g, ' ')
      .trim();
    const lowest30Match = lowest30Text.match(/([\d.]+(?:,\d+)?)\s*RSD/i);
    const lowestPrice30DaysRsd = lowest30Match?.[1] ? parseSerbianNumber(lowest30Match[1]) : null;

    let activePriceText: string | null = null;
    $anchor.find('span.font-bold').each((__, spanEl) => {
      if (activePriceText) return;
      const $span = $(spanEl);
      if ($span.closest('.line-through, [data-testid="lowest-price-30-days"]').length > 0) return;
      const txt = $span.text().replace(/\s+/g, ' ').trim();
      if (/\d/.test(txt) && /(RSD|din)/i.test(txt)) {
        activePriceText = txt;
      }
    });

    if (!activePriceText) {
      // Fallback: inspect cloned card without old price / 30-day notice
      const $clone = $anchor.clone();
      $clone.find('.line-through, [data-testid="lowest-price-30-days"], [data-testid="product-card-discount-percentage"]').remove();
      const m = $clone.text().match(/(\d[\d.]*(?:,\d+)?)\s*RSD/i);
      if (m?.[0]) activePriceText = m[0];
    }

    const parsedPrice = parsePrice({
      text: activePriceText,
      currencyHint: 'RSD',
      rsdPerEur,
    });

    const imgEl = $anchor.find('[data-testid="product-card-image"]').first();
    const rawThumb = imgEl.attr('src') ?? imgEl.attr('data-src') ?? null;
    const thumbnailUrl = normalizeAnanasImageUrl(rawThumb);

    const cardText = $anchor.text().replace(/\s+/g, ' ').trim();
    const isFastDelivery = /za\s+48h\s+ili\s+brže|brzo/i.test(cardText);
    const outOfStock =
      /nije na stanju|rasprodato|trenutno nedostupno|nedostupno/i.test(cardText) ||
      $anchor.find('[aria-label="Add to cart"][aria-disabled="true"], button[disabled][aria-label="Add to cart"]').length > 0;

    cards.push({
      sourceId: 'ananas',
      externalId,
      url: toAbsoluteAnanasUrl(href),
      title,
      priceRaw: parsedPrice.priceRaw,
      currency: parsedPrice.currency ?? 'RSD',
      priceEur: parsedPrice.priceEur,
      isNegotiable: parsedPrice.isNegotiable,
      conditionRaw: 'Novo',
      location: 'Srbija',
      thumbnailUrl,
      seller: {
        name: merchantName ?? 'Ananas',
        isShop: true,
        city: 'Srbija',
      },
      isPromoted: false,
      discoveredVia: 'search',
      postedAt: null,
      raw: {
        merchantName,
        oldPriceRsd,
        discountPercentage,
        lowestPrice30DaysRsd,
        isFastDelivery,
        inStock: !outOfStock,
        isPlaceholderPrice: parsedPrice.isPlaceholderPrice,
        rsdPerEur,
      },
    });
  });

  // Extract max page from pagination links (e.g. href="...?query=...&page=8")
  let maxPage = 1;
  $('a[href*="page="]').each((_, el) => {
    const href = $(el).attr('href') ?? '';
    const m = href.match(/[?&]page=(\d+)/);
    if (m?.[1]) {
      const n = Number.parseInt(m[1], 10);
      if (Number.isFinite(n) && n > maxPage) {
        maxPage = n;
      }
    }
  });

  return {
    cards,
    maxPage,
    rsdPerEur,
  };
}

interface JsonLdProduct {
  '@type'?: string | string[];
  name?: string;
  sku?: string | number;
  description?: string;
  image?: string | string[];
  brand?: { name?: string } | string;
  offers?: {
    price?: number | string;
    priceCurrency?: string;
    availability?: string;
    itemCondition?: string;
    url?: string;
  };
}

function extractProductJsonLd($: cheerio.CheerioAPI): JsonLdProduct | null {
  let found: JsonLdProduct | null = null;
  $('script[type="application/ld+json"]').each((_, el) => {
    if (found) return;
    const raw = $(el).text().trim();
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as JsonLdProduct | JsonLdProduct[];
      const items = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of items) {
        const t = item['@type'];
        if (t === 'Product' || (Array.isArray(t) && t.includes('Product'))) {
          found = item;
          return;
        }
      }
    } catch {
      // Ignore malformed JSON-LD
    }
  });
  return found;
}

interface AnanasSpecAttr {
  key?: string;
  trait?: string;
  value?: string | number | boolean | null;
  unit?: string | null;
  content?: string | null;
  attributes?: AnanasSpecAttr[];
}

function flattenAnanasSpecs(attrs: AnanasSpecAttr[] | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!Array.isArray(attrs)) return out;

  const visit = (list: AnanasSpecAttr[]) => {
    for (const attr of list) {
      if (Array.isArray(attr.attributes) && attr.attributes.length > 0) {
        visit(attr.attributes);
        continue;
      }
      const label = (attr.trait ?? attr.key ?? '').trim();
      if (!label) continue;

      let valueStr: string | null = null;
      if (typeof attr.content === 'string' && attr.content.trim()) {
        valueStr = attr.content.trim();
      } else if (typeof attr.value === 'boolean') {
        valueStr = attr.value ? 'Da' : 'Ne';
      } else if (typeof attr.value === 'number' && Number.isFinite(attr.value)) {
        valueStr = attr.unit ? `${attr.value} ${attr.unit}` : String(attr.value);
      } else if (typeof attr.value === 'string' && attr.value.trim()) {
        valueStr = attr.unit ? `${attr.value.trim()} ${attr.unit}` : attr.value.trim();
      }

      if (valueStr) {
        out[label] = valueStr;
      }
    }
  };

  visit(attrs);
  return out;
}

function extractWarrantyText(
  specs: Record<string, string>,
  description: string | null,
): string | null {
  for (const [k, v] of Object.entries(specs)) {
    if (/garancij|saobraznost|warranty/i.test(k) && v.trim()) {
      return v.trim();
    }
  }
  if (description) {
    const match = description.match(/(?:garancija|saobraznost|prava potrošača)\s*[:\-–]?\s*([^\n.;]{3,80})/i);
    if (match?.[0]) {
      return match[0].trim();
    }
  }
  return null;
}

export function parseAnanasDetailPage(
  html: string,
  url: string,
  externalId: string,
  options: { rsdPerEur?: number } = {},
): NormalizedDetail {
  const rsdPerEur = options.rsdPerEur ?? DEFAULT_EUR_TO_RSD_RATE;
  const $ = cheerio.load(html);
  const productLd = extractProductJsonLd($);
  const rsc = extractNextFPushStrings(html);
  const rscInventory = findEnclosingJsonObject(rsc, '"priceV2":');

  const rscProduct = (rscInventory?.product ?? null) as Record<string, unknown> | null;
  const rscPriceV2 = (rscInventory?.priceV2 ?? null) as Record<string, unknown> | null;
  const rscMerchant = (rscInventory?.merchant ?? null) as Record<string, unknown> | null;

  const title =
    (typeof rscProduct?.name === 'string' && rscProduct.name.trim()) ||
    productLd?.name?.trim() ||
    $('h1').first().text().replace(/\s+/g, ' ').trim() ||
    null;

  const rscDescription =
    typeof rscProduct?.description === 'string' &&
    rscProduct.description.trim() &&
    !rscProduct.description.trim().startsWith('$')
      ? rscProduct.description.trim()
      : null;
  const rawDescription =
    (productLd?.description && productLd.description.trim()) ||
    rscDescription ||
    null;
  const description = stripHtmlToText(rawDescription);

  const sellablePrice =
    typeof rscPriceV2?.sellablePrice === 'number' && Number.isFinite(rscPriceV2.sellablePrice)
      ? rscPriceV2.sellablePrice
      : typeof rscInventory?.price === 'number' && Number.isFinite(rscInventory.price)
        ? rscInventory.price
        : parseSerbianNumber(productLd?.offers?.price ?? null);

  const basePrice =
    typeof rscPriceV2?.basePrice === 'number' && Number.isFinite(rscPriceV2.basePrice)
      ? rscPriceV2.basePrice
      : null;

  const lowestPrice30Days =
    typeof rscPriceV2?.lowestPrice30Days === 'number' && Number.isFinite(rscPriceV2.lowestPrice30Days)
      ? rscPriceV2.lowestPrice30Days
      : null;

  const discountPercentage =
    typeof rscPriceV2?.discountPercentage === 'number' && Number.isFinite(rscPriceV2.discountPercentage)
      ? rscPriceV2.discountPercentage
      : null;

  const priceRaw = sellablePrice !== null && sellablePrice > 0 ? sellablePrice : null;
  const priceEur = priceRaw !== null ? rsdToEur(priceRaw, rsdPerEur) : null;

  const merchantName =
    (typeof rscMerchant?.displayName === 'string' && rscMerchant.displayName.trim()) ||
    null;

  const assetRoot =
    (typeof rscProduct?.assetRootUrl === 'string' && rscProduct.assetRootUrl.trim()) ||
    ANANAS_STATIC_BASE_URL;

  const imageUrls: string[] = [];
  const addImage = (raw: string | null | undefined) => {
    const normalized = normalizeAnanasImageUrl(raw, assetRoot);
    if (normalized && !imageUrls.includes(normalized)) {
      imageUrls.push(normalized);
    }
  };

  if (typeof productLd?.image === 'string') {
    addImage(productLd.image);
  } else if (Array.isArray(productLd?.image)) {
    for (const img of productLd.image) addImage(img);
  }

  const coverImage = rscProduct?.coverImage as { image?: { path?: string } } | undefined;
  if (coverImage?.image?.path) addImage(coverImage.image.path);

  const gallery = rscProduct?.gallery as Array<{ image?: { path?: string } }> | undefined;
  if (Array.isArray(gallery)) {
    for (const item of gallery) {
      if (item?.image?.path) addImage(item.image.path);
    }
  }

  const specsRaw = (rscProduct?.specifications as { attributes?: AnanasSpecAttr[] } | undefined)?.attributes;
  const specs = flattenAnanasSpecs(specsRaw);
  const warrantyText = extractWarrantyText(specs, description);

  const brandName =
    (typeof (rscProduct?.brand as { name?: string } | undefined)?.name === 'string' &&
      (rscProduct?.brand as { name?: string }).name?.trim()) ||
    (typeof productLd?.brand === 'string'
      ? productLd.brand.trim()
      : productLd?.brand?.name?.trim()) ||
    null;

  const stockLevel =
    typeof rscInventory?.stockLevel === 'number'
      ? rscInventory.stockLevel
      : typeof rscInventory?.available === 'number'
        ? rscInventory.available
        : null;
  const published = typeof rscInventory?.published === 'boolean' ? rscInventory.published : true;
  const ldAvailability = productLd?.offers?.availability ?? '';

  let isAvailable: boolean;
  if (stockLevel !== null) {
    isAvailable = published && stockLevel > 0;
  } else if (ldAvailability) {
    isAvailable = !/OutOfStock|Discontinued|SoldOut/i.test(ldAvailability);
  } else {
    isAvailable = priceRaw !== null;
  }

  const resolvedId =
    (typeof rscInventory?.id === 'string' || typeof rscInventory?.id === 'number'
      ? String(rscInventory.id)
      : null) ??
    extractAnanasProductId(url) ??
    externalId;

  const shippingCostRsd =
    typeof (rscInventory?.shippingCost as { price?: number } | undefined)?.price === 'number'
      ? (rscInventory?.shippingCost as { price: number }).price
      : null;

  return {
    sourceId: 'ananas',
    externalId: resolvedId,
    url: toAbsoluteAnanasUrl(url),
    title,
    description,
    priceRaw,
    currency: priceRaw !== null ? 'RSD' : null,
    priceEur,
    isNegotiable: false,
    conditionRaw: 'Novo',
    location: 'Srbija',
    seller: {
      name: merchantName ?? 'Ananas',
      isShop: true,
      city: 'Srbija',
      raw: {
        merchantId: rscMerchant?.id ?? null,
        merchantSlug: rscMerchant?.slug ?? null,
        fba: typeof rscInventory?.fba === 'boolean' ? rscInventory.fba : null,
      },
    },
    imageUrls,
    warrantyText,
    isAvailable,
    raw: {
      brand: brandName,
      sku: rscInventory?.sku ?? productLd?.sku ?? null,
      apId: rscInventory?.apId ?? null,
      basePriceRsd: basePrice,
      oldPriceRsd: basePrice !== null && priceRaw !== null && basePrice > priceRaw ? basePrice : null,
      discountPercentage,
      lowestPrice30DaysRsd: lowestPrice30Days,
      stockLevel,
      fba: typeof rscInventory?.fba === 'boolean' ? rscInventory.fba : null,
      shippingCostRsd,
      availability: ldAvailability || (isAvailable ? 'InStock' : 'OutOfStock'),
      specs,
      rsdPerEur,
    },
  };
}
