import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { NormalizedCard, SourceAdapter } from '@product-hunt/source-sdk';
import { KLEINANZEIGEN_DEFAULT_3D_PRINTERS_CATEGORY_URL } from '@product-hunt/source-kleinanzeigen';
import { KP_DEFAULT_3D_PRINTERS_CATEGORY_URL } from '@product-hunt/source-kp';
import {
  EU_REFERENCE_SOURCE_IDS,
  createDefaultSourceRegistry,
} from './index.js';

type CliSourceArg =
  | 'kp'
  | 'eponuda'
  | 'ananas'
  | 'gigatron'
  | 'idealo_de'
  | 'amazon_de'
  | 'kleinanzeigen'
  | 'eu'
  | 'all';

interface CliArgs {
  source: CliSourceArg;
  query: string;
  priceFromEur?: number;
  priceToEur?: number;
  maxPages: number;
  sweep: boolean;
  categoryUrl?: string;
  details: boolean;
  health: boolean;
  json: boolean;
}

const VALID_SOURCES = new Set<string>([
  'kp',
  'eponuda',
  'ananas',
  'gigatron',
  'idealo_de',
  'amazon_de',
  'kleinanzeigen',
  'eu',
  'all',
]);

const DEFAULT_SWEEP_CATEGORY_URLS: Record<string, string> = {
  kp: KP_DEFAULT_3D_PRINTERS_CATEGORY_URL,
  kleinanzeigen: KLEINANZEIGEN_DEFAULT_3D_PRINTERS_CATEGORY_URL,
};

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    source: 'all',
    query: 'Elegoo Centauri Carbon',
    maxPages: 1,
    sweep: false,
    details: false,
    health: true,
    json: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token || token === '--') continue;

    const eqIdx = token.indexOf('=');
    const key = eqIdx >= 0 ? token.slice(0, eqIdx) : token;
    const inlineVal = eqIdx >= 0 ? token.slice(eqIdx + 1) : undefined;
    const nextVal = () => {
      if (inlineVal !== undefined) return inlineVal;
      const v = argv[i + 1];
      if (v && !v.startsWith('--')) {
        i++;
        return v;
      }
      return undefined;
    };

    switch (key) {
      case '--source': {
        const val = nextVal();
        if (val && VALID_SOURCES.has(val)) {
          args.source = val as CliSourceArg;
        }
        break;
      }
      case '--query': {
        const val = nextVal();
        if (val) args.query = val;
        break;
      }
      case '--price-from': {
        const val = Number(nextVal());
        if (Number.isFinite(val)) args.priceFromEur = val;
        break;
      }
      case '--price-to': {
        const val = Number(nextVal());
        if (Number.isFinite(val)) args.priceToEur = val;
        break;
      }
      case '--max-pages': {
        const val = Number.parseInt(nextVal() ?? '1', 10);
        if (Number.isFinite(val) && val >= 1) args.maxPages = val;
        break;
      }
      case '--sweep':
        args.sweep = true;
        break;
      case '--category-url': {
        const val = nextVal();
        if (val) args.categoryUrl = val;
        break;
      }
      case '--details':
        args.details = true;
        break;
      case '--no-health':
        args.health = false;
        break;
      case '--json':
        args.json = true;
        break;
    }
  }

  return args;
}

function formatPrice(card: NormalizedCard): string {
  if (card.isNegotiable && card.priceEur == null) return 'Kontakt/Dogovor';
  const eur = card.priceEur != null ? `€${card.priceEur.toFixed(2)}` : '€?';
  if (card.isNegotiable) return `${eur} (VB)`;
  if (card.currency === 'RSD' && card.priceRaw != null) {
    return `${eur} (${card.priceRaw.toLocaleString('de-DE')} din)`;
  }
  return eur;
}

