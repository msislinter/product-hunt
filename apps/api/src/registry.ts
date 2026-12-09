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

export interface ApiRegistryOptions {
  explicitAdapters?: SourceAdapter[];
  profileDir?: string;
}

export function createApiSourceRegistry(
  options: ApiRegistryOptions = {},
): SourceRegistry {
  const profileDir =
    options.profileDir ??
    process.env.KP_BROWSER_PROFILES_DIR ??
    resolve(DEFAULT_REPO_ROOT, '.browser-profiles');

  const registry = new SourceRegistry(options.explicitAdapters ?? []);

  if (!registry.has('kp')) {
    registry.register(createKpAdapter());
  }
  if (!registry.has('eponuda')) {
    registry.register(createEponudaAdapter({ profileDir }));
  }
  if (!registry.has('ananas')) {
    registry.register(createAnanasAdapter());
  }
  if (!registry.has('gigatron')) {
    registry.register(createGigatronAdapter());
  }
  if (!registry.has('idealo_de')) {
    registry.register(createIdealoDeAdapter());
  }
  if (!registry.has('amazon_de')) {
    registry.register(createAmazonDeAdapter());
  }
  if (!registry.has('kleinanzeigen')) {
    registry.register(createKleinanzeigenAdapter());
  }

  return registry;
}
