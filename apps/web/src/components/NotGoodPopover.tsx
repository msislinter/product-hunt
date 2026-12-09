import type { FeedbackScope } from '@product-hunt/db/types';
import {
  Ban,
  Check,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  ThumbsDown,
} from 'lucide-react';
import { useState } from 'react';
import type { EnrichedOfferDto } from '../lib/api';
import { cn } from '../lib/cn';
import { formatEur } from '../lib/format';
import { Button, Input, Popover, Switch } from './ui';

const LISTING_REASONS = [
  { code: 'damaged', label: 'Damaged / defective' },
  { code: 'wrong_variant', label: 'Wrong model / variant' },
  { code: 'overpriced', label: 'Too expensive' },
  { code: 'bad_seller', label: 'Untrustworthy seller' },
  { code: 'missing_parts', label: 'Missing parts / combo' },
];

export function NotGoodPopover({
  offer,
  onSubmit,
  isPending,
}: {
  offer: EnrichedOfferDto;
  onSubmit: (payload: {
    scope: FeedbackScope;
    reasonCode?: string | null;
    userNote?: string | null;
    targetBudgetEur?: number | null;
    blockSeller?: boolean;
  }) => Promise<void>;
  isPending?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState<FeedbackScope>('listing_only');
  const [reasonCode, setReasonCode] = useState<string>('wrong_variant');
  const [blockSeller, setBlockSeller] = useState(false);
  const [ruleText, setRuleText] = useState('');
  const [budgetEur, setBudgetEur] = useState<string>(() => {
    const base = offer.targetMaxBudgetEur ?? offer.priceEur;
    return base ? String(Math.max(10, Math.round(base * 0.9))) : '';
  });

  const hasTarget = Boolean(offer.matchedTargetId);

  const handleConfirm = async () => {
    await onSubmit({
      scope,
      reasonCode: scope === 'listing_only' ? reasonCode : scope,
      userNote:
        scope === 'general_rule'
          ? ruleText.trim()
          : scope === 'tighten_target'
            ? `Tightened max budget to €${budgetEur}`
            : undefined,
      targetBudgetEur:
        scope === 'tighten_target' && budgetEur.trim()
          ? Number(budgetEur)
          : undefined,
      blockSeller: scope === 'listing_only' ? blockSeller : false,
    });
    setOpen(false);
  };

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      trigger={
        <Button
          size="xs"
          variant="outline"
          className="text-[var(--color-danger)] hover:border-[var(--color-danger-border)] hover:bg-[var(--color-danger-bg)]"
        >
          <ThumbsDown className="h-3 w-3" />
          <span>Not Good</span>
        </Button>
      }
    >
      <div className="space-y-3">
        <div>
          <div className="text-xs font-semibold text-[var(--color-ink)]">
            Why is this listing not good?
          </div>
          <p className="mt-0.5 text-[11px] text-[var(--color-muted)]">
            Suppresses reposts and teaches Gemini Decision 1 for future runs.
          </p>
        </div>

        <div className="space-y-1">
          <button
            type="button"
            onClick={() => setScope('listing_only')}
            className={cn(
              'flex w-full items-start gap-2 rounded-[var(--radius-md)] border px-2.5 py-1.5 text-left transition-colors duration-100 cursor-pointer',
              scope === 'listing_only'
                ? 'border-[var(--color-accent)] bg-[var(--color-accent-wash)]'
                : 'border-[var(--color-rule)] hover:bg-[var(--color-paper-2)]',
            )}
          >
            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--color-ink-2)]" />
            <div>
              <div className="text-xs font-medium text-[var(--color-ink)]">
                Just this listing
              </div>
              <div className="text-[11px] text-[var(--color-muted)]">
                Hide ad &amp; fingerprint reposts
              </div>
            </div>
          </button>

          {hasTarget && (
            <>
              <button
                type="button"
                onClick={() => setScope('tighten_target')}
                className={cn(
                  'flex w-full items-start gap-2 rounded-[var(--radius-md)] border px-2.5 py-1.5 text-left transition-colors duration-100 cursor-pointer',
                  scope === 'tighten_target'
                    ? 'border-[var(--color-accent)] bg-[var(--color-accent-wash)]'
                    : 'border-[var(--color-rule)] hover:bg-[var(--color-paper-2)]',
                )}
              >
                <SlidersHorizontal className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--color-warn)]" />
                <div>
                  <div className="text-xs font-medium text-[var(--color-ink)]">
                    Tighten {offer.targetModelName ?? 'this model'}
                  </div>
                  <div className="text-[11px] text-[var(--color-muted)]">
                    Lower max budget &amp; raise alert bar
                  </div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => setScope('drop_target')}
                className={cn(
                  'flex w-full items-start gap-2 rounded-[var(--radius-md)] border px-2.5 py-1.5 text-left transition-colors duration-100 cursor-pointer',
                  scope === 'drop_target'
                    ? 'border-[var(--color-danger-border)] bg-[var(--color-danger-bg)]'
                    : 'border-[var(--color-rule)] hover:bg-[var(--color-paper-2)]',
                )}
              >
                <Ban className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--color-danger)]" />
                <div>
                  <div className="text-xs font-medium text-[var(--color-ink)]">
                    Stop tracking {offer.targetModelName ?? 'this model'}
                  </div>
                  <div className="text-[11px] text-[var(--color-muted)]">
                    Disable this target from the hunt
                  </div>
                </div>
              </button>
            </>
          )}

          <button
            type="button"
            onClick={() => setScope('general_rule')}
            className={cn(
              'flex w-full items-start gap-2 rounded-[var(--radius-md)] border px-2.5 py-1.5 text-left transition-colors duration-100 cursor-pointer',
              scope === 'general_rule'
                ? 'border-[var(--color-accent)] bg-[var(--color-accent-wash)]'
                : 'border-[var(--color-rule)] hover:bg-[var(--color-paper-2)]',
            )}
          >
            <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--color-deal)]" />
            <div>
              <div className="text-xs font-medium text-[var(--color-ink)]">
                Add a general rule
              </div>
              <div className="text-[11px] text-[var(--color-muted)]">
                Distilled into a Decision 1 check for all future listings
              </div>
            </div>
          </button>
        </div>

        {scope === 'listing_only' && (
          <div className="space-y-2 border-t border-[var(--color-rule)] pt-2.5">
            <div className="flex flex-wrap gap-1">
              {LISTING_REASONS.map((r) => (
                <button
                  key={r.code}
                  type="button"
                  onClick={() => {
                    setReasonCode(r.code);
                    if (r.code === 'bad_seller') setBlockSeller(true);
                  }}
                  className={cn(
                    'rounded-[var(--radius-sm)] border px-2 py-0.5 text-[11px] font-medium transition-colors duration-100 cursor-pointer',
                    reasonCode === r.code
                      ? 'border-[var(--color-graphite)] bg-[var(--color-graphite)] text-[var(--color-graphite-ink)]'
                      : 'border-[var(--color-rule)] bg-[var(--color-paper-2)] text-[var(--color-ink-2)] hover:border-[var(--color-rule-2)]',
                  )}
                >
                  {r.label}
                </button>
              ))}
            </div>
            {offer.sellerJson?.name && (
              <div className="flex items-center justify-between gap-2 rounded-[var(--radius-md)] bg-[var(--color-paper-2)] px-2.5 py-1.5">
                <span className="truncate text-[11px] text-[var(--color-ink-2)]">
                  Block seller{' '}
                  <strong className="font-semibold text-[var(--color-ink)]">
                    {offer.sellerJson.name}
                  </strong>
                </span>
                <Switch
                  checked={blockSeller}
                  onCheckedChange={setBlockSeller}
                  ariaLabel="Block seller"
                />
              </div>
            )}
          </div>
        )}

        {scope === 'tighten_target' && (
          <div className="space-y-1.5 border-t border-[var(--color-rule)] pt-2.5">
            <label className="text-[11px] font-medium text-[var(--color-ink-2)]">
              New max budget (€) — current:{' '}
              <span className="font-mono-num">
                {formatEur(offer.targetMaxBudgetEur ?? offer.priceEur)}
              </span>
            </label>
            <Input
              type="number"
              min={10}
              className="font-mono-num"
              value={budgetEur}
              onChange={(e) => setBudgetEur(e.target.value)}
              placeholder="e.g. 420"
            />
          </div>
        )}

        {scope === 'general_rule' && (
          <div className="space-y-1.5 border-t border-[var(--color-rule)] pt-2.5">
            <label className="text-[11px] font-medium text-[var(--color-ink-2)]">
              Rule for Gemini Decision 1
            </label>
            <Input
              value={ruleText}
              onChange={(e) => setRuleText(e.target.value)}
              placeholder="e.g. Must include AMS / multi-color unit"
            />
          </div>
        )}

        <div className="flex items-center justify-end gap-1.5 border-t border-[var(--color-rule)] pt-2.5">
          <Button size="xs" variant="ghost" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button
            size="xs"
            variant="primary"
            disabled={
              isPending ||
              (scope === 'general_rule' && ruleText.trim().length < 3)
            }
            onClick={() => void handleConfirm()}
          >
            <Check className="h-3 w-3" />
            <span>{isPending ? 'Saving...' : 'Confirm'}</span>
          </Button>
        </div>
      </div>
    </Popover>
  );
}
