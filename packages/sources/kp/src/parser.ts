import * as cheerio from 'cheerio';
import {
  DEFAULT_EUR_TO_RSD_RATE,
  parsePrice,
  parseSerbianInteger,
  type NormalizedCard,
  type NormalizedDetail,
  type SellerInfo,
} from '@product-hunt/source-sdk';

export const KP_BASE_URL = 'https://www.kupujemprodajem.com';

interface KpRawUser {
  username?: string;
  created?: string;
  userLocation?: string;
  reviewsPositive?: string | number;
  reviewsNegative?: string | number;
  isReviewShown?: boolean;
  userId?: string | number;
  kpizlogUrl?: string;
  isPhoneVerified?: boolean;
  trader?: {
    title?: string;
    description?: string;
  };
}

interface KpRawPhoto {
  original?: string;
  thumbnail?: string;
  fullscreen?: string;
}

interface KpRawAd {
  id: number | string;
  userId?: number | string;
  user?: KpRawUser;
  ownerName?: string;
  name?: string;
  formattedName?: string;
  description?: string;
  descriptionSnippetDecoded?: string;
  postedRaw?: string;
  posted?: string;
  categoryName?: string;
  categoryId?: number;
  groupName?: string;
  groupId?: number;
  conditionId?: string;
  condition?: string;
  location?: string;
  adUrl?: string;
  kpizlog?: boolean;
  kpizlogUrl?: string;
  viewCount?: string | number;
  favoriteCount?: string | number;
  price?: string;
  priceNumber?: number | string;
  currencyAcronym?: string;
  currency?: string;
  priceText?: string;
  isExchange?: boolean;
  isPriceFixed?: boolean;
  image?: string;
  smallImage?: string;
  photos?: KpRawPhoto[];
  photosBig?: string[];
  isTop?: boolean;
  isPriority?: boolean;
  isHighlighted?: boolean;
  isTopSearch?: boolean;
  isStatusGold?: boolean;
  isDisplayPriority?: boolean;
  isDisplayTop?: boolean;
  isDisplayTopSearch?: boolean;
  paidPromotionText?: string;
  isParked?: boolean;
  isAdDeleted?: boolean;
  isRenewed?: boolean;
  adAttributes?: unknown[];
}

interface KpReduxState {
  meta?: {
    pageType?: string;
    pageUrl?: string;
  };
  currencyConverter?: {
    rates?: {
      EUR?: {
        buying?: number;
        middle?: number;
        selling?: number;
      };
    };
  };
  search?: {
    total?: number;
    pages?: number;
    page?: number;
    isError?: boolean;
    adsIds?: Array<number | string>;
    byId?: Record<string, KpRawAd>;
    hashErrors?: unknown[];
    lastSearchResult?: {
      total?: number;
      pages?: number;
      ads?: unknown[];
      filterId?: number | string | null;
      filterName?: string | null;
      captcha?: string | null;
      captchaSiteKey?: string | null;
    };
  };
  ad?: {
    byId?: Record<string, KpRawAd>;
  };
}

export interface ParsedKpSearchPage {
  cards: NormalizedCard[];
  total: number;
  page: number;
  pages: number;
  isError: boolean;
  rsdPerEur: number;
  source: 'next_data' | 'dom_fallback';
}

export function toAbsoluteKpUrl(rawUrl: string | undefined | null, fallbackId?: string): string {
  if (!rawUrl) {
    return fallbackId ? `${KP_BASE_URL}/oglas/${fallbackId}` : KP_BASE_URL;
  }
  if (rawUrl.startsWith('http://') || rawUrl.startsWith('https://')) {
    return rawUrl;
  }
  return `${KP_BASE_URL}${rawUrl.startsWith('/') ? '' : '/'}${rawUrl}`;
}

export function extractKpReduxState(html: string): KpReduxState | null {
  const $ = cheerio.load(html);
  const raw = $('#__NEXT_DATA__').text().trim();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { props?: { initialReduxState?: KpReduxState } };
    return parsed.props?.initialReduxState ?? null;
  } catch {
    return null;
  }
}

export function extractKpFxRate(redux: KpReduxState | null, fallback = DEFAULT_EUR_TO_RSD_RATE): number {
  const middle = redux?.currencyConverter?.rates?.EUR?.middle;
  if (typeof middle === 'number' && Number.isFinite(middle) && middle > 50 && middle < 500) {
    return middle;
  }
  return fallback;
}

export function isKpAdPromoted(ad: KpRawAd): boolean {
  return Boolean(
    ad.isPriority ||
      ad.isTop ||
      ad.isTopSearch ||
      ad.isStatusGold ||
      ad.isDisplayPriority ||
      ad.isDisplayTop ||
      ad.isDisplayTopSearch ||
      (ad.paidPromotionText && ad.paidPromotionText.trim().length > 0),
  );
}

