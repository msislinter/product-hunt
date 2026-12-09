import type { SourceQueries } from '@product-hunt/db/types';
import { AlertTriangle, Plus, Tag, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { cn } from '../lib/cn';
import {
  getSourceBadgeClass,
  getSourceLabel,
  KNOWN_SOURCE_IDS,
} from '../lib/format';
import { isSourceActive } from './SourceSelector';
import { Badge, Button, Input } from './ui';

export interface AggregatedSearchTag {
  tag: string;
  key: string;
  sources: string[];
}

function normalizeTagKey(tag: string): string {
  return tag.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function getActiveSourceIds(enabledSources: string[] | null): string[] {
  const active = KNOWN_SOURCE_IDS.filter((sid) =>
    isSourceActive(enabledSources, sid),
  );
  return active.length > 0 ? [...active] : [...KNOWN_SOURCE_IDS];
}

export function getUniqueSearchTags(
  sourceQueries: SourceQueries | null | undefined,
  enabledSources: string[] | null,
): AggregatedSearchTag[] {
  const activeIds = getActiveSourceIds(enabledSources);
  const byKey = new Map<string, AggregatedSearchTag>();

  for (const sid of activeIds) {
    const kws = sourceQueries?.[sid]?.keywords ?? [];
    for (const raw of kws) {
      const cleaned = raw.trim().replace(/\s+/g, ' ');
      if (!cleaned) continue;
      const key = normalizeTagKey(cleaned);
      const existing = byKey.get(key);
      if (existing) {
        if (!existing.sources.includes(sid)) {
          existing.sources.push(sid);
        }
      } else {
        byKey.set(key, {
          tag: cleaned,
          key,
          sources: [sid],
        });
      }
    }
  }

  return Array.from(byKey.values());
}

export interface SearchTagsEditorProps {
  sourceQueries: SourceQueries;
  enabledSources: string[] | null;
  onChange: (nextSourceQueries: SourceQueries) => void;
  modelName?: string;
  compact?: boolean;
  testIdPrefix?: string;
}

export function SearchTagsEditor({
  sourceQueries,
  enabledSources,
  onChange,
  modelName,
  compact = false,
  testIdPrefix = 'search-tags',
}: SearchTagsEditorProps) {
  const [activeTab, setActiveTab] = useState<'all' | string>('all');
  const [draft, setDraft] = useState('');

  const activeSourceIds = useMemo(
    () => getActiveSourceIds(enabledSources),
    [enabledSources],
  );

  const aggregatedTags = useMemo(
    () => getUniqueSearchTags(sourceQueries, enabledSources),
    [sourceQueries, enabledSources],
  );

  const singleSourceTags = useMemo(() => {
    if (activeTab === 'all') return [];
    const seen = new Set<string>();
    const out: Array<{ tag: string; key: string }> = [];
    for (const raw of sourceQueries?.[activeTab]?.keywords ?? []) {
      const cleaned = raw.trim().replace(/\s+/g, ' ');
      if (!cleaned) continue;
      const key = normalizeTagKey(cleaned);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ tag: cleaned, key });
    }
    return out;
  }, [activeTab, sourceQueries]);

  const emptyEnabledSources = useMemo(
    () =>
      activeSourceIds.filter(
        (sid) =>
          (sourceQueries?.[sid]?.keywords ?? []).filter((k) => k.trim())
            .length === 0,
      ),
    [activeSourceIds, sourceQueries],
  );

  const totalTagsAcrossEnabled = useMemo(
    () =>
      activeSourceIds.reduce(
        (sum, sid) =>
          sum +
          (sourceQueries?.[sid]?.keywords ?? []).filter((k) => k.trim()).length,
        0,
      ),
    [activeSourceIds, sourceQueries],
  );

  const addTags = (rawInput: string) => {
    const pieces = rawInput
      .split(',')
      .map((s) => s.trim().replace(/\s+/g, ' '))
      .filter(Boolean);
    if (pieces.length === 0) return;

    const targetSources = activeTab === 'all' ? activeSourceIds : [activeTab];

    const next: SourceQueries = { ...sourceQueries };
    for (const sid of targetSources) {
      const existingSpec = next[sid] ?? { keywords: [] };
      const existingKws = existingSpec.keywords ?? [];
      const seen = new Set(existingKws.map(normalizeTagKey));
      const updatedKws = [...existingKws];
      for (const piece of pieces) {
        const key = normalizeTagKey(piece);
        if (!seen.has(key)) {
          seen.add(key);
          updatedKws.push(piece);
        }
      }
      next[sid] = {
        ...existingSpec,
        keywords: updatedKws,
      };
    }

    onChange(next);
    setDraft('');
  };

  const removeTag = (tagKey: string) => {
    const targetSources = activeTab === 'all' ? activeSourceIds : [activeTab];

    const next: SourceQueries = { ...sourceQueries };
    for (const sid of targetSources) {
      const existingSpec = next[sid];
      if (!existingSpec) continue;
      next[sid] = {
        ...existingSpec,
        keywords: (existingSpec.keywords ?? []).filter(
          (k) => normalizeTagKey(k) !== tagKey,
        ),
      };
    }

    const remainingEnabledTags = activeSourceIds.reduce(
      (sum, sid) =>
        sum + (next[sid]?.keywords ?? []).filter((k) => k.trim()).length,
      0,
    );
    if (remainingEnabledTags === 0 && totalTagsAcrossEnabled > 0) {
      return;
    }

    onChange(next);
  };

  const isLastGlobalTag = (tagKey: string): boolean => {
    if (activeTab === 'all') {
      return aggregatedTags.length <= 1;
    }
    if (!activeSourceIds.includes(activeTab)) {
      return false;
    }
    const remaining = activeSourceIds.reduce((sum, sid) => {
      const kws = (sourceQueries?.[sid]?.keywords ?? []).filter((k) =>
        k.trim(),
      );
      if (sid === activeTab) {
        return sum + kws.filter((k) => normalizeTagKey(k) !== tagKey).length;
      }
      return sum + kws.length;
    }, 0);
    return remaining === 0;
  };

  const selectedSourceExcluded =
    activeTab !== 'all' && !isSourceActive(enabledSources, activeTab);

  return (
    <div
      className={cn(
        'rounded-[var(--radius-md)] bg-[var(--color-paper-2)]',
        compact ? 'p-2.5' : 'p-3',
      )}
      data-testid={`${testIdPrefix}-editor`}
    >
      {/* Header + Source Filter Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Tag className="h-3.5 w-3.5 text-[var(--color-accent)]" />
          <span className="text-xs font-semibold text-[var(--color-ink)]">
            Search tags
          </span>
          <span className="font-mono-num text-[11px] text-[var(--color-muted)]">
            ({activeTab === 'all' ? aggregatedTags.length : singleSourceTags.length})
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            onClick={() => setActiveTab('all')}
            data-testid={`${testIdPrefix}-tab-all`}
            className={cn(
              'rounded-[var(--radius-sm)] border px-2 py-0.5 text-[11px] font-medium transition-colors duration-100 cursor-pointer',
              activeTab === 'all'
                ? 'border-[var(--color-graphite)] bg-[var(--color-graphite)] text-[var(--color-graphite-ink)]'
                : 'border-[var(--color-rule)] bg-[var(--color-surface)] text-[var(--color-ink-2)] hover:border-[var(--color-rule-2)] hover:text-[var(--color-ink)]',
            )}
          >
            All enabled
          </button>
          {KNOWN_SOURCE_IDS.map((sid) => {
            const included = isSourceActive(enabledSources, sid);
            const count = (sourceQueries?.[sid]?.keywords ?? []).filter((k) =>
              k.trim(),
            ).length;
            return (
              <button
                key={sid}
                type="button"
                onClick={() => setActiveTab(sid)}
                data-testid={`${testIdPrefix}-tab-${sid}`}
                className={cn(
                  'inline-flex items-center gap-1 rounded-[var(--radius-sm)] border px-2 py-0.5 text-[11px] font-medium transition-colors duration-100 cursor-pointer',
                  activeTab === sid
                    ? 'border-[var(--color-graphite)] bg-[var(--color-graphite)] text-[var(--color-graphite-ink)]'
                    : 'border-[var(--color-rule)] bg-[var(--color-surface)] text-[var(--color-ink-2)] hover:border-[var(--color-rule-2)] hover:text-[var(--color-ink)]',
                  !included && activeTab !== sid && 'opacity-50',
                )}
                title={
                  included
                    ? `${getSourceLabel(sid)}: ${count} tag${count === 1 ? '' : 's'}`
                    : `${getSourceLabel(sid)} (excluded from hunt)`
                }
              >
                <span>{getSourceLabel(sid)}</span>
                <span
                  className={cn(
                    'font-mono-num text-[10px]',
                    activeTab === sid
                      ? 'text-[var(--color-graphite-ink)]/75'
                      : 'text-[var(--color-muted)]',
                  )}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {selectedSourceExcluded && (
        <div className="mt-1.5 text-[11px] text-[var(--color-muted)]">
          {getSourceLabel(activeTab)} is currently excluded in hunt source settings.
        </div>
      )}

      {/* Tag Chips */}
      <div
        className="mt-2 flex flex-wrap gap-1.5"
        data-testid={`${testIdPrefix}-chips`}
      >
        {activeTab === 'all' ? (
          aggregatedTags.length === 0 ? (
            <span className="text-[11px] text-[var(--color-muted)]">
              No search tags yet. Add a short brand + model or SKU below.
            </span>
          ) : (
            aggregatedTags.map((item) => {
              const isSubset = item.sources.length < activeSourceIds.length;
              const disabledRemove = isLastGlobalTag(item.key);
              return (
                <span
                  key={item.key}
                  title={
                    isSubset
                      ? `Searched on: ${item.sources.map(getSourceLabel).join(', ')}`
                      : `Searched on all enabled sources (${activeSourceIds.map(getSourceLabel).join(', ')})`
                  }
                  data-testid={`${testIdPrefix}-chip`}
                  className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--color-rule-2)] bg-[var(--color-surface)] py-0.5 pr-1 pl-2 text-xs font-medium text-[var(--color-ink)]"
                >
                  <span className="font-mono text-[11px]">{item.tag}</span>
                  {isSubset && (
                    <span className="inline-flex items-center gap-0.5">
                      {item.sources.map((sid) => (
                        <Badge
                          key={sid}
                          className={cn(
                            'px-1 py-0 text-[9px] leading-tight',
                            getSourceBadgeClass(sid),
                          )}
                        >
                          {getSourceLabel(sid)}
                        </Badge>
                      ))}
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={disabledRemove}
                    onClick={() => removeTag(item.key)}
                    aria-label={`Remove tag ${item.tag}`}
                    title={
                      disabledRemove
                        ? 'At least one search tag is required'
                        : `Remove "${item.tag}" from all enabled sources`
                    }
                    className={cn(
                      'rounded-[3px] p-0.5 transition-colors duration-100',
                      disabledRemove
                        ? 'text-[var(--color-rule-2)] cursor-not-allowed'
                        : 'text-[var(--color-muted)] hover:bg-[var(--color-danger-bg)] hover:text-[var(--color-danger)] cursor-pointer',
                    )}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              );
            })
          )
        ) : singleSourceTags.length === 0 ? (
          <span className="text-[11px] text-[var(--color-muted)]">
            No tags for {getSourceLabel(activeTab)} yet.
          </span>
        ) : (
          singleSourceTags.map((item) => {
            const disabledRemove = isLastGlobalTag(item.key);
            return (
              <span
                key={item.key}
                data-testid={`${testIdPrefix}-chip`}
                className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--color-rule-2)] bg-[var(--color-surface)] py-0.5 pr-1 pl-2 text-xs font-medium text-[var(--color-ink)]"
              >
                <span className="font-mono text-[11px]">{item.tag}</span>
                <button
                  type="button"
                  disabled={disabledRemove}
                  onClick={() => removeTag(item.key)}
                  aria-label={`Remove tag ${item.tag} from ${getSourceLabel(activeTab)}`}
                  title={
                    disabledRemove
                      ? 'At least one search tag is required'
                      : `Remove "${item.tag}" from ${getSourceLabel(activeTab)}`
                  }
                  className={cn(
                    'rounded-[3px] p-0.5 transition-colors duration-100',
                    disabledRemove
                      ? 'text-[var(--color-rule-2)] cursor-not-allowed'
                      : 'text-[var(--color-muted)] hover:bg-[var(--color-danger-bg)] hover:text-[var(--color-danger)] cursor-pointer',
                  )}
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            );
          })
        )}
      </div>

      {/* Inline Add Input */}
      <div className="mt-2 flex items-center gap-1.5">
        <Input
          value={draft}
          data-testid={`${testIdPrefix}-input`}
          className="h-7 bg-[var(--color-surface)] font-mono text-xs"
          placeholder={
            activeTab === 'all'
              ? `Add search tag to all enabled sources (e.g. short model or SKU${modelName ? '' : ', e.g. BHR08C6EU'})`
              : `Add tag to ${getSourceLabel(activeTab)} only...`
          }
          onChange={(e) => {
            const val = e.target.value;
            if (val.includes(',')) {
              const parts = val.split(',');
              const remainder = parts.pop() ?? '';
              const toAdd = parts.join(',');
              if (toAdd.trim()) {
                addTags(toAdd);
              }
              setDraft(remainder);
            } else {
              setDraft(val);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              addTags(draft);
            }
          }}
        />
        <Button
          size="xs"
          variant="outline"
          data-testid={`${testIdPrefix}-add-btn`}
          disabled={!draft.trim()}
          onClick={() => addTags(draft)}
          className="h-7 shrink-0 px-2.5"
        >
          <Plus className="h-3 w-3" />
          <span>Add</span>
        </Button>
      </div>

      {emptyEnabledSources.length > 0 && (
        <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-[var(--color-warn)]">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span>
            {emptyEnabledSources.map(getSourceLabel).join(', ')}{' '}
            {emptyEnabledSources.length === 1 ? 'has' : 'have'} 0 tags and will
            fall back to the full model name.
          </span>
        </div>
      )}
    </div>
  );
}
