import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import {
  ArrowRight,
  Compass,
  Loader2,
  Play,
  Plus,
  Search,
  Sparkles,
  Square,
  Trash2,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { DeleteHuntDialog } from '../components/DeleteHuntDialog';
import { SellerPreferenceBadge } from '../components/SellerPreferenceSelector';
import { SourceScopePills } from '../components/SourceSelector';
import {
  Badge,
  Button,
  Card,
  Input,
  ScoreMeter,
  useToast,
} from '../components/ui';
import { api, type HuntListItemDto } from '../lib/api';
import { cn } from '../lib/cn';
import {
  formatEur,
  formatPctDelta,
  getSourceBadgeClass,
  getSourceLabel,
  GOAL_PROFILE_LABELS,
  TARGET_ROLE_LABELS,
} from '../lib/format';

const STARTER_PROMPTS = [
  {
    label: 'Enclosed Multi-Color 3D Printer',
    tag: 'PLAN.md Reference',
    prompt:
      'Mainly looking for Elegoo Centauri Carbon 2 Combo around €400 to €450. Open to similar enclosed CoreXY multi-color printers like Anycubic Kobra S1 Combo, or a Bambu Lab P2S/P1S Combo if an exceptional deal appears under €600. Working condition only, willing to wait 2 to 3 months.',
    referencePriceEur: 499,
    goalProfile: 'best_new_deal' as const,
    searchDepth: 'deep' as const,
  },
  {
    label: 'ThinkPad T14 / X1 Carbon (32GB)',
    tag: 'Used Workhorse',
    prompt:
      'Looking for a clean Lenovo ThinkPad T14 Gen 3/4 or X1 Carbon Gen 10+ with 32GB RAM and good battery around €550 to €700. Stretch upgrade for a Mint Z13 or T14s OLED under €850. Must have US or Serbian backlit keyboard, no BIOS lock or cracked chassis.',
    referencePriceEur: 1100,
    goalProfile: 'like_new_open_box' as const,
    searchDepth: 'focused' as const,
  },
  {
    label: 'Sony A6700 / Fuji X-S20 Kit',
    tag: 'Mirrorless Camera',
    prompt:
      'Hunting for a Sony A6700 body or Sigma 18-50 kit around €1050 to €1200, low shutter count under 15k. Also open to Fujifilm X-S20 under €1100 or a stretch deal on Sony A7 IV under €1550.',
    referencePriceEur: 1450,
    goalProfile: 'like_new_open_box' as const,
    searchDepth: 'deep' as const,
  },
];

export function HomePage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { pushToast } = useToast();
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'paused'>(
    'all',
  );
  const [deleteTarget, setDeleteTarget] = useState<HuntListItemDto | null>(
    null,
  );
  const [busyHuntId, setBusyHuntId] = useState<string | null>(null);

  const { data, isLoading, error } = useQuery({
    queryKey: ['hunts'],
    queryFn: api.listHunts,
    refetchInterval: 20_000,
  });

  const stopHuntMut = useMutation({
    mutationFn: (huntId: string) => api.stopHunt(huntId, { pauseHunt: true }),
    onMutate: (huntId) => setBusyHuntId(huntId),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ['hunts'] });
      void qc.invalidateQueries({ queryKey: ['hunt', res.hunt.id] });
      pushToast({
        title: res.scanStopped ? 'Scan stopped & hunt paused' : 'Hunt stopped',
        description: `"${res.hunt.title}" is now paused.`,
        tone: 'default',
      });
    },
    onError: (err) => {
      pushToast({
        title: 'Could not stop hunt',
        description: err instanceof Error ? err.message : String(err),
        tone: 'error',
      });
    },
    onSettled: () => setBusyHuntId(null),
  });

  const resumeHuntMut = useMutation({
    mutationFn: (huntId: string) =>
      api.updateHunt(huntId, { status: 'active' }),
    onMutate: (huntId) => setBusyHuntId(huntId),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ['hunts'] });
      void qc.invalidateQueries({ queryKey: ['hunt', res.hunt.id] });
      pushToast({
        title: 'Hunt resumed',
        description: `"${res.hunt.title}" is active again.`,
        tone: 'success',
      });
    },
    onError: (err) => {
      pushToast({
        title: 'Could not resume hunt',
        description: err instanceof Error ? err.message : String(err),
        tone: 'error',
      });
    },
    onSettled: () => setBusyHuntId(null),
  });

  const deleteHuntMut = useMutation({
    mutationFn: (huntId: string) => api.deleteHunt(huntId),
    onSuccess: (_res, huntId) => {
      const title = deleteTarget?.title ?? 'Hunt';
      setDeleteTarget(null);
      qc.removeQueries({ queryKey: ['hunt', huntId] });
      void qc.invalidateQueries({ queryKey: ['hunts'] });
      pushToast({
        title: 'Hunt deleted',
        description: `Permanently removed "${title}".`,
        tone: 'default',
      });
    },
    onError: (err) => {
      pushToast({
        title: 'Could not delete hunt',
        description: err instanceof Error ? err.message : String(err),
        tone: 'error',
      });
    },
  });

  const hunts = data?.hunts ?? [];
  const activeCount = useMemo(
    () => hunts.filter((h) => h.status === 'active').length,
    [hunts],
  );
  const pausedCount = useMemo(
    () => hunts.filter((h) => h.status === 'paused').length,
    [hunts],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return hunts.filter((h) => {
      if (statusFilter === 'active' && h.status !== 'active') return false;
      if (statusFilter === 'paused' && h.status !== 'paused') return false;
      if (!q) return true;
      return (
        h.title.toLowerCase().includes(q) ||
        h.userPrompt.toLowerCase().includes(q) ||
        h.targets.some((t) => t.modelName.toLowerCase().includes(q))
      );
    });
  }, [hunts, search, statusFilter]);

  return (
    <div className="space-y-4">
      {/* Compact Command Toolbar */}
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
        <div className="flex flex-wrap items-baseline gap-2.5">
          <h1 className="text-xl font-semibold tracking-tight text-[var(--color-ink)]">
            Active Hunts
          </h1>
          {hunts.length > 0 && (
            <div className="flex items-center gap-2 text-xs text-[var(--color-muted)]">
              <span className="font-mono-num text-[var(--color-deal)]">
                {activeCount} active
              </span>
              {pausedCount > 0 && (
                <span className="font-mono-num text-[var(--color-warn)]">
                  {pausedCount} paused
                </span>
              )}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-56 sm:w-64">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--color-subtle)]" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter hunts or models..."
              className="pl-8 text-xs"
            />
          </div>

          <div
            className="inline-flex h-8 items-center rounded-[var(--radius-md)] border border-[var(--color-rule-2)] bg-[var(--color-surface)] p-0.5 text-xs"
            role="group"
            aria-label="Filter by hunt status"
          >
            {(['all', 'active', 'paused'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setStatusFilter(tab)}
                className={cn(
                  'h-full rounded-[var(--radius-sm)] px-2.5 font-medium capitalize transition-colors duration-100 cursor-pointer',
                  statusFilter === tab
                    ? 'bg-[var(--color-graphite)] text-[var(--color-graphite-ink)]'
                    : 'text-[var(--color-muted)] hover:text-[var(--color-ink)]',
                )}
              >
                {tab}
              </button>
            ))}
          </div>
        </div>
      </div>

      {error && (
        <div className="rounded-[var(--radius-md)] border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-3.5 py-2.5 text-xs text-[var(--color-danger)]">
          Could not load hunts:{' '}
          {error instanceof Error ? error.message : String(error)}
        </div>
      )}

      {isLoading ? (
        <Card className="divide-y divide-[var(--color-rule)] overflow-hidden">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-[72px] animate-pulse bg-[var(--color-paper-2)]/60" />
          ))}
        </Card>
      ) : hunts.length === 0 ? (
        <Card className="overflow-hidden">
          <div className="border-b border-[var(--color-rule)] bg-[var(--color-paper-2)] px-5 py-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-[var(--color-ink)]">
                  Start your first buying mission
                </h2>
                <p className="mt-0.5 max-w-2xl text-xs leading-relaxed text-[var(--color-ink-2)]">
                  Describe your primary model, acceptable alternatives, and stretch
                  upgrades in plain language. Product Hunt compiles Serbian KP, ePonuda,
                  Ananas &amp; Gigatron queries and filters noise with zero-output
                  Gemini Decision 1.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Link to="/hunts/new">
                  <Button size="sm">
                    <Plus className="h-3.5 w-3.5" />
                    <span>Write Custom Prompt</span>
                  </Button>
                </Link>
                <Link to="/sources">
                  <Button size="sm" variant="outline">
                    Inspect Sources
                  </Button>
                </Link>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 divide-y divide-[var(--color-rule)] md:grid-cols-3 md:divide-x md:divide-y-0">
            {STARTER_PROMPTS.map((starter) => (
              <button
                key={starter.label}
                type="button"
                onClick={() =>
                  void navigate({
                    to: '/hunts/new',
                    search: {
                      prompt: starter.prompt,
                      msrp: starter.referencePriceEur,
                      goal: starter.goalProfile,
                      depth: starter.searchDepth,
                    },
                  })
                }
                className="group flex flex-col justify-between p-4 text-left transition-colors duration-100 hover:bg-[var(--color-paper-2)] cursor-pointer"
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <Badge tone="neutral">{starter.tag}</Badge>
                    <span className="font-mono-num text-[11px] text-[var(--color-muted)]">
                      Ref {formatEur(starter.referencePriceEur)}
                    </span>
                  </div>
                  <div className="mt-2 text-sm font-semibold text-[var(--color-ink)] group-hover:text-[var(--color-accent)]">
                    {starter.label}
                  </div>
                  <p className="mt-1 line-clamp-3 text-xs leading-relaxed text-[var(--color-muted)]">
                    {starter.prompt}
                  </p>
                </div>
                <div className="mt-3 inline-flex items-center gap-1 text-xs font-medium text-[var(--color-accent)]">
                  <Sparkles className="h-3 w-3" />
                  <span>Use starter prompt</span>
                  <ArrowRight className="h-3 w-3 transition-transform duration-100 group-hover:translate-x-0.5" />
                </div>
              </button>
            ))}
          </div>
        </Card>
      ) : filtered.length === 0 ? (
        <Card className="px-6 py-8 text-center">
          <p className="text-xs text-[var(--color-muted)]">
            No hunts match your current filter.
          </p>
          <Button
            variant="outline"
            size="xs"
            className="mt-2.5"
            onClick={() => {
              setSearch('');
              setStatusFilter('all');
            }}
          >
            Clear filters
          </Button>
        </Card>
      ) : (
        /* Dense Watchlist Ledger */
        <Card className="overflow-hidden">
          <div className="hidden grid-cols-[minmax(0,1.9fr)_minmax(0,1.15fr)_minmax(0,1.35fr)_84px_124px_108px] items-center gap-3 border-b border-[var(--color-rule)] bg-[var(--color-paper-2)] px-4 py-2 text-xs font-medium text-[var(--color-muted)] lg:grid">
            <div>Hunt &amp; targets</div>
            <div>Scope</div>
            <div className="text-right">Best deal</div>
            <div className="text-right">Top score</div>
            <div className="text-right">Funnel</div>
            <div className="text-right">Actions</div>
          </div>

          <div className="divide-y divide-[var(--color-rule)]">
            {filtered.map((hunt) => (
              <HuntLedgerRow
                key={hunt.id}
                hunt={hunt}
                isBusy={busyHuntId === hunt.id}
                onStop={() => stopHuntMut.mutate(hunt.id)}
                onResume={() => resumeHuntMut.mutate(hunt.id)}
                onDelete={() => setDeleteTarget(hunt)}
              />
            ))}
          </div>
        </Card>
      )}

      <DeleteHuntDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        huntTitle={deleteTarget?.title ?? ''}
        isDeleting={deleteHuntMut.isPending}
        onConfirm={() => {
          if (deleteTarget) {
            deleteHuntMut.mutate(deleteTarget.id);
          }
        }}
      />
    </div>
  );
}

