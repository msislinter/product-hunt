import * as cheerio from 'cheerio';
import {
  roundCurrency,
  type NormalizedCard,
  type NormalizedDetail,
} from '@product-hunt/source-sdk';

export const IDEALO_DE_BASE_URL = 'https://www.idealo.de';

export interface IdealoMerchantOffer {
  shop: string | null;
  shopLocation: string | null;
  priceEur: number;
  totalWithShippingEur: number | null;
  shippingCostEur: number | null;
  delivery: string | null;
  isPreOrder: boolean;
  title: string | null;
}

export interface ParsedIdealoSearchPage {
  cards: NormalizedCard[];
  totalTiles: number;
  catalogCount: number;
  singleOfferCount: number;
  nextPageUrl: string | null;
}

export function toAbsoluteIdealoUrl(rawUrl: string | undefined | null): string {
  if (!rawUrl) return IDEALO_DE_BASE_URL;
  if (rawUrl.startsWith('http://') || rawUrl.startsWith('https://')) {
    return rawUrl;
  }
  return `${IDEALO_DE_BASE_URL}${rawUrl.startsWith('/') ? '' : '/'}${rawUrl}`;
}

export function extractIdealoProductId(urlOrHref: string | undefined | null): string | null {
  if (!urlOrHref) return null;
  const match = urlOrHref.match(/\/OffersOfProduct\/(\d+)(?:_|-|\.|\/|$)/i);
  return match?.[1] ?? null;
}

/**
 * Parses German EUR price strings like "ab 301,90 €", "1.299,00 €", "359,00\u00a0€".
 */
export function parseGermanEurPrice(raw: string | number | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 ? roundCurrency(raw) : null;
  }
  const normalized = raw.replace(/\u00a0/g, ' ').trim();
  if (!normalized) return null;

  // Prefer numbers paired with € or EUR
  const euroMatch = normalized.match(
    /(\d{1,3}(?:\.\d{3})*,\d{2}|\d+,\d{2}|\d{1,3}(?:\.\d{3})+)\s*(?:€|EUR\b)/i,
  );
  const euroPrefixMatch = !euroMatch
    ? normalized.match(/(?:€|EUR)\s*(\d{1,3}(?:\.\d{3})*,\d{2}|\d+,\d{2})/i)
    : null;
  const fallbackMatch = !euroMatch && !euroPrefixMatch
    ? normalized.match(/(\d{1,3}(?:\.\d{3})*,\d{2}|\d+,\d{2}|\d+\.\d{2})/)
    : null;

  const token = (euroMatch?.[1] ?? euroPrefixMatch?.[1] ?? fallbackMatch?.[1] ?? '').trim();
  if (!token) return null;

  const numericStr = token.includes(',')
    ? token.replace(/\./g, '').replace(',', '.')
    : /^\d{1,3}(\.\d{3})+$/.test(token)
      ? token.replace(/\./g, '')
      : token;
  const value = Number(numericStr);
  return Number.isFinite(value) && value > 0 ? roundCurrency(value) : null;
}