export function parseKpPostedRaw(postedRaw: string | undefined | null): Date | null {
  if (!postedRaw || !postedRaw.trim()) return null;
  // KP format: "2026-12-02 15:32:11" (Serbia local time, CET/CEST)
  const isoCandidate = postedRaw.trim().replace(' ', 'T');
  const d = new Date(isoCandidate);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function htmlToCleanText(html: string | undefined | null): string | null {
  if (!html) return null;
  const withBreaks = html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6])>/gi, '\n');
  const $ = cheerio.load(`<div>${withBreaks}</div>`);
  const text = $('div')
    .text()
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return text.length > 0 ? text : null;
}

function buildSellerFromKpAd(ad: KpRawAd, isDetailPage: boolean): SellerInfo | null {
  const user = ad.user;
  const sellerName = (user?.username || ad.ownerName || '').trim() || null;
  const sellerId =
    user?.userId !== undefined && String(user.userId).trim() !== ''
      ? String(user.userId)
      : ad.userId !== undefined && String(ad.userId).trim() !== ''
        ? String(ad.userId)
        : null;

  // On KP search list cards, user.username is empty and reviewsPositive/created are placeholders.
  // Only trust review counts & memberSince when hydrated (detail page or non-empty username).
  const isHydrated = isDetailPage || Boolean(sellerName);
  const positiveReviews = isHydrated ? parseSerbianInteger(user?.reviewsPositive) : null;
  const negativeReviews = isHydrated ? parseSerbianInteger(user?.reviewsNegative) : null;
  const memberSince = isHydrated && user?.created ? user.created.trim() : null;

  if (!sellerId && !sellerName) return null;

  const isShop = Boolean(ad.kpizlog || ad.kpizlogUrl || user?.kpizlogUrl);
  const kpizlogUrl = user?.kpizlogUrl || ad.kpizlogUrl || null;

  return {
    id: sellerId,
    name: sellerName,
    profileUrl: kpizlogUrl ? toAbsoluteKpUrl(kpizlogUrl) : null,
    positiveReviews,
    negativeReviews,
    memberSince,
    isVerified: isHydrated ? (user?.isPhoneVerified ?? null) : null,
    isShop,
    city: (user?.userLocation || ad.location || '').trim() || null,
  };
}

