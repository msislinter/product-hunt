import type {
  AdapterHealth,
  AlertCandidate,
  ExpiredOfferEvent,
  LivenessPriceDropEvent,
} from '@product-hunt/core';
import type { Hunt, Offer } from '@product-hunt/db';
import { Bot, InlineKeyboard } from 'grammy';
import {
  encodeRejectCancelCallback,
  encodeRejectMenuCallback,
  encodeRejectScopeCallback,
  encodeSaveCallback,
} from './callbacks.js';

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatRoleBadge(role: string | undefined, isHiddenGem: boolean): string {
  const parts: string[] = [];
  if (role === 'stretch') parts.push('STRETCH UPGRADE');
  else if (role === 'alternative') parts.push('ALTERNATIVE');
  else if (role === 'discovery') parts.push('DISCOVERY');
  else parts.push('PRIMARY');
  if (isHiddenGem) parts.push('HIDDEN GEM');
  return parts.join(' | ');
}

function formatPriceLine(offer: Offer, refMsrpEur: number | null): string {
  const eurStr =
    offer.priceEur !== null ? `€${Math.round(offer.priceEur)}` : 'Unpriced';
  const rawPart =
    offer.currency &&
    offer.currency.toUpperCase() !== 'EUR' &&
    offer.priceRaw !== null
      ? ` (${Math.round(offer.priceRaw).toLocaleString('en-US')} ${offer.currency.toUpperCase()})`
      : '';

  let deltaPart = '';
  if (offer.priceEur !== null && refMsrpEur && refMsrpEur > 0) {
    const pct = Math.round(((offer.priceEur - refMsrpEur) / refMsrpEur) * 100);
    deltaPart = ` · <b>${pct > 0 ? '+' : ''}${pct}%</b> vs €${Math.round(refMsrpEur)} MSRP`;
  }
  return `<b>${eurStr}</b>${escapeHtml(rawPart)}${deltaPart}`;
}

export function buildDealAlertKeyboard(offer: Pick<Offer, 'id' | 'url'>): InlineKeyboard {
  const kb = new InlineKeyboard();
  if (offer.url) {
    kb.url('Open Ad', offer.url);
  }
  kb.text('Save', encodeSaveCallback(offer.id)).text(
    'Not Good',
    encodeRejectMenuCallback(offer.id),
  );
  return kb;
}

export function buildRejectReasonKeyboard(offerId: string): InlineKeyboard {
  return new InlineKeyboard()
    .text('This listing', encodeRejectScopeCallback('listing_only', offerId))
    .text('Tighten model', encodeRejectScopeCallback('tighten_target', offerId))
    .row()
    .text('Drop model', encodeRejectScopeCallback('drop_target', offerId))
    .text('Cancel', encodeRejectCancelCallback(offerId));
}

/**
 * Formats a rich Telegram HTML alert message for a Top 5 deal candidate.
 */
