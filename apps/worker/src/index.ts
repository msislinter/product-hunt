import { ensureEnvLoaded } from '@product-hunt/core';
import { closeDb, getDb } from '@product-hunt/db';
import { loadSourceRegistry } from './adapters.js';
import {
  createPgBoss,
  registerWorkerQueuesAndJobs,
} from './jobs/boss.js';
import { startTelegramBot } from './telegram/bot.js';
import { TelegramNotifier } from './telegram/notifier.js';

export * from './adapters.js';
export * from './jobs/boss.js';
export * from './jobs/digestJob.js';
export * from './jobs/healthCheckJob.js';
export * from './jobs/livenessSweepJob.js';
export * from './jobs/pollHuntJob.js';
export * from './jobs/reEvaluateJob.js';
export * from './telegram/bot.js';
export * from './telegram/callbacks.js';
export * from './telegram/notifier.js';

export async function startWorker(): Promise<{ stop: () => Promise<void> }> {
  ensureEnvLoaded();
  const db = getDb();
  const registry = await loadSourceRegistry();

  const telegram = await startTelegramBot({ db });
  const notifier = new TelegramNotifier({ bot: telegram.bot });

  const boss = createPgBoss();
  boss.on('error', (err) => {
    console.error('[worker:pg-boss] error:', err);
  });

  await boss.start();
  await registerWorkerQueuesAndJobs(boss, {
    db,
    registry,
    notifier,
  });

  console.info(
    `[worker] Started with ${registry.list().length} source adapter(s) (${registry.ids().join(', ') || 'none'}). Telegram: ${notifier.isConfigured() ? 'enabled' : 'disabled'}.`,
  );

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    console.info('[worker] Shutting down gracefully...');
    await telegram.stop();
    await boss.stop({ graceful: true, timeout: 10_000 });
    await closeDb();
    console.info('[worker] Shutdown complete.');
  };

  return { stop };
}

// Run when invoked directly via `node dist/index.js` or `tsx src/index.ts`
const isMainEntry =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  (process.argv[1].endsWith('/index.ts') || process.argv[1].endsWith('/index.js'));

if (isMainEntry) {
  startWorker()
    .then(({ stop }) => {
      const handleSignal = (signal: string) => {
        console.info(`[worker] Received ${signal}`);
        void stop().then(() => process.exit(0));
      };
      process.on('SIGINT', () => handleSignal('SIGINT'));
      process.on('SIGTERM', () => handleSignal('SIGTERM'));
    })
    .catch((err) => {
      console.error('[worker] Fatal startup error:', err);
      process.exit(1);
    });
}