async function runAdapterSmoke(adapter: SourceAdapter, args: CliArgs): Promise<Record<string, unknown>> {
  const summary: Record<string, unknown> = { sourceId: adapter.id, name: adapter.name };

  if (!args.json) {
    console.log(`\n==================== ${adapter.name} (${adapter.id}) ====================`);
  }

  if (args.health) {
    const health = await adapter.healthCheck();
    summary.health = health;
    if (!args.json) {
      console.log(
        `[health] status=${health.status} ok=${health.ok} latency=${health.latencyMs}ms — ${health.message ?? ''}`,
      );
    }
  }

  const tSearch = Date.now();
  const cards = await adapter.search({
    query: args.query,
    ...(args.priceFromEur != null ? { priceFromEur: args.priceFromEur } : {}),
    ...(args.priceToEur != null ? { priceToEur: args.priceToEur } : {}),
    maxPages: args.maxPages,
    maxResults: 30,
  });
  const searchMs = Date.now() - tSearch;
  summary.search = {
    query: args.query,
    count: cards.length,
    latencyMs: searchMs,
    sample: cards.slice(0, 5).map((c) => ({
      externalId: c.externalId,
      title: c.title,
      priceEur: c.priceEur,
      priceRaw: c.priceRaw,
      currency: c.currency,
      seller: c.seller?.name ?? null,
      isPromoted: c.isPromoted,
      location: c.location,
      url: c.url,
    })),
  };

  if (!args.json) {
    console.log(`[search] "${args.query}" -> ${cards.length} cards in ${searchMs}ms`);
    for (const card of cards.slice(0, 5)) {
      const promo = card.isPromoted ? ' [PROMOTED]' : '';
      const sellerSuffix = card.seller?.name ? ` | ${card.seller.name}` : '';
      console.log(
        `  - [${card.externalId}] ${card.title} | ${formatPrice(card)} | ${card.conditionRaw ?? '-'}${sellerSuffix}${promo}`,
      );
    }
  }

  let detailCandidate = cards.find((c) => !c.isPromoted) ?? cards[0];

  if (args.sweep && adapter.sweepCategory) {
    const tSweep = Date.now();
    const sweepCards = await adapter.sweepCategory({
      categoryUrl:
        args.categoryUrl ??
        DEFAULT_SWEEP_CATEGORY_URLS[adapter.id] ??
        KP_DEFAULT_3D_PRINTERS_CATEGORY_URL,
      ...(args.priceFromEur != null ? { priceFromEur: args.priceFromEur } : {}),
      ...(args.priceToEur != null ? { priceToEur: args.priceToEur } : {}),
      maxPages: 1,
      maxResults: 30,
    });
    const sweepMs = Date.now() - tSweep;
    const promotedCount = sweepCards.filter((c) => c.isPromoted).length;
    summary.sweep = {
      count: sweepCards.length,
      promotedCount,
      latencyMs: sweepMs,
      sample: sweepCards.slice(0, 5).map((c) => ({
        externalId: c.externalId,
        title: c.title,
        priceEur: c.priceEur,
        isPromoted: c.isPromoted,
        postedAt: c.postedAt,
      })),
    };
    if (!args.json) {
      console.log(
        `[sweepCategory] newest-first -> ${sweepCards.length} cards (${promotedCount} promoted) in ${sweepMs}ms`,
      );
      for (const card of sweepCards.slice(0, 5)) {
        const promo = card.isPromoted ? ' [PROMOTED]' : '';
        console.log(`  - [${card.externalId}] ${card.title} | ${formatPrice(card)}${promo}`);
      }
    }
    if (!detailCandidate) {
      detailCandidate = sweepCards.find((c) => !c.isPromoted) ?? sweepCards[0];
    }
  }

  if (args.details && detailCandidate) {
    const tDetail = Date.now();
    const detail = await adapter.fetchDetails(detailCandidate.url, detailCandidate.externalId);
    const detailMs = Date.now() - tDetail;
    summary.detail = {
      externalId: detail.externalId,
      title: detail.title,
      priceEur: detail.priceEur,
      priceRaw: detail.priceRaw,
      currency: detail.currency,
      seller: detail.seller,
      warrantyText: detail.warrantyText,
      photos: detail.imageUrls.length,
      descriptionLength: detail.description?.length ?? 0,
      isAvailable: detail.isAvailable,
      latencyMs: detailMs,
    };
    if (!args.json) {
      const sellerStr = detail.seller
        ? detail.seller.positiveReviews != null
          ? `${detail.seller.name ?? 'unknown'} (${detail.seller.positiveReviews}+ / ${detail.seller.negativeReviews ?? '?'}- · ${detail.seller.city ?? '-'})`
          : `${detail.seller.name ?? 'unknown'} (${detail.seller.city ?? '-'})`
        : 'n/a';
      const warrantyPart = detail.warrantyText ? ` | warranty=${detail.warrantyText}` : '';
      console.log(
        `[fetchDetails] [${detail.externalId}] ${detail.title ?? '-'} in ${detailMs}ms | avail=${detail.isAvailable ?? '?'} | photos=${detail.imageUrls.length} | desc=${detail.description?.length ?? 0} chars | seller=${sellerStr}${warrantyPart}`,
      );
    }
  }

  return summary;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  // Anchor .browser-profiles at monorepo root regardless of pnpm --filter cwd
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(__dirname, '../../../..');
  const profileDir = process.env.KP_BROWSER_PROFILES_DIR ?? path.join(repoRoot, '.browser-profiles');

  const registry = createDefaultSourceRegistry({
    eponuda: { profileDir },
  });

  const targetIds =
    args.source === 'all'
      ? registry.ids()
      : args.source === 'eu'
        ? [...EU_REFERENCE_SOURCE_IDS]
        : [args.source];
  const results: Record<string, unknown>[] = [];
  let hadFailure = false;

  for (const id of targetIds) {
    const adapter = registry.get(id);
    if (!adapter) {
      console.error(`Unknown source adapter: ${id}`);
      hadFailure = true;
      continue;
    }
    try {
      results.push(await runAdapterSmoke(adapter, args));
    } catch (err) {
      hadFailure = true;
      const message = err instanceof Error ? err.message : String(err);
      results.push({ sourceId: id, error: message });
      if (!args.json) {
        console.error(`[ERROR] ${id}: ${message}`);
      }
    }
  }

  if (args.json) {
    console.log(JSON.stringify(results, null, 2));
  }

  if (hadFailure) {
    process.exitCode = 1;
  }
}

await main();
