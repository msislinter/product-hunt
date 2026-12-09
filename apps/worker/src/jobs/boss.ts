import type {
  DecisionClient,
  GenerativeClient,
  SourceRegistry,
} from '@product-hunt/core';
import { resolveDatabaseUrl, type Database } from '@product-hunt/db';
import { PgBoss, type Job } from 'pg-boss';
import type { Notifier } from '../telegram/notifier.js';
import { handleWeeklyDigestJob } from './digestJob.js';
import { handleHealthCheckJob } from './healthCheckJob.js';
import {
  handleLivenessSweepJob,
  type LivenessSweepJobPayload,
} from './livenessSweepJob.js';
import {
  handlePollHuntJob,
  type PollHuntJobPayload,
} from './pollHuntJob.js';
import {
  handleReEvaluateHuntJob,
  type ReEvaluateHuntJobPayload,
} from './reEvaluateJob.js';

export const LIVENESS_SWEEP_QUEUE = 'liveness-sweep' as const;

export const QUEUE_NAMES = {
  POLL_HUNT: 'poll-hunt',
  RE_EVALUATE_HUNT: 're-evaluate-hunt',
  WEEKLY_DIGEST: 'weekly-digest',
  HEALTH_CHECK: 'health-check',
  LIVENESS_SWEEP: LIVENESS_SWEEP_QUEUE,
} as const;

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];

export interface WorkerSchedulesConfig {
  pollCron?: string;
  healthCheckCron?: string;
  weeklyDigestCron?: string;
  livenessSweepCron?: string;
  timezone?: string;
}

export const DEFAULT_SCHEDULES: Required<WorkerSchedulesConfig> = {
  // Poll active hunts every 45 minutes
  pollCron: '*/45 * * * *',
  // Health check registered adapters every 6 hours
  healthCheckCron: '0 */6 * * *',
  // Weekly quiet digest every Sunday at 19:00 Europe/Belgrade
  weeklyDigestCron: '0 19 * * 0',
  // Liveness sweep for Top 10 & Saved listings every 3 hours
  livenessSweepCron: '0 */3 * * *',
  timezone: 'Europe/Belgrade',
};

export interface BossLike {
  createQueue(name: string, options?: Record<string, unknown>): Promise<void>;
  work<T = object>(
    name: string,
    options: Record<string, unknown>,
    handler: (jobs: Job<T>[]) => Promise<unknown>,
  ): Promise<string>;
  schedule(
    name: string,
    cron: string,
    data?: object | null,
    options?: Record<string, unknown>,
  ): Promise<void>;
}

export interface RegisterWorkerDeps {
  db: Database;
  registry: SourceRegistry;
  notifier?: Notifier;
  decisionClient?: DecisionClient;
  generativeClient?: GenerativeClient | null;
  schedules?: WorkerSchedulesConfig;
  logger?: Pick<Console, 'info' | 'warn' | 'error'>;
}

/**
 * Registers pg-boss v12 queues, array-based job workers, and recurring cron schedules.
 */
