import { getHuntLeaderboard } from '@product-hunt/core';
import { listHunts, listOffersByHunt, type Database } from '@product-hunt/db';
import type { HuntDigestSummary, Notifier } from '../telegram/notifier.js';

export interface WeeklyDigestJobDeps {
  db: Database;
  notifier?: Notifier;
  now?: Date;
}

function median(nums: number[]): number | null {
  if (nums.length === 0) return null;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? null;
  return Math.round((((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2) * 100) / 100;
}

export async function handleWeeklyDigestJob(
  deps: WeeklyDigestJobDeps,
): Promise<HuntDigestSummary[]> {
  const now = deps.now ?? new Date();
  const cutoff7d = now.getTime() - 7 * 24 * 60 * 60 * 1000;
  const cutoff60d = now.getTime() - 60 * 24 * 60 * 60 * 1000;

  const activeHunts = await listHunts(deps.db, { statuses: ['active'] });
  const summaries: HuntDigestSummary[] = [];

  for (const hunt of activeHunts) {
    const [top, offers] = await Promise.all([
      getHuntLeaderboard(deps.db, hunt.id, 1),
      listOffersByHunt(deps.db, hunt.id),
    ]);

    const prices60d = offers
      .filter(
        (o) =>
          o.priceEur !== null &&
          o.priceEur > 2 &&
          o.status !== 'rejected_by_user' &&
          o.status !== 'triaged_skip' &&
          o.lastSeenAt.getTime() >= cutoff60d,
      )
      .map((o) => o.priceEur as number);

    const newOffers7d = offers.filter(
      (o) => o.firstSeenAt.getTime() >= cutoff7d,
    ).length;
    const inspected7d = offers.filter(
      (o) => o.isDeepFetched && o.updatedAt.getTime() >= cutoff7d,
    ).length;

    summaries.push({
      hunt,
      topOffer: top[0] ?? null,
      median60dEur: median(prices60d),
      newOffers7d,
      inspected7d,
    });
  }

  if (deps.notifier?.isConfigured() && summaries.length > 0) {
    await deps.notifier.sendWeeklyDigest(summaries);
  }

  return summaries;
}
