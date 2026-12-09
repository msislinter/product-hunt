import {
  HUNT_GOAL_PROFILES,
  type HuntGoalProfile,
  type SearchDepth,
  type SellerPreference,
} from '@product-hunt/db/types';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import {
  ArrowLeft,
  CheckCircle2,
  ChevronRight,
  Compass,
  Loader2,
  Rocket,
  ShieldAlert,
  Sparkles,
  Wand2,
} from 'lucide-react';
import { useState } from 'react';
import { SearchTagsEditor } from '../components/SearchTagsEditor';
import { SellerPreferenceSelector } from '../components/SellerPreferenceSelector';
import {
  isSourceActive,
  SourceSelector,
  useAvailableSources,
} from '../components/SourceSelector';
import {
  Accordion,
  Badge,
  Button,
  Card,
  Input,
  Switch,
  Textarea,
  useToast,
} from '../components/ui';
import {
  api,
  type CompiledHuntPlanDto,
  type CompiledTargetPlanDto,
} from '../lib/api';
import { cn } from '../lib/cn';
import {
  formatTokens,
  getSourceLabel,
  GOAL_PROFILE_LABELS,
  TARGET_ROLE_LABELS,
} from '../lib/format';

const PATIENCE_LABELS: Record<number, string> = {
  1: '1 — Eager (alert on decent discounts)',
  2: '2 — Balanced-Quick',
  3: '3 — Patient (good value deals)',
  4: '4 — Very Patient (strong outliers)',
  5: '5 — Ultra-Patient (rare steals only)',
};

