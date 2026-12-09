import { SourceRegistry, type SourceAdapter } from '@product-hunt/source-sdk';
import { createKpAdapter, type KpAdapterOptions } from '@product-hunt/source-kp';
import { createEponudaAdapter, type EponudaAdapterOptions } from '@product-hunt/source-eponuda';
import { createAnanasAdapter, type AnanasAdapterOptions } from '@product-hunt/source-ananas';
import { createGigatronAdapter, type GigatronAdapterOptions } from '@product-hunt/source-gigatron';
import { createIdealoDeAdapter, type IdealoDeAdapterOptions } from '@product-hunt/source-idealo-de';
import { createAmazonDeAdapter, type AmazonDeAdapterOptions } from '@product-hunt/source-amazon-de';
import {
  createKleinanzeigenAdapter,
  type KleinanzeigenAdapterOptions,
} from '@product-hunt/source-kleinanzeigen';

export const SERBIAN_SOURCE_IDS = ['kp', 'eponuda', 'ananas', 'gigatron'] as const;
export const EU_REFERENCE_SOURCE_IDS = ['idealo_de', 'amazon_de'] as const;
/** EU marketplaces scanned for deals (not price-reference benchmarks). */
export const EU_MARKETPLACE_SOURCE_IDS = ['kleinanzeigen'] as const;

export type SerbianSourceId = (typeof SERBIAN_SOURCE_IDS)[number];
export type EuReferenceSourceId = (typeof EU_REFERENCE_SOURCE_IDS)[number];
export type EuMarketplaceSourceId = (typeof EU_MARKETPLACE_SOURCE_IDS)[number];

export interface DefaultSourceRegistryOptions {
  kp?: KpAdapterOptions;
  eponuda?: EponudaAdapterOptions;
  ananas?: AnanasAdapterOptions;
  gigatron?: GigatronAdapterOptions;
  idealo_de?: IdealoDeAdapterOptions;
  amazon_de?: AmazonDeAdapterOptions;
  kleinanzeigen?: KleinanzeigenAdapterOptions;
}

export function createEuBenchmarkAdapters(
  options: Pick<DefaultSourceRegistryOptions, 'idealo_de' | 'amazon_de'> = {},
): SourceAdapter[] {
  return [
    createIdealoDeAdapter(options.idealo_de),
    createAmazonDeAdapter(options.amazon_de),
  ];
}

export function createDefaultSourceRegistry(
  options: DefaultSourceRegistryOptions = {},
): SourceRegistry {
  return new SourceRegistry([
    createKpAdapter(options.kp),
    createEponudaAdapter(options.eponuda),
    createAnanasAdapter(options.ananas),
    createGigatronAdapter(options.gigatron),
    ...createEuBenchmarkAdapters({
      idealo_de: options.idealo_de,
      amazon_de: options.amazon_de,
    }),
    createKleinanzeigenAdapter(options.kleinanzeigen),
  ]);
}