function cleanText(raw: string | undefined | null): string {
  return (raw ?? '').replace(/\u00ad/g, '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

function parseOfferCount(text: string): number | null {
  const m = text.match(/(\d[\d.]*)\s+Angebot/i);
  if (!m?.[1]) return null;
  const n = Number.parseInt(m[1].replace(/\./g, ''), 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function parseIdealoSearchPage(
  html: string,
  options: { includeSingleOffers?: boolean } = {},
): ParsedIdealoSearchPage {
  const includeSingleOffers = options.includeSingleOffers ?? false;
  const $ = cheerio.load(html);

  const cards: NormalizedCard[] = [];
  const seen = new Set<string>();
  let totalTiles = 0;
  let catalogCount = 0;
  let singleOfferCount = 0;

  $('[data-testid="result-item"]').each((idx, el) => {
    totalTiles++;
    const $item = $(el);
    const title = cleanText($item.find('[data-testid="product-summary-title"]').first().text());
    if (!title) return;

    const linkEl = $item.find('[data-testid="resultItemLink"] a[href]').first();
    const rawHref = linkEl.attr('href') ?? '';
    const productId = extractIdealoProductId(rawHref);
    const isCatalogProduct = Boolean(productId);

    if (isCatalogProduct) {
      catalogCount++;
    } else {
      singleOfferCount++;
      if (!includeSingleOffers) return;
    }

    const priceInfoText = cleanText($item.find('[data-testid="detailed-price-info"]').first().text());
    const priceText = cleanText($item.find('[data-testid="detailed-price-info-price"]').first().text());
    const priceEur = parseGermanEurPrice(priceText) ?? parseGermanEurPrice(priceInfoText);
    if (priceEur === null) return;

    const externalId = productId ?? `offer-${idx}-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40)}`;
    if (seen.has(externalId)) return;
    seen.add(externalId);

    const offerCount = parseOfferCount(priceInfoText) ?? (isCatalogProduct ? null : 1);
    const shopRaw = cleanText($item.find('[data-testid="shop-name-wrapper"]').first().text());
    const shopName = shopRaw ? shopRaw.replace(/^Verkauf durch:\s*/i, '').trim() : null;

    const $img = $item.find('img').first();
    const thumbnailUrl = $img.attr('src') || $img.attr('data-src') || null;

    const summaryFull = cleanText($item.find('[data-testid="unit-product-summary"]').first().text());
    const specsSnippet = summaryFull.startsWith(title)
      ? summaryFull.slice(title.length).trim() || null
      : summaryFull || null;
    const ratingText = cleanText($item.find('[data-testid="product-rating"]').first().text()) || null;
    const shippingText = cleanText($item.find('[data-testid="shipping-costs-wrapper"]').first().text()) || null;

    const url = rawHref ? toAbsoluteIdealoUrl(rawHref) : IDEALO_DE_BASE_URL;
    const sellerDisplay = isCatalogProduct
      ? offerCount
        ? `idealo.de (${offerCount} Angebote)`
        : 'idealo.de'
      : shopName || 'idealo.de';

    cards.push({
      sourceId: 'idealo_de',
      externalId,
      url,
      title,
      priceRaw: priceEur,
      currency: 'EUR',
      priceEur,
      isNegotiable: false,
      conditionRaw: 'Neu',
      location: 'Deutschland',
      thumbnailUrl,
      seller: {
        name: sellerDisplay,
        isShop: true,
        city: 'Deutschland',
      },
      isPromoted: false,
      discoveredVia: 'search',
      postedAt: null,
      raw: {
        region: 'DE',
        currency: 'EUR',
        kind: isCatalogProduct ? 'catalog_product' : 'single_offer',
        offerCount,
        priceText: priceText || priceInfoText,
        shopName,
        shippingText,
        specsSnippet,
        ratingText,
      },
    });
  });

  const nextHref =
    $('a[rel="next"]').first().attr('href') ??
    $('a[aria-label*="Nächste"], a[title*="Nächste"]').first().attr('href') ??
    null;

  return {
    cards,
    totalTiles,
    catalogCount,
    singleOfferCount,
    nextPageUrl: nextHref ? toAbsoluteIdealoUrl(nextHref) : null,
  };
}

interface IdealoJsonLdProduct {
  '@type'?: string | string[];
  name?: string;
  description?: string;
  sku?: string | number;
  gtin?: string | number;
  gtin13?: string | number;
  gtin14?: string | number;
  mpn?: string | number;
  image?: string | string[];
  brand?: { name?: string } | string;
  offers?: {
    '@type'?: string;
    lowPrice?: number | string;
    highPrice?: number | string;
    price?: number | string;
    priceCurrency?: string;
    offerCount?: number | string;
    availability?: string;
    itemCondition?: string;
  };
}

function extractIdealoProductJsonLd($: cheerio.CheerioAPI): IdealoJsonLdProduct | null {
  let primary: IdealoJsonLdProduct | null = null;
  let fallback: IdealoJsonLdProduct | null = null;

  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).text().trim();
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as IdealoJsonLdProduct | IdealoJsonLdProduct[];
      const items = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of items) {
        const t = item['@type'];
        const isProduct = t === 'Product' || (Array.isArray(t) && t.includes('Product'));
        if (!isProduct) continue;
        if (item.offers && !primary) {
          primary = item;
        } else if (!fallback) {
          fallback = item;
        }
      }
    } catch {
      // Ignore malformed JSON-LD blocks
    }
  });

  return primary ?? fallback;
}

function toNumberOrNull(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? roundCurrency(v) : null;
  if (typeof v === 'string' && v.trim()) {
    const direct = Number(v.trim());
    if (Number.isFinite(direct) && direct > 0) return roundCurrency(direct);
    return parseGermanEurPrice(v);
  }
  return null;
}

function parseShopAlt(alt: string): { shop: string | null; shopLocation: string | null } {
  const cleaned = cleanText(alt);
  if (!cleaned) return { shop: null, shopLocation: null };
  const m = cleaned.match(/^(.+?)\s*-\s*Shop aus\s+(.+)$/i);
  if (m) {
    return { shop: m[1]?.trim() || null, shopLocation: m[2]?.trim() || null };
  }
  return { shop: cleaned, shopLocation: null };
}