export function NewHuntPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { pushToast } = useToast();
  const searchParams = useSearch({ from: '/hunts/new' });

  // Step 1 form state
  const [userPrompt, setUserPrompt] = useState(searchParams.prompt ?? '');
  const [officialUrl, setOfficialUrl] = useState('');
  const [referencePriceEur, setReferencePriceEur] = useState(
    searchParams.msrp ? String(searchParams.msrp) : '',
  );
  const [goalProfile, setGoalProfile] = useState<HuntGoalProfile>(
    (searchParams.goal as HuntGoalProfile) || 'best_new_deal',
  );
  const [patienceLevel, setPatienceLevel] = useState(3);
  const [searchDepth, setSearchDepth] = useState<SearchDepth>(
    (searchParams.depth as SearchDepth) || 'focused',
  );
  const [watchUnpricedLeads, setWatchUnpricedLeads] = useState(true);
  const [enabledSources, setEnabledSources] = useState<string[] | null>(null);
  const [sellerPreference, setSellerPreference] =
    useState<SellerPreference>('all');
  const availableSources = useAvailableSources();
  const isKpEnabled = isSourceActive(enabledSources, 'kp');

  // Step 2 compiled plan state
  const [plan, setPlan] = useState<CompiledHuntPlanDto | null>(null);
  const [compileMeta, setCompileMeta] = useState<{
    modelId: string;
    inputTokens: number;
    outputTokens: number;
  } | null>(null);
  const [refineInput, setRefineInput] = useState('');
  const [runInitialScan, setRunInitialScan] = useState(true);

  const compileMut = useMutation({
    mutationFn: () =>
      api.compileHunt({
        userPrompt: userPrompt.trim(),
        officialUrl: officialUrl.trim() || null,
        referencePriceEur: referencePriceEur.trim()
          ? Number(referencePriceEur)
          : null,
        goalProfile,
        searchDepth: isKpEnabled ? searchDepth : 'focused',
        patienceLevel,
        watchUnpricedLeads,
        enabledSources,
        sellerPreference,
      }),
    onSuccess: (res) => {
      const nextSources = res.plan.enabledSources ?? enabledSources;
      const nextSellerPref = res.plan.sellerPreference ?? sellerPreference;
      setEnabledSources(nextSources);
      setSellerPreference(nextSellerPref);
      setPlan({
        ...res.plan,
        enabledSources: nextSources,
        sellerPreference: nextSellerPref,
        targets: res.plan.targets.map((t) => ({ ...t, enabled: true })),
      });
      setCompileMeta({
        modelId: res.modelId,
        inputTokens: res.inputTokens,
        outputTokens: res.outputTokens,
      });
      pushToast({
        title: 'Hunt plan compiled',
        description: `${res.plan.targets.length} targets ready (${formatTokens(res.inputTokens)} in / ${formatTokens(res.outputTokens)} out).`,
        tone: 'success',
      });
    },
    onError: (err) => {
      pushToast({
        title: 'Compilation failed',
        description: err instanceof Error ? err.message : String(err),
        tone: 'error',
      });
    },
  });

  const refineMut = useMutation({
    mutationFn: () => {
      if (!plan) throw new Error('No compiled plan to refine');
      return api.refineHunt({
        currentPlan: {
          ...plan,
          enabledSources,
          sellerPreference,
        },
        feedback: refineInput.trim(),
      });
    },
    onSuccess: (res) => {
      const nextSources = res.plan.enabledSources ?? enabledSources;
      const nextSellerPref = res.plan.sellerPreference ?? sellerPreference;
      setEnabledSources(nextSources);
      setSellerPreference(nextSellerPref);
      setPlan({
        ...res.plan,
        enabledSources: nextSources,
        sellerPreference: nextSellerPref,
        targets: res.plan.targets.map((t) => ({ ...t, enabled: true })),
      });
      setCompileMeta((prev) => ({
        modelId: res.modelId,
        inputTokens: (prev?.inputTokens ?? 0) + res.inputTokens,
        outputTokens: (prev?.outputTokens ?? 0) + res.outputTokens,
      }));
      setRefineInput('');
      pushToast({
        title: 'Plan refined',
        description: 'Updated rubric, targets, and localized queries.',
        tone: 'success',
      });
    },
    onError: (err) => {
      pushToast({
        title: 'Refinement failed',
        description: err instanceof Error ? err.message : String(err),
        tone: 'error',
      });
    },
  });

  const createMut = useMutation({
    mutationFn: () => {
      if (!plan) throw new Error('Compile a plan first');
      return api.createHunt({
        title: plan.title,
        userPrompt: userPrompt.trim(),
        officialUrl: officialUrl.trim() || null,
        referencePriceEur: plan.referencePriceEur,
        goalProfile: plan.goalProfile,
        searchDepth: isKpEnabled ? plan.searchDepth : 'focused',
        watchUnpricedLeads: plan.watchUnpricedLeads,
        patienceLevel: plan.patienceLevel,
        enabledSources,
        sellerPreference: plan.sellerPreference ?? sellerPreference,
        compiledRubricJson: plan.rubric,
        status: 'active',
        targets: plan.targets.map((t) => ({
          slug: t.slug,
          modelName: t.modelName,
          role: t.role,
          origin: t.origin,
          officialUrl: t.officialUrl,
          referencePriceEur: t.referencePriceEur,
          maxBudgetEur: t.maxBudgetEur,
          alertThreshold: t.alertThreshold,
          sourceQueriesJson: t.sourceQueries,
          enabled: t.enabled ?? true,
        })),
        runInitialScan,
        compileMeta: compileMeta ?? undefined,
      });
    },
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ['hunts'] });
      const activeSourceNames = Array.isArray(res.hunt.enabledSourcesJson)
        ? res.hunt.enabledSourcesJson.map(getSourceLabel).join(', ')
        : availableSources.map((s) => getSourceLabel(s.id)).join(', ');
      pushToast({
        title: 'Hunt started',
        description: res.initialScanStarted
          ? `Initial baseline scan is running across ${activeSourceNames}.`
          : 'Hunt created and ready for scanning.',
        tone: 'success',
      });
      void navigate({ to: '/hunts/$id', params: { id: res.hunt.id } });
    },
    onError: (err) => {
      pushToast({
        title: 'Could not create hunt',
        description: err instanceof Error ? err.message : String(err),
        tone: 'error',
      });
    },
  });

  const updateTarget = (
    idx: number,
    updater: (t: CompiledTargetPlanDto) => CompiledTargetPlanDto,
  ) => {
    setPlan((prev) => {
      if (!prev) return prev;
      const nextTargets = [...prev.targets];
      const current = nextTargets[idx];
      if (!current) return prev;
      nextTargets[idx] = updater(current);
      return { ...prev, targets: nextTargets };
    });
  };

  return (
    <div className="mx-auto max-w-[1040px] space-y-4">
      {/* Compact Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={() => void navigate({ to: '/' })}
            className="inline-flex h-7 items-center gap-1 rounded-[var(--radius-md)] border border-[var(--color-rule)] bg-[var(--color-surface)] px-2 text-xs font-medium text-[var(--color-ink-2)] transition-colors duration-100 hover:bg-[var(--color-paper-2)] hover:text-[var(--color-ink)] cursor-pointer"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Hunts</span>
          </button>
          <div className="min-w-0">
            <h1 className="text-xl font-semibold tracking-tight text-[var(--color-ink)]">
              New Hunt Studio
            </h1>
            <p className="text-xs text-[var(--color-muted)]">
              Describe your purchase once: Stage 0 compiles targets, budgets,
              and localized KP, ePonuda, Ananas &amp; Gigatron tags.
            </p>
          </div>
        </div>

        <div className="hidden items-center gap-1.5 text-xs sm:flex">
          <span
            className={cn(
              'rounded-[var(--radius-sm)] border px-2.5 py-1 font-medium',
              !plan
                ? 'border-[var(--color-graphite)] bg-[var(--color-graphite)] text-[var(--color-graphite-ink)]'
                : 'border-[var(--color-deal-border)] bg-[var(--color-deal-bg)] text-[var(--color-deal)]',
            )}
          >
            1. Prompt
          </span>
          <ChevronRight className="h-3.5 w-3.5 text-[var(--color-subtle)]" />
          <span
            className={cn(
              'rounded-[var(--radius-sm)] border px-2.5 py-1 font-medium',
              plan
                ? 'border-[var(--color-graphite)] bg-[var(--color-graphite)] text-[var(--color-graphite-ink)]'
                : 'border-[var(--color-rule)] bg-[var(--color-paper-2)] text-[var(--color-muted)]',
            )}
          >
            2. Compiled Plan
          </span>
        </div>
      </div>

      {/* Step 1: Compact Prompt Form */}
      <Card className="overflow-hidden">
        <div className="space-y-4 p-4 sm:p-5">
          <div>
            <label
              htmlFor="new-hunt-prompt"
              className="mb-1.5 block text-xs font-semibold text-[var(--color-ink)]"
            >
              What are you hunting for?
            </label>
            <Textarea
              id="new-hunt-prompt"
              rows={3}
              value={userPrompt}
              onChange={(e) => setUserPrompt(e.target.value)}
              placeholder='Example: "Mainly looking for Elegoo Centauri Carbon 2 Combo around €400 to €450. Open to similar enclosed CoreXY multi-color printers, or a Bambu Lab P2S/P1S Combo if an exceptional deal appears under €600. Working condition only, willing to wait 2 to 3 months."'
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
            <div className="sm:col-span-5">
              <label className="mb-1 block text-xs font-medium text-[var(--color-ink-2)]">
                Official product URL (optional)
              </label>
              <Input
                value={officialUrl}
                onChange={(e) => setOfficialUrl(e.target.value)}
                placeholder="https://eu.elegoo.com/products/..."
              />
            </div>
            <div className="sm:col-span-3">
              <label className="mb-1 block text-xs font-medium text-[var(--color-ink-2)]">
                Reference MSRP (€, optional)
              </label>
              <Input
                type="number"
                min={1}
                className="font-mono-num"
                value={referencePriceEur}
                onChange={(e) => setReferencePriceEur(e.target.value)}
                placeholder="e.g. 499"
              />
            </div>
            <div className="sm:col-span-4">
              <label className="mb-1 block text-xs font-medium text-[var(--color-ink-2)]">
                Buying goal profile
              </label>
              <select
                value={goalProfile}
                onChange={(e) =>
                  setGoalProfile(e.target.value as HuntGoalProfile)
                }
                className="h-8 w-full rounded-[var(--radius-md)] border border-[var(--color-rule-2)] bg-[var(--color-surface)] pr-7 pl-2.5 text-[13px] text-[var(--color-ink)]"
              >
                {HUNT_GOAL_PROFILES.map((gp) => (
                  <option key={gp} value={gp}>
                    {GOAL_PROFILE_LABELS[gp]}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <SourceSelector
              compact
              value={enabledSources}
              onChange={(next) => {
                setEnabledSources(next);
                setPlan((p) => (p ? { ...p, enabledSources: next } : p));
              }}
              sources={availableSources}
            />

            <SellerPreferenceSelector
              compact
              value={sellerPreference}
              onChange={(next) => {
                setSellerPreference(next);
                setPlan((p) => (p ? { ...p, sellerPreference: next } : p));
              }}
            />
          </div>

          {/* 3-Column Hairline Settings Strip */}
          <div className="grid grid-cols-1 divide-y divide-[var(--color-rule)] rounded-[var(--radius-md)] border border-[var(--color-rule)] bg-[var(--color-paper-2)]/60 md:grid-cols-3 md:divide-x md:divide-y-0">
            <div className="p-3">
              <div className="flex items-center justify-between text-xs font-medium text-[var(--color-ink)]">
                <span>Patience level</span>
                <span className="font-mono-num text-[var(--color-accent)]">
                  {patienceLevel}/5
                </span>
              </div>
              <input
                type="range"
                min={1}
                max={5}
                value={patienceLevel}
                onChange={(e) => setPatienceLevel(Number(e.target.value))}
                className="mt-2 w-full"
              />
              <div className="mt-1 text-[11px] text-[var(--color-muted)]">
                {PATIENCE_LABELS[patienceLevel]}
              </div>
            </div>

            <div
              className={cn(
                'flex items-center justify-between gap-3 p-3 transition-opacity duration-100',
                !isKpEnabled && 'opacity-55',
              )}
            >
              <div>
                <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--color-ink)]">
                  <Compass className="h-3.5 w-3.5 text-[var(--color-discovery)]" />
                  <span>Deep Search</span>
                </div>
                <div className="mt-0.5 text-[11px] text-[var(--color-muted)]">
                  {isKpEnabled
                    ? 'Sweeps KP categories only when a KP category URL/ID is set (skipped otherwise)'
                    : 'Requires KupujemProdajem in selected sources'}
                </div>
              </div>
              <Switch
                checked={isKpEnabled && searchDepth === 'deep'}
                disabled={!isKpEnabled}
                onCheckedChange={(checked) =>
                  setSearchDepth(checked ? 'deep' : 'focused')
                }
                ariaLabel="Enable Deep Search"
              />
            </div>

            <div className="flex items-center justify-between gap-3 p-3">
              <div>
                <div className="text-xs font-medium text-[var(--color-ink)]">
                  Watch &ldquo;Kontakt&rdquo; leads
                </div>
                <div className="mt-0.5 text-[11px] text-[var(--color-muted)]">
                  Collect unpriced KP ads in a separate tray without skewing
                  prices
                </div>
              </div>
              <Switch
                checked={watchUnpricedLeads}
                onCheckedChange={setWatchUnpricedLeads}
                ariaLabel="Watch unpriced leads"
              />
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--color-rule)] bg-[var(--color-paper-2)] px-4 py-3 sm:px-5">
          <span className="text-xs text-[var(--color-muted)]">
            Runs Stage 0 compiler once; ongoing monitoring uses zero-output
            Gemini Decision 1.
          </span>
          <Button
            size="md"
            disabled={userPrompt.trim().length < 5 || compileMut.isPending}
            onClick={() => compileMut.mutate()}
          >
            {compileMut.isPending ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>Compiling Plan…</span>
              </>
            ) : (
              <>
                <Sparkles className="h-3.5 w-3.5" />
                <span>
                  {plan ? 'Recompile Hunt Plan' : 'Compile Hunt Plan'}
                </span>
              </>
            )}
          </Button>
        </div>
      </Card>

      {/* Step 2: Compiled Plan Preview */}
      {plan && (
        <div className="space-y-4">
          <Card className="overflow-hidden">
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--color-rule)] bg-[var(--color-paper-2)] px-4 py-3.5 sm:px-5">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="emerald">Compiled plan</Badge>
                  {compileMeta && (
                    <span className="font-mono-num text-[11px] text-[var(--color-muted)]">
                      {compileMeta.modelId} ({formatTokens(compileMeta.inputTokens)}{' '}
                      in / {formatTokens(compileMeta.outputTokens)} out)
                    </span>
                  )}
                </div>
                <Input
                  value={plan.title}
                  onChange={(e) =>
                    setPlan((p) => (p ? { ...p, title: e.target.value } : p))
                  }
                  className="mt-2 h-8 text-sm font-semibold"
                />
                {plan.rubric.summary && (
                  <p className="mt-1.5 text-xs leading-relaxed text-[var(--color-ink-2)]">
                    {plan.rubric.summary}
                  </p>
                )}
              </div>

              <div className="w-36 shrink-0">
                <label className="text-[11px] font-medium text-[var(--color-ink-2)]">
                  Hunt Ref MSRP (€)
                </label>
                <Input
                  type="number"
                  className="font-mono-num mt-1"
                  value={plan.referencePriceEur ?? ''}
                  onChange={(e) =>
                    setPlan((p) =>
                      p
                        ? {
                            ...p,
                            referencePriceEur: e.target.value
                              ? Number(e.target.value)
                              : null,
                          }
                        : p,
                    )
                  }
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 border-b border-[var(--color-rule)] p-4 lg:grid-cols-2 sm:px-5">
              <SourceSelector
                compact
                label="Sources for this hunt"
                value={enabledSources}
                onChange={(next) => {
                  setEnabledSources(next);
                  setPlan((p) => (p ? { ...p, enabledSources: next } : p));
                }}
                sources={availableSources}
              />
              <SellerPreferenceSelector
                compact
                label="Seller preference for this hunt"
                value={plan.sellerPreference ?? sellerPreference}
                onChange={(next) => {
                  setSellerPreference(next);
                  setPlan((p) => (p ? { ...p, sellerPreference: next } : p));
                }}
              />
            </div>

            {/* 4-Column Hairline Rubric Matrix */}
            <div className="grid grid-cols-1 divide-y divide-[var(--color-rule)] sm:grid-cols-2 sm:divide-x lg:grid-cols-4 lg:divide-y-0">
              <RubricColumn
                title="Must-haves"
                items={plan.rubric.mustHaves}
                tone="emerald"
              />
              <RubricColumn
                title="Nice-to-haves"
                items={plan.rubric.niceToHaves}
                tone="sky"
              />
              <RubricColumn
                title="Deal-breakers"
                items={plan.rubric.dealBreakers}
                tone="rose"
              />
              <RubricColumn
                title="Negative keywords"
                items={plan.rubric.negativeKeywords}
                tone="neutral"
                mono
              />
            </div>
          </Card>

          {/* Interactive Target Portfolio with visible SearchTagsEditor */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-[15px] font-semibold text-[var(--color-ink)]">
                Target portfolio (
                <span className="font-mono-num">
                  {plan.targets.filter((t) => t.enabled !== false).length}
                </span>{' '}
                active)
              </h2>
              <p className="text-xs text-[var(--color-muted)]">
                Toggle models, adjust max budgets, and edit search tags per
                target before launching.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {plan.targets.map((target, idx) => (
                <Card
                  key={target.slug + idx}
                  className={cn(
                    'flex flex-col justify-between overflow-hidden transition-opacity duration-100',
                    target.enabled === false && 'opacity-55',
                  )}
                >
                  <div className="space-y-3 p-3.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge
                            tone={
                              target.role === 'primary'
                                ? 'emerald'
                                : target.role === 'stretch'
                                  ? 'amber'
                                  : target.role === 'discovery'
                                    ? 'indigo'
                                    : 'neutral'
                            }
                          >
                            {TARGET_ROLE_LABELS[target.role]}
                          </Badge>
                          {target.origin === 'ai_suggested' && (
                            <Badge tone="neutral">AI suggested</Badge>
                          )}
                        </div>
                        <h3 className="mt-1 truncate text-sm font-semibold text-[var(--color-ink)]">
                          {target.modelName}
                        </h3>
                      </div>

                      <Switch
                        checked={target.enabled !== false}
                        onCheckedChange={(enabled) =>
                          updateTarget(idx, (t) => ({ ...t, enabled }))
                        }
                        ariaLabel={`Enable ${target.modelName}`}
                      />
                    </div>

                    <div className="grid grid-cols-3 gap-2">
                      <div>
                        <label className="text-[11px] font-medium text-[var(--color-muted)]">
                          Ref MSRP (€)
                        </label>
                        <Input
                          type="number"
                          className="font-mono-num mt-0.5 h-7 text-xs"
                          value={target.referencePriceEur ?? ''}
                          onChange={(e) =>
                            updateTarget(idx, (t) => ({
                              ...t,
                              referencePriceEur: e.target.value
                                ? Number(e.target.value)
                                : null,
                            }))
                          }
                        />
                      </div>
                      <div>
                        <label className="text-[11px] font-medium text-[var(--color-muted)]">
                          Max budget (€)
                        </label>
                        <Input
                          type="number"
                          className="font-mono-num mt-0.5 h-7 text-xs"
                          value={target.maxBudgetEur ?? ''}
                          onChange={(e) =>
                            updateTarget(idx, (t) => ({
                              ...t,
                              maxBudgetEur: e.target.value
                                ? Number(e.target.value)
                                : null,
                            }))
                          }
                        />
                      </div>
                      <div>
                        <label className="flex items-center justify-between text-[11px] font-medium text-[var(--color-muted)]">
                          <span>Alert bar</span>
                          <span className="font-mono-num font-semibold text-[var(--color-ink)]">
                            {target.alertThreshold}
                          </span>
                        </label>
                        <input
                          type="range"
                          min={50}
                          max={98}
                          value={target.alertThreshold}
                          onChange={(e) =>
                            updateTarget(idx, (t) => ({
                              ...t,
                              alertThreshold: Number(e.target.value),
                            }))
                          }
                          className="mt-2 w-full"
                        />
                      </div>
                    </div>
                  </div>

                  <div className="border-t border-[var(--color-rule)] bg-[var(--color-paper-2)]">
                    <SearchTagsEditor
                      compact
                      modelName={target.modelName}
                      sourceQueries={target.sourceQueries}
                      enabledSources={enabledSources}
                      testIdPrefix={`new-hunt-target-${idx}-tags`}
                      onChange={(nextQueries) =>
                        updateTarget(idx, (t) => ({
                          ...t,
                          sourceQueries: nextQueries,
                        }))
                      }
                    />
                  </div>
                </Card>
              ))}
            </div>
          </div>

          {/* Collapsible Advanced KP Category Sweep Options */}
          <Accordion
            title="Advanced KP category sweep"
            subtitle="Optional KupujemProdajem category URLs for Deep Search sweeps"
          >
            <div className="divide-y divide-[var(--color-rule)]">
              {plan.targets.map((target, idx) => {
                const kpSpec = target.sourceQueries.kp ?? { keywords: [] };
                return (
                  <div
                    key={target.slug + '-q-' + idx}
                    className="py-2.5 first:pt-0 last:pb-0"
                  >
                    <div className="mb-1.5 flex items-center justify-between">
                      <span className="text-xs font-semibold text-[var(--color-ink)]">
                        {target.modelName}
                      </span>
                      <span className="font-mono text-[11px] text-[var(--color-muted)]">
                        {target.slug}
                      </span>
                    </div>

                    <div className={cn(!isKpEnabled && 'opacity-50')}>
                      <label className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--color-muted)]">
                        <span>KP category sweep URL (optional)</span>
                        {!isKpEnabled && (
                          <Badge
                            tone="neutral"
                            className="px-1.5 py-0 text-[10px]"
                          >
                            Excluded
                          </Badge>
                        )}
                      </label>
                      <Input
                        className="mt-1 h-7 font-mono text-xs"
                        placeholder="https://www.kupujemprodajem.com/..."
                        value={(kpSpec.categoryUrls ?? [])[0] ?? ''}
                        onChange={(e) => {
                          const url = e.target.value.trim();
                          updateTarget(idx, (t) => ({
                            ...t,
                            sourceQueries: {
                              ...t.sourceQueries,
                              kp: {
                                ...kpSpec,
                                categoryUrls: url ? [url] : undefined,
                              },
                            },
                          }));
                        }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </Accordion>

          {/* Conversational Refinement + Launch Bar */}
          <Card className="overflow-hidden">
            <div className="p-4">
              <label className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-[var(--color-ink)]">
                <Wand2 className="h-3.5 w-3.5 text-[var(--color-accent)]" />
                <span>Modify this plan conversationally</span>
              </label>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input
                  value={refineInput}
                  onChange={(e) => setRefineInput(e.target.value)}
                  placeholder='e.g. "Drop Creality, keep Bambu stretch under €580, ignore printers without AMS"'
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && refineInput.trim().length >= 3) {
                      refineMut.mutate();
                    }
                  }}
                />
                <Button
                  size="sm"
                  variant="outline"
                  disabled={
                    refineInput.trim().length < 3 || refineMut.isPending
                  }
                  onClick={() => refineMut.mutate()}
                  className="shrink-0"
                >
                  {refineMut.isPending ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>Refining…</span>
                    </>
                  ) : (
                    <span>Apply Tweak</span>
                  )}
                </Button>
              </div>
            </div>

            <div className="flex flex-col justify-between gap-3 border-t border-[var(--color-rule)] bg-[var(--color-paper-2)] px-4 py-3 sm:flex-row sm:items-center">
              <label className="flex items-center gap-2 text-xs text-[var(--color-ink-2)]">
                <Switch
                  checked={runInitialScan}
                  onCheckedChange={setRunInitialScan}
                  ariaLabel="Run initial baseline scan now"
                />
                <span>
                  <strong className="font-semibold text-[var(--color-ink)]">
                    Run initial baseline scan now
                  </strong>{' '}
                  (populates Top 5 &amp; market median right away)
                </span>
              </label>

              <Button
                size="md"
                disabled={createMut.isPending}
                onClick={() => createMut.mutate()}
              >
                {createMut.isPending ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>Creating Hunt…</span>
                  </>
                ) : (
                  <>
                    <Rocket className="h-4 w-4" />
                    <span>Start Hunting</span>
                  </>
                )}
              </Button>
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}

function RubricColumn({
  title,
  items,
  tone,
  mono,
}: {
  title: string;
  items: string[];
  tone: 'emerald' | 'sky' | 'rose' | 'neutral';
  mono?: boolean;
}) {
  return (
    <div className="p-3.5">
      <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-[var(--color-ink)]">
        {tone === 'emerald' && (
          <CheckCircle2 className="h-3.5 w-3.5 text-[var(--color-deal)]" />
        )}
        {tone === 'rose' && (
          <ShieldAlert className="h-3.5 w-3.5 text-[var(--color-danger)]" />
        )}
        <span>{title}</span>
      </div>
      {items.length === 0 ? (
        <span className="text-[11px] text-[var(--color-muted)]">
          None specified
        </span>
      ) : (
        <div className="flex flex-wrap gap-1">
          {items.map((item, i) => (
            <Badge
              key={item + i}
              tone={tone}
              className={cn('text-[11px]', mono && 'font-mono')}
            >
              {item}
            </Badge>
          ))}
        </div>
      )}
    </div>
  );
}
