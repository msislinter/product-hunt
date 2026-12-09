import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  Cpu,
  ExternalLink,
  Filter,
  Loader2,
  Play,
  RefreshCw,
  Server,
  Zap,
} from 'lucide-react';
import { useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Badge, Button, Card, Input, useToast } from '../components/ui';
import { api, type TestQueryResponse } from '../lib/api';
import { cn } from '../lib/cn';
import {
  formatEur,
  formatRawPrice,
  formatRelativeTime,
  formatSourceRunType,
  formatTokens,
  formatUsd,
  getSourceBadgeClass,
  getSourceLabel,
} from '../lib/format';

export function SourcesPage() {
  const qc = useQueryClient();
  const { pushToast } = useToast();

  // Live Query Tester state
  const [testerSource, setTesterSource] = useState('kp');
  const [testerMode, setTesterMode] = useState<'search' | 'category_sweep'>(
    'search',
  );
  const [testerQuery, setTesterQuery] = useState('Elegoo Centauri Carbon');
  const [testerCategoryUrl, setTesterCategoryUrl] = useState('');
  const [minEur, setMinEur] = useState('');
  const [maxEur, setMaxEur] = useState('');
  const [testResult, setTestResult] = useState<TestQueryResponse | null>(null);

  const { data: sourcesData, isLoading: sourcesLoading } = useQuery({
    queryKey: ['sources'],
    queryFn: api.getSources,
  });

  const { data: aiUsage, isLoading: aiLoading } = useQuery({
    queryKey: ['ai-usage'],
    queryFn: () => api.getAiUsage(),
  });

  const { data: healthData } = useQuery({
    queryKey: ['health'],
    queryFn: api.getHealth,
  });

  const healthCheckMut = useMutation({
    mutationFn: (sourceId: string) => api.runSourceHealthCheck(sourceId),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ['sources'] });
      void qc.invalidateQueries({ queryKey: ['hunts'] });
      pushToast({
        title: `${res.health.sourceId.toUpperCase()} health: ${res.health.status}`,
        description: `${res.health.latencyMs}ms${res.health.message ? ` — ${res.health.message}` : ''}`,
        tone: res.health.ok ? 'success' : 'error',
      });
    },
    onError: (err) => {
      pushToast({
        title: 'Health check failed',
        description: err instanceof Error ? err.message : String(err),
        tone: 'error',
      });
    },
  });

  const testQueryMut = useMutation({
    mutationFn: () =>
      api.testSourceQuery(testerSource, {
        mode: testerMode,
        query: testerMode === 'search' ? testerQuery.trim() : undefined,
        categoryUrl:
          testerMode === 'category_sweep' && testerCategoryUrl.trim()
            ? testerCategoryUrl.trim()
            : undefined,
        priceFromEur: minEur.trim() ? Number(minEur) : null,
        priceToEur: maxEur.trim() ? Number(maxEur) : null,
        maxPages: 1,
        maxResults: 20,
      }),
    onSuccess: (res) => {
      setTestResult(res);
      pushToast({
        title: `Fetched ${res.count} cards in ${res.latencyMs}ms`,
        tone: 'success',
      });
    },
    onError: (err) => {
      pushToast({
        title: 'Live query failed',
        description: err instanceof Error ? err.message : String(err),
        tone: 'error',
      });
    },
  });

  const sources = sourcesData?.sources ?? [];
  const recentRuns = sourcesData?.recentRuns ?? [];
  const selectedAdapter = sources.find((s) => s.id === testerSource);

  const funnelChartData = aiUsage
    ? [
        {
          stage: 'Cards found',
          count: aiUsage.funnel.cardsFound,
          color: 'var(--color-muted)',
        },
        {
          stage: 'Tier 0 passed',
          count: aiUsage.funnel.tier0Passed,
          color: 'var(--color-info)',
        },
        {
          stage: 'Stage 2 triaged',
          count: aiUsage.funnel.stage2Triaged,
          color: 'var(--color-accent)',
        },
        {
          stage: 'Stage 3 inspected',
          count: aiUsage.funnel.stage3Inspected,
          color: 'var(--color-deal)',
        },
      ]
    : [];

  return (
    <div className="space-y-5">
      {/* Compact Header */}
      <div className="flex flex-col justify-between gap-2.5 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[var(--color-ink)]">
            Sources, Health &amp; AI Meter
          </h1>
          <p className="mt-0.5 text-xs text-[var(--color-muted)]">
            Marketplace adapters, live query debugger, and zero-output Gemini
            Decision 1 funnel telemetry.
          </p>
        </div>

        {healthData && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <Badge tone={healthData.dbConnected ? 'emerald' : 'rose'}>
              Postgres {healthData.dbConnected ? 'Connected' : 'Down'}
            </Badge>
            <Badge tone={healthData.geminiConfigured ? 'emerald' : 'amber'}>
              Gemini {healthData.geminiConfigured ? 'Configured' : 'Unset'}
            </Badge>
            <Badge tone={healthData.telegramConfigured ? 'emerald' : 'neutral'}>
              Telegram {healthData.telegramConfigured ? 'Configured' : 'Optional'}
            </Badge>
          </div>
        )}
      </div>

      {/* 4-Up Compact Adapter Status Strip */}
      <section className="space-y-2">
        <div className="flex items-center justify-between">
          <h2 className="flex items-center gap-1.5 text-sm font-semibold text-[var(--color-ink)]">
            <Server className="h-3.5 w-3.5 text-[var(--color-muted)]" />
            <span>Registered source adapters</span>
          </h2>
          <span className="font-mono-num text-[11px] text-[var(--color-muted)]">
            {sources.length} configured
          </span>
        </div>

        {sourcesLoading ? (
          <Card className="grid grid-cols-1 gap-px overflow-hidden bg-[var(--color-rule)] sm:grid-cols-2 lg:grid-cols-3">
            {[1, 2, 3, 4, 5, 6].map((i) => (
              <div
                key={i}
                className="h-36 animate-pulse bg-[var(--color-surface)]"
              />
            ))}
          </Card>
        ) : (
          <Card className="grid grid-cols-1 gap-px overflow-hidden bg-[var(--color-rule)] sm:grid-cols-2 lg:grid-cols-3">
            {sources.map((src) => {
              const region =
                src.region ?? (src.isEuReference ? 'DE' : 'RS');
              return (
              <div
                key={src.id}
                className="flex flex-col justify-between gap-2.5 bg-[var(--color-surface)] p-3.5"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge className={getSourceBadgeClass(src.id)}>
                          {getSourceLabel(src.id)}
                        </Badge>
                        <Badge
                          tone={region === 'DE' ? 'sky' : 'neutral'}
                          className="font-mono-num text-[10px]"
                        >
                          {region}
                        </Badge>
                        <Badge
                          tone={
                            src.latestStatus === 'healthy'
                              ? 'emerald'
                              : src.latestStatus === 'degraded'
                                ? 'amber'
                                : src.latestStatus === 'failed'
                                  ? 'rose'
                                  : 'neutral'
                          }
                        >
                          {src.latestStatus}
                        </Badge>
                      </div>
                      <h3 className="mt-1.5 truncate text-sm font-semibold text-[var(--color-ink)]">
                        {src.name}
                      </h3>
                    </div>

                    <Button
                      size="xs"
                      variant="outline"
                      disabled={
                        healthCheckMut.isPending &&
                        healthCheckMut.variables === src.id
                      }
                      onClick={() => healthCheckMut.mutate(src.id)}
                      title={`Run health check for ${src.name}`}
                    >
                      {healthCheckMut.isPending &&
                      healthCheckMut.variables === src.id ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3 w-3" />
                      )}
                      <span>Check</span>
                    </Button>
                  </div>

                  <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-[var(--color-muted)]">
                    <span className="capitalize">
                      {src.type.replace('_', ' ')}
                    </span>
                    <span className="font-mono-num">
                      every {src.defaultIntervalMinutes}m
                    </span>
                  </div>

                  <div className="mt-2 flex flex-wrap gap-1">
                    <Badge
                      tone={src.capabilities.requiresBrowser ? 'amber' : 'emerald'}
                      className="text-[10px]"
                    >
                      {src.capabilities.requiresBrowser
                        ? 'Hybrid HTTP/Browser'
                        : 'Pure HTTP'}
                    </Badge>
                    {src.capabilities.supportsCategorySweep && (
                      <Badge tone="indigo" className="text-[10px]">
                        Category Sweep
                      </Badge>
                    )}
                    {src.capabilities.supportsPriceFilter && (
                      <Badge tone="neutral" className="text-[10px]">
                        Price Filter
                      </Badge>
                    )}
                    {src.isEuReference && (
                      <Badge tone="sky" className="text-[10px]">
                        EU Benchmark
                      </Badge>
                    )}
                  </div>

                  {src.latestError && (
                    <div className="mt-2 rounded-[var(--radius-sm)] border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)] px-2 py-1 text-[11px] text-[var(--color-danger)]">
                      {src.latestError}
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-between border-t border-[var(--color-rule)] pt-2 text-[11px] text-[var(--color-muted)]">
                  <span>{formatRelativeTime(src.latestRunAt)}</span>
                  <span className="font-mono-num text-[var(--color-ink-2)]">
                    {src.totalCardsFound} cards / {src.totalStage3Inspected}{' '}
                    deep
                  </span>
                </div>
              </div>
              );
            })}
          </Card>
        )}
      </section>

      {/* Live Query Tester */}
      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-rule)] bg-[var(--color-paper-2)] px-4 py-2.5">
          <div className="flex items-center gap-2">
            <Zap className="h-3.5 w-3.5 text-[var(--color-accent)]" />
            <h2 className="text-sm font-semibold text-[var(--color-ink)]">
              Live query tester
            </h2>
            <span className="hidden text-xs text-[var(--color-muted)] sm:inline">
              Run an adapter search or category sweep to inspect parsed cards
              and latency.
            </span>
          </div>
          {testResult && (
            <Badge tone="emerald" className="font-mono-num">
              {testResult.count} cards in {testResult.latencyMs}ms
            </Badge>
          )}
        </div>

        <div className="p-4">
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-12">
            <div className="md:col-span-2">
              <label className="text-[11px] font-medium text-[var(--color-muted)]">
                Source
              </label>
              <select
                value={testerSource}
                onChange={(e) => {
                  const next = e.target.value;
                  setTesterSource(next);
                  const adapter = sources.find((s) => s.id === next);
                  if (!adapter?.capabilities.supportsCategorySweep) {
                    setTesterMode('search');
                  }
                }}
                className="mt-1 h-8 w-full rounded-[var(--radius-md)] border border-[var(--color-rule-2)] bg-[var(--color-surface)] pr-7 pl-2 text-xs text-[var(--color-ink)]"
              >
                {(sources.length > 0
                  ? sources
                  : [
                      { id: 'kp', name: 'KupujemProdajem', region: 'RS' as const },
                      { id: 'eponuda', name: 'ePonuda', region: 'RS' as const },
                      { id: 'ananas', name: 'Ananas', region: 'RS' as const },
                      { id: 'gigatron', name: 'Gigatron', region: 'RS' as const },
                      { id: 'idealo_de', name: 'idealo.de', region: 'DE' as const },
                      { id: 'amazon_de', name: 'Amazon.de', region: 'DE' as const },
                      { id: 'kleinanzeigen', name: 'Kleinanzeigen', region: 'DE' as const },
                    ]
                ).map((s) => (
                  <option key={s.id} value={s.id}>
                    {getSourceLabel(s.id)}
                    {s.region === 'DE' ? ' (DE)' : ''}
                  </option>
                ))}
              </select>
            </div>

            <div className="md:col-span-2">
              <label className="text-[11px] font-medium text-[var(--color-muted)]">
                Mode
              </label>
              <select
                value={testerMode}
                onChange={(e) =>
                  setTesterMode(e.target.value as 'search' | 'category_sweep')
                }
                className="mt-1 h-8 w-full rounded-[var(--radius-md)] border border-[var(--color-rule-2)] bg-[var(--color-surface)] pr-7 pl-2 text-xs text-[var(--color-ink)]"
              >
                <option value="search">search</option>
                {selectedAdapter?.capabilities.supportsCategorySweep !==
                  false && (
                  <option value="category_sweep">category_sweep</option>
                )}
              </select>
            </div>

            <div className="md:col-span-4">
              <label className="text-[11px] font-medium text-[var(--color-muted)]">
                {testerMode === 'search' ? 'Query' : 'Category URL (optional)'}
              </label>
              {testerMode === 'search' ? (
                <Input
                  className="mt-1 font-mono text-xs"
                  value={testerQuery}
                  onChange={(e) => setTesterQuery(e.target.value)}
                  placeholder="e.g. Elegoo Centauri Carbon"
                />
              ) : (
                <Input
                  className="mt-1 font-mono text-xs"
                  value={testerCategoryUrl}
                  onChange={(e) => setTesterCategoryUrl(e.target.value)}
                  placeholder="Default: KP 3D Printers category"
                />
              )}
            </div>

            <div className="md:col-span-1">
              <label className="text-[11px] font-medium text-[var(--color-muted)]">
                Min €
              </label>
              <Input
                type="number"
                className="font-mono-num mt-1 text-xs"
                value={minEur}
                onChange={(e) => setMinEur(e.target.value)}
                placeholder="0"
              />
            </div>

            <div className="md:col-span-1">
              <label className="text-[11px] font-medium text-[var(--color-muted)]">
                Max €
              </label>
              <Input
                type="number"
                className="font-mono-num mt-1 text-xs"
                value={maxEur}
                onChange={(e) => setMaxEur(e.target.value)}
                placeholder="600"
              />
            </div>

            <div className="flex items-end md:col-span-2">
              <Button
                size="sm"
                className="w-full"
                disabled={
                  testQueryMut.isPending ||
                  (testerMode === 'search' && !testerQuery.trim())
                }
                onClick={() => testQueryMut.mutate()}
              >
                {testQueryMut.isPending ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Running…</span>
                  </>
                ) : (
                  <>
                    <Play className="h-3.5 w-3.5" />
                    <span>Run Test</span>
                  </>
                )}
              </Button>
            </div>
          </div>

          {testResult && (
            <div className="mt-4 overflow-hidden rounded-[var(--radius-md)] border border-[var(--color-rule)]">
              <div className="grid grid-cols-1 divide-y divide-[var(--color-rule)] md:grid-cols-2 lg:grid-cols-3">
                {testResult.cards.slice(0, 12).map((card) => (
                  <a
                    key={`${card.sourceId}-${card.externalId}`}
                    href={card.url}
                    target="_blank"
                    rel="noreferrer"
                    className="group flex gap-2.5 border-r border-[var(--color-rule)] p-2.5 transition-colors duration-100 hover:bg-[var(--color-paper-2)]"
                  >
                    {card.thumbnailUrl && (
                      <img
                        src={card.thumbnailUrl}
                        alt=""
                        width={56}
                        height={48}
                        className="h-12 w-14 shrink-0 rounded-[var(--radius-sm)] border border-[var(--color-rule)] object-cover"
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-1.5">
                        <Badge
                          className={cn(
                            'px-1 py-0 text-[10px]',
                            getSourceBadgeClass(card.sourceId),
                          )}
                        >
                          {getSourceLabel(card.sourceId)}
                        </Badge>
                        <span className="inline-flex items-center gap-0.5 truncate text-[10px] text-[var(--color-muted)]">
                          {card.location ?? card.externalId}
                          <ExternalLink className="h-2.5 w-2.5 shrink-0" />
                        </span>
                      </div>
                      <div className="mt-1 line-clamp-2 text-xs font-medium text-[var(--color-ink)] group-hover:text-[var(--color-accent)]">
                        {card.title}
                      </div>
                      <div className="mt-1 flex items-baseline gap-2">
                        <span className="font-mono-num text-xs font-semibold text-[var(--color-ink)]">
                          {card.isNegotiable
                            ? 'Kontakt'
                            : formatEur(card.priceEur ?? card.priceRaw)}
                        </span>
                        {formatRawPrice(card.priceRaw, card.currency) && (
                          <span className="font-mono-num text-[10px] text-[var(--color-muted)]">
                            {formatRawPrice(card.priceRaw, card.currency)}
                          </span>
                        )}
                      </div>
                    </div>
                  </a>
                ))}
              </div>
            </div>
          )}
        </div>
      </Card>

      {/* AI Usage & Funnel Efficiency Panel */}
      <section className="space-y-2">
        <h2 className="flex items-center gap-1.5 text-sm font-semibold text-[var(--color-ink)]">
          <Cpu className="h-3.5 w-3.5 text-[var(--color-muted)]" />
          <span>AI usage &amp; funnel efficiency</span>
        </h2>

        {aiLoading || !aiUsage ? (
          <Card className="h-60 animate-pulse bg-[var(--color-paper-2)]/60" />
        ) : (
          <Card className="overflow-hidden">
            {/* 4-Up Hairline KPI Strip */}
            <div className="grid grid-cols-2 divide-y divide-[var(--color-rule)] border-b border-[var(--color-rule)] sm:grid-cols-4 sm:divide-x sm:divide-y-0">
              <div className="p-3.5">
                <div className="text-[11px] font-medium text-[var(--color-muted)]">
                  Decision 1 input tokens
                </div>
                <div className="font-mono-num mt-1 text-xl font-semibold text-[var(--color-ink)]">
                  {formatTokens(aiUsage.decision1.inputTokens)}
                </div>
                <div className="mt-1">
                  <Badge tone="emerald" className="font-mono-num text-[10px]">
                    {aiUsage.decision1.outputTokens} output tokens
                  </Badge>
                </div>
              </div>

              <div className="p-3.5">
                <div className="text-[11px] font-medium text-[var(--color-muted)]">
                  Generative tokens
                </div>
                <div className="font-mono-num mt-1 text-xl font-semibold text-[var(--color-ink)]">
                  {formatTokens(
                    aiUsage.generative.inputTokens +
                      aiUsage.generative.outputTokens,
                  )}
                </div>
                <div className="font-mono-num mt-1 text-[11px] text-[var(--color-muted)]">
                  {formatTokens(aiUsage.generative.inputTokens)} in /{' '}
                  {formatTokens(aiUsage.generative.outputTokens)} out
                </div>
              </div>

              <div className="p-3.5">
                <div className="text-[11px] font-medium text-[var(--color-muted)]">
                  Estimated spend
                </div>
                <div className="font-mono-num mt-1 text-xl font-semibold text-[var(--color-deal)]">
                  {formatUsd(aiUsage.totals.estimatedCostUsd)}
                </div>
                <div className="font-mono-num mt-1 text-[11px] text-[var(--color-muted)]">
                  $0.10 / 1M Decision 1 in
                </div>
              </div>

              <div className="p-3.5">
                <div className="text-[11px] font-medium text-[var(--color-muted)]">
                  Funnel filter rate
                </div>
                <div className="font-mono-num mt-1 text-xl font-semibold text-[var(--color-ink)]">
                  {aiUsage.funnel.funnelSavingsPct}%
                </div>
                <div className="font-mono-num mt-1 text-[11px] text-[var(--color-muted)]">
                  {aiUsage.funnel.stage3Inspected} / {aiUsage.funnel.cardsFound}{' '}
                  opened
                </div>
              </div>
            </div>

            {/* Chart + Stage Breakdown Split */}
            <div className="grid grid-cols-1 divide-y divide-[var(--color-rule)] lg:grid-cols-12 lg:divide-x lg:divide-y-0">
              <div className="p-4 lg:col-span-7">
                <div className="mb-3 flex items-center justify-between gap-2">
                  <div>
                    <h3 className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--color-ink)]">
                      <Filter className="h-3.5 w-3.5 text-[var(--color-accent)]" />
                      <span>4-stage funnel drop</span>
                    </h3>
                    <p className="text-[11px] text-[var(--color-muted)]">
                      Tier 0 code + Decision 1 card triage eliminate noise
                      before full detail pages open.
                    </p>
                  </div>
                  <Badge tone="neutral" className="font-mono-num">
                    {aiUsage.funnel.runCount} runs
                  </Badge>
                </div>

                <div className="h-52 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={funnelChartData}
                      margin={{ top: 8, right: 12, bottom: 4, left: 0 }}
                    >
                      <CartesianGrid
                        vertical={false}
                        stroke="var(--color-rule)"
                        strokeWidth={1}
                      />
                      <XAxis
                        dataKey="stage"
                        tick={{
                          fontSize: 11,
                          fill: 'var(--color-ink-2)',
                          fontFamily: 'var(--font-body)',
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
                        axisLine={false}
                        tickLine={false}
                        width={42}
                      />
                      <Tooltip
                        contentStyle={{
                          borderRadius: '6px',
                          borderColor: 'var(--color-rule-2)',
                          backgroundColor: 'var(--color-surface)',
                          fontSize: '12px',
                          fontFamily: 'var(--font-mono)',
                        }}
                      />
                      <Bar dataKey="count" barSize={32} radius={[3, 3, 0, 0]}>
                        {funnelChartData.map((entry) => (
                          <Cell key={entry.stage} fill={entry.color} />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div className="p-4 lg:col-span-5">
                <div className="mb-2.5 text-[13px] font-semibold text-[var(--color-ink)]">
                  Token breakdown by stage
                </div>
                {aiUsage.byStage.length === 0 ? (
                  <div className="text-xs text-[var(--color-muted)]">
                    No AI evaluations logged yet.
                  </div>
                ) : (
                  <div className="divide-y divide-[var(--color-rule)] border-t border-[var(--color-rule)] text-xs">
                    {aiUsage.byStage.map((row) => (
                      <div
                        key={`${row.modelId}-${row.stage}`}
                        className="flex items-center justify-between gap-2 py-2"
                      >
                        <div className="min-w-0">
                          <div className="font-medium text-[var(--color-ink)]">
                            {row.stage}
                          </div>
                          <div className="truncate font-mono text-[10px] text-[var(--color-muted)]">
                            {row.modelId}
                          </div>
                        </div>
                        <div className="font-mono-num shrink-0 text-right text-[11px] text-[var(--color-ink-2)]">
                          <div>{row.callCount} calls</div>
                          <div className="text-[var(--color-muted)]">
                            {formatTokens(row.inputTokens)} in /{' '}
                            {formatTokens(row.outputTokens)} out
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </Card>
        )}
      </section>

      {/* Recent Source Runs Table */}
      <Card className="overflow-hidden">
        <div className="flex items-center justify-between border-b border-[var(--color-rule)] bg-[var(--color-paper-2)] px-4 py-2.5">
          <div className="flex items-center gap-2 text-sm font-semibold text-[var(--color-ink)]">
            <Activity className="h-3.5 w-3.5 text-[var(--color-muted)]" />
            <span>Recent source runs</span>
            <span className="font-mono-num text-xs font-normal text-[var(--color-muted)]">
              ({recentRuns.length})
            </span>
          </div>
        </div>

        {recentRuns.length === 0 ? (
          <div className="p-8 text-center text-xs text-[var(--color-muted)]">
            No source runs recorded yet. Trigger a health check or scan a hunt
            to see logs here.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--color-rule)] bg-[var(--color-surface)] text-[var(--color-muted)]">
                <tr>
                  <th className="px-4 py-2 font-medium whitespace-nowrap">
                    Source
                  </th>
                  <th className="px-3 py-2 font-medium whitespace-nowrap">
                    Type
                  </th>
                  <th className="px-3 py-2 font-medium whitespace-nowrap">
                    Status
                  </th>
                  <th className="px-3 py-2 text-right font-medium whitespace-nowrap">
                    Cards
                  </th>
                  <th className="px-3 py-2 text-right font-medium whitespace-nowrap">
                    Tier 0 skip
                  </th>
                  <th className="px-3 py-2 text-right font-medium whitespace-nowrap">
                    Triaged
                  </th>
                  <th className="px-3 py-2 text-right font-medium whitespace-nowrap">
                    Inspected
                  </th>
                  <th className="px-4 py-2 text-right font-medium whitespace-nowrap">
                    Started
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--color-rule)]">
                {recentRuns.slice(0, 25).map((r) => (
                  <tr
                    key={r.id}
                    className="transition-colors duration-100 hover:bg-[var(--color-paper-2)]/70"
                  >
                    <td className="px-4 py-2">
                      <Badge className={getSourceBadgeClass(r.sourceId)}>
                        {getSourceLabel(r.sourceId)}
                      </Badge>
                    </td>
                    <td className="px-3 py-2 text-[var(--color-ink-2)] whitespace-nowrap">
                      {formatSourceRunType(r.runType)}
                    </td>
                    <td className="px-3 py-2">
                      <Badge
                        tone={
                          r.status === 'success'
                            ? 'emerald'
                            : r.status === 'degraded'
                              ? 'amber'
                              : r.status === 'failed'
                                ? 'rose'
                                : 'sky'
                        }
                      >
                        {r.status}
                      </Badge>
                      {r.errorMessage && (
                        <div className="mt-0.5 max-w-xs truncate text-[10px] text-[var(--color-danger)]">
                          {r.errorMessage}
                        </div>
                      )}
                    </td>
                    <td className="font-mono-num px-3 py-2 text-right text-[var(--color-ink)]">
                      {r.cardsFound}
                    </td>
                    <td className="font-mono-num px-3 py-2 text-right text-[var(--color-muted)]">
                      {r.tier0Skipped}
                    </td>
                    <td className="font-mono-num px-3 py-2 text-right text-[var(--color-ink-2)]">
                      {r.stage2Triaged}
                    </td>
                    <td className="font-mono-num px-3 py-2 text-right font-semibold text-[var(--color-deal)]">
                      {r.stage3Inspected}
                    </td>
                    <td className="font-mono-num px-4 py-2 text-right text-[var(--color-muted)] whitespace-nowrap">
                      {formatRelativeTime(r.startedAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
