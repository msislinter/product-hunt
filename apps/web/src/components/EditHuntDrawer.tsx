import {
  HUNT_GOAL_PROFILES,
  TARGET_ROLES,
  type HuntGoalProfile,
  type SearchDepth,
  type SellerPreference,
  type SourceQueries,
  type TargetRole,
} from '@product-hunt/db/types';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { ChevronDown, Play, Plus, Save, Square, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, type HuntDto, type HuntTargetDto } from '../lib/api';
import { cn } from '../lib/cn';
import { GOAL_PROFILE_LABELS, TARGET_ROLE_LABELS } from '../lib/format';
import { DeleteHuntDialog } from './DeleteHuntDialog';
import { SearchTagsEditor } from './SearchTagsEditor';
import { SellerPreferenceSelector } from './SellerPreferenceSelector';
import {
  isSourceActive,
  SourceSelector,
  useAvailableSources,
} from './SourceSelector';
import {
  Badge,
  Button,
  Drawer,
  Input,
  Switch,
  Textarea,
  useToast,
} from './ui';

export function EditHuntDrawer({
  open,
  onClose,
  hunt,
  targets,
}: {
  open: boolean;
  onClose: () => void;
  hunt: HuntDto;
  targets: HuntTargetDto[];
}) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { pushToast } = useToast();

  const [title, setTitle] = useState(hunt.title);
  const [userPrompt, setUserPrompt] = useState(hunt.userPrompt);
  const [officialUrl, setOfficialUrl] = useState(hunt.officialUrl ?? '');
  const [referencePriceEur, setReferencePriceEur] = useState(
    hunt.referencePriceEur ? String(hunt.referencePriceEur) : '',
  );
  const [goalProfile, setGoalProfile] = useState<HuntGoalProfile>(
    hunt.goalProfile,
  );
  const [searchDepth, setSearchDepth] = useState<SearchDepth>(hunt.searchDepth);
  const [patienceLevel, setPatienceLevel] = useState(hunt.patienceLevel);
  const [watchUnpricedLeads, setWatchUnpricedLeads] = useState(
    hunt.watchUnpricedLeads,
  );
  const [enabledSources, setEnabledSources] = useState<string[] | null>(
    hunt.enabledSourcesJson ?? null,
  );
  const [sellerPreference, setSellerPreference] = useState<SellerPreference>(
    hunt.sellerPreference ?? 'all',
  );
  const [reevaluateOnSave, setReevaluateOnSave] = useState(true);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const availableSources = useAvailableSources();
  const isKpEnabled = isSourceActive(enabledSources, 'kp');

  // Add target mini-form
  const [newModelName, setNewModelName] = useState('');
  const [newRole, setNewRole] = useState<TargetRole>('alternative');
  const [newBudget, setNewBudget] = useState('');
  const [newRefPrice, setNewRefPrice] = useState('');

  useEffect(() => {
    if (!open) return;
    setTitle(hunt.title);
    setUserPrompt(hunt.userPrompt);
    setOfficialUrl(hunt.officialUrl ?? '');
    setReferencePriceEur(
      hunt.referencePriceEur ? String(hunt.referencePriceEur) : '',
    );
    setGoalProfile(hunt.goalProfile);
    setSearchDepth(hunt.searchDepth);
    setPatienceLevel(hunt.patienceLevel);
    setWatchUnpricedLeads(hunt.watchUnpricedLeads);
    setEnabledSources(hunt.enabledSourcesJson ?? null);
    setSellerPreference(hunt.sellerPreference ?? 'all');
  }, [open, hunt]);

  const updateHuntMut = useMutation({
    mutationFn: () =>
      api.updateHunt(hunt.id, {
        title: title.trim(),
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
        reevaluate: reevaluateOnSave,
        reRunDecision1: false,
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['hunt', hunt.id] });
      void qc.invalidateQueries({ queryKey: ['hunt-query-health', hunt.id] });
      void qc.invalidateQueries({ queryKey: ['hunts'] });
      pushToast({
        title: 'Hunt updated',
        description: reevaluateOnSave
          ? 'Saved changes and re-scored stored listings.'
          : 'Saved hunt settings.',
        tone: 'success',
      });
      onClose();
    },
    onError: (err) => {
      pushToast({
        title: 'Could not save hunt',
        description: err instanceof Error ? err.message : String(err),
        tone: 'error',
      });
    },
  });

  const stopHuntMut = useMutation({
    mutationFn: () => api.stopHunt(hunt.id, { pauseHunt: true }),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ['hunt', hunt.id] });
      void qc.invalidateQueries({ queryKey: ['hunts'] });
      pushToast({
        title: res.scanStopped ? 'Scan stopped & hunt paused' : 'Hunt stopped',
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
  });

  const resumeHuntMut = useMutation({
    mutationFn: () => api.updateHunt(hunt.id, { status: 'active' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['hunt', hunt.id] });
      void qc.invalidateQueries({ queryKey: ['hunts'] });
      pushToast({ title: 'Hunt resumed', tone: 'success' });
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
    mutationFn: () => api.deleteHunt(hunt.id),
    onSuccess: () => {
      setDeleteDialogOpen(false);
      onClose();
      qc.removeQueries({ queryKey: ['hunt', hunt.id] });
      void qc.invalidateQueries({ queryKey: ['hunts'] });
      pushToast({
        title: 'Hunt deleted',
        description: `Removed "${hunt.title}".`,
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

  const updateTargetMut = useMutation({
    mutationFn: ({
      targetId,
      patch,
    }: {
      targetId: string;
      patch: Parameters<typeof api.updateTarget>[2];
    }) => api.updateTarget(hunt.id, targetId, patch),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['hunt', hunt.id] });
      void qc.invalidateQueries({ queryKey: ['hunt-query-health', hunt.id] });
      void qc.invalidateQueries({ queryKey: ['hunts'] });
    },
    onError: (err) => {
      pushToast({
        title: 'Could not update target',
        description: err instanceof Error ? err.message : String(err),
        tone: 'error',
      });
    },
  });

  const deleteTargetMut = useMutation({
    mutationFn: (targetId: string) => api.deleteTarget(hunt.id, targetId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['hunt', hunt.id] });
      void qc.invalidateQueries({ queryKey: ['hunts'] });
      pushToast({ title: 'Target removed', tone: 'default' });
    },
  });

  const addTargetMut = useMutation({
    mutationFn: () =>
      api.createTarget(hunt.id, {
        modelName: newModelName.trim(),
        role: newRole,
        origin: 'prompt',
        referencePriceEur: newRefPrice.trim() ? Number(newRefPrice) : null,
        maxBudgetEur: newBudget.trim() ? Number(newBudget) : null,
        alertThreshold:
          newRole === 'stretch' ? 92 : newRole === 'primary' ? 78 : 84,
        enabled: true,
      }),
    onSuccess: () => {
      setNewModelName('');
      setNewBudget('');
      setNewRefPrice('');
      void qc.invalidateQueries({ queryKey: ['hunt', hunt.id] });
      void qc.invalidateQueries({ queryKey: ['hunts'] });
      pushToast({ title: 'Target added', tone: 'success' });
    },
    onError: (err) => {
      pushToast({
        title: 'Could not add target',
        description: err instanceof Error ? err.message : String(err),
        tone: 'error',
      });
    },
  });

  return (
    <>
      <Drawer
        open={open}
        onClose={onClose}
        title="Edit prompt & targets"
        description="Living Prompts — updates re-score stored listings without re-scraping."
      >
        <div className="divide-y divide-[var(--color-rule)]">
          {/* Hunt Definition */}
          <section className="space-y-3 pb-5">
            <h4 className="text-[13px] font-semibold text-[var(--color-ink)]">
              Hunt definition
            </h4>

            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--color-ink-2)]">
                Title
              </label>
              <Input value={title} onChange={(e) => setTitle(e.target.value)} />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--color-ink-2)]">
                Buying prompt
              </label>
              <Textarea
                rows={3}
                value={userPrompt}
                onChange={(e) => setUserPrompt(e.target.value)}
              />
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--color-ink-2)]">
                  Reference MSRP (€)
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
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--color-ink-2)]">
                  Goal profile
                </label>
                <select
                  value={goalProfile}
                  onChange={(e) =>
                    setGoalProfile(e.target.value as HuntGoalProfile)
                  }
                  className="h-8 w-full rounded-[var(--radius-md)] border border-[var(--color-rule-2)] bg-[var(--color-surface)] px-2.5 text-[13px] text-[var(--color-ink)]"
                >
                  {HUNT_GOAL_PROFILES.map((gp) => (
                    <option key={gp} value={gp}>
                      {GOAL_PROFILE_LABELS[gp]}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--color-ink-2)]">
                Official reference URL
              </label>
              <Input
                value={officialUrl}
                onChange={(e) => setOfficialUrl(e.target.value)}
                placeholder="https://..."
              />
            </div>

            <SourceSelector
              compact
              value={enabledSources}
              onChange={setEnabledSources}
              sources={availableSources}
            />

            <SellerPreferenceSelector
              compact
              value={sellerPreference}
              onChange={setSellerPreference}
            />

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div
                className={cn(
                  'flex items-center justify-between rounded-[var(--radius-md)] bg-[var(--color-paper-2)] px-3 py-2 transition-opacity duration-100',
                  !isKpEnabled && 'opacity-60',
                )}
              >
                <div>
                  <div className="text-xs font-medium text-[var(--color-ink)]">
                    Deep Search
                  </div>
                  <div className="text-[11px] text-[var(--color-muted)]">
                    {isKpEnabled
                      ? 'KP category sweep (requires category URL/ID)'
                      : 'Requires KP'}
                  </div>
                </div>
                <Switch
                  checked={isKpEnabled && searchDepth === 'deep'}
                  disabled={!isKpEnabled}
                  onCheckedChange={(v) => setSearchDepth(v ? 'deep' : 'focused')}
                />
              </div>
              <div className="flex items-center justify-between rounded-[var(--radius-md)] bg-[var(--color-paper-2)] px-3 py-2">
                <div>
                  <div className="text-xs font-medium text-[var(--color-ink)]">
                    Watch Kontakt
                  </div>
                  <div className="text-[11px] text-[var(--color-muted)]">
                    Unpriced leads tray
                  </div>
                </div>
                <Switch
                  checked={watchUnpricedLeads}
                  onCheckedChange={setWatchUnpricedLeads}
                />
              </div>
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between text-xs">
                <span className="font-medium text-[var(--color-ink-2)]">
                  Patience level
                </span>
                <span className="font-mono-num text-[var(--color-muted)]">
                  {patienceLevel} / 5
                </span>
              </div>
              <input
                type="range"
                min={1}
                max={5}
                value={patienceLevel}
                onChange={(e) => setPatienceLevel(Number(e.target.value))}
                className="w-full"
              />
            </div>

            <div className="flex items-center justify-between pt-1">
              <label className="flex items-center gap-2 text-xs text-[var(--color-ink-2)]">
                <Switch
                  checked={reevaluateOnSave}
                  onCheckedChange={setReevaluateOnSave}
                />
                <span>Re-score stored listings on save</span>
              </label>
              <Button
                size="sm"
                disabled={updateHuntMut.isPending}
                onClick={() => updateHuntMut.mutate()}
              >
                <Save className="h-3.5 w-3.5" />
                <span>
                  {updateHuntMut.isPending ? 'Saving...' : 'Save Changes'}
                </span>
              </Button>
            </div>
          </section>

          {/* Tracked Targets & Search Tags */}
          <section className="space-y-3 py-5">
            <div className="flex items-center justify-between">
              <h4 className="text-[13px] font-semibold text-[var(--color-ink)]">
                Tracked targets &amp; search tags
              </h4>
              <span className="font-mono-num text-xs text-[var(--color-muted)]">
                {targets.length}
              </span>
            </div>

            <div className="divide-y divide-[var(--color-rule)] rounded-[var(--radius-md)] border border-[var(--color-rule)]">
              {targets.map((t, idx) => (
                <TargetEditorRow
                  key={t.id}
                  target={t}
                  index={idx}
                  enabledSources={enabledSources}
                  isSaving={updateTargetMut.isPending}
                  onPatchAsync={(patch) =>
                    updateTargetMut.mutateAsync({ targetId: t.id, patch })
                  }
                  onDelete={() => deleteTargetMut.mutate(t.id)}
                />
              ))}
            </div>

            <div className="space-y-2 rounded-[var(--radius-md)] bg-[var(--color-paper-2)] p-3">
              <div className="text-xs font-semibold text-[var(--color-ink)]">
                Add target model
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <Input
                  value={newModelName}
                  onChange={(e) => setNewModelName(e.target.value)}
                  placeholder="Model name (e.g. Qidi Plus 4)"
                />
                <select
                  value={newRole}
                  onChange={(e) => setNewRole(e.target.value as TargetRole)}
                  className="h-8 rounded-[var(--radius-md)] border border-[var(--color-rule-2)] bg-[var(--color-surface)] px-2.5 text-[13px] text-[var(--color-ink)]"
                >
                  {TARGET_ROLES.map((r) => (
                    <option key={r} value={r}>
                      {TARGET_ROLE_LABELS[r]}
                    </option>
                  ))}
                </select>
                <Input
                  type="number"
                  className="font-mono-num"
                  value={newRefPrice}
                  onChange={(e) => setNewRefPrice(e.target.value)}
                  placeholder="Ref MSRP (€)"
                />
                <Input
                  type="number"
                  className="font-mono-num"
                  value={newBudget}
                  onChange={(e) => setNewBudget(e.target.value)}
                  placeholder="Max Budget (€)"
                />
              </div>
              <Button
                size="xs"
                variant="outline"
                disabled={!newModelName.trim() || addTargetMut.isPending}
                onClick={() => addTargetMut.mutate()}
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Add Target</span>
              </Button>
            </div>
          </section>

          {/* Hunt Lifecycle & Danger Zone */}
          <section className="space-y-2.5 pt-5">
            <h4 className="text-[13px] font-semibold text-[var(--color-ink)]">
              Hunt lifecycle
            </h4>
            <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-[var(--radius-md)] border border-[var(--color-danger-border)] bg-[var(--color-danger-bg)]/50 p-3">
              <div className="text-xs text-[var(--color-ink-2)]">
                {hunt.status === 'paused'
                  ? 'This hunt is paused and will not run scheduled scans.'
                  : 'Stop pauses scheduled scans and halts any running scan immediately.'}
              </div>
              <div className="flex items-center gap-2">
                {hunt.status === 'paused' ? (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={resumeHuntMut.isPending}
                    onClick={() => resumeHuntMut.mutate()}
                  >
                    <Play className="h-3 w-3" />
                    <span>Resume Hunt</span>
                  </Button>
                ) : (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={stopHuntMut.isPending}
                    onClick={() => stopHuntMut.mutate()}
                  >
                    <Square className="h-3 w-3" />
                    <span>Stop Hunt</span>
                  </Button>
                )}
                <Button
                  size="xs"
                  variant="danger"
                  data-testid="drawer-delete-hunt-btn"
                  onClick={() => setDeleteDialogOpen(true)}
                >
                  <Trash2 className="h-3 w-3" />
                  <span>Delete Hunt</span>
                </Button>
              </div>
            </div>
          </section>
        </div>
      </Drawer>

      <DeleteHuntDialog
        open={deleteDialogOpen}
        onClose={() => setDeleteDialogOpen(false)}
        huntTitle={hunt.title}
        isDeleting={deleteHuntMut.isPending}
        onConfirm={() => deleteHuntMut.mutate()}
      />
    </>
  );
}

