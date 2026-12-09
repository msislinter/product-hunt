import type {
  HuntGoalProfile,
  SellerPreference,
  SellerType,
  TargetRole,
} from '@product-hunt/db/types';

export function formatEur(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '—';
  const hasCents = Math.abs(value % 1) > 0.005;
  return new Intl.NumberFormat('de-DE', {
    style: 'currency',
    currency: 'EUR',
    minimumFractionDigits: hasCents ? 2 : 0,
    maximumFractionDigits: hasCents ? 2 : 0,
  }).format(value);
}

export function formatRawPrice(
  amount: number | null | undefined,
  currency: string | null | undefined,
): string | null {
  if (amount === null || amount === undefined || !currency) return null;
  if (currency.toUpperCase() === 'EUR') return null;
  if (currency.toUpperCase() === 'RSD') {
    return `${new Intl.NumberFormat('sr-RS', { maximumFractionDigits: 0 }).format(amount)} RSD`;
  }
  return `${amount} ${currency}`;
}

export function formatPctDelta(pct: number | null | undefined): string {
  if (pct === null || pct === undefined || Number.isNaN(pct)) return '—';
  const rounded = Math.round(pct);
  return `${rounded > 0 ? '+' : ''}${rounded}%`;
}

export function formatTokens(count: number | null | undefined): string {
  if (count === null || count === undefined) return '0';
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(2)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k`;
  return String(count);
}

export function formatUsd(amount: number | null | undefined): string {
  if (amount === null || amount === undefined) return '$0.00';
  if (amount > 0 && amount < 0.0001) return '<$0.0001';
  if (amount < 0.01) return `$${amount.toFixed(4)}`;
  return `$${amount.toFixed(2)}`;
}

export function formatRelativeTime(input: string | Date | null | undefined): string {
  if (!input) return 'Never';
  const date = typeof input === 'string' ? new Date(input) : input;
  const diffMs = Date.now() - date.getTime();
  if (Number.isNaN(diffMs)) return '—';
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days}d ago`;
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

export function formatShortDate(input: string | Date): string {
  const date = typeof input === 'string' ? new Date(input) : input;
  return date.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const GOAL_PROFILE_LABELS: Record<HuntGoalProfile, string> = {
  best_new_deal: 'Best New Deal',
  cheapest_working_used: 'Cheapest Working Used',
  like_new_open_box: 'Like New / Open Box',
  category_value: 'Category Value',
  custom: 'Custom',
};

export const TARGET_ROLE_LABELS: Record<TargetRole, string> = {
  primary: 'Primary',
  alternative: 'Alternative',
  stretch: 'Stretch Deal',
  discovery: 'Discovery',
};

export const SERBIAN_SOURCE_IDS = ['kp', 'eponuda', 'ananas', 'gigatron'] as const;
export const EU_REFERENCE_SOURCE_IDS = ['idealo_de', 'amazon_de'] as const;
/** EU marketplaces scanned for deals (not price-reference benchmarks). */
export const EU_MARKETPLACE_SOURCE_IDS = ['kleinanzeigen'] as const;
export const KNOWN_SOURCE_IDS = [
  ...SERBIAN_SOURCE_IDS,
  ...EU_REFERENCE_SOURCE_IDS,
  ...EU_MARKETPLACE_SOURCE_IDS,
] as const;

export function isEuReferenceSource(sourceId: string): boolean {
  return (EU_REFERENCE_SOURCE_IDS as readonly string[]).includes(sourceId);
}

export const SOURCE_LABELS: Record<string, string> = {
  kp: 'KP',
  eponuda: 'ePonuda',
  ananas: 'Ananas',
  gigatron: 'Gigatron',
  idealo_de: 'idealo.de',
  amazon_de: 'Amazon.de',
  kleinanzeigen: 'Kleinanzeigen',
};

export const SOURCE_FULL_NAMES: Record<string, string> = {
  kp: 'KupujemProdajem',
  eponuda: 'ePonuda',
  ananas: 'Ananas',
  gigatron: 'Gigatron',
  idealo_de: 'idealo.de (DE)',
  amazon_de: 'Amazon.de (DE)',
  kleinanzeigen: 'Kleinanzeigen (DE)',
};

export const SOURCE_BADGE_CLASSES: Record<string, string> = {
  kp: 'bg-[var(--color-graphite)] text-[var(--color-graphite-ink)] border-[var(--color-graphite)]',
  eponuda: 'bg-[var(--color-info-bg)] text-[var(--color-info)] border-[var(--color-info-border)]',
  ananas: 'bg-[var(--color-warn-bg)] text-[var(--color-warn)] border-[var(--color-warn-border)]',
  gigatron: 'bg-[var(--color-discovery-bg)] text-[var(--color-discovery)] border-[var(--color-discovery-border)]',
  idealo_de: 'bg-[var(--color-accent-wash)] text-[var(--color-accent)] border-[var(--color-accent-border)]',
  amazon_de: 'bg-[var(--color-warn-bg)] text-[var(--color-warn)] border-[var(--color-warn-border)]',
  kleinanzeigen: 'bg-[var(--color-graphite)] text-[var(--color-graphite-ink)] border-[var(--color-graphite)]',
};

export function getSourceLabel(sourceId: string): string {
  return SOURCE_LABELS[sourceId] ?? sourceId;
}

export function getSourceBadgeClass(sourceId: string): string {
  return (
    SOURCE_BADGE_CLASSES[sourceId] ??
    'bg-[var(--color-paper-2)] text-[var(--color-ink-2)] border-[var(--color-rule)]'
  );
}

export function truncatePhotoHash(hash: string, prefixLen = 4): string {
  const clean = hash.trim();
  if (clean.length <= prefixLen) return clean;
  return `${clean.slice(0, prefixLen)}…`;
}

export const SELLER_TYPE_LABELS: Record<SellerType, string> = {
  private_owner: 'Private Owner',
  kp_import_shop: 'KP Import Shop',
  official_retail: 'Official Retail',
  unknown: 'Unknown',
};

export const SELLER_TYPE_BADGE_CLASSES: Record<SellerType, string> = {
  private_owner: 'bg-[var(--color-deal-bg)] text-[var(--color-deal)] border-[var(--color-deal-border)]',
  kp_import_shop: 'bg-[var(--color-warn-bg)] text-[var(--color-warn)] border-[var(--color-warn-border)]',
  official_retail: 'bg-[var(--color-info-bg)] text-[var(--color-info)] border-[var(--color-info-border)]',
  unknown: 'bg-[var(--color-paper-2)] text-[var(--color-muted)] border-[var(--color-rule)]',
};

export function getSellerTypeBadgeClass(sellerType: SellerType): string {
  return SELLER_TYPE_BADGE_CLASSES[sellerType] ?? SELLER_TYPE_BADGE_CLASSES.unknown;
}

export const SELLER_PREFERENCE_LABELS: Record<SellerPreference, string> = {
  all: 'All Sellers',
  prefer_private: 'Prefer Private',
  private_only: 'Private Only',
  official_retail_only: 'Official Retail Only',
};

export const SELLER_PREFERENCE_SHORT_LABELS: Record<SellerPreference, string> = {
  all: 'All Sellers',
  prefer_private: 'Prefer Private',
  private_only: 'Private Only',
  official_retail_only: 'Official Retail',
};

export const SELLER_PREFERENCE_DESCRIPTIONS: Record<SellerPreference, string> = {
  all: 'Show private owners, KP import shops, and official retail stores.',
  prefer_private: 'Boost private owners (+5) and slightly penalize KP import shops (-5).',
  private_only: 'Only rank private individual owners in Top 5.',
  official_retail_only: 'Only rank official retail stores (ePonuda, Ananas, Gigatron).',
};

export const EXPIRED_REASON_LABELS: Record<string, string> = {
  kp_deleted: 'Deleted on KP',
  kp_parked: 'Parked on KP',
  http_404: 'Removed (404)',
  http_410: 'Removed (404)',
  out_of_stock: 'Out of stock',
  kp_unavailable: 'Unavailable',
  unavailable: 'Unavailable',
};

export function formatExpiredReason(reason: string | null | undefined): string {
  if (!reason) return 'Unavailable';
  return EXPIRED_REASON_LABELS[reason] ?? reason.replace(/_/g, ' ');
}

export const SOURCE_RUN_TYPE_LABELS: Record<string, string> = {
  search: 'Search',
  category_sweep: 'Category Sweep',
  detail_fetch: 'Detail Fetch',
  health_check: 'Health Check',
  liveness_sweep: 'Availability Check',
  eu_benchmark: 'EU Benchmark',
};

export function formatSourceRunType(runType: string): string {
  return SOURCE_RUN_TYPE_LABELS[runType] ?? runType.replace(/_/g, ' ');
}
