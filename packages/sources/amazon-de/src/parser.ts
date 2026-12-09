import * as cheerio from 'cheerio';
import {
  roundCurrency,
  type NormalizedCard,
  type NormalizedDetail,
} from '@product-hunt/source-sdk';

export const AMAZON_DE_BASE_URL = 'https://www.amazon.de';

export interface ParsedAmazonDeSearchPage {
  cards: NormalizedCard[];
  deliverTo: string | null;
  isGermanLocation: boolean;
  isCaptcha: boolean;
  totalResultNodes: number;
  sponsoredCount: number;
  hasNextPage: boolean;
}

export function toAbsoluteAmazonDeUrl(rawUrl: string | undefined | null): string {
  if (!rawUrl) return AMAZON_DE_BASE_URL;
  if (rawUrl.startsWith('http://') || rawUrl.startsWith('https://')) {
    return rawUrl;
  }
  return `${AMAZON_DE_BASE_URL}${rawUrl.startsWith('/') ? '' : '/'}${rawUrl}`;
}

export function extractAmazonAsin(urlOrText: string | undefined | null): string | null {
  if (!urlOrText) return null;
  const direct = urlOrText.trim();
  if (/^[A-Z0-9]{10}$/.test(direct)) return direct;
  const match = direct.match(/\/(?:dp|gp\/product|product)\/([A-Z0-9]{10})(?:[/?#]|$)/i);
  return match?.[1] ? match[1].toUpperCase() : null;
}

export function parseGermanEurPrice(raw: string | number | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 ? roundCurrency(raw) : null;
  }
  const normalized = raw.replace(/\u00a0/g, ' ').trim();
  if (!normalized) return null;

  const euroMatch = normalized.match(
    /(\d{1,3}(?:\.\d{3})*,\d{2}|\d+,\d{2}|\d{1,3}(?:\.\d{3})+)\s*(?:€|EUR\b)/i,
  );
  const euroPrefixMatch = !euroMatch
    ? normalized.match(/(?:€|EUR)\s*(\d{1,3}(?:\.\d{3})*,\d{2}|\d+,\d{2})/i)
    : null;
  const token = (euroMatch?.[1] ?? euroPrefixMatch?.[1] ?? '').trim();
  if (!token) return null;

  const numericStr = token.includes(',')
    ? token.replace(/\./g, '').replace(',', '.')
    : /^\d{1,3}(\.\d{3})+$/.test(token)
      ? token.replace(/\./g, '')
      : token;
  const val = Number(numericStr);
  return Number.isFinite(val) && val > 0 ? roundCurrency(val) : null;
}

function cleanText(raw: string | undefined | null): string {
  return (raw ?? '')
    .replace(/\u200c|\u200e|\u200f|\u00ad/g, '')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isGermanDeliverTo(deliverTo: string | null | undefined): boolean {
  if (!deliverTo) return false;
  return /\b10115\b|berlin|deutschland|germany|\b\d{5}\b/i.test(deliverTo);
}

function parseRating(raw: string): number | null {
  const m = raw.match(/(\d+(?:[.,]\d+)?)\s+(?:von|out of)\s+5/i);
  if (!m?.[1]) return null;
  const n = Number(m[1].replace(',', '.'));
  return Number.isFinite(n) && n > 0 && n <= 5 ? n : null;
}

function parseReviewCount(raw: string): number | null {
  const digits = raw.replace(/[^\d]/g, '');
  if (!digits) return null;
  const n = Number.parseInt(digits, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function parseSecondaryNewOfferPrice(secondaryText: string): {
  priceEur: number | null;
  offerCount: number | null;
} {
  if (!secondaryText) return { priceEur: null, offerCount: null };
  const lower = secondaryText.toLowerCase();
  // Only accept secondary offers when new items are explicitly included (never used-only listings)
  const hasNew = /\bneu(?:e|er|es)?\b|\bnew\b/i.test(lower);
  const isUsedOnly = /\bgebraucht/i.test(lower) && !hasNew;
  if (isUsedOnly || !hasNew) {
    return { priceEur: null, offerCount: null };
  }
  const priceEur = parseGermanEurPrice(secondaryText);
  const countMatch = secondaryText.match(/\((\d+)\+?\s+(?:gebrauchte\s+und\s+)?neue/i);
  const offerCount = countMatch?.[1] ? Number.parseInt(countMatch[1], 10) : null;
  return { priceEur, offerCount: Number.isFinite(offerCount) ? offerCount : null };
}

export function parseAmazonDeSearchPage(
  html: string,
  options: { includeSponsored?: boolean } = {},
): ParsedAmazonDeSearchPage {
  const includeSponsored = options.includeSponsored ?? false;
  const $ = cheerio.load(html);

  const isCaptcha =
    html.includes('errors/validateCaptcha') ||
    html.includes('validateCaptcha') ||
    /robot check|bot check/i.test($('title').text());

  const deliverTo = cleanText($('#glow-ingress-block').text()) || null;
  const isGermanLocation = isGermanDeliverTo(deliverTo);

  const cards: NormalizedCard[] = [];
  const seen = new Set<string>();
  let totalResultNodes = 0;
  let sponsoredCount = 0;

  $('[data-component-type="s-search-result"]').each((_, el) => {
    totalResultNodes++;
    const $el = $(el);
    const asin = ($el.attr('data-asin') ?? '').trim().toUpperCase();
    if (!asin || !/^[A-Z0-9]{10}$/.test(asin)) return;

    const firstLinkHref = $el.find('a[href]').first().attr('href') ?? '';
    const titleRecipeText = cleanText($el.find('[data-cy="title-recipe"]').text());
    const isSponsored =
      $el.hasClass('AdHolder') ||
      $el.find('.puis-sponsored-label-text, .s-sponsored-label-info-icon').length > 0 ||
      firstLinkHref.includes('/sspa/click') ||
      /^Gesponsert\b|^Sponsored\b/i.test(titleRecipeText);

    if (isSponsored) {
      sponsoredCount++;
      if (!includeSponsored) return;
    }

    if (seen.has(asin)) return;

    const $h2 = $el.find('[data-cy="title-recipe"] h2, h2').first().clone();
    $h2.find('.a-offscreen, [class*="badge"]').remove();
    const title = cleanText($h2.text())
      .replace(/\s*(?:Reducing CO2|Climate Pledge Friendly)\s*$/i, '')
      .trim();
    if (!title) return;

    const buyboxPriceText =
      cleanText(
        $el
          .find('[data-cy="price-recipe"] .a-price:not([data-a-strike="true"]) .a-offscreen')
          .first()
          .text(),
      ) ||
      cleanText($el.find('.a-price:not([data-a-strike="true"]) .a-offscreen').first().text());

    const strikePriceText =
      cleanText(
        $el
          .find('[data-cy="price-recipe"] .a-price[data-a-strike="true"] .a-offscreen')
          .first()
          .text(),
      ) || cleanText($el.find('.a-price[data-a-strike="true"] .a-offscreen').first().text());

    const secondaryText = cleanText($el.find('[data-cy="secondary-offer-recipe"]').text());
    const buyboxEur = parseGermanEurPrice(buyboxPriceText);
    const secondaryParsed = parseSecondaryNewOfferPrice(secondaryText);

    const priceEur = buyboxEur ?? secondaryParsed.priceEur;
    if (priceEur === null) return;

    seen.add(asin);

    const priceSource = buyboxEur !== null ? 'buybox' : 'secondary_offers';
    const strikePriceEur = parseGermanEurPrice(strikePriceText);

    const ratingRaw = cleanText(
      $el.find('[data-cy="reviews-block"] .a-icon-alt, .a-icon-alt').first().text(),
    );
    const rating = parseRating(ratingRaw);

    const reviewsRaw = cleanText(
      $el
        .find(
          '[data-cy="reviews-block"] a[href*="#customerReviews"] span, [data-cy="reviews-block"] [aria-label*="Bewertung"]',
        )
        .last()
        .text(),
    );
    const reviewCount = parseReviewCount(reviewsRaw);

    const deliveryText = cleanText($el.find('[data-cy="delivery-recipe"]').text()) || null;
    const hasPrime =
      $el.find('.a-icon-prime, [aria-label*="Prime"]').length > 0 ||
      Boolean(deliveryText && /\bPrime\b/i.test(deliveryText));
    const hasFreeShipping = Boolean(
      deliveryText && /GRATIS Lieferung|Kostenlose Lieferung/i.test(deliveryText),
    );
    const thumbnailUrl = $el.find('img.s-image').first().attr('src') ?? null;

    cards.push({
      sourceId: 'amazon_de',
      externalId: asin,
      url: `${AMAZON_DE_BASE_URL}/dp/${asin}`,
      title,
      priceRaw: priceEur,
      currency: 'EUR',
      priceEur,
      isNegotiable: false,
      conditionRaw: 'Neu',
      location: 'Deutschland',
      thumbnailUrl,
      seller: {
        name: 'Amazon.de',
        isShop: true,
        city: 'Deutschland',
      },
      isPromoted: isSponsored,
      discoveredVia: 'search',
      postedAt: null,
      raw: {
        region: 'DE',
        currency: 'EUR',
        asin,
        priceSource,
        strikePriceEur,
        secondaryOfferCount: secondaryParsed.offerCount,
        rating,
        reviewCount,
        hasPrime,
        hasFreeShipping,
        deliveryText,
        deliverTo,
        isGermanLocation,
      },
    });
  });

  const hasNextPage = $('a.s-pagination-next:not(.s-pagination-disabled)').length > 0;

  return {
    cards,
    deliverTo,
    isGermanLocation,
    isCaptcha,
    totalResultNodes,
    sponsoredCount,
    hasNextPage,
  };
}

function extractCleanElementText($: cheerio.CheerioAPI, selector: string): string {
  const $el = $(selector).first().clone();
  $el.find('script, style, noscript').remove();
  return cleanText($el.text());
}

export function parseAmazonDeDetailPage(
  html: string,
  url: string,
  externalId: string,
): NormalizedDetail {
  const $ = cheerio.load(html);
  const asin = extractAmazonAsin(url) ?? extractAmazonAsin(externalId) ?? externalId;
  const canonicalUrl = /^[A-Z0-9]{10}$/.test(asin)
    ? `${AMAZON_DE_BASE_URL}/dp/${asin}`
    : toAbsoluteAmazonDeUrl(url);

  const deliverTo = cleanText($('#glow-ingress-block').text()) || null;
  const isGermanLocation = isGermanDeliverTo(deliverTo);

  const title = cleanText($('#productTitle').text()) || null;

  // Primary Buy Box price
  const buyboxText =
    cleanText(
      $(
        '#corePriceDisplay_desktop_feature_div .a-price:not([data-a-strike="true"]) .a-offscreen',
      )
        .first()
        .text(),
    ) ||
    cleanText(
      $('#corePrice_feature_div .a-price:not([data-a-strike="true"]) .a-offscreen').first().text(),
    ) ||
    cleanText($('#price_inside_buybox').first().text());

  const strikeText = cleanText(
    $('#corePriceDisplay_desktop_feature_div .a-price[data-a-strike="true"] .a-offscreen')
      .first()
      .text(),
  );

  // Secondary / All-Offers fallback when Buy Box is suppressed
  const olpText = extractCleanElementText(
    $,
    '#olp_feature_div, #moreBuyingChoices_feature_div, #olpLinkWidget_feature_div',
  );
  const buyboxEur = parseGermanEurPrice(buyboxText);
  const secondaryEur = buyboxEur === null ? parseGermanEurPrice(olpText) : null;
  const priceEur = buyboxEur ?? secondaryEur;
  const strikePriceEur = parseGermanEurPrice(strikeText);

  // Bullets + product description
  const bullets: string[] = [];
  $('#feature-bullets ul li span.a-list-item').each((_, el) => {
    const txt = cleanText($(el).text());
    if (txt && txt.length >= 4 && !/^Dieser Artikel passt/i.test(txt)) {
      bullets.push(txt);
    }
  });
  const prodDesc = extractCleanElementText($, '#productDescription');
  const description = [bullets.join('\n'), prodDesc].filter(Boolean).join('\n\n') || null;

  // Gallery images
  const imageUrls: string[] = [];
  const addImg = (u: string | undefined | null) => {
    if (
      u &&
      /^https?:\/\/m\.media-amazon\.com\/images\/I\//i.test(u) &&
      !u.includes('play-icon') &&
      !imageUrls.includes(u)
    ) {
      imageUrls.push(u);
    }
  };

  const $landing = $('#landingImage').first();
  addImg($landing.attr('data-old-hires'));
  const dynamicJson = $landing.attr('data-a-dynamic-image');
  if (dynamicJson) {
    try {
      const parsed = JSON.parse(dynamicJson) as Record<string, unknown>;
      for (const k of Object.keys(parsed)) addImg(k);
    } catch {
      // Ignore malformed attribute
    }
  }
  addImg($landing.attr('src'));

  // Extract hiRes URLs from alt thumbnails if still sparse
  $('#altImages img[src]').each((_, img) => {
    if (imageUrls.length >= 8) return;
    const src = $(img).attr('src') ?? '';
    if (src.includes('m.media-amazon.com/images/I/')) {
      addImg(src.replace(/\._[A-Z0-9_,]+_\./, '._AC_SL1200_.'));
    }
  });

  // Clean availability text (strip embedded inline scripts inside #availability)
  const availabilityText = extractCleanElementText($, '#availability') || null;
  const hasSeeAllBuyingChoices =
    $('#buybox-see-all-buying-choices, #aod-ingress-link, a[href*="offer-listing"]').length > 0;
  const isOutOfStock = Boolean(
    availabilityText && /derzeit nicht verfügbar|nicht auf lager|currently unavailable/i.test(availabilityText),
  );
  const isAvailable =
    !isOutOfStock &&
    (priceEur !== null ||
      hasSeeAllBuyingChoices ||
      Boolean(availabilityText && /auf lager|in stock|angebote/i.test(availabilityText)));

  // Seller / dispatch info
  const merchantRaw =
    extractCleanElementText($, '#merchantInfoFeature_feature_div') ||
    extractCleanElementText($, '#tabular-buybox') ||
    '';
  const directSellerLink =
    cleanText($('#merchantInfoFeature_feature_div a#sellerProfileTriggerId').first().text()) ||
    cleanText($('#tabular-buybox a#sellerProfileTriggerId').first().text()) ||
    cleanText($('#merchantInfoFeature_feature_div .offer-display-feature-text-message').first().text());
  let sellerName = 'Amazon.de';
  if (directSellerLink) {
    sellerName = directSellerLink;
  } else {
    const sellerMatch = merchantRaw.match(/Verkäufer\s+([^\n|]{2,45})/i);
    if (sellerMatch?.[1]) {
      const candidate = sellerMatch[1]
        .replace(/\s*(?:Versender|Verkäufer|Amazon\s+Versender).*$/i, '')
        .trim();
      const dupMatch = candidate.match(/^(.+?)\s+\1$/i);
      const deduped = dupMatch?.[1]?.trim() || candidate;
      if (deduped) sellerName = deduped;
    } else if (/\bAmazon\b/i.test(merchantRaw)) {
      sellerName = 'Amazon';
    }
  }

  // Specs table + EAN / Model number / Brand
  const specs: Record<string, string> = {};
  $(
    '#productDetails_techSpec_section_1 tr, #productDetails_detailBullets_sections1 tr, #productOverview_feature_div tr',
  ).each((_, tr) => {
    const k = cleanText($(tr).find('th, td:first-child').first().text());
    const v = cleanText($(tr).find('td').last().text());
    if (k && v && k !== v && k.length <= 60 && v.length <= 200 && !specs[k]) {
      specs[k] = v;
    }
  });
  $('#detailBullets_feature_div li').each((_, li) => {
    const raw = cleanText($(li).text());
    const parts = raw.split(':');
    if (parts.length >= 2) {
      const k = cleanText(parts[0]);
      const v = cleanText(parts.slice(1).join(':'));
      if (k && v && k.length <= 60 && v.length <= 200 && !specs[k]) {
        specs[k] = v;
      }
    }
  });

  const brandRaw = cleanText($('#bylineInfo').text())
    .replace(/^(?:Besuche den|Marke:|Visit the)\s+/i, '')
    .replace(/\s*-?Store$/i, '')
    .trim();
  const brand = specs['Marke'] ?? specs['Hersteller'] ?? (brandRaw || null);
  const modelNumber = specs['Modellnummer'] ?? specs['Model Number'] ?? null;
  const ean = specs['EAN'] ?? specs['GTIN'] ?? specs['Global Trade Identification Number'] ?? null;

  const rating = parseRating(
    cleanText($('#acrPopover').attr('title') || $('#acrPopover .a-icon-alt').first().text()),
  );
  const reviewCount = parseReviewCount(cleanText($('#acrCustomerReviewText').first().text()));

  return {
    sourceId: 'amazon_de',
    externalId: asin,
    url: canonicalUrl,
    title,
    description,
    priceRaw: priceEur,
    currency: priceEur !== null ? 'EUR' : null,
    priceEur,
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
      asin,
      brand,
      modelNumber,
      mpn: modelNumber,
      ean,
      priceSource: buyboxEur !== null ? 'buybox' : secondaryEur !== null ? 'secondary_offers' : 'unavailable',
      strikePriceEur,
      availabilityText,
      merchantRaw: merchantRaw.slice(0, 180) || null,
      rating,
      reviewCount,
      deliverTo,
      isGermanLocation,
      specs,
    },
  };
}