export function formatDealAlertMessage(candidate: AlertCandidate): string {
  const { hunt, target, offer, rank, gate } = candidate;
  const refMsrp = target?.referencePriceEur ?? hunt.referencePriceEur ?? null;
  const score = Math.round(offer.huntUtilityScore ?? offer.modelDealScore ?? 0);
  const badge = formatRoleBadge(target?.role, offer.isHiddenGem);

  const triggerText =
    gate.triggerKind === 'price_drop' && gate.priceDropPct
      ? `Price dropped -${gate.priceDropPct}%`
      : gate.triggerKind === 'moved_up'
        ? `Moved up to #${rank}`
        : `New #${rank} in Top 5`;

  const lines: string[] = [
    `<b>#${rank} Deal Alert · ${escapeHtml(hunt.title)}</b>`,
    `<code>${escapeHtml(badge)}</code> · <b>${score}/100</b> · ${escapeHtml(triggerText)}`,
    '',
    `<b>${escapeHtml(offer.title)}</b>`,
    `${formatPriceLine(offer, refMsrp)} · ${escapeHtml(offer.sourceId.toUpperCase())}`,
  ];

  const metaParts: string[] = [];
  if (offer.conditionRaw) metaParts.push(offer.conditionRaw);
  if (offer.location) metaParts.push(offer.location);
  if (offer.sellerJson) {
    const pos = offer.sellerJson.positiveReviews;
    const neg = offer.sellerJson.negativeReviews;
    if (typeof pos === 'number' || typeof neg === 'number') {
      metaParts.push(`Seller: ${pos ?? 0}+ / ${neg ?? 0}-`);
    } else if (offer.sellerJson.name) {
      metaParts.push(`Seller: ${offer.sellerJson.name}`);
    }
  }
  if (metaParts.length > 0) {
    lines.push(escapeHtml(metaParts.join(' · ')));
  }

  if (offer.verdictSummary) {
    lines.push('', escapeHtml(offer.verdictSummary));
  }

  const pros = offer.verdictProsJson ?? [];
  const cons = offer.verdictConsJson ?? [];
  if (pros.length > 0) {
    lines.push('', `<b>Pros:</b> ${escapeHtml(pros.join(' · '))}`);
  }
  if (cons.length > 0) {
    lines.push(`<b>Cons:</b> ${escapeHtml(cons.join(' · '))}`);
  }

  return lines.join('\n');
}

export interface HuntDigestSummary {
  hunt: Hunt;
  topOffer: Offer | null;
  median60dEur: number | null;
  newOffers7d: number;
  inspected7d: number;
}

export function formatWeeklyDigestMessage(summaries: HuntDigestSummary[]): string {
  if (summaries.length === 0) {
    return '<b>Product Hunt Weekly Digest</b>\n\nNo active hunts right now.';
  }

  const lines: string[] = ['<b>Product Hunt Weekly Quiet Digest</b>', ''];
  for (const s of summaries) {
    lines.push(`<b>${escapeHtml(s.hunt.title)}</b>`);
    if (s.topOffer && s.topOffer.priceEur !== null) {
      const score = Math.round(
        s.topOffer.huntUtilityScore ?? s.topOffer.modelDealScore ?? 0,
      );
      lines.push(
        `  Best #1: €${Math.round(s.topOffer.priceEur)} (${score}/100) — ${escapeHtml(s.topOffer.title.slice(0, 60))}`,
      );
    } else {
      lines.push('  Best #1: No qualifying deal yet');
    }
    const medPart =
      s.median60dEur !== null ? `60d median €${Math.round(s.median60dEur)}` : 'no median yet';
    lines.push(
      `  Last 7d: ${s.newOffers7d} discovered · ${s.inspected7d} inspected · ${medPart}`,
    );
    lines.push('');
  }
  return lines.join('\n').trim();
}

export function formatHealthAlertMessage(unhealthy: AdapterHealth[]): string {
  const lines = ['<b>Product Hunt Source Health Warning</b>', ''];
  for (const h of unhealthy) {
    lines.push(
      `• <b>${escapeHtml(h.sourceId.toUpperCase())}</b>: <code>${escapeHtml(h.status.toUpperCase())}</code> (${h.latencyMs}ms)${h.message ? ` — ${escapeHtml(h.message)}` : ''}`,
    );
  }
  return lines.join('\n');
}

export function formatSavedPriceDropMessage(
  event: LivenessPriceDropEvent,
): string {
  const tag = event.wasSaved ? 'SAVED LISTING' : 'TOP 5 LISTING';
  const prev = Math.round(event.previousPriceEur);
  const next = Math.round(event.newPriceEur);
  const score =
    event.offer.huntUtilityScore !== null
      ? ` · <b>${Math.round(event.offer.huntUtilityScore)}/100</b>`
      : '';
  const lines = [
    `<b>Price Drop Alert · ${escapeHtml(event.huntTitle)}</b>`,
    `<code>${tag}</code> · <b>-${event.dropPct}%</b>${score}`,
    '',
    `<b>${escapeHtml(event.offer.title)}</b>`,
    `€${prev} → <b>€${next}</b> · ${escapeHtml(event.offer.sourceId.toUpperCase())}`,
  ];
  if (event.offer.location) {
    lines.push(escapeHtml(event.offer.location));
  }
  return lines.join('\n');
}

