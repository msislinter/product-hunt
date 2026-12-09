import * as cheerio from 'cheerio';
import type { CheerioAPI } from 'cheerio';
import {
  isCloudflareChallenge,
  parsePrice,
  type NormalizedCard,
  type NormalizedCurrency,
  type NormalizedDetail,
  type SellerInfo,
} from '@product-hunt/source-sdk';

export const KLEINANZEIGEN_BASE_URL = 'https://www.kleinanzeigen.de';
export const KLEINANZEIGEN_SOURCE_ID = 'kleinanzeigen';
export const KLEINANZEIGEN_RESULTS_PER_PAGE = 25;

const BERLIN_TZ = 'Europe/Berlin';

export interface ParsedKleinanzeigenPrice {
  priceRaw: number | null;
  currency: NormalizedCurrency | null;
  priceEur: number | null;
  isNegotiable: boolean;
  isPlaceholderPrice: boolean;
  isFree: boolean;
  priceText: string | null;
}

export interface ParsedKleinanzeigenSearchPage {
  cards: NormalizedCard[];
  total: number;
  page: number;
  pages: number;
  isEmptyResult: boolean;
  /** False when the page has neither result cards, a result summary, nor a "no results" notice. */
  isRecognizedLayout: boolean;
  blockReason: string | null;
}

function cleanText(raw: string | undefined | null): string {
  return (raw ?? '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

export function toAbsoluteKleinanzeigenUrl(
  rawUrl: string | undefined | null,
  fallbackId?: string,
): string {
  if (!rawUrl) {
    return fallbackId ? `${KLEINANZEIGEN_BASE_URL}/s-anzeige/${fallbackId}` : KLEINANZEIGEN_BASE_URL;
  }
  if (rawUrl.startsWith('http://') || rawUrl.startsWith('https://')) {
    return rawUrl;
  }
  return `${KLEINANZEIGEN_BASE_URL}${rawUrl.startsWith('/') ? '' : '/'}${rawUrl}`;
}

/**
 * Parses Kleinanzeigen price labels ("1.990 €", "10 € VB", " VB", "Zu verschenken").
 * "VB" (Verhandlungsbasis) marks the price as negotiable; a bare "VB" carries no number.
 */
export function parseKleinanzeigenPrice(raw: string | undefined | null): ParsedKleinanzeigenPrice {
  const text = cleanText(raw);
  const none: ParsedKleinanzeigenPrice = {
    priceRaw: null,
    currency: null,
    priceEur: null,
    isNegotiable: false,
    isPlaceholderPrice: false,
    isFree: false,
    priceText: text || null,
  };
  if (!text) return none;

  if (/zu verschenken/i.test(text)) {
    return {
      ...none,
      priceRaw: 0,
      currency: 'EUR',
      priceEur: 0,
      isFree: true,
    };
  }

  const isNegotiable = /\bVB\b/.test(text) || /auf anfrage/i.test(text);
  const numericPart = text.replace(/\bVB\b/g, '').trim();
  if (!/\d/.test(numericPart)) {
    return { ...none, isNegotiable };
  }

  const parsed = parsePrice({ text: numericPart, currencyHint: 'EUR' });
  return {
    ...parsed,
    isNegotiable: isNegotiable || parsed.isNegotiable,
    isFree: false,
    priceText: text,
  };
}

function berlinParts(at: Date): { y: number; m: number; d: number; h: number; min: number; s: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: BERLIN_TZ,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(at);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((p) => p.type === type)?.value ?? '0');
  return { y: get('year'), m: get('month'), d: get('day'), h: get('hour'), min: get('minute'), s: get('second') };
}

function berlinWallTimeToDate(y: number, m: number, d: number, h = 0, min = 0): Date {
  const guess = Date.UTC(y, m - 1, d, h, min);
  const p = berlinParts(new Date(guess));
  const offsetMs = Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, p.s) - guess;
  return new Date(guess - offsetMs);
}

/**
 * Parses card/detail dates: "Heute, 08:40", "Gestern, 18:25", "07.12.2026".
 * Times are German local time (Europe/Berlin).
 */