export function parseIdealoDetailPage(
  html: string,
  url: string,
  externalId: string,
): NormalizedDetail {
  const $ = cheerio.load(html);
  const productLd = extractIdealoProductJsonLd($);

  const offers: IdealoMerchantOffer[] = [];
  $('li.productOffers-listItem').each((_, el) => {
    const $el = $(el);
    const priceText = cleanText($el.find('a.productOffers-listItemOfferPrice').first().text());
    const priceEur = parseGermanEurPrice(priceText);
    if (priceEur === null) return;

    const shippingText = cleanText($el.find('.productOffers-listItemOfferShippingDetails').first().text());
    const totalWithShippingEur = parseGermanEurPrice(shippingText);
    const shippingCostEur =
      totalWithShippingEur !== null && totalWithShippingEur >= priceEur
        ? roundCurrency(totalWithShippingEur - priceEur)
        : /kostenlos|versandkostenfrei/i.test(shippingText)
          ? 0
          : null;

    const shopAlt =
      $el.find('.productOffers-listItemOfferShopV2LogoImage').first().attr('alt') ??
      $el.find('img[alt*="Shop"]').first().attr('alt') ??
      '';
    const { shop, shopLocation } = parseShopAlt(shopAlt);
    const delivery = cleanText($el.find('.productOffers-listItemOfferDeliveryStatus').first().text()) || null;
    const isPreOrder = Boolean(delivery && /nicht lagernd|vorbestellung/i.test(delivery));
    const offerTitle = cleanText($el.find('.productOffers-listItemTitle').first().text()) || null;

    offers.push({
      shop,
      shopLocation,
      priceEur,
      totalWithShippingEur,
      shippingCostEur,
      delivery,
      isPreOrder,
      title: offerTitle,
    });
  });

  const specs: Record<string, string> = {};
  $('table tr').each((_, tr) => {
    const cells = $(tr).find('td, th');
    if (cells.length === 2) {
      const key = cleanText($(cells[0]).text());
      const val = cleanText($(cells[1]).text());
      if (key && val && key.length <= 60 && val.length <= 200 && !specs[key]) {
        specs[key] = val;
      }
    }
  });

  const title =
    cleanText(productLd?.name) ||
    cleanText($('h1').first().text()) ||
    null;

  const brand =
    typeof productLd?.brand === 'string'
      ? cleanText(productLd.brand) || null
      : cleanText(productLd?.brand?.name) || null;

  const gtinRaw = productLd?.gtin ?? productLd?.gtin13 ?? productLd?.gtin14 ?? null;
  const gtin = gtinRaw != null ? String(gtinRaw).trim() || null : null;
  const sku = productLd?.sku != null ? String(productLd.sku).trim() || null : null;
  const mpn = productLd?.mpn != null ? String(productLd.mpn).trim() || null : null;

  const lowPriceEur =
    toNumberOrNull(productLd?.offers?.lowPrice) ??
    toNumberOrNull(productLd?.offers?.price) ??
    offers[0]?.priceEur ??
    null;
  const highPriceEur = toNumberOrNull(productLd?.offers?.highPrice);
  const ldOfferCount =
    productLd?.offers?.offerCount != null
      ? Number.parseInt(String(productLd.offers.offerCount), 10)
      : null;
  const offerCount =
    ldOfferCount !== null && Number.isFinite(ldOfferCount) && ldOfferCount > 0
      ? ldOfferCount
      : offers.length;

  const imageUrls: string[] = [];
  const addImg = (u: string | undefined | null) => {
    if (u && /^https?:\/\//i.test(u) && !imageUrls.includes(u)) {
      imageUrls.push(u);
    }
  };
  if (typeof productLd?.image === 'string') {
    addImg(productLd.image);
  } else if (Array.isArray(productLd?.image)) {
    for (const img of productLd.image) addImg(img);
  }
  $('img[src*="cdn.idealo.com/folder/Product/"]').each((_, img) => {
    if (imageUrls.length < 8) addImg($(img).attr('src'));
  });

  const availability = productLd?.offers?.availability ?? null;
  const isAvailable = availability
    ? !/OutOfStock|Discontinued|SoldOut/i.test(availability)
    : lowPriceEur !== null || offers.length > 0;

  const ldDescription = cleanText(productLd?.description) || null;
  const specSummary = Object.entries(specs)
    .slice(0, 12)
    .map(([k, v]) => `${k}: ${v}`)
    .join(' · ');
  const description = ldDescription || (specSummary || null);

  const cheapestShop = offers[0]?.shop ?? null;
  const sellerName = cheapestShop
    ? `idealo.de (${offerCount} Angebote, ab ${cheapestShop})`
    : offerCount > 0
      ? `idealo.de (${offerCount} Angebote)`
      : 'idealo.de';

  const resolvedId = extractIdealoProductId(url) ?? externalId;

  return {
    sourceId: 'idealo_de',
    externalId: resolvedId,
    url: toAbsoluteIdealoUrl(url),
    title,
    description,
    priceRaw: lowPriceEur,
    currency: lowPriceEur !== null ? 'EUR' : null,
    priceEur: lowPriceEur,
    isNegotiable: false,
    conditionRaw: 'Neu',
    location: 'Deutschland',
    seller: {
      name: sellerName,
      isShop: true,
      city: 'Deutschland',
    },
    imageUrls,
    warrantyText: null,
    isAvailable,
    raw: {
      region: 'DE',
      currency: 'EUR',
      brand,
      sku,
      gtin,
      ean: gtin,
      mpn,
      lowPriceEur,
      highPriceEur,
      offerCount,
      availability,
      cheapestShop,
      cheapestTotalWithShippingEur: offers[0]?.totalWithShippingEur ?? null,
      offers,
      specs,
    },
  };
}
