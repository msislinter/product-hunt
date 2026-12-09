import {
  runLivenessSweep,
  type LivenessSweepResult,
  type SourceRegistry,
} from '@product-hunt/core';
import type { Database } from '@product-hunt/db';
import type { Notifier } from '../telegram/notifier.js';

export interface LivenessSweepJobPayload {
  huntId?: string;
  topLimit?: number;
  maxAgeMinutes?: number;
}

export interface LivenessSweepJobDeps {
  db: Database;
  registry: SourceRegistry;
  notifier?: Notifier;
  logger?: Pick<Console, 'info' | 'warn' | 'error'>;
}

export async function handleLivenessSweepJob(
  payload: LivenessSweepJobPayload,
  deps: LivenessSweepJobDeps,
): Promise<LivenessSweepResult> {
  const logger = deps.logger ?? console;
  const adapters = deps.registry.list();

  if (adapters.length === 0) {
    logger.warn(
      '[worker:liveness-sweep] No source adapters registered; skipping sweep.',
    );
    return {
      huntsChecked: 0,
      offersChecked: 0,
      expiredOffers: [],
      priceDrops: [],
      savedPriceDropAlerts: [],
      promotedOffers: [],
      errors: [],
    };
  }

  const result = await runLivenessSweep({
    db: deps.db,
    huntId: payload.huntId,
    adapters,
    topLimit: payload.topLimit ?? 10,
    maxAgeMinutes: payload.maxAgeMinutes ?? 0,
  });

  if (deps.notifier?.isConfigured()) {
    for (const drop of result.savedPriceDropAlerts) {
      try {
        await deps.notifier.sendSavedPriceDropAlert?.(drop);
      } catch (err) {
        logger.error(
          `[worker:liveness-sweep] Failed to send saved price-drop alert for offer ${drop.offer.id}:`,
          err,
        );
      }
    }

    for (const exp of result.expiredOffers) {
      if (!exp.wasSaved) continue;
      try {
        await deps.notifier.sendSavedExpiredAlert?.(exp);
      } catch (err) {
        logger.error(
          `[worker:liveness-sweep] Failed to send saved expired alert for offer ${exp.offer.id}:`,
          err,
        );
      }
    }
  }

  logger.info(
    `[worker:liveness-sweep] Checked ${result.offersChecked} offers across ${result.huntsChecked} hunt(s): ${result.expiredOffers.length} expired, ${result.priceDrops.length} price drop(s), ${result.promotedOffers.length} promoted, ${result.errors.length} error(s).`,
  );

  return result;
}