export function parseKpSearchPage(
  html: string,
  options: { discoveredVia?: 'search' | 'category_sweep'; rsdPerEur?: number } = {},
): ParsedKpSearchPage {
  const discoveredVia = options.discoveredVia ?? 'search';
  const redux = extractKpReduxState(html);
  const rsdPerEur = extractKpFxRate(redux, options.rsdPerEur ?? DEFAULT_EUR_TO_RSD_RATE);

  if (redux?.search) {
    const search = redux.search;
    const adsIds = search.adsIds ?? [];
    const byId = search.byId ?? {};
    const seen = new Set<string>();
    const cards: NormalizedCard[] = [];

    for (const rawId of adsIds) {
      const idStr = String(rawId);
      if (seen.has(idStr)) continue;
      const ad = byId[idStr];
      if (!ad) continue;
      seen.add(idStr);

      const title = (ad.formattedName || ad.name || '').replace(/\s+/g, ' ').trim();
      if (!title) continue;

      const parsedPrice = parsePrice({
        text: ad.priceText ?? ad.price ?? null,
        priceNumber: ad.priceNumber,
        currencyHint: ad.currencyAcronym || ad.currency || null,
        rsdPerEur,
      });

      const isPromoted = isKpAdPromoted(ad);

      cards.push({
        sourceId: 'kp',
        externalId: idStr,
        url: toAbsoluteKpUrl(ad.adUrl, idStr),
        title,
        priceRaw: parsedPrice.priceRaw,
        currency: parsedPrice.currency,
        priceEur: parsedPrice.priceEur,
        isNegotiable: parsedPrice.isNegotiable,
        conditionRaw: (ad.condition || ad.conditionId || '').trim() || null,
        location: (ad.location || '').trim() || null,
        thumbnailUrl: ad.smallImage || ad.image || null,
        seller: buildSellerFromKpAd(ad, false),
        isPromoted,
        discoveredVia,
        postedAt: parseKpPostedRaw(ad.postedRaw),
        raw: {
          priceText: ad.priceText ?? null,
          isPlaceholderPrice: parsedPrice.isPlaceholderPrice,
          isExchange: Boolean(ad.isExchange),
          isPriceFixed: Boolean(ad.isPriceFixed),
          categoryId: ad.categoryId ?? null,
          groupId: ad.groupId ?? null,
          groupName: ad.groupName ?? null,
          descriptionSnippet: ad.descriptionSnippetDecoded ?? null,
          fullImageUrl: ad.image ?? null,
          viewCount: parseSerbianInteger(ad.viewCount),
          favoriteCount: parseSerbianInteger(ad.favoriteCount),
          isRenewed: Boolean(ad.isRenewed),
          paidPromotionText: ad.paidPromotionText || null,
          rsdPerEur,
        },
      });
    }

    const lsr = search.lastSearchResult;
    const hasCaptcha = Boolean(lsr?.captcha && String(lsr.captcha).trim().length > 0);
    const hasHashErrors = Array.isArray(search.hashErrors) && search.hashErrors.length > 0;
    const isLegitimateEmptyResult =
      Boolean(search.isError) &&
      cards.length === 0 &&
      !hasCaptcha &&
      !hasHashErrors &&
      Boolean(lsr?.filterId) &&
      (lsr?.total === 0 || search.total === 0) &&
      (!Array.isArray(lsr?.ads) || lsr.ads.length === 0);

    if (isLegitimateEmptyResult) {
      return {
        cards: [],
        total: 0,
        page: search.page ?? 1,
        pages: 0,
        isError: false,
        rsdPerEur,
        source: 'next_data',
      };
    }

    return {
      cards,
      total: search.total ?? cards.length,
      page: search.page ?? 1,
      pages: search.pages ?? 1,
      isError: Boolean(search.isError) || hasCaptcha,
      rsdPerEur,
      source: 'next_data',
    };
  }

  // Fallback: minimal Cheerio DOM scan for /oglas/<id> links if __NEXT_DATA__ is absent
  const $ = cheerio.load(html);
  const seen = new Set<string>();
  const cards: NormalizedCard[] = [];

  $('a[href*="/oglas/"]').each((_, el) => {
    const href = $(el).attr('href') ?? '';
    const idMatch = href.match(/\/oglas\/(\d+)/);
    if (!idMatch?.[1]) return;
    const idStr = idMatch[1];
    if (seen.has(idStr)) return;

    const container = $(el).closest('article, section, li, div');
    const title = $(el).text().replace(/\s+/g, ' ').trim();
    if (!title || title.length < 3) return;
    seen.add(idStr);

    const priceText = container.find('[class*="price"]').first().text().replace(/\s+/g, ' ').trim();
    const parsedPrice = parsePrice({ text: priceText || null, rsdPerEur });
    const imgSrc = container.find('img').first().attr('src') || null;

    cards.push({
      sourceId: 'kp',
      externalId: idStr,
      url: toAbsoluteKpUrl(href, idStr),
      title,
      priceRaw: parsedPrice.priceRaw,
      currency: parsedPrice.currency,
      priceEur: parsedPrice.priceEur,
      isNegotiable: parsedPrice.isNegotiable,
      conditionRaw: null,
      location: null,
      thumbnailUrl: imgSrc,
      seller: null,
      isPromoted: false,
      discoveredVia,
      postedAt: null,
      raw: { priceText: priceText || null, isPlaceholderPrice: parsedPrice.isPlaceholderPrice, rsdPerEur },
    });
  });

  return {
    cards,
    total: cards.length,
    page: 1,
    pages: 1,
    isError: false,
    rsdPerEur,
    source: 'dom_fallback',
  };
}

