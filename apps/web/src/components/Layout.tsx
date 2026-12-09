import { useQuery } from '@tanstack/react-query';
import { Link, useRouterState } from '@tanstack/react-router';
import { Activity, Plus, Radar, Server } from 'lucide-react';
import React from 'react';
import { api } from '../lib/api';
import { cn } from '../lib/cn';
import { getSourceLabel } from '../lib/format';
import { Button } from './ui';

export function Layout({ children }: { children: React.ReactNode }) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });

  const { data: sourcesData } = useQuery({
    queryKey: ['sources'],
    queryFn: api.getSources,
    staleTime: 60_000,
    refetchInterval: 120_000,
  });

  const sources = sourcesData?.sources ?? [];
  const hasDegraded = sources.some(
    (s) => s.latestStatus === 'degraded' || s.latestStatus === 'failed',
  );

  return (
    <div className="min-h-screen bg-[var(--color-paper)] text-[var(--color-ink)]">
      <header className="sticky top-0 z-30 border-b border-[var(--color-rule)] bg-[var(--color-surface)]">
        <div className="mx-auto flex h-12 max-w-[var(--container-max)] items-center justify-between gap-3 px-4 sm:px-5">
          <div className="flex items-center gap-3 min-w-0">
            <Link
              to="/"
              aria-label="Product Hunt home"
              className="flex shrink-0 items-center gap-2 text-[14px] font-semibold tracking-tight text-[var(--color-ink)]"
            >
              <span className="flex h-6 w-6 items-center justify-center rounded-[var(--radius-sm)] bg-[var(--color-graphite)] text-[var(--color-graphite-ink)]">
                <Radar className="h-3.5 w-3.5 text-[var(--color-accent-border)]" />
              </span>
              <span className="font-display tracking-[-0.02em]">Product Hunt</span>
            </Link>

            <span
              className="h-4 w-px bg-[var(--color-rule)]"
              aria-hidden="true"
            />

            <nav className="flex items-center gap-1" aria-label="Primary">
              <Link
                to="/"
                className={cn(
                  'rounded-[var(--radius-md)] px-2.5 py-1 text-xs font-medium transition-colors duration-100',
                  pathname === '/' || pathname.startsWith('/hunts')
                    ? 'bg-[var(--color-paper-2)] text-[var(--color-ink)]'
                    : 'text-[var(--color-muted)] hover:bg-[var(--color-paper-2)] hover:text-[var(--color-ink)]',
                )}
              >
                Hunts
              </Link>
              <Link
                to="/sources"
                className={cn(
                  'flex items-center gap-1.5 rounded-[var(--radius-md)] px-2.5 py-1 text-xs font-medium transition-colors duration-100',
                  pathname.startsWith('/sources')
                    ? 'bg-[var(--color-paper-2)] text-[var(--color-ink)]'
                    : 'text-[var(--color-muted)] hover:bg-[var(--color-paper-2)] hover:text-[var(--color-ink)]',
                )}
              >
                <Server className="h-3.5 w-3.5" />
                <span>Sources &amp; AI</span>
              </Link>
            </nav>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <Link
              to="/sources"
              className={cn(
                'hidden items-center gap-1.5 rounded-[var(--radius-md)] border px-2 py-1 text-[11px] font-medium transition-colors duration-100 md:inline-flex',
                hasDegraded
                  ? 'border-[var(--color-warn-border)] bg-[var(--color-warn-bg)] text-[var(--color-warn)]'
                  : 'border-[var(--color-rule)] bg-[var(--color-paper-2)] text-[var(--color-ink-2)] hover:border-[var(--color-rule-2)]',
              )}
            >
              <Activity
                className={cn(
                  'h-3 w-3 shrink-0',
                  hasDegraded
                    ? 'text-[var(--color-warn)]'
                    : 'text-[var(--color-deal)]',
                )}
              />
              {sources.length > 0 ? (
                <span className="flex items-center divide-x divide-[var(--color-rule)]">
                  {sources.map((s) => {
                    const label = getSourceLabel(s.id);
                    const statusLabel =
                      s.latestStatus === 'failed'
                        ? 'Down'
                        : s.latestStatus === 'degraded'
                          ? 'Degraded'
                          : 'Healthy';
                    const showStatusWord =
                      s.latestStatus === 'failed' ||
                      s.latestStatus === 'degraded';
                    return (
                      <span
                        key={s.id}
                        title={`${s.name}: ${statusLabel}`}
                        className={cn(
                          'inline-flex items-center gap-1 px-1.5 first:pl-0.5 last:pr-0.5',
                          s.latestStatus === 'failed'
                            ? 'text-[var(--color-danger)]'
                            : s.latestStatus === 'degraded'
                              ? 'text-[var(--color-warn)]'
                              : 'text-[var(--color-ink-2)]',
                        )}
                      >
                        <span>{label}</span>
                        {showStatusWord && (
                          <span className="font-mono-num text-[10px]">
                            {statusLabel}
                          </span>
                        )}
                      </span>
                    );
                  })}
                </span>
              ) : (
                <span>Sources ready</span>
              )}
            </Link>

            <Link to="/hunts/new">
              <Button size="sm" variant="primary">
                <Plus className="h-3.5 w-3.5" />
                <span>New Hunt</span>
              </Button>
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[var(--container-max)] px-4 py-4 sm:px-5">
        {children}
      </main>
    </div>
  );
}