function HuntLedgerRow({
  hunt,
  isBusy,
  onStop,
  onResume,
  onDelete,
}: {
  hunt: HuntListItemDto;
  isBusy: boolean;
  onStop: () => void;
  onResume: () => void;
  onDelete: () => void;
}) {
  const best = hunt.bestDeal;
  const refPrice = best?.referencePriceEur ?? hunt.referencePriceEur;
  const isDiscount =
    best?.vsMsrpPct !== null &&
    best?.vsMsrpPct !== undefined &&
    best.vsMsrpPct < 0;
  const isPaused = hunt.status === 'paused';
  const activeTargets = hunt.targets.filter((t) => t.enabled);
  const targetSummary =
    activeTargets.length > 0
      ? activeTargets.map((t) => t.modelName).join(', ')
      : hunt.userPrompt;

  return (
    <div
      data-testid={`hunt-card-${hunt.id}`}
      className={cn(
        'group grid grid-cols-1 gap-3 px-4 py-3 transition-colors duration-100 hover:bg-[var(--color-paper-2)]/70 lg:grid-cols-[minmax(0,1.9fr)_minmax(0,1.15fr)_minmax(0,1.35fr)_84px_124px_108px] lg:items-center',
        isPaused && 'bg-[var(--color-paper)]/55',
      )}
    >
      {/* Col 1: Hunt Title & Targets */}
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone={hunt.status === 'active' ? 'emerald' : 'amber'}>
            {hunt.status === 'active' ? 'Active' : 'Paused'}
          </Badge>
          {hunt.scanInProgress && (
            <Badge tone="sky">
              <Loader2 className="h-3 w-3 animate-spin" />
              <span>Scanning</span>
            </Badge>
          )}
          <Link
            to="/hunts/$id"
            params={{ id: hunt.id }}
            className="truncate text-sm font-semibold text-[var(--color-ink)] transition-colors duration-100 hover:text-[var(--color-accent)]"
          >
            {hunt.title}
          </Link>
        </div>
        <p className="mt-0.5 truncate text-xs text-[var(--color-muted)]">
          {targetSummary}
        </p>
      </div>

      {/* Col 2: Scope (Goal + Sources + Seller Pref) */}
      <div className="flex flex-wrap items-center gap-1">
        <Badge tone="neutral">{GOAL_PROFILE_LABELS[hunt.goalProfile]}</Badge>
        {hunt.searchDepth === 'deep' && (
          <Badge tone="indigo">
            <Compass className="h-3 w-3" />
            <span>Deep</span>
          </Badge>
        )}
        <SourceScopePills enabledSources={hunt.enabledSourcesJson} />
        <SellerPreferenceBadge sellerPreference={hunt.sellerPreference} />
      </div>

      {/* Col 3: Best Deal */}
      <div className="min-w-0 lg:text-right">
        {best ? (
          <div>
            <div className="flex flex-wrap items-baseline gap-1.5 lg:justify-end">
              <span className="font-mono-num text-[15px] font-semibold text-[var(--color-ink)]">
                {formatEur(best.priceEur)}
              </span>
              {best.vsMsrpPct !== null && (
                <span
                  className={cn(
                    'font-mono-num rounded-[3px] px-1 py-0.5 text-[11px] font-semibold leading-none',
                    isDiscount
                      ? 'bg-[var(--color-deal-bg)] text-[var(--color-deal)]'
                      : 'bg-[var(--color-warn-bg)] text-[var(--color-warn)]',
                  )}
                >
                  {formatPctDelta(best.vsMsrpPct)}
                </span>
              )}
              {refPrice !== null && (
                <span className="font-mono-num text-[11px] text-[var(--color-muted)]">
                  vs {formatEur(refPrice)}
                </span>
              )}
              {hunt.euFloorEur !== null && hunt.euFloorEur !== undefined && (
                <span
                  data-testid={`home-eu-floor-${hunt.id}`}
                  className={cn(
                    'font-mono-num rounded-[3px] border px-1 py-0.5 text-[10px] font-medium leading-none',
                    best.vsEuPct !== null &&
                      best.vsEuPct !== undefined &&
                      best.vsEuPct <= 0
                      ? 'border-[var(--color-deal-border)] bg-[var(--color-deal-bg)] text-[var(--color-deal)]'
                      : best.vsEuPct !== null &&
                          best.vsEuPct !== undefined &&
                          best.vsEuPct > 10
                        ? 'border-[var(--color-warn-border)] bg-[var(--color-warn-bg)] text-[var(--color-warn)]'
                        : 'border-[var(--color-rule)] bg-[var(--color-paper-2)] text-[var(--color-ink-2)]',
                  )}
                  title={`German EU floor: ${formatEur(hunt.euFloorEur)}`}
                >
                  EU {formatEur(hunt.euFloorEur)}
                  {best.vsEuPct !== null && best.vsEuPct !== undefined
                    ? ` (${formatPctDelta(best.vsEuPct)})`
                    : ''}
                </span>
              )}
            </div>
            <div className="mt-1 flex items-center gap-1.5 lg:justify-end">
              <span className="truncate text-[11px] text-[var(--color-ink-2)]">
                {best.title}
              </span>
              <Badge
                className={cn(
                  'shrink-0 px-1 py-0 text-[10px]',
                  getSourceBadgeClass(best.sourceId),
                )}
              >
                {getSourceLabel(best.sourceId)}
              </Badge>
              {(best.isHiddenGem || best.targetRole === 'stretch') && (
                <Badge
                  tone={best.isHiddenGem ? 'indigo' : 'amber'}
                  className="shrink-0 px-1 py-0 text-[10px]"
                >
                  {best.isHiddenGem
                    ? 'Gem'
                    : best.targetRole
                      ? TARGET_ROLE_LABELS[best.targetRole]
                      : ''}
                </Badge>
              )}
            </div>
          </div>
        ) : (
          <div className="flex items-baseline gap-2 text-xs text-[var(--color-muted)] lg:flex-col lg:items-end lg:gap-0.5">
            <span>No ranked deals</span>
            <div className="flex flex-wrap items-center gap-1.5">
              {refPrice !== null && (
                <span className="font-mono-num text-[11px]">
                  Ref {formatEur(refPrice)}
                </span>
              )}
              {hunt.euFloorEur !== null && hunt.euFloorEur !== undefined && (
                <span className="font-mono-num rounded-[3px] border border-[var(--color-rule)] bg-[var(--color-paper-2)] px-1 py-0.5 text-[10px] font-medium text-[var(--color-ink-2)]">
                  EU {formatEur(hunt.euFloorEur)}
                </span>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Col 4: Top Score */}
      <div className="flex items-center justify-between lg:justify-end">
        <span className="text-[11px] text-[var(--color-muted)] lg:hidden">
          Top score
        </span>
        <ScoreMeter score={hunt.topScore} compact />
      </div>

      {/* Col 5: Funnel & Targets */}
      <div className="flex items-center justify-between gap-2 text-xs lg:flex-col lg:items-end lg:gap-0.5">
        <div className="font-mono-num text-[11px] text-[var(--color-ink-2)]">
          {hunt.funnelStats.scanned} in / {hunt.funnelStats.opened} open
        </div>
        <div className="font-mono-num text-[11px] text-[var(--color-muted)]">
          {hunt.funnelStats.filteredPct}% cut ({hunt.top5Count}/5)
        </div>
      </div>

      {/* Col 6: Quick Actions */}
      <div className="flex items-center justify-end gap-1">
        {isPaused && !hunt.scanInProgress ? (
          <Button
            size="xs"
            variant="outline"
            disabled={isBusy}
            data-testid={`home-resume-hunt-${hunt.id}`}
            onClick={onResume}
            title="Resume hunt"
            className="hover:border-[var(--color-deal-border)] hover:bg-[var(--color-deal-bg)] hover:text-[var(--color-deal)]"
          >
            <Play className="h-3 w-3" />
            <span>Resume</span>
          </Button>
        ) : (
          <Button
            size="xs"
            variant="outline"
            disabled={isBusy}
            data-testid={`home-stop-hunt-${hunt.id}`}
            onClick={onStop}
            title={
              hunt.scanInProgress
                ? 'Stop scan and pause hunt'
                : 'Stop (pause) hunt'
            }
            className="hover:border-[var(--color-warn-border)] hover:bg-[var(--color-warn-bg)] hover:text-[var(--color-warn)]"
          >
            <Square className="h-3 w-3" />
            <span>Stop</span>
          </Button>
        )}
        <button
          type="button"
          disabled={isBusy}
          data-testid={`home-delete-hunt-${hunt.id}`}
          aria-label={`Delete ${hunt.title}`}
          title={`Delete "${hunt.title}"`}
          onClick={onDelete}
          className="inline-flex h-[26px] w-[26px] items-center justify-center rounded-[var(--radius-md)] border border-transparent text-[var(--color-muted)] transition-colors duration-100 hover:border-[var(--color-danger-border)] hover:bg-[var(--color-danger-bg)] hover:text-[var(--color-danger)] disabled:opacity-45 cursor-pointer"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
