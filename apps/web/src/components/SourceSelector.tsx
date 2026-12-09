import { useQuery } from '@tanstack/react-query';
import { Check, Globe2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { api } from '../lib/api';
import { cn } from '../lib/cn';
import {
  getSourceBadgeClass,
  getSourceLabel,
  isEuReferenceSource,
  KNOWN_SOURCE_IDS,
  SOURCE_FULL_NAMES,
} from '../lib/format';
import { Badge } from './ui';

export interface SourceOption {
  id: string;
  name: string;
  type?: 'classifieds' | 'retail_aggregator' | 'retail_store';
  region?: 'RS' | 'DE';
  isEuReference?: boolean;
}

const FALLBACK_SOURCES: SourceOption[] = KNOWN_SOURCE_IDS.map((id) => {
  const isEu = isEuReferenceSource(id);
  return {
    id,
    name: SOURCE_FULL_NAMES[id] ?? getSourceLabel(id),
    type:
      id === 'kp' || id === 'kleinanzeigen'
        ? 'classifieds'
        : id === 'eponuda' || id === 'idealo_de'
          ? 'retail_aggregator'
          : 'retail_store',
    region: isEu ? 'DE' : 'RS',
    isEuReference: isEu,
  };
});

export function useAvailableSources(): SourceOption[] {
  const { data } = useQuery({
    queryKey: ['sources'],
    queryFn: api.getSources,
    staleTime: 60_000,
  });

  return useMemo(() => {
    if (!data?.sources || data.sources.length === 0) {
      return FALLBACK_SOURCES;
    }
    return data.sources.map((s) => {
      const isEu = s.isEuReference ?? isEuReferenceSource(s.id);
      return {
        id: s.id,
        name: s.name,
        type: s.type,
        region: s.region ?? (isEu ? 'DE' : 'RS'),
        isEuReference: isEu,
      };
    });
  }, [data?.sources]);
}

export function isSourceActive(
  enabledSources: string[] | null | undefined,
  sourceId: string,
): boolean {
  if (!Array.isArray(enabledSources)) {
    return !isEuReferenceSource(sourceId);
  }
  return enabledSources.includes(sourceId);
}

export function formatSourceScopeSummary(
  enabledSources: string[] | null | undefined,
  availableSources: SourceOption[] = FALLBACK_SOURCES,
): string {
  const serbianIds = availableSources
    .filter((s) => !(s.isEuReference ?? isEuReferenceSource(s.id)))
    .map((s) => s.id);
  const allIds = availableSources.map((s) => s.id);

  if (!Array.isArray(enabledSources)) {
    return `All Serbian (${serbianIds.length})`;
  }
  const active = allIds.filter((id) => enabledSources.includes(id));
  const labels = (active.length > 0 ? active : enabledSources)
    .map((id) => getSourceLabel(id))
    .join(', ');
  return `${active.length} source${active.length === 1 ? '' : 's'}: ${labels}`;
}

export function SourceSelector({
  value,
  onChange,
  sources,
  compact = false,
  label = 'Marketplace Sources',
  description = 'Scan all Serbian marketplaces by default, or opt in German EU stores for Top 5 ranking.',
}: {
  value: string[] | null;
  onChange: (next: string[] | null) => void;
  sources?: SourceOption[];
  compact?: boolean;
  label?: string;
  description?: string;
}) {
  const available = sources && sources.length > 0 ? sources : FALLBACK_SOURCES;
  const serbianSources = useMemo(
    () =>
      available.filter((s) => !(s.isEuReference ?? isEuReferenceSource(s.id))),
    [available],
  );
  const euSources = useMemo(
    () => available.filter((s) => s.isEuReference ?? isEuReferenceSource(s.id)),
    [available],
  );
  const serbianIds = useMemo(
    () => serbianSources.map((s) => s.id),
    [serbianSources],
  );
  const allIds = useMemo(() => available.map((s) => s.id), [available]);
  const [minWarning, setMinWarning] = useState(false);

  const isDefaultSerbian = value === null;
  const effectiveSelected = useMemo(() => {
    if (value === null) return serbianIds;
    return allIds.filter((id) => value.includes(id));
  }, [value, serbianIds, allIds]);

  const handleSelectDefaultSerbian = () => {
    setMinWarning(false);
    onChange(null);
  };

  const normalizeNext = (nextIds: string[]) => {
    const isExactlyAllSerbian =
      nextIds.length === serbianIds.length &&
      serbianIds.every((id) => nextIds.includes(id));
    if (isExactlyAllSerbian) {
      onChange(null);
    } else {
      onChange(nextIds);
    }
  };

  const handleToggleSource = (sourceId: string) => {
    const currentlySelected = effectiveSelected.includes(sourceId);
    if (currentlySelected) {
      if (effectiveSelected.length <= 1) {
        setMinWarning(true);
        return;
      }
      setMinWarning(false);
      normalizeNext(effectiveSelected.filter((id) => id !== sourceId));
    } else {
      setMinWarning(false);
      const next = allIds.filter(
        (id) => effectiveSelected.includes(id) || id === sourceId,
      );
      normalizeNext(next);
    }
  };

  const summaryText = formatSourceScopeSummary(value, available);

  const renderSourceButton = (source: SourceOption) => {
    const checked = effectiveSelected.includes(source.id);
    const isOnlySelected =
      !isDefaultSerbian && checked && effectiveSelected.length === 1;
    const isEu = source.isEuReference ?? isEuReferenceSource(source.id);

    return (
      <button
        key={source.id}
        type="button"
        data-source-id={source.id}
        aria-pressed={checked}
        onClick={() => handleToggleSource(source.id)}
        title={
          isOnlySelected
            ? 'At least one source must stay selected'
            : checked
              ? `Exclude ${source.name}`
              : isEu
                ? `Also rank ${source.name} offers in Top 5`
                : `Include ${source.name}`
        }
        className={cn(
          'inline-flex h-7 items-center gap-1.5 rounded-[var(--radius-sm)] border px-2.5 text-xs font-medium transition-colors duration-100 cursor-pointer',
          checked
            ? 'border-[var(--color-rule-2)] bg-[var(--color-surface)] text-[var(--color-ink)] hover:border-[var(--color-accent)]'
            : 'border-transparent bg-[var(--color-paper-3)] text-[var(--color-muted)] hover:border-[var(--color-rule-2)] hover:text-[var(--color-ink-2)]',
        )}
      >
        <span
          className={cn(
            'inline-flex h-3.5 w-3.5 items-center justify-center rounded-[3px] border transition-colors duration-100',
            checked
              ? 'border-[var(--color-accent)] bg-[var(--color-accent)] text-[var(--color-accent-ink)]'
              : 'border-[var(--color-rule-2)] bg-[var(--color-surface)] text-transparent',
          )}
        >
          <Check className="h-2.5 w-2.5" strokeWidth={3} />
        </span>
        <span>{getSourceLabel(source.id)}</span>
        {isEu && (
          <span className="font-mono-num rounded-[3px] bg-[var(--color-paper-2)] px-1 text-[10px] text-[var(--color-muted)]">
            DE
          </span>
        )}
      </button>
    );
  };

  return (
    <div
      data-testid="source-selector"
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
        <div className="flex items-center gap-2">
          <span
            data-testid="source-selector-summary"
            className="font-mono-num text-[11px] font-medium text-[var(--color-ink-2)]"
          >
            {summaryText}
          </span>
          {!isDefaultSerbian && (
            <button
              type="button"
              onClick={handleSelectDefaultSerbian}
              className="text-[11px] font-medium text-[var(--color-accent)] underline decoration-[var(--color-accent-border)] underline-offset-2 hover:text-[var(--color-accent-hover)] cursor-pointer"
            >
              Reset to Serbian
            </button>
          )}
        </div>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          data-source-all="true"
          aria-pressed={isDefaultSerbian}
          onClick={handleSelectDefaultSerbian}
          className={cn(
            'inline-flex h-7 items-center gap-1.5 rounded-[var(--radius-sm)] border px-2.5 text-xs font-medium transition-colors duration-100 cursor-pointer',
            isDefaultSerbian
              ? 'border-[var(--color-graphite)] bg-[var(--color-graphite)] text-[var(--color-graphite-ink)]'
              : 'border-[var(--color-rule-2)] bg-[var(--color-surface)] text-[var(--color-ink-2)] hover:border-[var(--color-muted)] hover:text-[var(--color-ink)]',
          )}
        >
          <Globe2 className="h-3 w-3" />
          <span>All Serbian</span>
        </button>

        <span
          className="mx-0.5 h-4 w-px bg-[var(--color-rule-2)]"
          aria-hidden="true"
        />

        {serbianSources.map(renderSourceButton)}

        {euSources.length > 0 && (
          <>
            <span
              className="mx-1 h-4 w-px bg-[var(--color-rule-2)]"
              aria-hidden="true"
            />
            <span className="text-[10px] font-medium tracking-wide text-[var(--color-muted)] uppercase">
              EU Top-5 opt-in
            </span>
            {euSources.map(renderSourceButton)}
          </>
        )}
      </div>

      {!compact && euSources.length > 0 && (
        <p className="mt-2 text-[11px] text-[var(--color-muted)]">
          idealo.de &amp; Amazon.de always power the EU Price Benchmark automatically; select them above only to also rank German offers in Top 5.
        </p>
      )}

      {minWarning && (
        <p
          role="status"
          className="mt-2 text-[11px] font-medium text-[var(--color-warn)]"
        >
          At least one marketplace source must remain selected.
        </p>
      )}
    </div>
  );
}

export function SourceScopePills({
  enabledSources,
  className,
}: {
  enabledSources: string[] | null | undefined;
  className?: string;
}) {
  if (!Array.isArray(enabledSources) || enabledSources.length === 0) {
    return (
      <Badge tone="neutral" className={cn('gap-1', className)}>
        <Globe2 className="h-3 w-3 text-[var(--color-muted)]" />
        <span>All Serbian</span>
      </Badge>
    );
  }

  return (
    <span
      data-testid="source-scope-pills"
      className={cn('inline-flex flex-wrap items-center gap-1', className)}
    >
      {enabledSources.map((sid) => (
        <Badge key={sid} className={getSourceBadgeClass(sid)}>
          {getSourceLabel(sid)}
        </Badge>
      ))}
    </span>
  );
}
