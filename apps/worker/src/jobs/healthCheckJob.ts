import type { AdapterHealth, SourceRegistry } from '@product-hunt/core';
import {
  finishSourceRun,
  startSourceRun,
  type Database,
} from '@product-hunt/db';
import type { Notifier } from '../telegram/notifier.js';

export interface HealthCheckJobDeps {
  db: Database;
  registry: SourceRegistry;
  notifier?: Notifier;
  logger?: Pick<Console, 'info' | 'warn' | 'error'>;
}

export async function handleHealthCheckJob(
  deps: HealthCheckJobDeps,
): Promise<AdapterHealth[]> {
  const logger = deps.logger ?? console;
  const adapters = deps.registry.list();
  const results: AdapterHealth[] = [];
  const unhealthy: AdapterHealth[] = [];

  for (const adapter of adapters) {
    const run = await startSourceRun(deps.db, {
      sourceId: adapter.id,
      huntId: null,
      runType: 'health_check',
    });

    const start = Date.now();
    try {
      const health = await adapter.healthCheck();
      results.push(health);

      const runStatus =
        health.status === 'healthy'
          ? 'success'
          : health.status === 'degraded'
            ? 'degraded'
            : 'failed';

      await finishSourceRun(deps.db, run.id, {
        status: runStatus,
        errorMessage: health.ok ? null : health.message ?? `Adapter ${health.status}`,
      });

      if (!health.ok || health.status !== 'healthy') {
        unhealthy.push(health);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const failedHealth: AdapterHealth = {
        sourceId: adapter.id,
        ok: false,
        status: 'down',
        latencyMs: Date.now() - start,
        message,
        checkedAt: new Date(),
      };
      results.push(failedHealth);
      unhealthy.push(failedHealth);

      await finishSourceRun(deps.db, run.id, {
        status: 'failed',
        errorMessage: message,
      });
      logger.error(`[worker:health-check] ${adapter.id} failed:`, err);
    }
  }

  if (unhealthy.length > 0 && deps.notifier?.isConfigured()) {
    await deps.notifier.sendHealthAlert(unhealthy);
  }

  return results;
}
