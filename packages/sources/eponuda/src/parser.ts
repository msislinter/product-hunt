import * as cheerio from 'cheerio';
import {
  DEFAULT_EUR_TO_RSD_RATE,
  parsePrice,
  parseSerbianNumber,
  rsdToEur,
  type NormalizedCard,
  type NormalizedDetail,
} from '@product-hunt/source-sdk';

export const EPONUDA_BASE_URL = 'https://www.eponuda.com';

export interface EponudaStoreOffer {
  shopName: string | null;
  offerTitle: string | null;
  priceRsd: number | null;
  priceEur: number | null;
  shippingAndStock: string | null;
  inStock: boolean | null;
  outboundUrl: string | null;
}

export interface ParsedEponudaSearchPage {
  cards: NormalizedCard[];
  sponsoredCount: number;
  maxPage: number;
  rsdPerEur: number;
  layout: 'sbc-card' | 'b-paging-product' | 'none';
}

export function toAbsoluteEponudaUrl(rawUrl: string | undefined | null): string {
  if (!rawUrl) return EPONUDA_BASE_URL;
  if (rawUrl.startsWith('http://') || rawUrl.startsWith('https://')) {
    return rawUrl;
  }
  return `${EPONUDA_BASE_URL}${rawUrl.startsWith('/') ? '' : '/'}${rawUrl}`;
}

