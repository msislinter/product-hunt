import * as cheerio from 'cheerio';
import {
  DEFAULT_EUR_TO_RSD_RATE,
  parsePrice,
  parseSerbianNumber,
  rsdToEur,
  type NormalizedCard,
  type NormalizedDetail,
} from '@product-hunt/source-sdk';

export const GIGATRON_BASE_URL = 'https://gigatron.rs';

export interface ParsedGigatronSearchPage {
  cards: NormalizedCard[];
  recordsFiltered: number;
  maxPage: number;
  rsdPerEur: number;
  source: 'rsc' | 'dom' | 'none';
}

export function toAbsoluteGigatronUrl(rawUrl: string | undefined | null): string {
  if (!rawUrl) return GIGATRON_BASE_URL;
  if (rawUrl.startsWith('http://') || rawUrl.startsWith('https://')) {
    return rawUrl;
  }
  return `${GIGATRON_BASE_URL}${rawUrl.startsWith('/') ? '' : '/'}${rawUrl}`;
}

export function extractGigatronSlugOrId(urlOrHref: string | undefined | null): string | null {
  if (!urlOrHref) return null;
  const match = urlOrHref.match(/\/proizvod\/([^/?#]+)/);
  if (!match?.[1]) return null;
  const slug = match[1];
  const trailingDigits = slug.match(/-(\d{6,})$/);
  return trailingDigits?.[1] ?? slug;
}

function stripHtmlToText(rawHtml: string | null | undefined): string | null {
  if (!rawHtml) return null;
  const withBreaks = rawHtml
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr|summary|details)>/gi, '\n');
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

/**
 * Resolves a Next.js App Router Flight text reference like "$54" from `<id>:T<hexByteLen>,<utf8Text>`.
 */
function resolveRscTextRef(rsc: string, value: unknown): string | null {
  if (typeof value !== 'string') return null;
  if (!value.startsWith('$') || value === '$undefined') {
    return value === '$undefined' ? null : value;
  }

  const refId = value.slice(1);
  if (!/^[0-9a-f]+$/i.test(refId)) return null;

  const buf = Buffer.from(rsc, 'utf8');
  const pattern = new RegExp(`(?:^|\\n)${refId}:T([0-9a-f]+),`, 'i');
  const match = pattern.exec(rsc);
  if (!match || !match[1]) return null;

  const byteLen = Number.parseInt(match[1], 16);
  if (!Number.isFinite(byteLen) || byteLen <= 0) return null;

  const prefixChars = match.index + match[0].length;
  const startByte = Buffer.byteLength(rsc.slice(0, prefixChars), 'utf8');
  if (startByte >= buf.length) return null;

  const extracted = buf.subarray(startByte, Math.min(buf.length, startByte + byteLen)).toString('utf8');
  // Guard against truncated/corrupted RSC streams leaking another Flight frame as text
  if (/^[0-9a-f]+:\[/i.test(extracted.trim())) {
    return null;
  }
  return extracted;
}

function toPositiveNumber(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? value : null;
  }
  if (typeof value === 'string') {
    if (!value || value === '$undefined') return null;
    const parsed = parseSerbianNumber(value);
    return parsed !== null && parsed > 0 ? parsed : null;
  }
  return null;
}

interface GigatronProperty {
  name?: string;
  originalName?: string;
  values?: string[];
}

function getPropValue(props: GigatronProperty[] | undefined, name: string): string | null {
  if (!Array.isArray(props)) return null;
  const lower = name.toLowerCase();
  const found = props.find(
    (p) => (p.name ?? p.originalName ?? '').toLowerCase() === lower,
  );
  const first = found?.values?.[0];
  return typeof first === 'string' && first.trim() ? first.trim() : null;
}

interface GigatronSearchProduct {
  productId?: string | number;
  productName?: string;
  linkText?: string;
  brand?: string;
  categories?: string[];
  clusterHighlights?: Array<{ id?: string; name?: string }>;
  properties?: GigatronProperty[];
  items?: Array<{
    itemId?: string;
    referenceId?: Array<{ Key?: string; Value?: string }>;
    images?: Array<{ imageUrl?: string }>;
    sellers?: Array<{
      commertialOffer?: {
        Price?: number;
        ListPrice?: number;
        AvailableQuantity?: number;
      };
    }>;
  }>;
}

interface GigatronInitialData {
  productRes?: {
    products?: GigatronSearchProduct[];
    recordsFiltered?: number;
    pagination?: {
      count?: number;
      current?: { index?: number };
    };
  };
}

function parseGigatronSearchDomFallback(
  html: string,
  rsdPerEur: number,
): ParsedGigatronSearchPage {
  const $ = cheerio.load(html);
  const cards: NormalizedCard[] = [];
  const seen = new Set<string>();

  $('a[href^="/proizvod/"]').each((_, el) => {
    const href = $(el).attr('href') ?? '';
    if (href.includes('#')) return;
    const externalId = extractGigatronSlugOrId(href);
    if (!externalId || seen.has(externalId)) return;

    const $container = $(el).closest('article, li, div.relative');
    const title =
      $container.find('h2, h3, h4').first().text().replace(/\s+/g, ' ').trim() ||
      $(el).text().replace(/\s+/g, ' ').trim();
    const priceText = $container.find('[itemprop="price"], [itemProp="price"]').first().text().replace(/\s+/g, ' ').trim();
    if (!title || !priceText) return;

    seen.add(externalId);
    const parsedPrice = parsePrice({
      text: priceText,
      currencyHint: 'RSD',
      rsdPerEur,
    });
    const thumbnailUrl = $container.find('img').first().attr('src') ?? null;

    cards.push({
      sourceId: 'gigatron',
      externalId,
      url: toAbsoluteGigatronUrl(href),
      title,
      priceRaw: parsedPrice.priceRaw,
      currency: 'RSD',
      priceEur: parsedPrice.priceEur,
      isNegotiable: parsedPrice.isNegotiable,
      conditionRaw: 'Novo',
      location: 'Srbija',
      thumbnailUrl,
      seller: {
        name: 'Gigatron',
        isShop: true,
        city: 'Srbija',
      },
      isPromoted: false,
      discoveredVia: 'search',
      postedAt: null,
      raw: {
        rsdPerEur,
        source: 'dom_fallback',
      },
    });
  });

  return {
    cards,
    recordsFiltered: cards.length,
    maxPage: 1,
    rsdPerEur,
    source: cards.length > 0 ? 'dom' : 'none',
  };
}

export function parseGigatronSearchPage(
  html: string,
  options: { rsdPerEur?: number } = {},
): ParsedGigatronSearchPage {
  const rsdPerEur = options.rsdPerEur ?? DEFAULT_EUR_TO_RSD_RATE;
  const rsc = extractNextFPushStrings(html);

  const initIdx = rsc.indexOf('"initialData":');
  if (initIdx === -1) {
    return parseGigatronSearchDomFallback(html, rsdPerEur);
  }

  const braceStart = rsc.indexOf('{', initIdx);
  const rawJson = braceStart !== -1 ? extractBalancedJson(rsc, braceStart) : null;
  if (!rawJson) {
    return parseGigatronSearchDomFallback(html, rsdPerEur);
  }

  let initialData: GigatronInitialData;
  try {
    initialData = JSON.parse(rawJson) as GigatronInitialData;
  } catch {
    return parseGigatronSearchDomFallback(html, rsdPerEur);
  }

  const products = initialData.productRes?.products ?? [];
  const recordsFiltered = initialData.productRes?.recordsFiltered ?? products.length;
  const maxPage = Math.max(1, initialData.productRes?.pagination?.count ?? 1);

  const cards: NormalizedCard[] = [];
  const seen = new Set<string>();

  for (const product of products) {
    const linkText = (product.linkText ?? '').trim();
    const externalId =
      product.productId != null && String(product.productId).trim() !== ''
        ? String(product.productId).trim()
        : extractGigatronSlugOrId(linkText ? `/proizvod/${linkText}` : null);
    const title = (product.productName ?? '').replace(/\s+/g, ' ').trim();
    if (!externalId || !title || seen.has(externalId)) continue;
    seen.add(externalId);

    const firstItem = product.items?.[0];
    const offer = firstItem?.sellers?.[0]?.commertialOffer;

    // Gigatron VTEX exposes the actual online/web checkout price in commertialOffer.Price/ListPrice,
    // while MP Cena (retail MSRP) lives in NAV Retail Price. Always prefer the actual online purchase price.
    const offerPrice = toPositiveNumber(offer?.Price);
    const offerListPrice = toPositiveNumber(offer?.ListPrice);
    const onlinePriceRsd =
      offerPrice !== null && offerListPrice !== null
        ? Math.min(offerPrice, offerListPrice)
        : (offerPrice ?? offerListPrice);

    const mpPriceRsd = toPositiveNumber(getPropValue(product.properties, 'NAV Retail Price'));
    const priceHistoryRsd = toPositiveNumber(getPropValue(product.properties, 'NAV Price History'));
    const navMinPriceRsd = toPositiveNumber(getPropValue(product.properties, 'NAV Min Price'));

    const referenceOldPriceRsd =
      mpPriceRsd !== null && onlinePriceRsd !== null && mpPriceRsd > onlinePriceRsd
        ? mpPriceRsd
        : priceHistoryRsd !== null && onlinePriceRsd !== null && priceHistoryRsd > onlinePriceRsd
          ? priceHistoryRsd
          : null;
    const savingsRsd =
      referenceOldPriceRsd !== null && onlinePriceRsd !== null
        ? Math.round((referenceOldPriceRsd - onlinePriceRsd) * 100) / 100
        : null;

    const availableQuantity =
      typeof offer?.AvailableQuantity === 'number' ? offer.AvailableQuantity : null;
    const inStock = availableQuantity !== null ? availableQuantity > 0 : onlinePriceRsd !== null;

    const brand =
      (typeof product.brand === 'string' && product.brand.trim()) ||
      getPropValue(product.properties, 'NAV Brand ID') ||
      null;
    const warrantyText = getPropValue(product.properties, 'NAV Warranty');
    const isOutlet = /^yes$|^da$/i.test(getPropValue(product.properties, 'Outlet') ?? '');
    const isShockPrice = /^yes$|^da$/i.test(getPropValue(product.properties, 'NAV Shock Price') ?? '');
    const onlinePurchase = !/^no$|^ne$/i.test(getPropValue(product.properties, 'Online kupovina') ?? 'Yes');

    const sku =
      firstItem?.referenceId?.find((r) => r.Key === 'RefId')?.Value ??
      firstItem?.referenceId?.[0]?.Value ??
      null;
    const thumbnailUrl = firstItem?.images?.[0]?.imageUrl ?? null;
    const url = linkText
      ? toAbsoluteGigatronUrl(`/proizvod/${linkText}`)
      : GIGATRON_BASE_URL;

    cards.push({
      sourceId: 'gigatron',
      externalId,
      url,
      title,
      priceRaw: onlinePriceRsd,
      currency: onlinePriceRsd !== null ? 'RSD' : null,
      priceEur: onlinePriceRsd !== null ? rsdToEur(onlinePriceRsd, rsdPerEur) : null,
      isNegotiable: false,
      conditionRaw: isOutlet ? 'Outlet' : 'Novo',
      location: 'Srbija',
      thumbnailUrl,
      seller: {
        name: 'Gigatron',
        isShop: true,
        city: 'Srbija',
      },
      isPromoted: false,
      discoveredVia: 'search',
      postedAt: null,
      raw: {
        sku,
        brand,
        mpPriceRsd,
        priceHistoryRsd,
        navMinPriceRsd,
        oldPriceRsd: referenceOldPriceRsd,
        savingsRsd,
        availableQuantity,
        inStock,
        isShockPrice,
        isOutlet,
        onlinePurchase,
        warrantyText,
        categories: product.categories ?? [],
        clusterHighlights: (product.clusterHighlights ?? []).map((c) => c.name).filter(Boolean),
        rsdPerEur,
      },
    });
  }

  return {
    cards,
    recordsFiltered,
    maxPage,
    rsdPerEur,
    source: 'rsc',
  };
}

interface JsonLdProduct {
  '@type'?: string | string[];
  name?: string;
  sku?: string | number;
  productID?: string | number;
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
  aggregateRating?: {
    ratingValue?: string | number;
    reviewCount?: number;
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

function extractGigatronGalleryImages(rsc: string): string[] {
  const urls: string[] = [];
  const add = (u: string | undefined | null) => {
    if (u && u.includes('arquivos/ids/') && !urls.includes(u)) {
      urls.push(u);
    }
  };

  // Locate the dedicated product gallery JSON array: "images":[{"url":"https://gigatron.vtexassets.com/arquivos/ids/...
  const marker = '"images":[{"url":"https://gigatron.vtexassets.com/arquivos/ids/';
  const idx = rsc.indexOf(marker);
  if (idx !== -1) {
    const arrStart = rsc.indexOf('[', idx);
    const rawArr = arrStart !== -1 ? extractBalancedJson(rsc, arrStart) : null;
    if (rawArr) {
      try {
        const parsed = JSON.parse(rawArr) as Array<{ url?: string }>;
        for (const item of parsed) add(item.url);
      } catch {
        // Fall through to regex fallback below
      }
    }
  }

  if (urls.length === 0) {
    const matches = rsc.match(/https:\/\/gigatron\.vtexassets\.com\/arquivos\/ids\/[^"\\\s]+/g) ?? [];
    for (const m of matches) add(m);
  }

  return urls;
}

export function parseGigatronDetailPage(
  html: string,
  url: string,
  externalId: string,
  options: { rsdPerEur?: number } = {},
): NormalizedDetail {
  const rsdPerEur = options.rsdPerEur ?? DEFAULT_EUR_TO_RSD_RATE;
  const $ = cheerio.load(html);
  const productLd = extractProductJsonLd($);
  const rsc = extractNextFPushStrings(html);

  const rscProduct =
    findEnclosingJsonObject(rsc, '"specialPrice":') ??
    findEnclosingJsonObject(rsc, '"priceRegular":');

  const specsArray = Array.isArray(rscProduct?.specifications)
    ? (rscProduct.specifications as GigatronProperty[])
    : [];

  const specs: Record<string, string> = {};
  for (const prop of specsArray) {
    const key = (prop.name ?? prop.originalName ?? '').trim();
    if (!key || key.startsWith('NAV ')) continue;
    const cleanedVals = (prop.values ?? [])
      .map((v) => stripHtmlToText(v) ?? v.trim())
      .filter(Boolean);
    if (cleanedVals.length > 0) {
      specs[key] = cleanedVals.join(', ');
    }
  }

  const title =
    (typeof rscProduct?.name === 'string' && rscProduct.name.trim()) ||
    productLd?.name?.trim() ||
    $('h1').first().text().replace(/\s+/g, ' ').trim() ||
    null;

  // Prefer actual online/web purchase price (specialPrice / JSON-LD offers.price) over MP Cena (priceRegular)
  const specialPriceRsd = toPositiveNumber(rscProduct?.specialPrice);
  const regularPriceRsd = toPositiveNumber(rscProduct?.priceRegular);
  const priceHistoryRsd = toPositiveNumber(rscProduct?.priceHistory);
  const navMinPriceRsd = toPositiveNumber(rscProduct?.navMinPrice);
  const gigamaxOnlinePriceRsd = toPositiveNumber(rscProduct?.gigamax_online_price);
  const loyaltyPriceRsd = toPositiveNumber(rscProduct?.loyalty_price);
  const ldPriceRsd = toPositiveNumber(productLd?.offers?.price);

  const candidateOnlinePrices = [specialPriceRsd, regularPriceRsd].filter(
    (v): v is number => v !== null && v > 0,
  );
  const onlinePriceRsd =
    specialPriceRsd !== null
      ? Math.min(...candidateOnlinePrices)
      : (ldPriceRsd ?? regularPriceRsd);

  const mpPriceRsd =
    regularPriceRsd ?? toPositiveNumber(getPropValue(specsArray, 'NAV Retail Price'));

  const oldPriceRsd =
    mpPriceRsd !== null && onlinePriceRsd !== null && mpPriceRsd > onlinePriceRsd
      ? mpPriceRsd
      : priceHistoryRsd !== null && onlinePriceRsd !== null && priceHistoryRsd > onlinePriceRsd
        ? priceHistoryRsd
        : navMinPriceRsd !== null && onlinePriceRsd !== null && navMinPriceRsd > onlinePriceRsd
          ? navMinPriceRsd
          : null;

  const savingsRsd =
    oldPriceRsd !== null && onlinePriceRsd !== null
      ? Math.round((oldPriceRsd - onlinePriceRsd) * 100) / 100
      : null;

  const rscDescRaw = resolveRscTextRef(rsc, rscProduct?.description);
  const description =
    stripHtmlToText(productLd?.description) ??
    stripHtmlToText(rscDescRaw) ??
    null;

  const imageUrls = extractGigatronGalleryImages(rsc);
  const addImage = (img: string | undefined | null) => {
    if (img && !imageUrls.includes(img)) {
      imageUrls.push(img);
    }
  };
  const rscMainImg = (rscProduct?.image as { url?: string } | undefined)?.url;
  addImage(rscMainImg);
  if (typeof productLd?.image === 'string') {
    addImage(productLd.image);
  } else if (Array.isArray(productLd?.image)) {
    for (const img of productLd.image) addImage(img);
  }

  const warrantyFromSpec = getPropValue(specsArray, 'NAV Warranty');
  const extendedWarrantyLabel =
    typeof rscProduct?.extendedWarrantyLabel === 'string' && rscProduct.extendedWarrantyLabel.trim()
      ? rscProduct.extendedWarrantyLabel.trim()
      : null;
  const warrantyText =
    [warrantyFromSpec, extendedWarrantyLabel].filter(Boolean).join(' | ') || null;

  const stockStatus =
    typeof rscProduct?.stock_status === 'string' ? rscProduct.stock_status.trim() : null;
  const ldAvailability = productLd?.offers?.availability ?? '';

  let isAvailable: boolean;
  if (stockStatus) {
    isAvailable = !/OUT_OF_STOCK|UNAVAILABLE|SOLD_OUT/i.test(stockStatus);
  } else if (ldAvailability) {
    isAvailable = !/OutOfStock|Discontinued|SoldOut/i.test(ldAvailability);
  } else {
    isAvailable = onlinePriceRsd !== null;
  }

  const isOutlet =
    /^yes$|^da$/i.test(String(rscProduct?.gs_outlet ?? '')) ||
    /^yes$|^da$/i.test(getPropValue(specsArray, 'Outlet') ?? '');

  const brandName =
    (typeof productLd?.brand === 'string'
      ? productLd.brand.trim()
      : productLd?.brand?.name?.trim()) ||
    getPropValue(specsArray, 'NAV Brand ID') ||
    null;

  const resolvedId =
    (rscProduct?.productId != null && String(rscProduct.productId).trim() !== ''
      ? String(rscProduct.productId).trim()
      : null) ??
    (productLd?.productID != null ? String(productLd.productID) : null) ??
    extractGigatronSlugOrId(url) ??
    externalId;

  return {
    sourceId: 'gigatron',
    externalId: resolvedId,
    url: toAbsoluteGigatronUrl(url),
    title,
    description,
    priceRaw: onlinePriceRsd,
    currency: onlinePriceRsd !== null ? 'RSD' : null,
    priceEur: onlinePriceRsd !== null ? rsdToEur(onlinePriceRsd, rsdPerEur) : null,
    isNegotiable: false,
    conditionRaw: isOutlet ? 'Outlet' : 'Novo',
    location: 'Srbija',
    seller: {
      name: 'Gigatron',
      isShop: true,
      city: 'Srbija',
    },
    imageUrls,
    warrantyText,
    isAvailable,
    raw: {
      brand: brandName,
      sku: rscProduct?.sku ?? productLd?.sku ?? null,
      model: getPropValue(specsArray, 'NAV Model'),
      onlinePriceRsd,
      mpPriceRsd,
      priceHistoryRsd,
      navMinPriceRsd,
      oldPriceRsd,
      savingsRsd,
      gigamaxOnlinePriceRsd,
      loyaltyPriceRsd,
      isShockPrice: Boolean(rscProduct?.shock_price),
      isOutlet,
      stockStatus: stockStatus ?? (isAvailable ? 'IN_STOCK' : 'OUT_OF_STOCK'),
      availability: ldAvailability || null,
      rating: productLd?.aggregateRating ?? null,
      specs,
      rsdPerEur,
    },
  };
}