function TargetEditorRow({
  target,
  index,
  enabledSources,
  isSaving,
  onPatchAsync,
  onDelete,
}: {
  target: HuntTargetDto;
  index: number;
  enabledSources: string[] | null;
  isSaving: boolean;
  onPatchAsync: (
    patch: Parameters<typeof api.updateTarget>[2],
  ) => Promise<unknown>;
  onDelete: () => void;
}) {
  const { pushToast } = useToast();
  const [maxBudget, setMaxBudget] = useState(
    target.maxBudgetEur !== null ? String(target.maxBudgetEur) : '',
  );
  const [threshold, setThreshold] = useState(target.alertThreshold);
  const [sourceQueries, setSourceQueries] = useState<SourceQueries>(
    () => target.sourceQueriesJson ?? {},
  );
  const [kpCategoryUrl, setKpCategoryUrl] = useState(
    target.sourceQueriesJson?.kp?.categoryUrls?.[0] ?? '',
  );
  const [tagsDirty, setTagsDirty] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  useEffect(() => {
    setMaxBudget(
      target.maxBudgetEur !== null ? String(target.maxBudgetEur) : '',
    );
    setThreshold(target.alertThreshold);
    setSourceQueries(target.sourceQueriesJson ?? {});
    setKpCategoryUrl(target.sourceQueriesJson?.kp?.categoryUrls?.[0] ?? '');
    setTagsDirty(false);
  }, [target]);

  const saveQueries = async () => {
    const nextQueries: SourceQueries = { ...sourceQueries };
    const existingKp = nextQueries.kp ?? { keywords: [] };
    if (kpCategoryUrl.trim()) {
      nextQueries.kp = {
        ...existingKp,
        categoryUrls: [kpCategoryUrl.trim()],
      };
    } else if (nextQueries.kp) {
      nextQueries.kp = {
        ...existingKp,
        categoryUrls: undefined,
      };
    }

    await onPatchAsync({ sourceQueriesJson: nextQueries });
    setTagsDirty(false);
    pushToast({
      title: 'Search tags saved',
      description: `Updated search tags for ${target.modelName}.`,
      tone: 'success',
    });
  };

  return (
    <div className="space-y-2.5 p-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Switch
            checked={target.enabled}
            onCheckedChange={(enabled) => void onPatchAsync({ enabled })}
          />
          <span className="truncate text-xs font-semibold text-[var(--color-ink)]">
            {target.modelName}
          </span>
          <Badge
            tone={
              target.role === 'primary'
                ? 'emerald'
                : target.role === 'stretch'
                  ? 'amber'
                  : 'neutral'
            }
          >
            {TARGET_ROLE_LABELS[target.role]}
          </Badge>
        </div>
        <button
          type="button"
          onClick={onDelete}
          aria-label={`Delete target ${target.modelName}`}
          className="shrink-0 rounded-[var(--radius-sm)] p-1 text-[var(--color-muted)] transition-colors duration-100 hover:bg-[var(--color-danger-bg)] hover:text-[var(--color-danger)] cursor-pointer"
          title="Delete target"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="grid grid-cols-2 gap-2.5">
        <div>
          <label className="text-[11px] font-medium text-[var(--color-muted)]">
            Max budget (€)
          </label>
          <Input
            type="number"
            className="font-mono-num mt-0.5 h-7 text-xs"
            value={maxBudget}
            onChange={(e) => setMaxBudget(e.target.value)}
            onBlur={() =>
              void onPatchAsync({
                maxBudgetEur: maxBudget.trim() ? Number(maxBudget) : null,
              })
            }
          />
        </div>
        <div>
          <label className="flex items-center justify-between text-[11px] font-medium text-[var(--color-muted)]">
            <span>Alert bar</span>
            <span className="font-mono-num text-[var(--color-ink)]">
              {threshold}/100
            </span>
          </label>
          <input
            type="range"
            min={50}
            max={98}
            value={threshold}
            onChange={(e) => setThreshold(Number(e.target.value))}
            onMouseUp={() => void onPatchAsync({ alertThreshold: threshold })}
            onTouchEnd={() => void onPatchAsync({ alertThreshold: threshold })}
            className="mt-2 w-full"
          />
        </div>
      </div>

      <div className="space-y-2">
        <SearchTagsEditor
          compact
          modelName={target.modelName}
          sourceQueries={sourceQueries}
          enabledSources={enabledSources}
          testIdPrefix={`drawer-target-${index}-tags`}
          onChange={(next) => {
            setSourceQueries(next);
            setTagsDirty(true);
          }}
        />

        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setAdvancedOpen((o) => !o)}
            className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--color-muted)] transition-colors duration-100 hover:text-[var(--color-ink)] cursor-pointer"
          >
            <span>KP category sweep URL</span>
            <ChevronDown
              className={cn(
                'h-3 w-3 transition-transform duration-150',
                advancedOpen && 'rotate-180',
              )}
            />
          </button>

          <div className="flex items-center gap-2">
            {tagsDirty && (
              <span className="text-[11px] font-medium text-[var(--color-warn)]">
                Unsaved changes
              </span>
            )}
            <Button
              size="xs"
              variant={tagsDirty ? 'primary' : 'outline'}
              data-testid={`save-target-tags-btn-${index}`}
              disabled={isSaving}
              onClick={() => void saveQueries()}
            >
              <Save className="h-3 w-3" />
              <span>Save Tags</span>
            </Button>
          </div>
        </div>

        {advancedOpen && (
          <div className="pt-0.5">
            <label className="text-[11px] font-medium text-[var(--color-muted)]">
              KP category sweep URL (optional)
            </label>
            <Input
              className="mt-1 h-7 font-mono text-[11px]"
              value={kpCategoryUrl}
              placeholder="https://www.kupujemprodajem.com/..."
              onChange={(e) => {
                setKpCategoryUrl(e.target.value);
                setTagsDirty(true);
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
}