export function extractEponudaProductId(urlOrHref: string | undefined | null): string | null {
  if (!urlOrHref) return null;
  const cenaMatch = urlOrHref.match(/-cena-(\d+)(?:[/?#]|$)/);
  if (cenaMatch?.[1]) return cenaMatch[1];
  const prMatch = urlOrHref.match(/[?&]pr=(\d+)/);
  if (prMatch?.[1]) return prMatch[1];
  return null;
}

export function parseEponudaSearchPage(
  html: string,
  options: { rsdPerEur?: number; includeSponsored?: boolean } = {},
): ParsedEponudaSearchPage {
  const rsdPerEur = options.rsdPerEur ?? DEFAULT_EUR_TO_RSD_RATE;
  const includeSponsored = options.includeSponsored ?? false;
  const $ = cheerio.load(html);

  const cards: NormalizedCard[] = [];
  const seen = new Set<string>();
  let sponsoredCount = 0;

  // ePonuda A/B tests two SSR card templates on the same /uporedicene URL:
  // Variant A: .sbc-card
  // Variant B: .b-paging-product
  const sbcCards = $('.sbc-card');
  const pagingCards = sbcCards.length === 0 ? $('.b-paging-product') : $();
  const layout: ParsedEponudaSearchPage['layout'] =
    sbcCards.length > 0 ? 'sbc-card' : pagingCards.length > 0 ? 'b-paging-product' : 'none';
  const cardElements = sbcCards.length > 0 ? sbcCards : pagingCards;

  cardElements.each((_, el) => {
    const $card = $(el);
    const isSbc = layout === 'sbc-card';

    const titleLink = isSbc
      ? $card.find('a.sbc-card__title').first()
      : $card.find('a[data-label-d="title"]').first();
    const offerLink = isSbc
      ? $card.find('a.sbc-card__offer').first()
      : $card.find('.b-paging-product__cta a').eq(1);
    const href =
      titleLink.attr('href') ??
      offerLink.attr('href') ??
      $card.find('a[href*="cena-"]').first().attr('href') ??
      '';

    const isSponsored =
      $card.find('.t-product-ad').length > 0 ||
      href.includes('ep-module=product_bid') ||
      href.startsWith('/link?prodavac=');

    if (isSponsored) {
      sponsoredCount++;
      if (!includeSponsored) return;
    }

    const externalId =
      extractEponudaProductId(href) ??
      $card.find('[data-product-id]').first().attr('data-product-id') ??
      null;
    if (!externalId || seen.has(externalId)) return;

    const nameEl = isSbc
      ? $card.find('.sbc-card__name').first()
      : $card.find('.l3-product-title').first();
    const title = nameEl.text().replace(/\s+/g, ' ').trim();
    if (!title) return;
    seen.add(externalId);

    const brand = (nameEl.attr('event-viewitem-brand') ?? '').trim() || null;
    const priceEl = isSbc
      ? $card.find('.sbc-card__price').first()
      : $card.find('.b-paging-product__price').first();
    const priceAttr = priceEl.attr('event-viewitem-price');
    const offerText = isSbc
      ? offerLink.text().replace(/\s+/g, ' ').trim()
      : `${priceEl.text().replace(/\s+/g, ' ').trim()} ${$card.find('.b-paging-product__num').first().text().replace(/\s+/g, ' ').trim()}`.trim();

    const parsedPrice = parsePrice({
      text: offerText || priceEl.text().replace(/\s+/g, ' ').trim() || null,
      priceNumber: priceAttr ?? null,
      currencyHint: 'RSD',
      rsdPerEur,
    });

    // Extract store count or single merchant name from offer text (e.g. "od 55.990,00 din u 2 prodavnice" or "3.500,00 din u Aldor shop")
    let storeCount: number | null = null;
    let singleMerchant: string | null = null;
    const multiMatch = offerText.match(/\bu\s+(\d+)\s+prodavnic/i);
    if (multiMatch?.[1]) {
      storeCount = Number.parseInt(multiMatch[1], 10);
    } else {
      const singleMatch = offerText.match(/\bdin\.?\s+u\s+(.+)$/i);
      if (singleMatch?.[1]) {
        singleMerchant = singleMatch[1].trim();
        storeCount = 1;
      }
    }

    const imgEl = isSbc
      ? $card.find('.sbc-card__media img').first()
      : $card.find('.b-paging-product__media img').first();
    const thumbnailUrl = imgEl.attr('src') || imgEl.attr('data-src') || null;
    const tags = $card
      .find(isSbc ? '.sbc-card__tags li' : '.tags-list li')
      .map((__, li) => $(li).text().replace(/\s+/g, ' ').trim())
      .get()
      .filter(Boolean);

    cards.push({
      sourceId: 'eponuda',
      externalId,
      url: toAbsoluteEponudaUrl(href),
      title,
      priceRaw: parsedPrice.priceRaw,
      currency: parsedPrice.currency ?? 'RSD',
      priceEur: parsedPrice.priceEur,
      isNegotiable: parsedPrice.isNegotiable,
      conditionRaw: 'Novo',
      location: 'Srbija',
      thumbnailUrl,
      seller: {
        name:
          singleMerchant ??
          (storeCount && storeCount > 1 ? `${storeCount} prodavnice (ePonuda)` : 'ePonuda'),
        isShop: true,
        city: 'Srbija',
      },
      isPromoted: isSponsored,
      discoveredVia: 'search',
      postedAt: null,
      raw: {
        brand,
        tags,
        storeCount,
        singleMerchant,
        offerText,
        layout,
        isPlaceholderPrice: parsedPrice.isPlaceholderPrice,
        rsdPerEur,
      },
    });
  });

  // Extract max pagination page number from /uporedicene/<n>? links
  let maxPage = 1;
  $('a[href*="/uporedicene/"]').each((_, el) => {
    const href = $(el).attr('href') ?? '';
    const m = href.match(/\/uporedicene\/(\d+)(?:\?|$)/);
    if (m?.[1]) {
      const n = Number.parseInt(m[1], 10);
      if (Number.isFinite(n) && n > maxPage) maxPage = n;
    }
  });

  return {
    cards,
    sponsoredCount,
    maxPage,
    rsdPerEur,
    layout,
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
    lowPrice?: number | string;
    highPrice?: number | string;
    price?: number | string;
    offerCount?: number | string;
    priceCurrency?: string;
    availability?: string;
    itemCondition?: string;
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
      // Ignore malformed JSON-LD blocks
    }
  });
  return found;
}

export function parseEponudaDetailPage(
  html: string,
  url: string,
  externalId: string,
  options: { rsdPerEur?: number } = {},
): NormalizedDetail {
  const rsdPerEur = options.rsdPerEur ?? DEFAULT_EUR_TO_RSD_RATE;
  const $ = cheerio.load(html);
  const productLd = extractProductJsonLd($);

  const stores: EponudaStoreOffer[] = [];
  $('.product-price').each((_, el) => {
    const $row = $(el);
    const offerTitle = $row.find('.has-offer-title').first().text().replace(/\s+/g, ' ').trim() || null;
    const priceText = $row.find('.real-price').first().text().replace(/\s+/g, ' ').trim();
    const priceRsd = parseSerbianNumber(priceText);
    const shippingAndStock = $row.find('.shopShipping').first().text().replace(/\s+/g, ' ').trim() || null;
    const outboundHref = $row.find('a[href*="/link?prodavac="]').first().attr('href') ?? null;

    let shopName: string | null = null;
    const imgAlts = $row
      .find('img[alt]')
      .map((__, im) => ($(im).attr('alt') ?? '').trim())
      .get()
      .filter((alt) => alt.length > 0 && !/logo|icon|cene/i.test(alt));
    if (imgAlts[0]) {
      shopName = imgAlts[0];
    }

    const inStock = shippingAndStock ? /na stanju/i.test(shippingAndStock) : null;

    if (priceRsd !== null || shopName || offerTitle) {
      stores.push({
        shopName,
        offerTitle,
        priceRsd,
        priceEur: priceRsd !== null ? rsdToEur(priceRsd, rsdPerEur) : null,
        shippingAndStock,
        inStock,
        outboundUrl: outboundHref ? toAbsoluteEponudaUrl(outboundHref) : null,
      });
    }
  });

  const pricedStores = stores
    .filter((s): s is EponudaStoreOffer & { priceRsd: number } => s.priceRsd !== null)
    .sort((a, b) => a.priceRsd - b.priceRsd);

  const ldLowPrice = parseSerbianNumber(productLd?.offers?.lowPrice ?? productLd?.offers?.price ?? null);
  const ldHighPrice = parseSerbianNumber(productLd?.offers?.highPrice ?? null);
  const lowestPriceRsd = ldLowPrice ?? pricedStores[0]?.priceRsd ?? null;
  const lowestPriceEur = lowestPriceRsd !== null ? rsdToEur(lowestPriceRsd, rsdPerEur) : null;

  const lowestShopName =
    pricedStores[0]?.shopName ??
    ($('.pp-lowest-offer__shop').first().text().replace(/\s+/g, ' ').trim() || null);

  const title =
    productLd?.name?.trim() ||
    $('h1').first().text().replace(/\s+cene$/i, '').replace(/\s+/g, ' ').trim() ||
    null;

  const description = productLd?.description?.replace(/\s+/g, ' ').trim() || null;

  const imageUrls: string[] = [];
  const addImage = (img: string | undefined | null) => {
    if (img && !imageUrls.includes(img)) {
      imageUrls.push(img);
    }
  };
  if (typeof productLd?.image === 'string') {
    addImage(productLd.image);
  } else if (Array.isArray(productLd?.image)) {
    for (const img of productLd.image) addImage(img);
  }

  const brandName =
    typeof productLd?.brand === 'string'
      ? productLd.brand
      : productLd?.brand?.name ?? null;

  const availability = productLd?.offers?.availability ?? '';
  const isAvailable =
    availability.length > 0
      ? !/OutOfStock|Discontinued/i.test(availability)
      : stores.length > 0 || lowestPriceRsd !== null;

  const resolvedId = String(productLd?.sku ?? extractEponudaProductId(url) ?? externalId);

  return {
    sourceId: 'eponuda',
    externalId: resolvedId,
    url: toAbsoluteEponudaUrl(url),
    title,
    description,
    priceRaw: lowestPriceRsd,
    currency: lowestPriceRsd !== null ? 'RSD' : null,
    priceEur: lowestPriceEur,
    isNegotiable: false,
    conditionRaw: 'Novo',
    location: 'Srbija',
    seller: {
      name: lowestShopName ?? (stores.length > 0 ? `${stores.length} prodavnice (ePonuda)` : 'ePonuda'),
      isShop: true,
      city: 'Srbija',
      raw: {
        storeCount: stores.length || (productLd?.offers?.offerCount ? Number(productLd.offers.offerCount) : null),
      },
    },
    imageUrls,
    warrantyText: 'Fiskalni račun / domaća maloprodaja (ePonuda)',
    isAvailable,
    raw: {
      brand: brandName,
      sku: resolvedId,
      offerCount: productLd?.offers?.offerCount ? Number(productLd.offers.offerCount) : stores.length,
      lowPriceRsd: lowestPriceRsd,
      highPriceRsd: ldHighPrice,
      availability: availability || null,
      stores,
      rsdPerEur,
    },
  };
}
