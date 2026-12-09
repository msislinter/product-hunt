import type { FeedbackScope, SellerType } from '@product-hunt/db/types';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  ArrowUpDown,
  Bookmark,
  BookmarkCheck,
  CheckCircle2,
  ChevronDown,
  ExternalLink,
  Fingerprint,
  History,
  ImageOff,
  Layers,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  ScanSearch,
  Search,
  Settings2,
  ShieldCheck,
  Sparkles,
  Square,
  Tag,
  Trash2,
  TrendingDown,
  Wand2,
  XCircle,
} from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import {
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { DeleteHuntDialog } from '../components/DeleteHuntDialog';
import { EditHuntDrawer } from '../components/EditHuntDrawer';
import { NotGoodPopover } from '../components/NotGoodPopover';
import { PriceHistoryDialog } from '../components/PriceHistoryDialog';
import { getUniqueSearchTags } from '../components/SearchTagsEditor';
import {
  SellerPreferenceBadge,
  SellerTypeBadge,
} from '../components/SellerPreferenceSelector';
import { SourceScopePills } from '../components/SourceSelector';
import {
  Badge,
  Button,
  Card,
  Input,
  ScoreMeter,
  Switch,
  useToast,
} from '../components/ui';
import {
  api,
  type EnrichedOfferDto,
  type HuntDetailResponse,
  type QueryHealthItemDto,
  type QueryHealthSuggestionDto,
} from '../lib/api';
import { cn } from '../lib/cn';
import {
  formatEur,
  formatExpiredReason,
  formatPctDelta,
  formatRawPrice,
  formatRelativeTime,
  getSourceBadgeClass,
  getSourceLabel,
  GOAL_PROFILE_LABELS,
  TARGET_ROLE_LABELS,
  truncatePhotoHash,
} from '../lib/format';

type SecondaryTab =
  | 'evaluated'
  | 'trend'
  | 'unpriced'
  | 'query_health'
  | 'rules';

const CLEAN_EVALUATED_STATUSES = new Set([
  'top_ranked',
  'saved',
  'inspected',
  'discovered',
]);

function formatDiscoveredByQuery(
  raw: string | null | undefined,
): { kind: 'sweep' | 'query'; label: string } | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  if (trimmed.toLowerCase().startsWith('category:')) {
    const rest = trimmed.slice('category:'.length).trim();
    return { kind: 'sweep', label: rest ? `Sweep: ${rest}` : 'Sweep' };
  }
  return { kind: 'query', label: trimmed };
}

