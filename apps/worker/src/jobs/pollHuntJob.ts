import {
  runHuntScan,
  type DecisionClient,
  type GenerativeClient,
  type RunHuntScanResult,
  type SourceRegistry,
} from '@product-hunt/core';
import { listHunts, type Database } from '@product-hunt/db';
import type { Notifier } from '../telegram/notifier.js';

export interface PollHuntJobPayload {
  huntId?: string;
  sourceIds?: string[];
  mode?: 'steady' | 'baseline';
}

export interface PollHuntJobDeps {
  db: Database;
  registry: SourceRegistry;
  notifier?: Notifier;
  decisionClient?: DecisionClient;
  generativeClient?: GenerativeClient | null;
  logger?: Pick<Console, 'info' | 'warn' | 'error'>;
}

export async function handlePollHuntJob(
  payload: PollHuntJobPayload,
  deps: PollHuntJobDeps,
): Promise<RunHuntScanResult[]> {
  const logger = deps.logger ?? console;
  const adapters =
    payload.sourceIds && payload.sourceIds.length > 0
      ? payload.sourceIds
          .map((id) => deps.registry.get(id))
          .filter((a): a is NonNullable<typeof a> => Boolean(a))
      : deps.registry.list();

  if (adapters.length === 0) {
    logger.warn('[worker:poll-hunt] No source adapters registered; skipping scan.');
    return [];
  }

  const huntIds = payload.huntId
    ? [payload.huntId]
    : (await listHunts(deps.db, { statuses: ['active'] })).map((h) => h.id);

  const results: RunHuntScanResult[] = [];

  for (const huntId of huntIds) {
    try {
      const scanRes = await runHuntScan({
        db: deps.db,
        huntId,
        adapters,
        sourceIds: payload.sourceIds ?? null,
        mode: payload.mode ?? 'steady',
        decisionClient: deps.decisionClient,
        generativeClient: deps.generativeClient,
      });

      results.push(scanRes);

      if (deps.notifier?.isConfigured() && scanRes.alertCandidates.length > 0) {
        for (const candidate of scanRes.alertCandidates) {
          try {
            await deps.notifier.sendDealAlert(candidate);
          } catch (err) {
            logger.error(
              `[worker:poll-hunt] Failed to send Telegram alert for offer ${candidate.offer.id}:`,
              err,
            );
          }
        }
      }
    } catch (err) {
      logger.error(`[worker:poll-hunt] Scan failed for hunt ${huntId}:`, err);
    }
  }

  return results;
}