export function parseKleinanzeigenDate(
  raw: string | undefined | null,
  now: Date = new Date(),
): Date | null {
  const text = cleanText(raw).toLowerCase();
  if (!text) return null;

  const relative = text.match(/^(heute|gestern)(?:,\s*(\d{1,2}):(\d{2}))?/);
  if (relative) {
    const today = berlinParts(now);
    const dayOffset = relative[1] === 'gestern' ? -1 : 0;
    const base = new Date(Date.UTC(today.y, today.m - 1, today.d + dayOffset));
    return berlinWallTimeToDate(
      base.getUTCFullYear(),
      base.getUTCMonth() + 1,
      base.getUTCDate(),
      relative[2] ? Number(relative[2]) : 0,
      relative[3] ? Number(relative[3]) : 0,
    );
  }

  const absolute = text.match(/(\d{1,2})\.(\d{1,2})\.(\d{4})/);
  if (absolute) {
    return berlinWallTimeToDate(Number(absolute[3]), Number(absolute[2]), Number(absolute[1]));
  }
  return null;
}

export function htmlToCleanText(html: string | undefined | null): string | null {
  if (!html) return null;
  const withBreaks = html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6])>/gi, '\n');
  const $ = cheerio.load(`<div>${withBreaks}</div>`);
  const text = $('div')
    .first()
    .text()
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return text.length > 0 ? text : null;
}

const CAPTCHA_SCRIPT_RE =
  /captcha-delivery\.com|datadome|google\.com\/recaptcha|recaptcha\/api\.js|hcaptcha\.com|challenges\.cloudflare\.com\/turnstile/i;
const CAPTCHA_WIDGET_RE = /class="[^"]*\b(g-recaptcha|h-captcha|cf-turnstile)\b/i;
const BLOCK_TITLE_RE =
  /<title[^>]*>[^<]*(zugriff verweigert|access denied|sicherheitsüberprüfung|sicherheitsabfrage|bist du ein mensch|are you a human|bot[- ]schutz|captcha)/i;

/**
 * Returns a reason string when the response is a block, challenge, or captcha page.
 * Regular Kleinanzeigen pages carry no captcha widgets, so any captcha marker means we were challenged.
 */
export function detectKleinanzeigenBlock(
  html: string,
  status = 200,
  headers: Record<string, string | string[] | undefined> = {},
): string | null {
  if (isCloudflareChallenge(status, headers, html)) return 'cloudflare_challenge';
  if (BLOCK_TITLE_RE.test(html)) return 'access_denied';
  if (CAPTCHA_SCRIPT_RE.test(html) || CAPTCHA_WIDGET_RE.test(html)) return 'captcha';
  if (status === 403 || status === 429) return `http_${status}`;
  return null;
}

function isTopAdCard(li: ReturnType<CheerioAPI>): boolean {
  if (li.length === 0) return false;
  const cls = li.attr('class') ?? '';
  if (/\b(is-topad|badge-topad)\b/.test(cls)) return true;
  // Top ads carry a corner badge <svg> rendered as a direct child of the card <li>, before the <article>.
  return li.children('svg').length > 0;
}

function buildCardSeller(article: ReturnType<CheerioAPI>): SellerInfo | null {
  const shopLink = article.find('a[href^="/pro/"]').first();
  if (shopLink.length === 0) return null;
  const titleAttr = shopLink.attr('title') ?? '';
  const name =
    cleanText(article.find('a[href^="/pro/"] span').first().text()) ||
    cleanText(titleAttr.replace(/^Zum shop\s+/i, '')) ||
    null;
  return {
    id: null,
    name,
    profileUrl: toAbsoluteKleinanzeigenUrl(shopLink.attr('href')),
    isShop: true,
  };
}

function readSummary($: CheerioAPI): string {
  const el = $('#srp-breadcrumb-summary, [id$="breadcrumb-summary"], [id$="adcrumb-summary"]').first();
  return cleanText(el.text());
}