export function parseKpDetailPage(
  html: string,
  url: string,
  externalId: string,
  options: { rsdPerEur?: number } = {},
): NormalizedDetail {
  const redux = extractKpReduxState(html);
  const rsdPerEur = extractKpFxRate(redux, options.rsdPerEur ?? DEFAULT_EUR_TO_RSD_RATE);

  const byId = redux?.ad?.byId ?? {};
  const ad = byId[externalId] ?? Object.values(byId)[0];

  if (!ad) {
    // Graceful DOM fallback with deleted/inactive marker check
    const $ = cheerio.load(html);
    const title = $('h1').first().text().replace(/\s+/g, ' ').trim() || null;
    const description = htmlToCleanText($('[class*="description"]').first().html());
    const bodyTextNormalized = $('body')
      .text()
      .toLowerCase()
      .replace(/đ/g, 'd')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/\s+/g, ' ');
    const inactiveMarkers = [
      'oglas je obrisan',
      'oglas vise nije aktivan',
      'ovaj oglas ne postoji',
      'oglas je uklonjen',
      'oglas je deaktiviran',
      'oglas je istekao',
      'trazeni oglas nije pronadjen',
    ];
    const hasInactiveMarker = inactiveMarkers.some((marker) =>
      bodyTextNormalized.includes(marker),
    );
    const isAvailable = Boolean(title) && !hasInactiveMarker;
    return {
      sourceId: 'kp',
      externalId,
      url: toAbsoluteKpUrl(url, externalId),
      title,
      description,
      imageUrls: [],
      isAvailable,
      raw: {
        source: 'dom_fallback',
        rsdPerEur,
        ...(!isAvailable ? { expiredReason: 'kp_unavailable' } : {}),
      },
    };
  }

  const parsedPrice = parsePrice({
    text: ad.priceText ?? ad.price ?? null,
    priceNumber: ad.priceNumber,
    currencyHint: ad.currencyAcronym || ad.currency || null,
    rsdPerEur,
  });

  const description = htmlToCleanText(ad.description);
  const imageUrls: string[] = [];
  const addImage = (img: string | undefined | null) => {
    if (img && !imageUrls.includes(img)) {
      imageUrls.push(img);
    }
  };

  if (Array.isArray(ad.photos) && ad.photos.length > 0) {
    for (const p of ad.photos) {
      addImage(p.original || p.fullscreen || p.thumbnail);
    }
  }
  if (Array.isArray(ad.photosBig) && ad.photosBig.length > 0) {
    for (const p of ad.photosBig) addImage(p);
  }
  if (imageUrls.length === 0) {
    addImage(ad.image || ad.smallImage);
  }

  // Extract warranty mention snippet if present in description
  let warrantyText: string | null = null;
  if (description) {
    const warrantyMatch = description.match(/[^\n.]*garancij[^\n.]*/i);
    if (warrantyMatch) {
      warrantyText = warrantyMatch[0].trim();
    }
  }

  const expiredReason =
    ad.isAdDeleted === true
      ? 'kp_deleted'
      : ad.isParked === true
        ? 'kp_parked'
        : undefined;

  return {
    sourceId: 'kp',
    externalId: String(ad.id ?? externalId),
    url: toAbsoluteKpUrl(ad.adUrl || url, String(ad.id ?? externalId)),
    title: (ad.formattedName || ad.name || '').replace(/\s+/g, ' ').trim() || null,
    description,
    priceRaw: parsedPrice.priceRaw,
    currency: parsedPrice.currency,
    priceEur: parsedPrice.priceEur,
    isNegotiable: parsedPrice.isNegotiable,
    conditionRaw: (ad.condition || ad.conditionId || '').trim() || null,
    location: (ad.location || '').trim() || null,
    seller: buildSellerFromKpAd(ad, true),
    imageUrls,
    warrantyText,
    isAvailable: !ad.isAdDeleted && !ad.isParked,
    raw: {
      priceText: ad.priceText ?? null,
      isPlaceholderPrice: parsedPrice.isPlaceholderPrice,
      isExchange: Boolean(ad.isExchange),
      isPriceFixed: Boolean(ad.isPriceFixed),
      postedRaw: ad.postedRaw ?? null,
      categoryId: ad.categoryId ?? null,
      groupId: ad.groupId ?? null,
      groupName: ad.groupName ?? null,
      viewCount: parseSerbianInteger(ad.viewCount),
      favoriteCount: parseSerbianInteger(ad.favoriteCount),
      adAttributes: ad.adAttributes ?? [],
      traderWarning: ad.user?.trader?.description ?? null,
      rsdPerEur,
      ...(expiredReason ? { expiredReason } : {}),
    },
  };
}

/**
 * Applies the newest-first category sweep cursor while ignoring out-of-order
 * sticky/promoted ads for the stop condition so a promoted listing from days
 * ago never truncates newer organic ads.
 */
export function applyCategorySweepCursor(
  pageCards: NormalizedCard[],
  lastSeenExternalId: string | null | undefined,
  alreadyCollectedIds: Set<string> = new Set(),
): { cards: NormalizedCard[]; reachedCursor: boolean } {
  const out: NormalizedCard[] = [];
  let reachedCursor = false;

  for (const card of pageCards) {
    if (!card.isPromoted && lastSeenExternalId && card.externalId === lastSeenExternalId) {
      reachedCursor = true;
      break;
    }

    if (lastSeenExternalId && card.externalId === lastSeenExternalId) {
      // Sticky promoted ad matches the cursor ID — skip emitting it, but do NOT stop sweeping!
      continue;
    }

    if (alreadyCollectedIds.has(card.externalId)) {
      continue;
    }
    alreadyCollectedIds.add(card.externalId);
    out.push(card);
  }

  return { cards: out, reachedCursor };
}
