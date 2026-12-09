import { applyOfferFeedback } from '@product-hunt/core';
import {
  getOfferById,
  listHunts,
  updateOffer,
  type Database,
} from '@product-hunt/db';
import { Bot } from 'grammy';
import { parseTelegramCallback } from './callbacks.js';
import {
  buildDealAlertKeyboard,
  buildRejectReasonKeyboard,
  escapeHtml,
} from './notifier.js';

export interface TelegramBotHandle {
  bot: Bot | null;
  started: boolean;
  stop: () => Promise<void>;
}

export interface CreateTelegramBotOptions {
  db: Database;
  botToken?: string;
  logger?: Pick<Console, 'info' | 'warn' | 'error'>;
}

/**
 * Configures a grammY Bot with `/status` and inline `[Save]` / `[Not Good]` callback handlers.
 * Returns `null` when TELEGRAM_BOT_TOKEN is unset so the worker runs cleanly without Telegram.
 */
export function createTelegramBot(
  options: CreateTelegramBotOptions,
): Bot | null {
  const token = (options.botToken ?? process.env.TELEGRAM_BOT_TOKEN ?? '').trim();
  const logger = options.logger ?? console;

  if (!token) {
    logger.warn(
      '[worker:telegram] TELEGRAM_BOT_TOKEN is not set — Telegram bot & alerts disabled.',
    );
    return null;
  }

  const bot = new Bot(token);

  bot.command('start', async (ctx) => {
    await ctx.reply(
      `Product Hunt connected. Your chat ID is <code>${ctx.chat.id}</code>.`,
      { parse_mode: 'HTML' },
    );
  });

  bot.command('status', async (ctx) => {
    const activeHunts = await listHunts(options.db, { statuses: ['active'] });
    if (activeHunts.length === 0) {
      await ctx.reply('Product Hunt is running. No active hunts right now.');
      return;
    }
    const lines = [
      `<b>Product Hunt Active Hunts (${activeHunts.length})</b>`,
      ...activeHunts.map(
        (h) => `• ${escapeHtml(h.title)} (<code>${escapeHtml(h.searchDepth)}</code>)`,
      ),
    ];
    await ctx.reply(lines.join('\n'), { parse_mode: 'HTML' });
  });

  bot.on('callback_query:data', async (ctx) => {
    const parsed = parseTelegramCallback(ctx.callbackQuery.data);
    if (!parsed) {
      await ctx.answerCallbackQuery({ text: 'Unknown action.' });
      return;
    }

    try {
      if (parsed.type === 'save') {
        const offer = await getOfferById(options.db, parsed.offerId);
        if (!offer) {
          await ctx.answerCallbackQuery({ text: 'Offer no longer exists.' });
          return;
        }
        await updateOffer(options.db, offer.id, { status: 'saved' });
        await ctx.answerCallbackQuery({ text: 'Saved to your shortlist!' });
        await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
        return;
      }

      if (parsed.type === 'reject_menu') {
        await ctx.answerCallbackQuery({ text: 'Select rejection reason' });
        await ctx.editMessageReplyMarkup({
          reply_markup: buildRejectReasonKeyboard(parsed.offerId),
        });
        return;
      }

      if (parsed.type === 'reject_cancel') {
        const offer = await getOfferById(options.db, parsed.offerId);
        await ctx.answerCallbackQuery({ text: 'Cancelled' });
        if (offer) {
          await ctx.editMessageReplyMarkup({
            reply_markup: buildDealAlertKeyboard(offer),
          });
        }
        return;
      }

      if (parsed.type === 'reject_confirm') {
        const result = await applyOfferFeedback({
          db: options.db,
          offerId: parsed.offerId,
          scope: parsed.scope,
          reasonCode: `telegram_${parsed.scope}`,
        });

        const label =
          parsed.scope === 'listing_only'
            ? 'Hidden & fingerprint suppressed'
            : parsed.scope === 'tighten_target'
              ? `Hidden & tightened target${result.updatedTarget?.maxBudgetEur ? ` (€${result.updatedTarget.maxBudgetEur} max)` : ''}`
              : parsed.scope === 'drop_target'
                ? 'Hidden & stopped tracking this model'
                : 'Hidden & learned rule saved';

        await ctx.answerCallbackQuery({ text: label });
        await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
      }
    } catch (err) {
      logger.error('[worker:telegram] callback error:', err);
      await ctx
        .answerCallbackQuery({ text: 'Action failed. Check worker logs.' })
        .catch(() => {});
    }
  });

  bot.catch((err) => {
    logger.error('[worker:telegram] bot error:', err.error);
  });

  return bot;
}

export async function startTelegramBot(
  options: CreateTelegramBotOptions,
): Promise<TelegramBotHandle> {
  const bot = createTelegramBot(options);
  if (!bot) {
    return {
      bot: null,
      started: false,
      stop: async () => {},
    };
  }

  const logger = options.logger ?? console;
  // Launch long-polling without blocking worker startup
  void bot
    .start({
      onStart: (botInfo) => {
        logger.info(`[worker:telegram] Bot @${botInfo.username} listening.`);
      },
    })
    .catch((err) => {
      logger.error('[worker:telegram] Polling stopped with error:', err);
    });

  return {
    bot,
    started: true,
    stop: async () => {
      await bot.stop();
    },
  };
}
