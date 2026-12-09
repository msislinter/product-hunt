import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SourceRegistry, type SourceAdapter } from '@product-hunt/core';
import { createAmazonDeAdapter } from '@product-hunt/source-amazon-de';
import { createAnanasAdapter } from '@product-hunt/source-ananas';
import { createEponudaAdapter } from '@product-hunt/source-eponuda';
import { createGigatronAdapter } from '@product-hunt/source-gigatron';
import { createIdealoDeAdapter } from '@product-hunt/source-idealo-de';
import { createKleinanzeigenAdapter } from '@product-hunt/source-kleinanzeigen';
import { createKpAdapter } from '@product-hunt/source-kp';

const currentDir = dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = resolve(currentDir, '../../..');

export interface LoadSourceRegistryOptions {
  explicitAdapters?: SourceAdapter[];
  profileDir?: string;
  logger?: Pick<Console, 'info' | 'warn'>;
}

/**
 * Builds the default SourceRegistry wired with KupujemProdajem (`kp`), ePonuda (`eponuda`),
 * Ananas (`ananas`), Gigatron (`gigatron`), the EU reference sources (`idealo_de`, `amazon_de`),
 * and Kleinanzeigen (`kleinanzeigen`), plus any additional explicitly provided adapters.
 */
export function createDefaultWorkerRegistry(
  options: LoadSourceRegistryOptions = {},
): SourceRegistry {
  const logger = options.logger ?? console;
  const profileDir =
    options.profileDir ??
    process.env.KP_BROWSER_PROFILES_DIR ??
    resolve(DEFAULT_REPO_ROOT, '.browser-profiles');

  const registry = new SourceRegistry(options.explicitAdapters ?? []);

  if (!registry.has('kp')) {
    registry.register(createKpAdapter());
    logger.info('[worker:adapters] Registered adapter "kp" (@product-hunt/source-kp)');
  }
  if (!registry.has('eponuda')) {
    registry.register(createEponudaAdapter({ profileDir }));
    logger.info(
      '[worker:adapters] Registered adapter "eponuda" (@product-hunt/source-eponuda)',
    );
  }
  if (!registry.has('ananas')) {
    registry.register(createAnanasAdapter());
    logger.info(
      '[worker:adapters] Registered adapter "ananas" (@product-hunt/source-ananas)',
    );
  }
  if (!registry.has('gigatron')) {
    registry.register(createGigatronAdapter());
    logger.info(
      '[worker:adapters] Registered adapter "gigatron" (@product-hunt/source-gigatron)',
    );
  }
  if (!registry.has('idealo_de')) {
    registry.register(createIdealoDeAdapter());
    logger.info(
      '[worker:adapters] Registered adapter "idealo_de" (@product-hunt/source-idealo-de)',
    );
  }
  if (!registry.has('amazon_de')) {
    registry.register(createAmazonDeAdapter());
    logger.info(
      '[worker:adapters] Registered adapter "amazon_de" (@product-hunt/source-amazon-de)',
    );
  }
  if (!registry.has('kleinanzeigen')) {
    registry.register(createKleinanzeigenAdapter());
    logger.info(
      '[worker:adapters] Registered adapter "kleinanzeigen" (@product-hunt/source-kleinanzeigen)',
    );
  }

  return registry;
}

export async function loadSourceRegistry(
  explicitAdapters: SourceAdapter[] = [],
  logger: Pick<Console, 'info' | 'warn'> = console,
): Promise<SourceRegistry> {
  return createDefaultWorkerRegistry({ explicitAdapters, logger });
}