export function formatSavedExpiredMessage(event: ExpiredOfferEvent): string {
  const priceText =
    event.offer.priceEur !== null
      ? `€${Math.round(event.offer.priceEur)}`
      : 'Unpriced';
  const lines = [
    `<b>Saved Listing Sold / Expired · ${escapeHtml(event.huntTitle)}</b>`,
    `<code>${escapeHtml(event.expiredReason.toUpperCase())}</code>`,
    '',
    `<b>${escapeHtml(event.offer.title)}</b>`,
    `${priceText} · ${escapeHtml(event.offer.sourceId.toUpperCase())}`,
  ];
  return lines.join('\n');
}

export interface Notifier {
  isConfigured(): boolean;
  sendDealAlert(candidate: AlertCandidate): Promise<boolean>;
  sendWeeklyDigest(summaries: HuntDigestSummary[]): Promise<boolean>;
  sendHealthAlert(unhealthy: AdapterHealth[]): Promise<boolean>;
  sendSavedPriceDropAlert?(event: LivenessPriceDropEvent): Promise<boolean>;
  sendSavedExpiredAlert?(event: ExpiredOfferEvent): Promise<boolean>;
}

export class TelegramNotifier implements Notifier {
  private readonly bot: Bot | null;
  private readonly chatId: string | null;

  constructor(options?: { bot?: Bot | null; botToken?: string; chatId?: string }) {
    const token = options?.botToken ?? process.env.TELEGRAM_BOT_TOKEN;
    const chatId = options?.chatId ?? process.env.TELEGRAM_CHAT_ID;
    this.chatId = chatId && chatId.trim().length > 0 ? chatId.trim() : null;
    if (options?.bot) {
      this.bot = options.bot;
    } else if (token && token.trim().length > 0) {
      this.bot = new Bot(token.trim());
    } else {
      this.bot = null;
    }
  }

  isConfigured(): boolean {
    return this.bot !== null && this.chatId !== null;
  }

  async sendDealAlert(candidate: AlertCandidate): Promise<boolean> {
    if (!this.bot || !this.chatId) return false;
    const text = formatDealAlertMessage(candidate);
    const reply_markup = buildDealAlertKeyboard(candidate.offer);
    await this.bot.api.sendMessage(this.chatId, text, {
      parse_mode: 'HTML',
      reply_markup,
      link_preview_options: { is_disabled: false },
    });
    return true;
  }

  async sendWeeklyDigest(summaries: HuntDigestSummary[]): Promise<boolean> {
    if (!this.bot || !this.chatId) return false;
    const text = formatWeeklyDigestMessage(summaries);
    await this.bot.api.sendMessage(this.chatId, text, {
      parse_mode: 'HTML',
    });
    return true;
  }

  async sendHealthAlert(unhealthy: AdapterHealth[]): Promise<boolean> {
    if (!this.bot || !this.chatId || unhealthy.length === 0) return false;
    const text = formatHealthAlertMessage(unhealthy);
    await this.bot.api.sendMessage(this.chatId, text, {
      parse_mode: 'HTML',
    });
    return true;
  }

  async sendSavedPriceDropAlert(
    event: LivenessPriceDropEvent,
  ): Promise<boolean> {
    if (!this.bot || !this.chatId) return false;
    const text = formatSavedPriceDropMessage(event);
    const kb = new InlineKeyboard();
    if (event.offer.url) {
      kb.url('Open Ad', event.offer.url);
    }
    await this.bot.api.sendMessage(this.chatId, text, {
      parse_mode: 'HTML',
      ...(event.offer.url ? { reply_markup: kb } : {}),
    });
    return true;
  }

  async sendSavedExpiredAlert(event: ExpiredOfferEvent): Promise<boolean> {
    if (!this.bot || !this.chatId) return false;
    const text = formatSavedExpiredMessage(event);
    await this.bot.api.sendMessage(this.chatId, text, {
      parse_mode: 'HTML',
    });
    return true;
  }
}
