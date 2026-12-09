import type { FeedbackScope } from '@product-hunt/db';

export type TelegramCallbackAction =
  | { type: 'save'; offerId: string }
  | { type: 'reject_menu'; offerId: string }
  | { type: 'reject_confirm'; scope: FeedbackScope; offerId: string }
  | { type: 'reject_cancel'; offerId: string };

const SCOPE_TO_CODE: Record<FeedbackScope, string> = {
  listing_only: 'list',
  tighten_target: 'tght',
  drop_target: 'drop',
  general_rule: 'rule',
};

const CODE_TO_SCOPE: Record<string, FeedbackScope> = {
  list: 'listing_only',
  tght: 'tighten_target',
  drop: 'drop_target',
  rule: 'general_rule',
};

const MAX_CALLBACK_BYTES = 64;

function assertWithinTelegramLimit(data: string): string {
  const bytes = Buffer.byteLength(data, 'utf8');
  if (bytes > MAX_CALLBACK_BYTES) {
    throw new Error(
      `Telegram callback_data exceeds 64 bytes (${bytes} bytes): ${data}`,
    );
  }
  return data;
}

export function encodeSaveCallback(offerId: string): string {
  return assertWithinTelegramLimit(`save:${offerId}`);
}

export function encodeRejectMenuCallback(offerId: string): string {
  return assertWithinTelegramLimit(`reject:${offerId}`);
}

export function encodeRejectScopeCallback(
  scope: FeedbackScope,
  offerId: string,
): string {
  const code = SCOPE_TO_CODE[scope];
  return assertWithinTelegramLimit(`rej:${code}:${offerId}`);
}

export function encodeRejectCancelCallback(offerId: string): string {
  return assertWithinTelegramLimit(`rej:canc:${offerId}`);
}

export function parseTelegramCallback(
  data: string,
): TelegramCallbackAction | null {
  if (!data || typeof data !== 'string') return null;

  if (data.startsWith('save:')) {
    const offerId = data.slice(5).trim();
    return offerId ? { type: 'save', offerId } : null;
  }

  if (data.startsWith('reject:')) {
    const offerId = data.slice(7).trim();
    return offerId ? { type: 'reject_menu', offerId } : null;
  }

  if (data.startsWith('rej:')) {
    const parts = data.split(':');
    const code = parts[1];
    const offerId = parts.slice(2).join(':').trim();
    if (!code || !offerId) return null;
    if (code === 'canc') {
      return { type: 'reject_cancel', offerId };
    }
    const scope = CODE_TO_SCOPE[code];
    if (!scope) return null;
    return { type: 'reject_confirm', scope, offerId };
  }

  return null;
}
