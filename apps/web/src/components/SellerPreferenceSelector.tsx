import {
  SELLER_PREFERENCES,
  type SellerPreference,
  type SellerType,
} from '@product-hunt/db/types';
import { Building2, Store, User, Users } from 'lucide-react';
import { cn } from '../lib/cn';
import {
  getSellerTypeBadgeClass,
  SELLER_PREFERENCE_DESCRIPTIONS,
  SELLER_PREFERENCE_LABELS,
  SELLER_PREFERENCE_SHORT_LABELS,
  SELLER_TYPE_LABELS,
} from '../lib/format';
import { Badge } from './ui';

export function SellerPreferenceSelector({
  value,
  onChange,
  compact = false,
  label = 'Seller Preference',
  description = 'Control whether private owners, KP import shops, or official Serbian retail stores appear in your Top 5.',
}: {
  value: SellerPreference;
  onChange: (next: SellerPreference) => void;
  compact?: boolean;
  label?: string;
  description?: string;
}) {
  return (
    <div
      data-testid="seller-preference-selector"
      className={cn(
        'rounded-[var(--radius-md)] bg-[var(--color-paper-2)]',
        compact ? 'px-3 py-2.5' : 'px-3.5 py-3',
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-xs font-medium text-[var(--color-ink)]">
            {label}
          </div>
          {!compact && description && (
            <div className="mt-0.5 text-[11px] text-[var(--color-muted)]">
              {description}
            </div>
          )}
        </div>
        <span className="text-[11px] font-medium text-[var(--color-ink-2)]">
          {SELLER_PREFERENCE_LABELS[value]}
        </span>
      </div>

      <div className="mt-2 flex flex-wrap gap-1.5">
        {SELLER_PREFERENCES.map((pref) => {
          const active = value === pref;
          return (
            <button
              key={pref}
              type="button"
              data-seller-preference={pref}
              aria-pressed={active}
              onClick={() => onChange(pref)}
              className={cn(
                'inline-flex h-7 items-center gap-1 rounded-[var(--radius-sm)] border font-medium transition-colors duration-100 cursor-pointer whitespace-nowrap',
                compact ? 'px-2 text-[11px]' : 'px-2.5 text-xs',
                active
                  ? 'border-[var(--color-graphite)] bg-[var(--color-graphite)] text-[var(--color-graphite-ink)]'
                  : 'border-[var(--color-rule-2)] bg-[var(--color-surface)] text-[var(--color-ink-2)] hover:border-[var(--color-muted)] hover:text-[var(--color-ink)]',
              )}
            >
              {pref === 'all' && <Users className="h-3 w-3" />}
              {pref === 'prefer_private' && <User className="h-3 w-3" />}
              {pref === 'private_only' && <User className="h-3 w-3" />}
              {pref === 'official_retail_only' && (
                <Building2 className="h-3 w-3" />
              )}
              <span>{SELLER_PREFERENCE_LABELS[pref]}</span>
            </button>
          );
        })}
      </div>

      <div className="mt-1.5 text-[11px] text-[var(--color-muted)]">
        {SELLER_PREFERENCE_DESCRIPTIONS[value]}
      </div>
    </div>
  );
}

export function SellerPreferenceBadge({
  sellerPreference,
  className,
}: {
  sellerPreference: SellerPreference | null | undefined;
  className?: string;
}) {
  if (!sellerPreference || sellerPreference === 'all') return null;

  const tone =
    sellerPreference === 'private_only' || sellerPreference === 'prefer_private'
      ? 'emerald'
      : 'sky';

  return (
    <Badge
      tone={tone}
      data-testid="seller-preference-badge"
      className={cn('gap-1', className)}
    >
      {sellerPreference === 'official_retail_only' ? (
        <Building2 className="h-3 w-3" />
      ) : (
        <User className="h-3 w-3" />
      )}
      <span>{SELLER_PREFERENCE_SHORT_LABELS[sellerPreference]}</span>
    </Badge>
  );
}

export function SellerTypeBadge({
  sellerType,
  showUnknown = false,
  className,
}: {
  sellerType: SellerType | null | undefined;
  showUnknown?: boolean;
  className?: string;
}) {
  if (!sellerType) return null;
  if (sellerType === 'unknown' && !showUnknown) return null;

  return (
    <Badge
      data-testid="seller-type-badge"
      data-seller-type={sellerType}
      className={cn('gap-1', getSellerTypeBadgeClass(sellerType), className)}
    >
      {sellerType === 'private_owner' && <User className="h-3 w-3" />}
      {sellerType === 'kp_import_shop' && <Store className="h-3 w-3" />}
      {sellerType === 'official_retail' && <Building2 className="h-3 w-3" />}
      <span>{SELLER_TYPE_LABELS[sellerType]}</span>
    </Badge>
  );
}