function parseGermanInt(raw: string | undefined): number | null {
  if (!raw) return null;
  const digits = raw.replace(/[.\s]/g, '');
  return /^\d+$/.test(digits) ? Number.parseInt(digits, 10) : null;
}

export function parseKleinanzeigenSearchPage(
  html: string,
  options: { discoveredVia?: 'search' | 'category_sweep'; now?: Date; status?: number } = {},
): ParsedKleinanzeigenSearchPage {
  const discoveredVia = options.discoveredVia ?? 'search';
  const now = options.now ?? new Date();
  const blockReason = detectKleinanzeigenBlock(html, options.status ?? 200);
  const $ = cheerio.load(html);

  const summary = readSummary($);
  const isEmptyResult =
    /keine ergebnisse/i.test(summary) ||
    (!summary && /Es wurden keine Ergebnisse/i.test($('body').text()));

  const cardSelector =
    $('#srchrslt-adtable').length > 0 ? '#srchrslt-adtable article[data-adid]' : 'article[data-adid]';
  const seen = new Set<string>();
  const cards: NormalizedCard[] = [];

  $(cardSelector).each((_, el) => {
    const article = $(el);
    const externalId = (article.attr('data-adid') ?? '').trim();
    if (!/^\d+$/.test(externalId) || seen.has(externalId)) return;

    const titleLink = article.find('h3 a').first();
    const title = cleanText(titleLink.text() || article.find('h3').first().text());
    if (!title) return;

    const tags = article
      .find('span[data-dhl-promotion]')
      .map((__, t) => cleanText($(t).text()))
      .get()
      .filter((t) => t.length > 0);
    // Gesuche are buy requests, not offers.
    if (tags.some((t) => t.toLowerCase() === 'gesuch')) return;
    seen.add(externalId);

    const priceText = article.find('p[class*="text-title3"]').first().text();
    const price = parseKleinanzeigenPrice(priceText);
    const location =
      cleanText(article.find('svg[data-title="locationOutline"]').first().parent().find('span').first().text()) ||
      null;
    const dateText =
      cleanText(article.find('svg[data-title="calendarOutline"]').first().parent().find('span').first().text()) ||
      null;
    const thumbnailUrl = article.find('img').first().attr('src') ?? null;
    const href = article.attr('data-href') || titleLink.attr('href') || null;
    const snippet = cleanText(article.find('p[class*="text-onSurfaceSubdued"]').first().text()) || null;
    const isPromoted = isTopAdCard(article.closest('li'));

    cards.push({
      sourceId: KLEINANZEIGEN_SOURCE_ID,
      externalId,
      url: toAbsoluteKleinanzeigenUrl(href, externalId),
      title,
      priceRaw: price.priceRaw,
      currency: price.currency,
      priceEur: price.priceEur,
      isNegotiable: price.isNegotiable,
      conditionRaw: null,
      location,
      thumbnailUrl,
      seller: buildCardSeller(article),
      isPromoted,
      discoveredVia,
      postedAt: parseKleinanzeigenDate(dateText, now),
      raw: {
        priceText: price.priceText,
        isPlaceholderPrice: price.isPlaceholderPrice,
        isFree: price.isFree,
        postedRaw: dateText,
        descriptionSnippet: snippet,
        tags,
        shippingAvailable: tags.some((t) => /versand möglich/i.test(t)),
        directBuy: tags.some((t) => /direkt kaufen/i.test(t)),
      },
    });
  });

  const range = summary.match(/(\d[\d.]*)\s*-\s*(\d[\d.]*)\s+von\s+(\d[\d.]*)/);
  const start = parseGermanInt(range?.[1]) ?? 1;
  const total = isEmptyResult ? 0 : (parseGermanInt(range?.[3]) ?? cards.length);
  const page = Math.max(1, Math.floor((start - 1) / KLEINANZEIGEN_RESULTS_PER_PAGE) + 1);

  let maxLinkedPage = page;
  $('#srchrslt-pagination a[href], [id*="pagination"] a[href]').each((_, el) => {
    const m = ($(el).attr('href') ?? '').match(/\/seite:(\d+)\//);
    if (m?.[1]) maxLinkedPage = Math.max(maxLinkedPage, Number(m[1]));
  });

  return {
    cards,
    total,
    page,
    pages: isEmptyResult ? 0 : maxLinkedPage,
    isEmptyResult,
    isRecognizedLayout: cards.length > 0 || Boolean(range) || isEmptyResult,
    blockReason,
  };
}

const UNAVAILABLE_MARKERS = [
  'anzeige ist nicht mehr verfügbar',
  'anzeige wurde gelöscht',
  'anzeige ist nicht mehr online',
  'anzeige existiert nicht',
  'anzeige wurde deaktiviert',
];

function buildDetailSeller($: CheerioAPI, city: string | null): SellerInfo | null {
  const contact = $('#viewad-contact');
  const shopTitle = $('#viewad-bizteaser--title');
  const shopName = cleanText(shopTitle.text()) || null;
  const shopHref = shopTitle.find('a[href^="/pro/"]').attr('href') ?? $('a.bizteaser--logo').attr('href') ?? null;

  const nameEl = contact.find('.userprofile-vip').first();
  const contactName = cleanText(nameEl.find('a').first().text() || nameEl.text()) || null;

  const userIdHref = contact.find('a[href*="userId="]').first().attr('href') ?? '';
  const userId =
    userIdHref.match(/userId=(\d+)/)?.[1] ?? $('[data-user-id]').first().attr('data-user-id') ?? null;

  const details = contact
    .find('.userprofile-vip-details-text')
    .map((_, el) => cleanText($(el).text()))
    .get();
  const sellerTypeText = details.find((d) => /nutzer$/i.test(d)) ?? null;
  const memberSince =
    details.map((d) => d.match(/aktiv seit\s+(\d{1,2}\.\d{1,2}\.\d{4})/i)?.[1]).find(Boolean) ?? null;
  const badges = contact
    .find('.userbadge-tag')
    .map((_, el) => cleanText($(el).text()))
    .get()
    .filter((b) => b.length > 0);

  if (!shopName && !contactName && !userId) return null;

  const isCommercial = /gewerblich/i.test(sellerTypeText ?? '');
  const profileUrl = shopHref
    ? toAbsoluteKleinanzeigenUrl(shopHref)
    : userId
      ? `${KLEINANZEIGEN_BASE_URL}/s-bestandsliste.html?userId=${userId}`
      : null;

  return {
    id: userId,
    name: shopName ?? contactName,
    profileUrl,
    memberSince,
    isShop: Boolean(shopName) || isCommercial,
    city,
    raw: {
      sellerType: sellerTypeText,
      contactName,
      badges,
    },
  };
}

function collectDetailImages($: CheerioAPI): string[] {
  const urls: string[] = [];
  const seenPaths = new Set<string>();
  $('.galleryimage-element img, #viewad-image').each((_, el) => {
    const img = $(el);
    const src = img.attr('data-imgsrc') || img.attr('src') || '';
    if (!/\/prod-ads\/images\//.test(src)) return;
    const pathKey = src.split('?')[0] ?? src;
    if (seenPaths.has(pathKey)) return;
    seenPaths.add(pathKey);
    urls.push(src);
  });
  return urls;
}

export function parseKleinanzeigenDetailPage(
  html: string,
  url: string,
  externalId: string,
  options: { now?: Date } = {},
): NormalizedDetail {
  const now = options.now ?? new Date();
  const $ = cheerio.load(html);
  const absoluteUrl = toAbsoluteKleinanzeigenUrl(url, externalId);

  const titleEl = $('#viewad-title').first().clone();
  titleEl.find('.pvap-reserved-title').remove();
  const title = cleanText(titleEl.text()) || null;

  const bodyText = cleanText($('body').text()).toLowerCase();
  const hasUnavailableMarker = UNAVAILABLE_MARKERS.some((m) => bodyText.includes(m));
  const isExpiredFlag = /adExpired\s*[:=]\s*true/.test(html);
  const statusLabel =
    cleanText($('.pvap-reserved-title').not('.is-hidden').first().text()).toLowerCase() || null;
  const isGone = Boolean(statusLabel && /gelöscht|verkauft|verschenkt/.test(statusLabel));
  const isReserved = Boolean(statusLabel && statusLabel.includes('reserviert'));

  if (!title) {
    return {
      sourceId: KLEINANZEIGEN_SOURCE_ID,
      externalId,
      url: absoluteUrl,
      title: null,
      description: null,
      imageUrls: [],
      isAvailable: false,
      raw: { expiredReason: 'kleinanzeigen_unavailable' },
    };
  }

  const price = parseKleinanzeigenPrice($('#viewad-price').first().text());
  const shippingText = cleanText($('.boxedarticle--details--shipping').first().text()) || null;
  const location = cleanText($('#viewad-locality').first().text()) || null;
  const postedRaw = cleanText($('#viewad-extra-info span').first().text()) || null;

  const attributes: Record<string, string> = {};
  $('#viewad-details li.addetailslist--detail').each((_, el) => {
    const li = $(el);
    const value = cleanText(li.find('.addetailslist--detail--value').text());
    const labelEl = li.clone();
    labelEl.find('.addetailslist--detail--value').remove();
    const label = cleanText(labelEl.text());
    if (label && value) attributes[label] = value;
  });

  const description = htmlToCleanText($('#viewad-description-text').first().html());
  let warrantyText: string | null = null;
  if (description) {
    const warrantyMatch = description.match(/[^\n.]*(garantie|gewährleistung)[^\n.]*/i);
    if (warrantyMatch) warrantyText = warrantyMatch[0].trim();
  }

  const adIdOnPage = cleanText($('#viewad-ad-id-box li').eq(1).text()) || null;
  const expiredReason = isExpiredFlag
    ? 'kleinanzeigen_expired'
    : isGone
      ? 'kleinanzeigen_sold_or_deleted'
      : hasUnavailableMarker
        ? 'kleinanzeigen_unavailable'
        : undefined;

  return {
    sourceId: KLEINANZEIGEN_SOURCE_ID,
    externalId: adIdOnPage && /^\d+$/.test(adIdOnPage) ? adIdOnPage : externalId,
    url: absoluteUrl,
    title,
    description,
    priceRaw: price.priceRaw,
    currency: price.currency,
    priceEur: price.priceEur,
    isNegotiable: price.isNegotiable,
    conditionRaw: attributes['Zustand'] ?? null,
    location,
    seller: buildDetailSeller($, location),
    imageUrls: collectDetailImages($),
    warrantyText,
    isAvailable: !expiredReason,
    raw: {
      priceText: price.priceText,
      isPlaceholderPrice: price.isPlaceholderPrice,
      isFree: price.isFree,
      shippingText,
      postedRaw,
      postedAt: parseKleinanzeigenDate(postedRaw, now)?.toISOString() ?? null,
      attributes,
      isReserved,
      statusLabel,
      ...(expiredReason ? { expiredReason } : {}),
    },
  };
}

/**
 * Applies the newest-first category sweep cursor while ignoring out-of-order
 * top ads for the stop condition so a promoted listing from days ago never
 * truncates newer organic ads.
 */
export function applyCategorySweepCursor(
  pageCards: NormalizedCard[],
  lastSeenExternalId: string | null | undefined,
  alreadyCollectedIds: Set<string> = new Set(),
): { cards: NormalizedCard[]; reachedCursor: boolean } {
  const out: NormalizedCard[] = [];
  let reachedCursor = false;

  for (const card of pageCards) {
    if (lastSeenExternalId && card.externalId === lastSeenExternalId) {
      if (!card.isPromoted) {
        reachedCursor = true;
        break;
      }
      continue;
    }
    if (alreadyCollectedIds.has(card.externalId)) continue;
    alreadyCollectedIds.add(card.externalId);
    out.push(card);
  }

  return { cards: out, reachedCursor };
}