export function HuntDetailPage() {
  const { id } = useParams({ from: '/hunts/$id' });
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { pushToast } = useToast();

  const [activeTab, setActiveTab] = useState<SecondaryTab>('evaluated');
  const [editDrawerOpen, setEditDrawerOpen] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [historyOffer, setHistoryOffer] = useState<EnrichedOfferDto | null>(
    null,
  );
  const [newRuleText, setNewRuleText] = useState('');
  const [evalStatusFilter, setEvalStatusFilter] = useState<string>('evaluated');
  const [evalSellerFilter, setEvalSellerFilter] = useState<'all' | SellerType>(
    'all',
  );
  const [evalSearch, setEvalSearch] = useState('');
  const [evalSort, setEvalSort] = useState<'score' | 'price' | 'recent'>(
    'score',
  );
  const [aiEnhancedHealth, setAiEnhancedHealth] = useState(false);
  const secondaryTabsRef = useRef<HTMLElement>(null);

  const { data, isLoading, error } = useQuery({
    queryKey: ['hunt', id],
    queryFn: () => api.getHuntDetail(id),
    refetchInterval: (query) => {
      const running = query.state.data?.scanState.running;
      return running ? 3000 : 30_000;
    },
  });

  const { data: trendData, isLoading: trendLoading } = useQuery({
    queryKey: ['hunt-trend', id],
    queryFn: () => api.getHuntTrend(id),
    enabled: activeTab === 'trend',
  });

  const { data: queryHealthData, isLoading: queryHealthLoading } = useQuery({
    queryKey: ['hunt-query-health', id],
    queryFn: () => api.getHuntQueryHealth(id, { ai: false }),
    staleTime: 30_000,
  });

  const aiRewritesMut = useMutation({
    mutationFn: () => api.getHuntQueryHealth(id, { ai: true }),
    onSuccess: (report) => {
      qc.setQueryData(['hunt-query-health', id], report);
      setAiEnhancedHealth(true);
      const count = report.queries.reduce(
        (sum, q) => sum + q.suggestions.length,
        0,
      );
      pushToast({
        title: 'AI query rewrites ready',
        description:
          count > 0
            ? `Refreshed ${count} optimization suggestion${count === 1 ? '' : 's'} with localized Serbian rewrites.`
            : 'All tracked queries look clean — no AI rewrites needed.',
        tone: 'success',
      });
    },
    onError: (err) => {
      pushToast({
        title: 'AI rewrite request failed',
        description: err instanceof Error ? err.message : String(err),
        tone: 'error',
      });
    },
  });

  const applySuggestionMut = useMutation({
    mutationFn: (suggestion: QueryHealthSuggestionDto) =>
      api.applyQueryHealthSuggestion(id, suggestion),
    onSuccess: (res, suggestion) => {
      setAiEnhancedHealth(false);
      void qc.invalidateQueries({ queryKey: ['hunt', id] });
      void qc.invalidateQueries({ queryKey: ['hunt-query-health', id] });
      void qc.invalidateQueries({ queryKey: ['hunts'] });
      pushToast({
        title: `Applied: ${suggestion.title}`,
        description: `Hunt plan updated to v${res.hunt.planVersion}. Changes take effect on the next scan.`,
        tone: 'success',
      });
    },
    onError: (err) => {
      pushToast({
        title: 'Could not apply suggestion',
        description: err instanceof Error ? err.message : String(err),
        tone: 'error',
      });
    },
  });

  const scanMut = useMutation({
    mutationFn: () => api.scanHunt(id, { mode: 'steady', async: false }),
    onSuccess: (res) => {
      setAiEnhancedHealth(false);
      void qc.invalidateQueries({ queryKey: ['hunt', id] });
      void qc.invalidateQueries({ queryKey: ['hunt-trend', id] });
      void qc.invalidateQueries({ queryKey: ['hunt-query-health', id] });
      void qc.invalidateQueries({ queryKey: ['hunts'] });
      const cards =
        res.runSummaries?.reduce((s, r) => s + r.cardsFound, 0) ?? 0;
      const inspected =
        res.runSummaries?.reduce((s, r) => s + r.stage3Inspected, 0) ?? 0;
      pushToast({
        title: 'Scan completed',
        description: `Scanned ${cards} cards and deeply inspected ${inspected} listings.`,
        tone: 'success',
      });
    },
    onError: (err) => {
      pushToast({
        title: 'Scan failed',
        description: err instanceof Error ? err.message : String(err),
        tone: 'error',
      });
    },
  });

  const livenessMut = useMutation({
    mutationFn: () => api.checkHuntLiveness(id),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ['hunt', id] });
      void qc.invalidateQueries({ queryKey: ['hunt-trend', id] });
      void qc.invalidateQueries({ queryKey: ['hunts'] });
      void qc.invalidateQueries({ queryKey: ['sources'] });

      if (res.offersChecked === 0) {
        pushToast({
          title: 'Availability check complete',
          description: 'No active Top 5 or saved listings to check yet.',
          tone: 'default',
        });
        return;
      }

      const parts: string[] = [
        `Checked ${res.offersChecked} listing${res.offersChecked === 1 ? '' : 's'}`,
      ];
      if (res.expiredOffers.length > 0) {
        const promoText =
          res.promotedOffers.length > 0
            ? ` (promoted ${res.promotedOffers.length})`
            : '';
        parts.push(`${res.expiredOffers.length} expired${promoText}`);
      }
      if (res.priceDrops.length > 0) {
        parts.push(
          `${res.priceDrops.length} price drop${res.priceDrops.length === 1 ? '' : 's'}`,
        );
      }
      if (res.expiredOffers.length === 0 && res.priceDrops.length === 0) {
        parts.push('All still active');
      }

      pushToast({
        title: 'Availability checked',
        description: parts.join(', '),
        tone:
          res.expiredOffers.length > 0 || res.priceDrops.length > 0
            ? 'success'
            : 'default',
      });
    },
    onError: (err) => {
      pushToast({
        title: 'Availability check failed',
        description: err instanceof Error ? err.message : String(err),
        tone: 'error',
      });
    },
  });

  const reevalMut = useMutation({
    mutationFn: () => api.reevaluateHunt(id, false),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ['hunt', id] });
      void qc.invalidateQueries({ queryKey: ['hunts'] });
      pushToast({
        title: 'Re-evaluation complete',
        description: `Re-scored ${res.evaluatedCount} stored listings without re-scraping.`,
        tone: 'success',
      });
    },
    onError: (err) => {
      pushToast({
        title: 'Re-evaluation failed',
        description: err instanceof Error ? err.message : String(err),
        tone: 'error',
      });
    },
  });

  const stopHuntMut = useMutation({
    mutationFn: ({ pauseHunt }: { pauseHunt: boolean }) =>
      api.stopHunt(id, { pauseHunt }),
    onSuccess: (res, vars) => {
      void qc.invalidateQueries({ queryKey: ['hunt', id] });
      void qc.invalidateQueries({ queryKey: ['hunts'] });
      if (!vars.pauseHunt) {
        pushToast({
          title: res.scanStopped ? 'Scan stopped' : 'No active scan running',
          description: res.scanStopped
            ? 'Halted the current scan cleanly while preserving processed offers.'
            : undefined,
          tone: 'default',
        });
      } else {
        pushToast({
          title: res.scanStopped
            ? 'Scan stopped & hunt paused'
            : 'Hunt stopped',
          description: 'Scheduled scans are paused until you resume.',
          tone: 'default',
        });
      }
    },
    onError: (err) => {
      pushToast({
        title: 'Could not stop hunt',
        description: err instanceof Error ? err.message : String(err),
        tone: 'error',
      });
    },
  });

  const resumeHuntMut = useMutation({
    mutationFn: () => api.updateHunt(id, { status: 'active' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['hunt', id] });
      void qc.invalidateQueries({ queryKey: ['hunts'] });
      pushToast({
        title: 'Hunt resumed',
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
  });

  const deleteHuntMut = useMutation({
    mutationFn: () => api.deleteHunt(id),
    onSuccess: () => {
      const title = data?.hunt.title ?? 'Hunt';
      setDeleteDialogOpen(false);
      qc.removeQueries({ queryKey: ['hunt', id] });
      void qc.invalidateQueries({ queryKey: ['hunts'] });
      pushToast({
        title: 'Hunt deleted',
        description: `Permanently removed "${title}".`,
        tone: 'default',
      });
      void navigate({ to: '/' });
    },
    onError: (err) => {
      pushToast({
        title: 'Could not delete hunt',
        description: err instanceof Error ? err.message : String(err),
        tone: 'error',
      });
    },
  });

  const saveOfferMut = useMutation({
    mutationFn: (offerId: string) => api.toggleSaveOffer(offerId),
    onMutate: async (offerId) => {
      await qc.cancelQueries({ queryKey: ['hunt', id] });
      const prev = qc.getQueryData<HuntDetailResponse>(['hunt', id]);
      if (prev) {
        const flip = (list: EnrichedOfferDto[]) =>
          list.map((o) =>
            o.id === offerId
              ? {
                  ...o,
                  status:
                    o.status === 'saved'
                      ? ('top_ranked' as const)
                      : ('saved' as const),
                }
              : o,
          );
        qc.setQueryData<HuntDetailResponse>(['hunt', id], {
          ...prev,
          top5: flip(prev.top5),
          evaluatedOffers: flip(prev.evaluatedOffers),
        });
      }
      return { prev };
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.prev) qc.setQueryData(['hunt', id], ctx.prev);
      pushToast({
        title: 'Could not update saved state',
        description: err instanceof Error ? err.message : String(err),
        tone: 'error',
      });
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['hunt', id] });
      void qc.invalidateQueries({ queryKey: ['hunts'] });
    },
  });

  const rejectOfferMut = useMutation({
    mutationFn: ({
      offerId,
      payload,
    }: {
      offerId: string;
      payload: {
        scope: FeedbackScope;
        reasonCode?: string | null;
        userNote?: string | null;
        targetBudgetEur?: number | null;
        blockSeller?: boolean;
      };
    }) => api.rejectOffer(offerId, payload),
    onSuccess: (_res, vars) => {
      void qc.invalidateQueries({ queryKey: ['hunt', id] });
      void qc.invalidateQueries({ queryKey: ['hunts'] });
      const desc =
        vars.payload.scope === 'general_rule'
          ? 'Added as an active Decision 1 rule and refreshed Top 5.'
          : vars.payload.scope === 'drop_target'
            ? 'Disabled that target model and refreshed Top 5.'
            : vars.payload.scope === 'tighten_target'
              ? 'Tightened target budget & alert bar and refreshed Top 5.'
              : 'Listing hidden and fingerprint suppressed.';
      pushToast({
        title: 'Feedback learned',
        description: desc,
        tone: 'success',
      });
    },
    onError: (err) => {
      pushToast({
        title: 'Could not record feedback',
        description: err instanceof Error ? err.message : String(err),
        tone: 'error',
      });
    },
  });

  const promoteModelMut = useMutation({
    mutationFn: (offer: EnrichedOfferDto) =>
      api.createTarget(id, {
        modelName: offer.title.slice(0, 64),
        role: 'alternative',
        origin: 'discovered',
        referencePriceEur: offer.priceEur
          ? Math.round(offer.priceEur * 1.15)
          : (data?.hunt.referencePriceEur ?? null),
        maxBudgetEur: offer.priceEur ? Math.round(offer.priceEur * 1.05) : null,
        alertThreshold: 84,
        enabled: true,
        promoteOfferId: offer.id,
      }),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ['hunt', id] });
      void qc.invalidateQueries({ queryKey: ['hunts'] });
      pushToast({
        title: 'Promoted to tracked target',
        description: `Now tracking "${res.target.modelName}" as an Alternative target.`,
        tone: 'success',
      });
    },
    onError: (err) => {
      pushToast({
        title: 'Could not promote model',
        description: err instanceof Error ? err.message : String(err),
        tone: 'error',
      });
    },
  });

  const addRuleMut = useMutation({
    mutationFn: () => api.addFeedbackRule(id, newRuleText.trim()),
    onSuccess: () => {
      setNewRuleText('');
      void qc.invalidateQueries({ queryKey: ['hunt', id] });
      pushToast({
        title: 'Learned rule added',
        description: 'Distilled into a Gemini Decision 1 yes/no check.',
        tone: 'success',
      });
    },
    onError: (err) => {
      pushToast({
        title: 'Could not add rule',
        description: err instanceof Error ? err.message : String(err),
        tone: 'error',
      });
    },
  });

  const toggleRuleMut = useMutation({
    mutationFn: ({ ruleId, active }: { ruleId: string; active: boolean }) =>
      api.toggleFeedbackRule(ruleId, active),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['hunt', id] });
    },
  });

  const refreshEuMut = useMutation({
    mutationFn: () => api.refreshEuBenchmark(id, { forceRefresh: true }),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ['hunt', id] });
      void qc.invalidateQueries({ queryKey: ['hunts'] });
      void qc.invalidateQueries({ queryKey: ['sources'] });
      const low = res.primarySnapshot?.lowestEur;
      pushToast({
        title: low !== null && low !== undefined ? `EU floor updated: ${formatEur(low)}` : 'EU benchmark refreshed',
        description:
          low !== null && low !== undefined
            ? `idealo.de ${formatEur(res.primarySnapshot?.idealoLowEur)} · Amazon.de ${formatEur(res.primarySnapshot?.amazonLowEur)}`
            : 'No matching German retail offers found for this query.',
        tone: low !== null && low !== undefined ? 'success' : 'default',
      });
    },
    onError: (err) => {
      pushToast({
        title: 'EU benchmark refresh failed',
        description: err instanceof Error ? err.message : String(err),
        tone: 'error',
      });
    },
  });

  const evalCounts = useMemo(() => {
    const items = data?.evaluatedOffers ?? [];
    let clean = 0;
    let skipped = 0;
    let expired = 0;
    for (const o of items) {
      if (CLEAN_EVALUATED_STATUSES.has(o.status)) clean += 1;
      else if (o.status === 'triaged_skip') skipped += 1;
      else if (o.status === 'expired') expired += 1;
    }
    return { clean, skipped, expired, total: items.length };
  }, [data?.evaluatedOffers]);

  const sortedEvaluated = useMemo(() => {
    const items = data?.evaluatedOffers ?? [];
    const needle = evalSearch.trim().toLowerCase();
    const filtered = items.filter((o) => {
      if (evalStatusFilter === 'evaluated') {
        if (!CLEAN_EVALUATED_STATUSES.has(o.status)) return false;
      } else if (evalStatusFilter !== 'all' && o.status !== evalStatusFilter) {
        return false;
      }
      if (evalSellerFilter !== 'all' && o.sellerType !== evalSellerFilter) {
        return false;
      }
      if (needle) {
        const hay = [
          o.title,
          o.targetModelName ?? '',
          o.location ?? '',
          o.discoveredByQuery ?? '',
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });
    return [...filtered].sort((a, b) => {
      if (evalSort === 'price') {
        return (
          (a.priceEur ?? Number.MAX_SAFE_INTEGER) -
          (b.priceEur ?? Number.MAX_SAFE_INTEGER)
        );
      }
      if (evalSort === 'recent') {
        return b.lastSeenAt.localeCompare(a.lastSeenAt);
      }
      return (b.huntUtilityScore ?? -1) - (a.huntUtilityScore ?? -1);
    });
  }, [
    data?.evaluatedOffers,
    evalStatusFilter,
    evalSellerFilter,
    evalSearch,
    evalSort,
  ]);

  if (isLoading) {
    return (
      <div className="space-y-3">
        <Card className="h-24 animate-pulse bg-[var(--color-paper-2)]/60" />
        <Card className="h-16 animate-pulse bg-[var(--color-paper-2)]/60" />
        <Card className="h-64 animate-pulse bg-[var(--color-paper-2)]/60" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <Card className="p-8 text-center">
        <p className="text-xs text-[var(--color-danger)]">
          {error instanceof Error ? error.message : 'Hunt not found.'}
        </p>
        <Link to="/" className="mt-3 inline-block">
          <Button variant="outline" size="xs">
            Back to Hunts
          </Button>
        </Link>
      </Card>
    );
  }

  const {
    hunt,
    targets,
    top5,
    evaluatedOffers,
    unpricedLeads,
    rejectedOffers,
    expiredOffers,
    feedbackRules,
    scanState,
    marketPulse,
  } = data;

  const isScanning = scanState.running || scanMut.isPending;

  // Deduplicated unique search tags across enabled targets
  const enabledTargets = targets.filter((t) => t.enabled);
  const uniqueSummaryTags: string[] = [];
  const seenTagKeys = new Set<string>();
  for (const t of enabledTargets) {
    for (const item of getUniqueSearchTags(
      t.sourceQueriesJson,
      hunt.enabledSourcesJson,
    )) {
      const k = item.tag.toLowerCase();
      if (!seenTagKeys.has(k)) {
        seenTagKeys.add(k);
        uniqueSummaryTags.push(item.tag);
      }
    }
  }

  return (
    <div className="space-y-4">
      {/* Unified Command Header */}
      <Card className="overflow-hidden">
        <div className="flex flex-col justify-between gap-3 p-4 lg:flex-row lg:items-start">
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <Link
                to="/"
                className="inline-flex items-center gap-1 text-xs font-medium text-[var(--color-muted)] transition-colors duration-100 hover:text-[var(--color-ink)]"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>Hunts</span>
              </Link>
              <span
                className="h-3.5 w-px bg-[var(--color-rule)]"
                aria-hidden="true"
              />
              <Badge tone={hunt.status === 'active' ? 'emerald' : 'amber'}>
                {hunt.status === 'active' ? 'Active' : hunt.status}
              </Badge>
              <Badge tone="neutral">
                {GOAL_PROFILE_LABELS[hunt.goalProfile]}
              </Badge>
              {hunt.searchDepth === 'deep' && (
                <Badge tone="indigo">Deep Search</Badge>
              )}
              <SourceScopePills enabledSources={hunt.enabledSourcesJson} />
              <SellerPreferenceBadge sellerPreference={hunt.sellerPreference} />
              <span className="font-mono-num text-[11px] text-[var(--color-muted)]">
                v{hunt.planVersion}
              </span>
            </div>

            <div className="flex flex-wrap items-baseline gap-2.5">
              <h1 className="text-xl font-semibold tracking-tight text-[var(--color-ink)]">
                {hunt.title}
              </h1>
              {hunt.officialUrl && (
                <a
                  href={hunt.officialUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-xs font-medium text-[var(--color-accent)] hover:text-[var(--color-accent-hover)]"
                >
                  <span>Official link</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </div>

            <p className="max-w-4xl text-xs leading-relaxed text-[var(--color-ink-2)]">
              {hunt.userPrompt}
            </p>
          </div>

          {/* Action Toolbar */}
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <Button
              size="xs"
              variant="outline"
              onClick={() => setEditDrawerOpen(true)}
            >
              <Settings2 className="h-3.5 w-3.5" />
              <span>Edit</span>
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={reevalMut.isPending}
              onClick={() => reevalMut.mutate()}
            >
              <RefreshCw
                className={cn(
                  'h-3.5 w-3.5',
                  reevalMut.isPending && 'animate-spin',
                )}
              />
              <span>Re-evaluate</span>
            </Button>
            {hunt.status === 'paused' ? (
              <Button
                size="xs"
                variant="outline"
                data-testid="resume-hunt-btn"
                disabled={resumeHuntMut.isPending}
                onClick={() => resumeHuntMut.mutate()}
              >
                <Play className="h-3.5 w-3.5" />
                <span>Resume</span>
              </Button>
            ) : (
              <Button
                size="xs"
                variant="outline"
                data-testid="stop-hunt-btn"
                disabled={stopHuntMut.isPending}
                onClick={() => stopHuntMut.mutate({ pauseHunt: true })}
              >
                <Square className="h-3.5 w-3.5" />
                <span>Stop</span>
              </Button>
            )}
            <Button
              size="xs"
              variant="outline"
              data-testid="check-availability-btn"
              disabled={isScanning || livenessMut.isPending}
              onClick={() => livenessMut.mutate()}
            >
              {livenessMut.isPending ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>Checking…</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="h-3.5 w-3.5 text-[var(--color-deal)]" />
                  <span>Check Availability</span>
                </>
              )}
            </Button>
            {isScanning ? (
              <Button
                size="xs"
                variant="danger"
                data-testid="stop-scan-btn"
                disabled={stopHuntMut.isPending}
                onClick={() => stopHuntMut.mutate({ pauseHunt: false })}
              >
                <Square className="h-3.5 w-3.5" />
                <span>Stop Scan</span>
              </Button>
            ) : (
              <Button
                size="xs"
                variant="primary"
                disabled={livenessMut.isPending}
                onClick={() => scanMut.mutate()}
              >
                <ScanSearch className="h-3.5 w-3.5" />
                <span>Scan Now</span>
              </Button>
            )}
            <Button
              size="xs"
              variant="danger"
              data-testid="delete-hunt-btn"
              onClick={() => setDeleteDialogOpen(true)}
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Delete</span>
            </Button>
          </div>
        </div>

        {/* Inline Search Tags Strip */}
        <div
          data-testid="hunt-search-tags-strip"
          className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--color-rule)] bg-[var(--color-paper-2)] px-4 py-2"
        >
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span className="mr-0.5 inline-flex items-center gap-1 text-[11px] font-medium text-[var(--color-muted)]">
              <Tag className="h-3 w-3 text-[var(--color-accent)]" />
              <span>Search tags</span>
            </span>
            {uniqueSummaryTags.length === 0 ? (
              <span className="text-[11px] text-[var(--color-muted)]">
                No search tags configured
              </span>
            ) : (
              uniqueSummaryTags.map((tag) => (
                <span
                  key={tag}
                  className="inline-flex items-center rounded-[var(--radius-sm)] border border-[var(--color-rule-2)] bg-[var(--color-surface)] px-1.5 py-0.5 font-mono text-[11px] font-medium text-[var(--color-ink)]"
                >
                  {tag}
                </span>
              ))
            )}
          </div>
          <Button
            size="xs"
            variant="ghost"
            data-testid="edit-tags-btn"
            onClick={() => setEditDrawerOpen(true)}
            className="h-6 shrink-0 px-2 text-[11px] text-[var(--color-accent)] hover:bg-[var(--color-accent-wash)] hover:text-[var(--color-accent-hover)]"
          >
            Edit tags
          </Button>
        </div>

        {/* Single-Row Hairline Market Pulse Strip */}
        {(() => {
          const euSnap = hunt.euBenchmarkJson ?? targets.find((t) => t.role === 'primary')?.euBenchmarkJson ?? null;
          const idealoOffer = euSnap?.offers?.find((o) => o.sourceId === 'idealo_de') ?? null;
          const amazonOffer = euSnap?.offers?.find((o) => o.sourceId === 'amazon_de') ?? null;
          const euFloor = marketPulse.euFloorEur ?? euSnap?.lowestEur ?? null;
          const idealoLow = marketPulse.idealoLowEur ?? euSnap?.idealoLowEur ?? null;
          const amazonLow = marketPulse.amazonLowEur ?? euSnap?.amazonLowEur ?? null;
          const euFetchedAt = marketPulse.euFetchedAt ?? euSnap?.fetchedAt ?? null;

          return (
            <div className="grid grid-cols-2 divide-y divide-[var(--color-rule)] border-t border-[var(--color-rule)] md:grid-cols-5 md:divide-x md:divide-y-0">
              <PulseCell
                label="Reference MSRP"
                value={formatEur(marketPulse.referencePriceEur)}
                sub="Primary anchor"
              />
              <PulseCell
                label="60-day median"
                value={formatEur(marketPulse.median60dEur)}
                sub="Observed market"
              />
              <PulseCell
                label="Lowest seen"
                value={formatEur(marketPulse.lowestSeenEur)}
                sub="Best valid price"
                highlight="deal"
              />
              <div
                data-testid="eu-benchmark-cell"
                className="px-4 py-2.5"
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="text-[11px] font-medium text-[var(--color-muted)]">
                    EU Floor (DE)
                  </span>
                  <button
                    type="button"
                    data-testid="refresh-eu-btn"
                    disabled={refreshEuMut.isPending}
                    onClick={() => refreshEuMut.mutate()}
                    title={
                      euFetchedAt
                        ? `Refresh EU benchmark (cached ${formatRelativeTime(euFetchedAt)})`
                        : 'Fetch live German prices from idealo.de & Amazon.de'
                    }
                    className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-1 py-0.5 text-[10px] font-medium text-[var(--color-accent)] transition-colors duration-100 hover:bg-[var(--color-accent-wash)] disabled:opacity-50 cursor-pointer"
                  >
                    <RefreshCw
                      className={cn(
                        'h-2.5 w-2.5',
                        refreshEuMut.isPending && 'animate-spin',
                      )}
                    />
                    <span>{refreshEuMut.isPending ? 'Fetching' : 'Refresh EU'}</span>
                  </button>
                </div>
                <div className="font-mono-num mt-0.5 text-lg font-semibold leading-tight text-[var(--color-accent)]">
                  {formatEur(euFloor)}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px]">
                  {idealoLow !== null ? (
                    idealoOffer?.url ? (
                      <a
                        href={idealoOffer.url}
                        target="_blank"
                        rel="noreferrer"
                        className="font-mono-num inline-flex items-center gap-0.5 font-medium text-[var(--color-ink-2)] hover:text-[var(--color-accent)]"
                        title={idealoOffer.title}
                      >
                        <span>idealo {formatEur(idealoLow)}</span>
                        <ExternalLink className="h-2.5 w-2.5" />
                      </a>
                    ) : (
                      <span className="font-mono-num text-[var(--color-ink-2)]">
                        idealo {formatEur(idealoLow)}
                      </span>
                    )
                  ) : null}
                  {amazonLow !== null ? (
                    amazonOffer?.url ? (
                      <a
                        href={amazonOffer.url}
                        target="_blank"
                        rel="noreferrer"
                        className="font-mono-num inline-flex items-center gap-0.5 font-medium text-[var(--color-ink-2)] hover:text-[var(--color-accent)]"
                        title={amazonOffer.title}
                      >
                        <span>Amazon {formatEur(amazonLow)}</span>
                        <ExternalLink className="h-2.5 w-2.5" />
                      </a>
                    ) : (
                      <span className="font-mono-num text-[var(--color-ink-2)]">
                        Amazon {formatEur(amazonLow)}
                      </span>
                    )
                  ) : null}
                  {idealoLow === null && amazonLow === null && (
                    <span className="text-[var(--color-subtle)]">
                      {euFetchedAt ? `No DE match (${formatRelativeTime(euFetchedAt)})` : 'Not fetched yet'}
                    </span>
                  )}
                </div>
              </div>
              <PulseCell
                label="Funnel savings"
                value={`${marketPulse.funnelSavingsPct}%`}
                sub={`${marketPulse.totalScanned} scanned / ${marketPulse.totalOpened} opened`}
              />
            </div>
          );
        })()}
      </Card>

      {/* Live Scan / Error Status Banners */}
      {scanState.running && (
        <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-[var(--radius-md)] border border-[var(--color-info-border)] bg-[var(--color-info-bg)] px-3.5 py-2 text-xs text-[var(--color-info)]">
          <div className="flex items-center gap-2">
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
            <span>
              Background scan is polling active sources and running Gemini
              Decision 1 triage. View refreshes automatically.
            </span>
          </div>
          <Button
            size="xs"
            variant="danger"
            disabled={stopHuntMut.isPending}
            onClick={() => stopHuntMut.mutate({ pauseHunt: false })}
          >
            <Square className="h-3 w-3" />
            <span>Stop Scan</span>
          </Button>
        </div>
      )}

      {scanState.lastError && !scanState.running && (
        <div className="rounded-[var(--radius-md)] border border-[var(--color-warn-border)] bg-[var(--color-warn-bg)] px-3.5 py-2 text-xs text-[var(--color-warn)]">
          Last scan reported an issue: {scanState.lastError}
        </div>
      )}

      {/* Query Health Attention Strip (when noisy or dead queries exist) */}
      {(() => {
        if (!queryHealthData || queryHealthData.overallHealth === 'healthy') {
          return null;
        }
        const deadCount = queryHealthData.queries.filter(
          (q) => q.status === 'dead_query',
        ).length;
        const noisyCount = queryHealthData.queries.filter(
          (q) => q.status === 'high_noise',
        ).length;
        const suggestionCount = queryHealthData.queries.reduce(
          (sum, q) => sum + q.suggestions.length,
          0,
        );
        const isUrgent = queryHealthData.overallHealth === 'needs_attention';
        return (
          <div
            className={cn(
              'flex flex-wrap items-center justify-between gap-2.5 rounded-[var(--radius-md)] border px-3.5 py-2 text-xs',
              isUrgent
                ? 'border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] text-[var(--color-danger)]'
                : 'border-[var(--color-warn-border)] bg-[var(--color-warn-bg)] text-[var(--color-warn)]',
            )}
          >
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span className="font-semibold text-[var(--color-ink)]">
                Query health:{' '}
                {isUrgent ? 'needs attention' : 'noisy queries detected'}
              </span>
              <div className="flex items-center gap-1">
                {deadCount > 0 && (
                  <Badge tone="rose" className="font-mono-num">
                    {deadCount} dead
                  </Badge>
                )}
                {noisyCount > 0 && (
                  <Badge tone="amber" className="font-mono-num">
                    {noisyCount} high noise
                  </Badge>
                )}
              </div>
              <span className="text-[var(--color-ink-2)]">
                {suggestionCount > 0
                  ? `${suggestionCount} 1-click optimization${suggestionCount === 1 ? '' : 's'} ready across ${queryHealthData.evaluatedRuns} run${queryHealthData.evaluatedRuns === 1 ? '' : 's'}.`
                  : `Analyzed ${queryHealthData.evaluatedRuns} scan runs.`}
              </span>
            </div>
            <Button
              size="xs"
              variant="outline"
              className="shrink-0"
              onClick={() => {
                setActiveTab('query_health');
                secondaryTabsRef.current?.scrollIntoView({
                  behavior: 'smooth',
                  block: 'start',
                });
              }}
            >
              <span>Inspect &amp; Fix</span>
              <ArrowRight className="h-3 w-3" />
            </Button>
          </div>
        );
      })()}

      {/* Signature: Unified Top 5 Deal Ledger */}
      <section className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-baseline gap-2.5">
            <h2 className="text-[15px] font-semibold text-[var(--color-ink)]">
              Unified Top 5 Leaderboard
            </h2>
            <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--color-muted)]">
              <span>Price math + Gemini Decision 1 rubric</span>
              {marketPulse.lastLivenessCheckedAt && (
                <span className="font-mono-num text-[var(--color-deal)]">
                  Verified {formatRelativeTime(marketPulse.lastLivenessCheckedAt)}
                </span>
              )}
              {marketPulse.expiredCount > 0 && (
                <span className="font-mono-num text-[var(--color-danger)]">
                  {marketPulse.expiredCount} expired
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1">
            {enabledTargets.map((t) => (
              <Badge
                key={t.id}
                tone={
                  t.role === 'primary'
                    ? 'emerald'
                    : t.role === 'stretch'
                      ? 'amber'
                      : 'neutral'
                }
              >
                <span>{t.modelName}</span>
                {t.maxBudgetEur && (
                  <span className="font-mono-num opacity-85">
                    ≤ {formatEur(t.maxBudgetEur)}
                  </span>
                )}
              </Badge>
            ))}
          </div>
        </div>

        {top5.length === 0 ? (
          <Card className="px-6 py-8 text-center">
            <p className="text-sm font-medium text-[var(--color-ink)]">
              No ranked listings in Top 5 yet
            </p>
            <p className="mt-1 text-xs text-[var(--color-muted)]">
              Run a scan now to discover and score listings across
              KupujemProdajem, ePonuda, Ananas, and Gigatron.
            </p>
            <Button
              size="sm"
              className="mt-3.5"
              disabled={isScanning}
              onClick={() => scanMut.mutate()}
            >
              <ScanSearch className="h-3.5 w-3.5" />
              <span>Run Scan Now</span>
            </Button>
          </Card>
        ) : (
          <Card className="divide-y divide-[var(--color-rule)]">
            {top5.map((offer, idx) => (
              <LeaderboardRow
                key={offer.id}
                rank={idx + 1}
                offer={offer}
                onToggleSave={() => saveOfferMut.mutate(offer.id)}
                onOpenHistory={() => setHistoryOffer(offer)}
                onReject={async (payload) => {
                  await rejectOfferMut.mutateAsync({
                    offerId: offer.id,
                    payload,
                  });
                }}
                onPromoteModel={() => promoteModelMut.mutate(offer)}
                isRejectPending={rejectOfferMut.isPending}
                isPromotePending={promoteModelMut.isPending}
              />
            ))}
          </Card>
        )}
      </section>

      {/* Secondary Workspace Tabs */}
      <section ref={secondaryTabsRef} className="space-y-3 pt-1">
        <div
          className="flex items-center gap-1 overflow-x-auto border-b border-[var(--color-rule)]"
          role="tablist"
        >
          {(() => {
            const totalSuggestions =
              queryHealthData?.queries.reduce(
                (sum, q) => sum + q.suggestions.length,
                0,
              ) ?? 0;
            const problemCount =
              queryHealthData?.queries.filter(
                (q) => q.status === 'high_noise' || q.status === 'dead_query',
              ).length ?? 0;
            const tabs: Array<{
              id: SecondaryTab;
              label: string;
              count?: number;
              badge?: { text: string; tone: 'amber' | 'rose' | 'emerald' };
            }> = [
              {
                id: 'evaluated',
                label: 'All Evaluated',
                count: evalCounts.clean,
              },
              { id: 'trend', label: 'Market Trend' },
              {
                id: 'unpriced',
                label: 'Unpriced Leads',
                count: unpricedLeads.length,
              },
              {
                id: 'query_health',
                label: 'Query Health',
                badge:
                  totalSuggestions > 0
                    ? {
                        text: String(totalSuggestions),
                        tone:
                          queryHealthData?.overallHealth === 'needs_attention'
                            ? 'rose'
                            : 'amber',
                      }
                    : problemCount > 0
                      ? { text: String(problemCount), tone: 'amber' }
                      : undefined,
              },
              {
                id: 'rules',
                label: 'Learned Rules & Rejected',
                count: feedbackRules.length,
              },
            ];
            return tabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={cn(
                  '-mb-px inline-flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-medium transition-colors duration-100 cursor-pointer whitespace-nowrap',
                  activeTab === tab.id
                    ? 'border-[var(--color-accent)] text-[var(--color-ink)]'
                    : 'border-transparent text-[var(--color-muted)] hover:text-[var(--color-ink)]',
                )}
              >
                <span>{tab.label}</span>
                {tab.count !== undefined && (
                  <span className="font-mono-num text-[11px] text-[var(--color-muted)]">
                    ({tab.count})
                  </span>
                )}
                {tab.badge && (
                  <Badge
                    tone={tab.badge.tone}
                    className="font-mono-num px-1 py-0 text-[10px]"
                  >
                    {tab.badge.text}
                  </Badge>
                )}
              </button>
            ));
          })()}
        </div>

        {/* Tab 1: All Evaluated */}
        {activeTab === 'evaluated' && (
          <Card className="overflow-hidden">
            <div className="flex flex-col gap-2 border-b border-[var(--color-rule)] bg-[var(--color-paper-2)] px-3.5 py-2.5 lg:flex-row lg:items-center lg:justify-between">
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                {(
                  [
                    {
                      id: 'evaluated',
                      label: `Evaluated (${evalCounts.clean})`,
                    },
                    { id: 'top_ranked', label: 'Top Ranked' },
                    { id: 'saved', label: 'Saved' },
                    { id: 'inspected', label: 'Inspected' },
                    { id: 'discovered', label: 'Discovered' },
                    {
                      id: 'triaged_skip',
                      label: `Skipped${evalCounts.skipped > 0 ? ` (${evalCounts.skipped})` : ''}`,
                    },
                    {
                      id: 'expired',
                      label: `Expired${expiredOffers.length > 0 ? ` (${expiredOffers.length})` : ''}`,
                    },
                  ] as const
                ).map((st) => (
                  <button
                    key={st.id}
                    type="button"
                    data-eval-status={st.id}
                    onClick={() => setEvalStatusFilter(st.id)}
                    className={cn(
                      'rounded-[var(--radius-sm)] border px-2 py-0.5 text-[11px] font-medium transition-colors duration-100 cursor-pointer',
                      evalStatusFilter === st.id
                        ? st.id === 'expired'
                          ? 'border-[var(--color-danger)] bg-[var(--color-danger)] text-[var(--color-accent-ink)]'
                          : 'border-[var(--color-graphite)] bg-[var(--color-graphite)] text-[var(--color-graphite-ink)]'
                        : 'border-[var(--color-rule)] bg-[var(--color-surface)] text-[var(--color-ink-2)] hover:border-[var(--color-rule-2)]',
                    )}
                  >
                    {st.label}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute top-1/2 left-2 h-3 w-3 -translate-y-1/2 text-[var(--color-subtle)]" />
                  <input
                    type="search"
                    data-testid="evaluated-search-input"
                    value={evalSearch}
                    onChange={(e) => setEvalSearch(e.target.value)}
                    placeholder="Filter title or tag…"
                    aria-label="Filter evaluated listings or search tags"
                    className="h-7 w-40 rounded-[var(--radius-sm)] border border-[var(--color-rule-2)] bg-[var(--color-surface)] pr-2 pl-6 text-xs text-[var(--color-ink)] placeholder:text-[var(--color-subtle)] focus:border-[var(--color-accent)] focus:outline-none"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-1 text-xs">
                  <span className="text-[11px] font-medium text-[var(--color-muted)]">
                    Seller:
                  </span>
                  {(
                    [
                      { id: 'all', label: 'All' },
                      { id: 'private_owner', label: 'Private' },
                      { id: 'kp_import_shop', label: 'KP Shop' },
                      { id: 'official_retail', label: 'Official Retail' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      data-eval-seller={opt.id}
                      onClick={() => setEvalSellerFilter(opt.id)}
                      className={cn(
                        'rounded-[var(--radius-sm)] border px-2 py-0.5 text-[11px] font-medium transition-colors duration-100 cursor-pointer',
                        evalSellerFilter === opt.id
                          ? 'border-[var(--color-graphite)] bg-[var(--color-graphite)] text-[var(--color-graphite-ink)]'
                          : 'border-[var(--color-rule)] bg-[var(--color-surface)] text-[var(--color-ink-2)] hover:border-[var(--color-rule-2)]',
                      )}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-1.5 text-xs">
                  <ArrowUpDown className="h-3.5 w-3.5 text-[var(--color-muted)]" />
                  <select
                    value={evalSort}
                    onChange={(e) =>
                      setEvalSort(e.target.value as 'score' | 'price' | 'recent')
                    }
                    className="h-7 rounded-[var(--radius-sm)] border border-[var(--color-rule-2)] bg-[var(--color-surface)] pr-7 pl-2 text-xs text-[var(--color-ink)]"
                  >
                    <option value="score">Sort: Utility Score</option>
                    <option value="price">Sort: Lowest Price</option>
                    <option value="recent">Sort: Most Recent</option>
                  </select>
                </div>
              </div>
            </div>

            {sortedEvaluated.length === 0 ? (
              <div className="p-8 text-center text-xs text-[var(--color-muted)]">
                No listings match this status filter.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[var(--color-rule)] bg-[var(--color-surface)] text-[var(--color-muted)]">
                    <tr>
                      <th className="px-4 py-2 font-medium whitespace-nowrap">
                        Listing
                      </th>
                      <th className="px-3 py-2 font-medium whitespace-nowrap">
                        Source
                      </th>
                      <th className="px-3 py-2 font-medium whitespace-nowrap">
                        Found via
                      </th>
                      <th className="px-3 py-2 font-medium whitespace-nowrap">
                        Target
                      </th>
                      <th className="px-3 py-2 text-right font-medium whitespace-nowrap">
                        Price
                      </th>
                      <th className="px-3 py-2 text-right font-medium whitespace-nowrap">
                        Score
                      </th>
                      <th className="px-3 py-2 font-medium whitespace-nowrap">
                        Status
                      </th>
                      <th className="px-4 py-2 text-right font-medium whitespace-nowrap">
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--color-rule)]">
                    {sortedEvaluated.map((o) => {
                      const isExpired = o.status === 'expired';
                      const cloneCount = o.cloneSiblings?.length ?? 0;
                      const staleSignals =
                        o.scoreBreakdownJson?.stalePriceSignals ?? [];
                      return (
                        <tr
                          key={o.id}
                          className={cn(
                            'transition-colors duration-100 hover:bg-[var(--color-paper-2)]/70',
                            isExpired && 'bg-[var(--color-paper)]/60 opacity-75',
                          )}
                        >
                          <td className="max-w-md px-4 py-2.5">
                            <a
                              href={o.url}
                              target="_blank"
                              rel="noreferrer"
                              className={cn(
                                'line-clamp-1 font-medium hover:text-[var(--color-accent)]',
                                isExpired
                                  ? 'text-[var(--color-muted)] line-through'
                                  : 'text-[var(--color-ink)]',
                              )}
                            >
                              {o.title}
                            </a>
                            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--color-muted)]">
                              <span>{o.location ?? 'Serbia'}</span>
                              <span className="font-mono-num">
                                seen {formatRelativeTime(o.lastSeenAt)}
                              </span>
                              {isExpired && (
                                <span className="font-mono-num text-[var(--color-danger)]">
                                  expired{' '}
                                  {formatRelativeTime(
                                    o.expiredAt ?? o.updatedAt,
                                  )}
                                </span>
                              )}
                              {!isExpired && o.lastCheckedAt && (
                                <span className="font-mono-num text-[var(--color-deal)]">
                                  verified {formatRelativeTime(o.lastCheckedAt)}
                                </span>
                              )}
                              <SellerTypeBadge
                                sellerType={o.sellerType}
                                className="px-1 py-0 text-[10px]"
                              />
                              {o.hasStalePriceWarning && (
                                <Badge
                                  tone="amber"
                                  className="px-1 py-0 text-[10px]"
                                  title={
                                    staleSignals.length > 0
                                      ? `Detected: ${staleSignals.join(', ')}`
                                      : 'Shop disclaimer detected — verify current price'
                                  }
                                >
                                  <AlertTriangle className="h-2.5 w-2.5" />
                                  <span>Price on Request</span>
                                </Badge>
                              )}
                              {cloneCount > 0 && (
                                <Badge
                                  tone="neutral"
                                  className="font-mono-num px-1 py-0 text-[10px]"
                                >
                                  +{cloneCount} clone
                                  {cloneCount === 1 ? '' : 's'}
                                </Badge>
                              )}
                              {o.photoHash && (
                                <span
                                  title={`Photo Guard perceptual dHash: ${o.photoHash}`}
                                  className="inline-flex items-center gap-0.5 rounded-[3px] border border-[var(--color-rule)] bg-[var(--color-paper-2)] px-1 py-0 font-mono text-[10px] text-[var(--color-ink-2)]"
                                >
                                  <Fingerprint className="h-2.5 w-2.5 text-[var(--color-deal)]" />
                                  <span>{truncatePhotoHash(o.photoHash)}</span>
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-3 py-2.5">
                            <Badge className={getSourceBadgeClass(o.sourceId)}>
                              {getSourceLabel(o.sourceId)}
                            </Badge>
                          </td>
                          <td
                            data-testid="offer-discovered-by"
                            className="px-3 py-2.5 whitespace-nowrap"
                          >
                            {(() => {
                              const found = formatDiscoveredByQuery(
                                o.discoveredByQuery,
                              );
                              if (!found) {
                                return (
                                  <span className="text-[var(--color-muted)]">
                                    {'—'}
                                  </span>
                                );
                              }
                              return (
                                <span
                                  title={o.discoveredByQuery ?? undefined}
                                  className={cn(
                                    'inline-flex max-w-[160px] items-center truncate rounded-[var(--radius-sm)] border px-1.5 py-0.5 font-mono text-[11px]',
                                    found.kind === 'sweep'
                                      ? 'border-[var(--color-discovery-border)] bg-[var(--color-discovery-bg)] text-[var(--color-discovery)]'
                                      : 'border-[var(--color-rule)] bg-[var(--color-paper-2)] text-[var(--color-ink-2)]',
                                  )}
                                >
                                  {found.label}
                                </span>
                              );
                            })()}
                          </td>
                          <td className="px-3 py-2.5 text-[var(--color-ink-2)]">
                            {o.targetModelName ??
                              (o.isHiddenGem ? 'Hidden Gem' : '—')}
                          </td>
                          <td className="font-mono-num px-3 py-2.5 text-right font-semibold text-[var(--color-ink)]">
                            <div>{formatEur(o.priceEur)}</div>
                            {o.vsMsrpPct !== null && (
                              <div
                                className={cn(
                                  'text-[10px] font-medium',
                                  o.vsMsrpPct < 0
                                    ? 'text-[var(--color-deal)]'
                                    : 'text-[var(--color-muted)]',
                                )}
                              >
                                {formatPctDelta(o.vsMsrpPct)} MSRP
                              </div>
                            )}
                            {o.vsEuPct !== null && o.vsEuPct !== undefined && (
                              <div
                                className={cn(
                                  'text-[10px] font-medium',
                                  o.vsEuPct <= 0
                                    ? 'text-[var(--color-deal)]'
                                    : o.vsEuPct > 10
                                      ? 'text-[var(--color-warn)]'
                                      : 'text-[var(--color-muted)]',
                                )}
                              >
                                {formatPctDelta(o.vsEuPct)} EU
                              </div>
                            )}
                          </td>
                          <td className="font-mono-num px-3 py-2.5 text-right font-semibold text-[var(--color-ink)]">
                            {o.huntUtilityScore !== null
                              ? `${Math.round(o.huntUtilityScore)}/100`
                              : '—'}
                          </td>
                          <td className="px-3 py-2.5">
                            {isExpired ? (
                              <div>
                                <Badge tone="rose">Sold / Expired</Badge>
                                <div className="mt-0.5 text-[10px] text-[var(--color-muted)]">
                                  {formatExpiredReason(o.expiredReason)}
                                </div>
                              </div>
                            ) : (
                              <Badge
                                tone={
                                  o.status === 'saved'
                                    ? 'emerald'
                                    : o.status === 'top_ranked'
                                      ? 'sky'
                                      : 'neutral'
                                }
                              >
                                {o.status.replace('_', ' ')}
                              </Badge>
                            )}
                          </td>
                          <td className="px-4 py-2.5 text-right">
                            <div className="inline-flex items-center gap-1">
                              <Button
                                size="xs"
                                variant="ghost"
                                aria-label="Price history"
                                onClick={() => setHistoryOffer(o)}
                              >
                                <History className="h-3.5 w-3.5" />
                              </Button>
                              <Button
                                size="xs"
                                variant="ghost"
                                aria-label={
                                  o.status === 'saved' ? 'Unsave' : 'Save'
                                }
                                onClick={() => saveOfferMut.mutate(o.id)}
                              >
                                {o.status === 'saved' ? (
                                  <BookmarkCheck className="h-3.5 w-3.5 text-[var(--color-deal)]" />
                                ) : (
                                  <Bookmark className="h-3.5 w-3.5" />
                                )}
                              </Button>
                              <a href={o.url} target="_blank" rel="noreferrer">
                                <Button
                                  size="xs"
                                  variant="outline"
                                  aria-label="Open listing"
                                >
                                  <ExternalLink className="h-3 w-3" />
                                </Button>
                              </a>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        )}

        {/* Tab 2: Market Trend */}
        {activeTab === 'trend' && (
          <Card className="p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-[13px] font-semibold text-[var(--color-ink)]">
                  Observed price trend vs reference MSRP
                </h3>
                <p className="text-xs text-[var(--color-muted)]">
                  Daily rolling median and lowest valid listing prices across
                  enabled marketplaces.
                </p>
              </div>
              {trendData?.referencePriceEur && (
                <Badge tone="amber" className="font-mono-num">
                  Ref MSRP {formatEur(trendData.referencePriceEur)}
                </Badge>
              )}
            </div>

            {trendLoading ? (
              <div className="py-14 text-center text-xs text-[var(--color-muted)]">
                Loading trend series…
              </div>
            ) : !trendData || trendData.points.length === 0 ? (
              <div className="rounded-[var(--radius-md)] border border-dashed border-[var(--color-rule-2)] py-12 text-center text-xs text-[var(--color-muted)]">
                Not enough priced listings recorded yet to plot a trend chart.
              </div>
            ) : (
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart
                    data={trendData.dailySeries}
                    margin={{ top: 10, right: 18, bottom: 6, left: 0 }}
                  >
                    <CartesianGrid
                      vertical={false}
                      stroke="var(--color-rule)"
                      strokeWidth={1}
                    />
                    <XAxis
                      dataKey="date"
                      tick={{
                        fontSize: 11,
                        fill: 'var(--color-muted)',
                        fontFamily: 'var(--font-mono)',
                      }}
                      axisLine={{ stroke: 'var(--color-rule)' }}
                      tickLine={false}
                    />
                    <YAxis
                      tick={{
                        fontSize: 11,
                        fill: 'var(--color-muted)',
                        fontFamily: 'var(--font-mono)',
                      }}
                      tickFormatter={(v) => `€${v}`}
                      axisLine={false}
                      tickLine={false}
                      width={54}
                    />
                    <Tooltip
                      formatter={(val: number, name: string) => [
                        formatEur(val),
                        name === 'rollingMedianEur'
                          ? 'Rolling Median'
                          : name === 'minEur'
                            ? 'Daily Lowest'
                            : 'Daily Median',
                      ]}
                      contentStyle={{
                        borderRadius: '6px',
                        borderColor: 'var(--color-rule-2)',
                        backgroundColor: 'var(--color-surface)',
                        fontSize: '12px',
                        fontFamily: 'var(--font-mono)',
                      }}
                    />
                    {trendData.referencePriceEur && (
                      <ReferenceLine
                        y={trendData.referencePriceEur}
                        stroke="var(--color-warn)"
                        strokeDasharray="4 4"
                        label={{
                          value: `MSRP ${formatEur(trendData.referencePriceEur)}`,
                          position: 'insideTopRight',
                          fill: 'var(--color-warn)',
                          fontSize: 11,
                          fontFamily: 'var(--font-mono)',
                        }}
                      />
                    )}
                    <Line
                      type="monotone"
                      dataKey="rollingMedianEur"
                      stroke="var(--color-accent)"
                      strokeWidth={2}
                      dot={false}
                      name="rollingMedianEur"
                    />
                    <Scatter
                      dataKey="minEur"
                      fill="var(--color-deal)"
                      name="minEur"
                    />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            )}
          </Card>
        )}

        {/* Tab 3: Unpriced Leads */}
        {activeTab === 'unpriced' && (
          <div>
            {unpricedLeads.length === 0 ? (
              <Card className="p-8 text-center text-xs text-[var(--color-muted)]">
                No &ldquo;Kontakt / Dogovor&rdquo; unpriced leads collected yet.
                Enable &ldquo;Watch Kontakt leads&rdquo; in hunt settings to
                track negotiable listings.
              </Card>
            ) : (
              <Card className="grid grid-cols-1 divide-y divide-[var(--color-rule)] overflow-hidden md:grid-cols-2">
                {unpricedLeads.map((lead) => (
                  <div
                    key={lead.id}
                    className="flex items-start justify-between gap-3 border-r border-[var(--color-rule)] p-3.5 transition-colors duration-100 hover:bg-[var(--color-paper-2)]/70"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge tone="amber">Kontakt / Ask Seller</Badge>
                        <Badge className={getSourceBadgeClass(lead.sourceId)}>
                          {getSourceLabel(lead.sourceId)}
                        </Badge>
                      </div>
                      <h4 className="mt-1.5 truncate text-[13px] font-semibold text-[var(--color-ink)]">
                        {lead.title}
                      </h4>
                      <div className="mt-0.5 flex items-center gap-2 text-[11px] text-[var(--color-muted)]">
                        <span>{lead.location ?? 'Serbia'}</span>
                        <span className="font-mono-num">
                          seen {formatRelativeTime(lead.lastSeenAt)}
                        </span>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <a href={lead.url} target="_blank" rel="noreferrer">
                        <Button size="xs" variant="outline">
                          <span>Open Ad</span>
                          <ExternalLink className="h-3 w-3" />
                        </Button>
                      </a>
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() =>
                          rejectOfferMut.mutate({
                            offerId: lead.id,
                            payload: {
                              scope: 'listing_only',
                              reasonCode: 'dismissed_unpriced',
                            },
                          })
                        }
                      >
                        Dismiss
                      </Button>
                    </div>
                  </div>
                ))}
              </Card>
            )}
          </div>
        )}

        {/* Tab 4: Query Health */}
        {activeTab === 'query_health' && (
          <Card className="overflow-hidden">
            <div className="flex flex-col justify-between gap-2.5 border-b border-[var(--color-rule)] bg-[var(--color-paper-2)] px-4 py-3 sm:flex-row sm:items-center">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <Activity className="h-3.5 w-3.5 text-[var(--color-muted)]" />
                  <h3 className="text-[13px] font-semibold text-[var(--color-ink)]">
                    Query health &amp; noise diagnostics
                  </h3>
                  {queryHealthData && (
                    <Badge
                      tone={
                        queryHealthData.overallHealth === 'healthy'
                          ? 'emerald'
                          : queryHealthData.overallHealth === 'noisy'
                            ? 'amber'
                            : 'rose'
                      }
                    >
                      {queryHealthData.overallHealth === 'healthy'
                        ? 'Healthy'
                        : queryHealthData.overallHealth === 'noisy'
                          ? 'Noisy'
                          : 'Needs Attention'}
                    </Badge>
                  )}
                  {aiEnhancedHealth && (
                    <Badge tone="cobalt">
                      <Sparkles className="h-3 w-3" />
                      <span>AI Rewrites Loaded</span>
                    </Badge>
                  )}
                </div>
                <p className="mt-0.5 text-[11px] text-[var(--color-muted)]">
                  {queryHealthData
                    ? `Analyzed ${queryHealthData.evaluatedRuns} scan run${queryHealthData.evaluatedRuns === 1 ? '' : 's'} across ${queryHealthData.queries.length} tracked quer${queryHealthData.queries.length === 1 ? 'y' : 'ies'}. Heuristic checks use 0 AI tokens by default.`
                    : 'Loading per-query scan telemetry…'}
                </p>
              </div>

              <Button
                size="xs"
                variant="outline"
                disabled={
                  aiRewritesMut.isPending ||
                  queryHealthLoading ||
                  !queryHealthData ||
                  queryHealthData.queries.length === 0
                }
                onClick={() => aiRewritesMut.mutate()}
                className="shrink-0"
              >
                {aiRewritesMut.isPending ? (
                  <>
                    <Loader2 className="h-3 w-3 animate-spin" />
                    <span>Asking AI…</span>
                  </>
                ) : (
                  <>
                    <Wand2 className="h-3 w-3 text-[var(--color-accent)]" />
                    <span>Ask AI for Rewrites</span>
                  </>
                )}
              </Button>
            </div>

            {queryHealthLoading ? (
              <div className="divide-y divide-[var(--color-rule)]">
                {[1, 2].map((i) => (
                  <div
                    key={i}
                    className="h-24 animate-pulse bg-[var(--color-paper-2)]/50"
                  />
                ))}
              </div>
            ) : !queryHealthData || queryHealthData.queries.length === 0 ? (
              <div className="p-8 text-center">
                <p className="text-xs font-medium text-[var(--color-ink)]">
                  No per-query telemetry collected yet
                </p>
                <p className="mt-1 text-xs text-[var(--color-muted)]">
                  Run a scan to capture per-query noise ratios, dead queries,
                  and 1-click optimization suggestions.
                </p>
                <Button
                  size="xs"
                  className="mt-3"
                  disabled={isScanning}
                  onClick={() => scanMut.mutate()}
                >
                  <ScanSearch className="h-3.5 w-3.5" />
                  <span>Run Scan Now</span>
                </Button>
              </div>
            ) : (
              <div className="divide-y divide-[var(--color-rule)]">
                {queryHealthData.queries.map((item) => (
                  <QueryHealthRow
                    key={`${item.sourceId}-${item.runType}-${item.targetId ?? 'none'}-${item.query}`}
                    item={item}
                    applyingSuggestionId={
                      applySuggestionMut.isPending
                        ? (applySuggestionMut.variables?.id ?? null)
                        : null
                    }
                    onApplySuggestion={(suggestion) =>
                      applySuggestionMut.mutate(suggestion)
                    }
                  />
                ))}
              </div>
            )}
          </Card>
        )}

        {/* Tab 5: Learned Rules & Rejected */}
        {activeTab === 'rules' && (
          <Card className="grid grid-cols-1 divide-y divide-[var(--color-rule)] overflow-hidden lg:grid-cols-5 lg:divide-x lg:divide-y-0">
            <div className="p-4 lg:col-span-3">
              <div>
                <h3 className="text-[13px] font-semibold text-[var(--color-ink)]">
                  Learned Decision 1 rules ({feedbackRules.length})
                </h3>
                <p className="mt-0.5 text-xs text-[var(--color-muted)]">
                  Every active rule runs as a parallel zero-output yes/no check
                  on future candidates.
                </p>
              </div>

              <div className="mt-3 flex gap-2">
                <Input
                  value={newRuleText}
                  onChange={(e) => setNewRuleText(e.target.value)}
                  placeholder='Add a rule, e.g. "No sellers with fewer than 10 positive reviews"'
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && newRuleText.trim().length >= 3) {
                      addRuleMut.mutate();
                    }
                  }}
                />
                <Button
                  size="sm"
                  disabled={
                    newRuleText.trim().length < 3 || addRuleMut.isPending
                  }
                  onClick={() => addRuleMut.mutate()}
                  className="shrink-0"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Add Rule</span>
                </Button>
              </div>

              <div className="mt-3 divide-y divide-[var(--color-rule)] border-t border-[var(--color-rule)]">
                {feedbackRules.length === 0 ? (
                  <div className="py-6 text-center text-xs text-[var(--color-muted)]">
                    No learned rules yet. Click &ldquo;Not Good&rdquo; on any
                    listing or add a rule above.
                  </div>
                ) : (
                  feedbackRules.map((rule) => (
                    <div
                      key={rule.id}
                      className={cn(
                        'flex items-start justify-between gap-3 py-2.5 transition-opacity duration-100',
                        !rule.active && 'opacity-55',
                      )}
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge
                            tone={
                              rule.scope === 'general_rule'
                                ? 'emerald'
                                : rule.scope === 'drop_target'
                                  ? 'rose'
                                  : 'neutral'
                            }
                          >
                            {rule.scope.replace('_', ' ')}
                          </Badge>
                          {rule.reasonCode && (
                            <Badge tone="neutral">{rule.reasonCode}</Badge>
                          )}
                          {rule.blockedSeller && (
                            <Badge tone="rose">
                              Seller blocked: {rule.blockedSeller}
                            </Badge>
                          )}
                          {rule.blockedPhotoHash && (
                            <Badge
                              tone="indigo"
                              title={`Blocked perceptual dHash: ${rule.blockedPhotoHash}`}
                            >
                              <Fingerprint className="h-3 w-3" />
                              <span>dHash Protected</span>
                              <code className="font-mono text-[10px]">
                                {truncatePhotoHash(rule.blockedPhotoHash)}
                              </code>
                            </Badge>
                          )}
                        </div>
                        {rule.userNote && (
                          <div className="text-xs font-medium text-[var(--color-ink)]">
                            {rule.userNote}
                          </div>
                        )}
                        {rule.decisionQuestion && (
                          <div className="font-mono text-[11px] text-[var(--color-ink-2)]">
                            Decision 1 check: &ldquo;{rule.decisionQuestion}
                            &rdquo;
                          </div>
                        )}
                        <div className="font-mono-num text-[10px] text-[var(--color-muted)]">
                          Added {formatRelativeTime(rule.createdAt)}
                        </div>
                      </div>

                      <Switch
                        checked={rule.active}
                        onCheckedChange={(active) =>
                          toggleRuleMut.mutate({ ruleId: rule.id, active })
                        }
                        ariaLabel="Toggle learned rule"
                      />
                    </div>
                  ))
                )}
              </div>
            </div>

            <div className="p-4 lg:col-span-2">
              <h3 className="text-[13px] font-semibold text-[var(--color-ink)]">
                Rejected listings ({rejectedOffers.length})
              </h3>
              <p className="mt-0.5 text-xs text-[var(--color-muted)]">
                Hidden ads whose repost fingerprints stay suppressed.
              </p>

              <div className="mt-3 divide-y divide-[var(--color-rule)] border-t border-[var(--color-rule)]">
                {rejectedOffers.length === 0 ? (
                  <div className="py-6 text-center text-xs text-[var(--color-muted)]">
                    No rejected listings yet.
                  </div>
                ) : (
                  rejectedOffers.map((o) => (
                    <div key={o.id} className="py-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <a
                          href={o.url}
                          target="_blank"
                          rel="noreferrer"
                          className="line-clamp-1 text-xs font-medium text-[var(--color-ink)] hover:text-[var(--color-accent)]"
                        >
                          {o.title}
                        </a>
                        <span className="font-mono-num shrink-0 text-xs font-semibold text-[var(--color-ink-2)]">
                          {formatEur(o.priceEur)}
                        </span>
                      </div>
                      <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-[var(--color-muted)]">
                        <div className="flex items-center gap-1.5">
                          <Badge
                            className={cn(
                              'px-1 py-0 text-[10px]',
                              getSourceBadgeClass(o.sourceId),
                            )}
                          >
                            {getSourceLabel(o.sourceId)}
                          </Badge>
                          {o.photoHash && (
                            <span
                              title={`Perceptual dHash: ${o.photoHash}`}
                              className="inline-flex items-center gap-0.5 font-mono text-[10px] text-[var(--color-ink-2)]"
                            >
                              <Fingerprint className="h-2.5 w-2.5 text-[var(--color-discovery)]" />
                              <span>dHash {truncatePhotoHash(o.photoHash)}</span>
                            </span>
                          )}
                        </div>
                        <span className="font-mono-num">
                          {formatRelativeTime(o.updatedAt)}
                        </span>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </Card>
        )}
      </section>

      <EditHuntDrawer
        open={editDrawerOpen}
        onClose={() => setEditDrawerOpen(false)}
        hunt={hunt}
        targets={targets}
      />

      <DeleteHuntDialog
        open={deleteDialogOpen}
        onClose={() => setDeleteDialogOpen(false)}
        huntTitle={hunt.title}
        isDeleting={deleteHuntMut.isPending}
        onConfirm={() => deleteHuntMut.mutate()}
      />

      <PriceHistoryDialog
        offerId={historyOffer?.id ?? null}
        offerTitle={historyOffer?.title}
        offerUrl={historyOffer?.url}
        onClose={() => setHistoryOffer(null)}
      />
    </div>
  );
}

function PulseCell({
  label,
  value,
  sub,
  highlight,
}: {
  label: string;
  value: string;
  sub: string;
  highlight?: 'deal';
}) {
  return (
    <div className="px-4 py-2.5">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[11px] font-medium text-[var(--color-muted)]">
          {label}
        </span>
        <span className="font-mono-num truncate text-[10px] text-[var(--color-subtle)]">
          {sub}
        </span>
      </div>
      <div
        className={cn(
          'font-mono-num mt-0.5 text-lg font-semibold leading-tight',
          highlight === 'deal'
            ? 'text-[var(--color-deal)]'
            : 'text-[var(--color-ink)]',
        )}
      >
        {value}
      </div>
    </div>
  );
}

function LeaderboardRow({
  rank,
  offer,
  onToggleSave,
  onOpenHistory,
  onReject,
  onPromoteModel,
  isRejectPending,
  isPromotePending,
}: {
  rank: number;
  offer: EnrichedOfferDto;
  onToggleSave: () => void;
  onOpenHistory: () => void;
  onReject: (payload: {
    scope: FeedbackScope;
    reasonCode?: string | null;
    userNote?: string | null;
    targetBudgetEur?: number | null;
    blockSeller?: boolean;
  }) => Promise<void>;
  onPromoteModel: () => void;
  isRejectPending: boolean;
  isPromotePending: boolean;
}) {
  const [imgFailed, setImgFailed] = useState(false);
  const [clonesExpanded, setClonesExpanded] = useState(false);
  const rawPrice = formatRawPrice(offer.priceRaw, offer.currency);
  const breakdown = offer.scoreBreakdownJson;
  const seller = offer.sellerJson;
  const isDiscount = offer.vsMsrpPct !== null && offer.vsMsrpPct < 0;
  const cloneSiblings = offer.cloneSiblings ?? [];
  const siblingPrices = cloneSiblings
    .map((s) => s.priceEur)
    .filter((p): p is number => p !== null);
  const siblingPriceRange =
    siblingPrices.length > 0
      ? (() => {
          const min = Math.min(...siblingPrices);
          const max = Math.max(...siblingPrices);
          return Math.abs(max - min) < 0.5
            ? formatEur(min)
            : `${formatEur(min)} – ${formatEur(max)}`;
        })()
      : null;
  const staleSignals = breakdown?.stalePriceSignals ?? [];
  const canPromote =
    offer.isHiddenGem ||
    offer.targetRole === 'discovery' ||
    !offer.matchedTargetId;

  return (
    <div
      className={cn(
        'p-3.5 sm:px-4',
        rank === 1 && 'border-l-[3px] border-l-[var(--color-deal)]',
      )}
    >
      <div className="flex flex-col gap-3.5 lg:flex-row">
        {/* Rank + Framed Thumbnail */}
        <div className="flex shrink-0 items-start gap-2.5">
          <div
            className={cn(
              'font-mono-num flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--radius-sm)] text-xs font-semibold',
              rank === 1
                ? 'bg-[var(--color-deal)] text-[var(--color-accent-ink)]'
                : 'border border-[var(--color-rule)] bg-[var(--color-paper-2)] text-[var(--color-ink-2)]',
            )}
          >
            #{rank}
          </div>

          <div className="h-[68px] w-[84px] shrink-0 overflow-hidden rounded-[var(--radius-md)] border border-[var(--color-rule)] bg-[var(--color-paper-2)]">
            {offer.thumbnailUrl && !imgFailed ? (
              <img
                src={offer.thumbnailUrl}
                alt=""
                width={84}
                height={68}
                onError={() => setImgFailed(true)}
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center text-[var(--color-subtle)]">
                <ImageOff className="h-4 w-4" />
              </div>
            )}
          </div>
        </div>

        {/* Main Deal Content */}
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex flex-col justify-between gap-2.5 sm:flex-row sm:items-start">
            <div className="min-w-0 flex-1">
              {/* Provenance Tags */}
              <div className="flex flex-wrap items-center gap-1">
                <Badge className={getSourceBadgeClass(offer.sourceId)}>
                  {getSourceLabel(offer.sourceId)}
                </Badge>
                <SellerTypeBadge sellerType={offer.sellerType} />
                {offer.hasStalePriceWarning && (
                  <Badge
                    tone="amber"
                    data-testid="stale-price-badge"
                    title={
                      staleSignals.length > 0
                        ? `Detected: ${staleSignals.join(', ')}`
                        : 'Shop disclaimer detected — verify current price before ordering'
                    }
                    className="gap-1"
                  >
                    <AlertTriangle className="h-3 w-3" />
                    <span>Price on Request / Shop</span>
                  </Badge>
                )}
                {offer.isHiddenGem && (
                  <Badge tone="indigo">
                    <Sparkles className="h-3 w-3" />
                    <span>Hidden Gem</span>
                  </Badge>
                )}
                {offer.targetRole && (
                  <Badge
                    tone={
                      offer.targetRole === 'primary'
                        ? 'emerald'
                        : offer.targetRole === 'stretch'
                          ? 'amber'
                          : 'neutral'
                    }
                  >
                    <span>{TARGET_ROLE_LABELS[offer.targetRole]}</span>
                    {offer.targetModelName && (
                      <span className="opacity-85">
                        {offer.targetModelName}
                      </span>
                    )}
                  </Badge>
                )}
                {offer.conditionRaw && (
                  <Badge tone="neutral">{offer.conditionRaw}</Badge>
                )}
                {offer.status === 'saved' && (
                  <Badge tone="emerald">Saved</Badge>
                )}
                {offer.photoHash && (
                  <Badge
                    tone="neutral"
                    title={`Photo Guard perceptual dHash: ${offer.photoHash}`}
                    className="gap-1"
                  >
                    <Fingerprint className="h-3 w-3 text-[var(--color-deal)]" />
                    <span>Photo Guard</span>
                    <code className="font-mono text-[10px] text-[var(--color-muted)]">
                      {truncatePhotoHash(offer.photoHash)}
                    </code>
                  </Badge>
                )}
              </div>

              {/* Listing Title */}
              <a
                href={offer.url}
                target="_blank"
                rel="noreferrer"
                className="mt-1.5 block text-[14px] font-semibold leading-snug text-[var(--color-ink)] transition-colors duration-100 hover:text-[var(--color-accent)]"
              >
                {offer.title}
              </a>

              {/* Structured Seller & Freshness Metadata (zero middle-dots) */}
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-[var(--color-muted)]">
                {seller?.name && (
                  <span className="inline-flex items-center gap-1">
                    <ShieldCheck className="h-3.5 w-3.5 text-[var(--color-deal)]" />
                    <span className="font-medium text-[var(--color-ink)]">
                      {seller.name}
                    </span>
                  </span>
                )}
                {seller?.positiveReviews !== null &&
                  seller?.positiveReviews !== undefined && (
                    <span className="font-mono-num text-[11px]">
                      <span className="font-medium text-[var(--color-deal)]">
                        {seller.positiveReviews}+
                      </span>
                      {' / '}
                      <span className="text-[var(--color-danger)]">
                        {seller.negativeReviews ?? 0}-
                      </span>
                    </span>
                  )}
                {(seller?.city || offer.location) && (
                  <span>{seller?.city ?? offer.location}</span>
                )}
                <span className="font-mono-num text-[11px]">
                  Seen {formatRelativeTime(offer.lastSeenAt)}
                </span>
                {offer.lastCheckedAt && (
                  <span
                    data-testid="verified-at"
                    className="font-mono-num inline-flex items-center gap-1 text-[11px] text-[var(--color-deal)]"
                    title={`Last availability check: ${offer.lastCheckedAt}`}
                  >
                    <CheckCircle2 className="h-3 w-3" />
                    <span>Verified {formatRelativeTime(offer.lastCheckedAt)}</span>
                  </span>
                )}
              </div>
            </div>

            {/* Right Price & Score Rail */}
            <div className="flex shrink-0 items-center justify-between gap-4 sm:justify-end">
              <div className="text-left sm:text-right">
                <div className="font-mono-num text-xl font-semibold leading-tight text-[var(--color-ink)]">
                  {formatEur(offer.priceEur)}
                </div>
                {rawPrice && (
                  <div className="font-mono-num text-[11px] text-[var(--color-muted)]">
                    {rawPrice}
                  </div>
                )}
                {offer.vsMsrpPct !== null && (
                  <div
                    className={cn(
                      'font-mono-num mt-0.5 inline-flex items-center gap-0.5 text-[11px] font-semibold',
                      isDiscount
                        ? 'text-[var(--color-deal)]'
                        : 'text-[var(--color-warn)]',
                    )}
                  >
                    {isDiscount && <TrendingDown className="h-3 w-3" />}
                    <span>{formatPctDelta(offer.vsMsrpPct)} vs MSRP</span>
                  </div>
                )}
                {offer.vsEuPct !== null && offer.vsEuPct !== undefined && (
                  <div className="mt-1">
                    <span
                      data-testid="vs-eu-badge"
                      title={
                        offer.euFloorEur
                          ? `Compared against German EU floor (${formatEur(offer.euFloorEur)})`
                          : 'Compared against German EU floor'
                      }
                      className={cn(
                        'font-mono-num inline-flex items-center rounded-[3px] border px-1.5 py-0.5 text-[10px] font-semibold leading-none',
                        offer.vsEuPct <= 0
                          ? 'border-[var(--color-deal-border)] bg-[var(--color-deal-bg)] text-[var(--color-deal)]'
                          : offer.vsEuPct > 10
                            ? 'border-[var(--color-warn-border)] bg-[var(--color-warn-bg)] text-[var(--color-warn)]'
                            : 'border-[var(--color-rule)] bg-[var(--color-paper-2)] text-[var(--color-ink-2)]',
                      )}
                    >
                      {formatPctDelta(offer.vsEuPct)} vs EU
                    </span>
                  </div>
                )}
              </div>

              <ScoreMeter score={offer.huntUtilityScore} label="Utility" />
            </div>
          </div>

          {/* Inline 4-Segment Decision 1 Rubric Micro-Bar */}
          {breakdown && (
            <div className="grid grid-cols-2 gap-3 rounded-[var(--radius-md)] bg-[var(--color-paper-2)] px-3 py-2 sm:grid-cols-4">
              <RubricBar
                label="Price value"
                value={breakdown.priceValue}
                max={40}
              />
              <RubricBar
                label="Condition & fit"
                value={breakdown.conditionAndFit}
                max={25}
              />
              <RubricBar
                label="Seller trust"
                value={breakdown.sellerTrust}
                max={20}
              />
              <RubricBar
                label="Completeness"
                value={breakdown.completenessAndRisk}
                max={15}
              />
            </div>
          )}

          {/* Concise Verdict + Pro/Con Tags */}
          {(offer.verdictSummary ||
            (offer.verdictProsJson && offer.verdictProsJson.length > 0) ||
            (offer.verdictConsJson && offer.verdictConsJson.length > 0)) && (
            <div className="space-y-1.5">
              {offer.verdictSummary && (
                <p className="text-xs leading-relaxed text-[var(--color-ink-2)]">
                  {offer.verdictSummary}
                </p>
              )}
              <div className="flex flex-wrap gap-1">
                {(offer.verdictProsJson ?? []).map((pro, i) => (
                  <Badge key={`pro-${i}`} tone="emerald">
                    <CheckCircle2 className="h-3 w-3" />
                    <span>{pro}</span>
                  </Badge>
                ))}
                {(offer.verdictConsJson ?? []).map((con, i) => (
                  <Badge key={`con-${i}`} tone="amber">
                    <XCircle className="h-3 w-3" />
                    <span>{con}</span>
                  </Badge>
                ))}
              </div>
            </div>
          )}

          {/* Sharp Action Strip */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <a href={offer.url} target="_blank" rel="noreferrer">
                <Button size="xs" variant="primary">
                  <span>Open Ad</span>
                  <ExternalLink className="h-3 w-3" />
                </Button>
              </a>
              <Button size="xs" variant="outline" onClick={onOpenHistory}>
                <History className="h-3 w-3" />
                <span>Price History</span>
                {offer.priceHistoryCount > 0 && (
                  <span className="font-mono-num text-[var(--color-muted)]">
                    ({offer.priceHistoryCount})
                  </span>
                )}
              </Button>
              <Button
                size="xs"
                variant={offer.status === 'saved' ? 'secondary' : 'outline'}
                onClick={onToggleSave}
              >
                {offer.status === 'saved' ? (
                  <>
                    <BookmarkCheck className="h-3 w-3 text-[var(--color-deal)]" />
                    <span>Saved</span>
                  </>
                ) : (
                  <>
                    <Bookmark className="h-3 w-3" />
                    <span>Save</span>
                  </>
                )}
              </Button>
              {canPromote && (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={isPromotePending}
                  onClick={onPromoteModel}
                  className="border-[var(--color-discovery-border)] text-[var(--color-discovery)] hover:bg-[var(--color-discovery-bg)]"
                >
                  <Plus className="h-3 w-3" />
                  <span>Track Model</span>
                </Button>
              )}
            </div>

            <NotGoodPopover
              offer={offer}
              onSubmit={onReject}
              isPending={isRejectPending}
            />
          </div>
        </div>
      </div>

      {/* Expandable Clone Sibling Drawer */}
      {cloneSiblings.length > 0 && (
        <div data-testid="clone-siblings-drawer" className="mt-2.5">
          <button
            type="button"
            data-testid="clone-siblings-toggle"
            aria-expanded={clonesExpanded}
            onClick={() => setClonesExpanded((prev) => !prev)}
            className="flex w-full items-center justify-between rounded-[var(--radius-md)] bg-[var(--color-paper-2)] px-3 py-1.5 text-xs font-medium text-[var(--color-ink-2)] transition-colors duration-100 hover:bg-[var(--color-paper-3)] hover:text-[var(--color-ink)] cursor-pointer"
          >
            <span className="inline-flex items-center gap-1.5">
              <Layers className="h-3.5 w-3.5 text-[var(--color-muted)]" />
              <span>
                + {cloneSiblings.length} matching shop listing
                {cloneSiblings.length === 1 ? '' : 's'}
                {siblingPriceRange ? ` (${siblingPriceRange})` : ''}
              </span>
            </span>
            <ChevronDown
              className={cn(
                'h-3.5 w-3.5 text-[var(--color-muted)] transition-transform duration-150',
                clonesExpanded && 'rotate-180',
              )}
            />
          </button>

          {clonesExpanded && (
            <div
              data-testid="clone-siblings-list"
              className="mt-1.5 divide-y divide-[var(--color-rule)] rounded-[var(--radius-md)] border border-[var(--color-rule)] bg-[var(--color-surface)]"
            >
              {cloneSiblings.map((sibling) => {
                const sibSellerName =
                  sibling.sellerJson?.name || 'Marketplace Seller';
                const sibCity =
                  sibling.sellerJson?.city || sibling.location || 'Serbia';
                return (
                  <div
                    key={sibling.id}
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-[var(--color-ink)]">
                          {sibSellerName}
                        </span>
                        <span className="text-[11px] text-[var(--color-muted)]">
                          {sibCity}
                        </span>
                        <SellerTypeBadge
                          sellerType={sibling.sellerType}
                          className="px-1 py-0 text-[10px]"
                        />
                        {sibling.hasStalePriceWarning && (
                          <Badge
                            tone="amber"
                            className="px-1 py-0 text-[10px]"
                            title="Shop disclaimer detected — verify current price"
                          >
                            Price on Request
                          </Badge>
                        )}
                      </div>
                      <div className="mt-0.5 truncate text-[11px] text-[var(--color-muted)]">
                        {sibling.title}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2.5">
                      <span className="font-mono-num font-semibold text-[var(--color-ink)]">
                        {formatEur(sibling.priceEur)}
                      </span>
                      <a href={sibling.url} target="_blank" rel="noreferrer">
                        <Button size="xs" variant="outline">
                          <span>Open Ad</span>
                          <ExternalLink className="h-3 w-3" />
                        </Button>
                      </a>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function RubricBar({
  label,
  value,
  max,
}: {
  label: string;
  value: number | null | undefined;
  max: number;
}) {
  const safeVal =
    typeof value === 'number' && Number.isFinite(value) ? value : 0;
  const pct = Math.max(0, Math.min(100, (safeVal / max) * 100));
  return (
    <div>
      <div className="flex items-center justify-between text-[11px]">
        <span className="text-[var(--color-ink-2)]">{label}</span>
        <span className="font-mono-num font-semibold text-[var(--color-ink)]">
          {Math.round(safeVal)}/{max}
        </span>
      </div>
      <div className="mt-1 h-1 w-full overflow-hidden rounded-[2px] bg-[var(--color-paper-3)]">
        <div
          className={cn(
            'h-full rounded-[2px]',
            pct >= 75
              ? 'bg-[var(--color-deal)]'
              : pct >= 50
                ? 'bg-[var(--color-accent)]'
                : 'bg-[var(--color-warn)]',
          )}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

function QueryHealthRow({
  item,
  applyingSuggestionId,
  onApplySuggestion,
}: {
  item: QueryHealthItemDto;
  applyingSuggestionId: string | null;
  onApplySuggestion: (suggestion: QueryHealthSuggestionDto) => void;
}) {
  const noisePct = Math.round(item.noiseRatio * 100);
  const statusMeta =
    item.status === 'dead_query'
      ? { label: 'Dead Query', tone: 'rose' as const }
      : item.status === 'high_noise'
        ? { label: 'High Noise', tone: 'amber' as const }
        : item.status === 'low_sample'
          ? { label: 'Low Sample', tone: 'neutral' as const }
          : { label: 'Healthy', tone: 'emerald' as const };

  return (
    <div className="space-y-2.5 p-4">
      <div className="flex flex-col justify-between gap-2.5 sm:flex-row sm:items-center">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge className={getSourceBadgeClass(item.sourceId)}>
              {getSourceLabel(item.sourceId)}
            </Badge>
            <Badge tone={statusMeta.tone}>{statusMeta.label}</Badge>
            <Badge tone="neutral">
              {item.runType === 'category_sweep' ? 'Category Sweep' : 'Search'}
            </Badge>
            {item.targetModelName && (
              <span className="text-xs font-medium text-[var(--color-ink-2)]">
                {item.targetModelName}
              </span>
            )}
          </div>

          <code className="inline-block rounded-[var(--radius-sm)] border border-[var(--color-rule)] bg-[var(--color-paper-2)] px-2 py-0.5 font-mono text-xs font-medium text-[var(--color-ink)]">
            {item.query}
          </code>
        </div>

        <div className="grid shrink-0 grid-cols-4 divide-x divide-[var(--color-rule)] rounded-[var(--radius-md)] border border-[var(--color-rule)] bg-[var(--color-paper-2)] text-center">
          <div className="px-2.5 py-1.5">
            <div className="text-[10px] text-[var(--color-muted)]">Runs</div>
            <div className="font-mono-num text-xs font-semibold text-[var(--color-ink)]">
              {item.runsCount}
            </div>
          </div>
          <div className="px-2.5 py-1.5">
            <div className="text-[10px] text-[var(--color-muted)]">Cards</div>
            <div className="font-mono-num text-xs font-semibold text-[var(--color-ink)]">
              {item.totalCards}
            </div>
          </div>
          <div className="px-2.5 py-1.5">
            <div className="text-[10px] text-[var(--color-muted)]">Noise</div>
            <div
              className={cn(
                'font-mono-num text-xs font-semibold',
                noisePct >= 85
                  ? 'text-[var(--color-warn)]'
                  : noisePct >= 60
                    ? 'text-[var(--color-ink-2)]'
                    : 'text-[var(--color-deal)]',
              )}
            >
              {noisePct}%
            </div>
          </div>
          <div className="px-2.5 py-1.5">
            <div className="text-[10px] text-[var(--color-muted)]">Stage 3</div>
            <div className="font-mono-num text-xs font-semibold text-[var(--color-deal)]">
              {item.stage3Inspected}
            </div>
          </div>
        </div>
      </div>

      {item.topNoiseTerms.length > 0 && (
        <div className="flex flex-wrap items-center gap-1">
          <span className="text-[11px] font-medium text-[var(--color-muted)]">
            Top noise terms:
          </span>
          {item.topNoiseTerms.map((term) => (
            <Badge key={term} tone="neutral" className="font-mono text-[10px]">
              {term}
            </Badge>
          ))}
        </div>
      )}

      {item.suggestions.length > 0 && (
        <div className="space-y-1.5 pt-1">
          {item.suggestions.map((suggestion) => {
            const isApplying = applyingSuggestionId === suggestion.id;
            return (
              <div
                key={suggestion.id}
                className="flex flex-col justify-between gap-2.5 rounded-[var(--radius-md)] bg-[var(--color-paper-2)] px-3 py-2.5 sm:flex-row sm:items-center"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge
                      tone={suggestion.severity === 'warning' ? 'amber' : 'sky'}
                    >
                      {suggestion.kind.replace(/_/g, ' ')}
                    </Badge>
                    <span className="text-xs font-semibold text-[var(--color-ink)]">
                      {suggestion.title}
                    </span>
                  </div>
                  <p className="text-xs text-[var(--color-ink-2)]">
                    {suggestion.reason}
                  </p>
                  <SuggestionPatchPreview patch={suggestion.patch} />
                </div>

                <Button
                  size="xs"
                  variant="primary"
                  disabled={applyingSuggestionId !== null}
                  onClick={() => onApplySuggestion(suggestion)}
                  className="shrink-0"
                >
                  {isApplying ? (
                    <>
                      <Loader2 className="h-3 w-3 animate-spin" />
                      <span>Applying…</span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="h-3 w-3" />
                      <span>Apply</span>
                    </>
                  )}
                </Button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function SuggestionPatchPreview({
  patch,
}: {
  patch: QueryHealthSuggestionDto['patch'];
}) {
  if (patch.kind === 'add_negative_keywords') {
    return (
      <div className="flex flex-wrap items-center gap-1 pt-0.5">
        <span className="text-[10px] font-medium text-[var(--color-muted)]">
          Adds:
        </span>
        {patch.negativeKeywordsToAdd.map((kw) => (
          <code
            key={kw}
            className="rounded-[3px] border border-[var(--color-danger-border)] bg-[var(--color-surface)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--color-danger)]"
          >
            -{kw}
          </code>
        ))}
      </div>
    );
  }
  if (patch.kind === 'tighten_query') {
    return (
      <div className="flex flex-wrap items-center gap-1.5 pt-0.5 font-mono text-[10px]">
        <span className="rounded-[3px] border border-[var(--color-rule)] bg-[var(--color-surface)] px-1.5 py-0.5 text-[var(--color-muted)] line-through">
          {patch.oldQuery}
        </span>
        <ArrowRight className="h-3 w-3 text-[var(--color-muted)]" />
        <span className="rounded-[3px] border border-[var(--color-deal-border)] bg-[var(--color-deal-bg)] px-1.5 py-0.5 font-medium text-[var(--color-deal)]">
          {patch.newQuery}
        </span>
      </div>
    );
  }
  if (patch.kind === 'narrow_price_filter') {
    return (
      <div className="font-mono-num pt-0.5 text-[10px] text-[var(--color-ink-2)]">
        Price range:{' '}
        {patch.priceFromEur !== null && patch.priceFromEur !== undefined
          ? `min ${formatEur(patch.priceFromEur)}`
          : 'no min'}
        {patch.priceToEur !== null && patch.priceToEur !== undefined
          ? ` to max ${formatEur(patch.priceToEur)}`
          : ''}
      </div>
    );
  }
  return (
    <div className="pt-0.5 text-[11px] text-[var(--color-danger)]">
      Removes query{' '}
      <code className="font-mono text-[11px]">&ldquo;{patch.query}&rdquo;</code>{' '}
      from {getSourceLabel(patch.sourceId)}
    </div>
  );
}