export async function registerWorkerQueuesAndJobs(
  boss: BossLike,
  deps: RegisterWorkerDeps,
): Promise<void> {
  const logger = deps.logger ?? console;
  const sched = { ...DEFAULT_SCHEDULES, ...deps.schedules };

  // pg-boss v12 requires queues to exist before calling work() / schedule() / send()
  await boss.createQueue(QUEUE_NAMES.POLL_HUNT, {
    retryLimit: 2,
    retryBackoff: true,
    retryDelay: 60,
  });
  await boss.createQueue(QUEUE_NAMES.RE_EVALUATE_HUNT, {
    retryLimit: 2,
    retryBackoff: true,
    retryDelay: 30,
  });
  await boss.createQueue(QUEUE_NAMES.WEEKLY_DIGEST, {
    retryLimit: 1,
    retryDelay: 120,
  });
  await boss.createQueue(QUEUE_NAMES.HEALTH_CHECK, {
    retryLimit: 1,
    retryDelay: 60,
  });
  await boss.createQueue(QUEUE_NAMES.LIVENESS_SWEEP, {
    retryLimit: 1,
    retryDelay: 120,
  });

  // Register array-based v12 workers (concurrency 1 for polite scraping)
  await boss.work<PollHuntJobPayload>(
    QUEUE_NAMES.POLL_HUNT,
    { batchSize: 1, localConcurrency: 1 },
    async (jobs) => {
      for (const job of jobs) {
        logger.info(`[worker] Running ${QUEUE_NAMES.POLL_HUNT} job ${job.id}`);
        await handlePollHuntJob(job.data ?? {}, {
          db: deps.db,
          registry: deps.registry,
          notifier: deps.notifier,
          decisionClient: deps.decisionClient,
          generativeClient: deps.generativeClient,
          logger,
        });
      }
    },
  );

  await boss.work<ReEvaluateHuntJobPayload>(
    QUEUE_NAMES.RE_EVALUATE_HUNT,
    { batchSize: 1, localConcurrency: 1 },
    async (jobs) => {
      for (const job of jobs) {
        if (!job.data?.huntId) continue;
        logger.info(
          `[worker] Running ${QUEUE_NAMES.RE_EVALUATE_HUNT} for hunt ${job.data.huntId}`,
        );
        await handleReEvaluateHuntJob(job.data, {
          db: deps.db,
          decisionClient: deps.decisionClient,
          generativeClient: deps.generativeClient,
        });
      }
    },
  );

  await boss.work<Record<string, never>>(
    QUEUE_NAMES.WEEKLY_DIGEST,
    { batchSize: 1, localConcurrency: 1 },
    async (jobs) => {
      for (const job of jobs) {
        logger.info(`[worker] Running ${QUEUE_NAMES.WEEKLY_DIGEST} job ${job.id}`);
        await handleWeeklyDigestJob({
          db: deps.db,
          notifier: deps.notifier,
        });
      }
    },
  );

  await boss.work<Record<string, never>>(
    QUEUE_NAMES.HEALTH_CHECK,
    { batchSize: 1, localConcurrency: 1 },
    async (jobs) => {
      for (const job of jobs) {
        logger.info(`[worker] Running ${QUEUE_NAMES.HEALTH_CHECK} job ${job.id}`);
        await handleHealthCheckJob({
          db: deps.db,
          registry: deps.registry,
          notifier: deps.notifier,
          logger,
        });
      }
    },
  );

  await boss.work<LivenessSweepJobPayload>(
    QUEUE_NAMES.LIVENESS_SWEEP,
    { batchSize: 1, localConcurrency: 1 },
    async (jobs) => {
      for (const job of jobs) {
        logger.info(`[worker] Running ${QUEUE_NAMES.LIVENESS_SWEEP} job ${job.id}`);
        await handleLivenessSweepJob(job.data ?? {}, {
          db: deps.db,
          registry: deps.registry,
          notifier: deps.notifier,
          logger,
        });
      }
    },
  );

  // Register recurring cron schedules
  await boss.schedule(
    QUEUE_NAMES.POLL_HUNT,
    sched.pollCron,
    { mode: 'steady' },
    { key: 'default-poll', tz: sched.timezone, missed: 'skip' },
  );
  await boss.schedule(
    QUEUE_NAMES.HEALTH_CHECK,
    sched.healthCheckCron,
    {},
    { key: 'default-health', tz: sched.timezone, missed: 'skip' },
  );
  await boss.schedule(
    QUEUE_NAMES.WEEKLY_DIGEST,
    sched.weeklyDigestCron,
    {},
    { key: 'default-digest', tz: sched.timezone, missed: 'skip' },
  );
  await boss.schedule(
    QUEUE_NAMES.LIVENESS_SWEEP,
    sched.livenessSweepCron,
    {},
    { key: 'default-liveness-sweep', tz: sched.timezone, missed: 'skip' },
  );
}

export function createPgBoss(databaseUrl?: string): PgBoss {
  const connectionString = resolveDatabaseUrl(databaseUrl);
  return new PgBoss({
    connectionString,
    schema: 'pgboss',
  });
}
