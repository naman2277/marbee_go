import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowLeft,
  Archive,
  ArchiveRestore,
  CalendarClock,
  Copy,
  History,
  MoreHorizontal,
  Pause,
  Play,
  Trash2,
} from 'lucide-react';
import { Button } from '@/components/ui';
import { DuplicateCampaignModal } from '@/components/campaigns/DuplicateCampaignModal';
import {
  AttachWorkflowModal,
  CreateWorkflowModal,
  LogsTab,
  pipelineHref,
  WorkflowsTab,
} from '@/components/campaigns/CampaignTabs';
import { SettingsTab, type SettingsForm } from '@/components/campaigns/CampaignSettingsForm';
import {
  ActivitiesAndJobs,
  CampaignDetailsAside,
  CampaignHeader,
  OverviewView,
  ReportsView,
  StatusBanner,
  STATUS_BANNER_TONE,
  type CampaignTab,
  type DashboardView,
} from '@/components/campaigns/CampaignDashboardView';
import { useAuth } from '@/contexts/AuthContext';
import { DeliveriesLifecyclePanel, SendNowDialog, type ContentApproval } from '@/components/campaigns/DeliveryLifecycle';
import { snapshotsEqual } from '@/lib/campaign-approval-snapshot';
import { fetchCampaignDeliveries, sendCampaignDelivery } from '@/lib/campaign-deliveries-api';
import { ACTIVE_STAGES, deliveryStage, emptyCounts, overlayDeliveries, type CampaignDeliveryRow } from '@/lib/campaign-delivery-lifecycle';
import { PERMISSIONS } from '@/lib/permissions';
import { deleteWorkflow } from '@/lib/pipeline-runs';
import { fetchResourceAuditLogs } from '@/lib/audit';
import {
  activateCampaign,
  addCampaignDocument,
  attachPipelines,
  cancelCampaign,
  countDeliveryAudience,
  CampaignLinkMissingError,
  CAMPAIGN_STATUS_CONFIG,
  campaignAttention,
  deliveryApproval,
  campaignStatusReason,
  createCampaignPipeline,
  launchChecklist,
  type CheckFix,
  type CheckItem,
  deriveCampaignStatus,
  detachPipeline,
  duplicateCampaign,
  EMPTY_EXECUTION,
  emptyEngagement,
  fetchAllPipelines,
  fetchCampaignApprovals,
  fetchCampaignPipelines,
  fetchEngagement,
  fetchExecution,
  legacyDeliveries,
  openCampaignDocument,
  removeCampaignDocument,
  setCampaignArchived,
  setCampaignPaused,
  setDeliveryApproval,
  setPipelineScheduleEnabled,
  startCampaignSend,
  stopDelivery,
  summarizeEngagement,
  updateCampaign,
  withServerApprovals,
  type ApprovalState,
  type CampaignDelivery,
  type CampaignDocument,
  type CampaignStatus,
  type CampaignWorkflow,
} from '@/lib/campaigns';
import { parseCampaignGraph } from '@/lib/campaign-graph';
import { deleteJourney, fetchJourneyDetail, resolveJourneyVersion, type JourneyRow } from '@/lib/journeys';

type TabId = CampaignTab;

const SETTINGS_FORM_ID = 'campaign-settings-form';

/** Older links (?tab=workflows, ?tab=settings…) still land in the right place. */
function resolveTab(raw: string | null): { tab: TabId; view?: DashboardView } {
  switch (raw) {
    case 'edit':
    case 'settings':
      return { tab: 'edit' };
    case 'targeting':
    case 'workflows':
    case 'audience':
      return { tab: 'targeting' };
    case 'logs':
      return { tab: 'logs' };
    case 'reports':
      return { tab: 'dashboard', view: 'reports' };
    default:
      return { tab: 'dashboard' };
  }
}

export function CampaignDashboardPage() {
  const { id } = useParams<{ id: string }>();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { tenantId, environment, displayName, user, hasPermission } = useAuth();
  const canSend = hasPermission(PERMISSIONS.JOURNEYS_PUBLISH);
  const approver = displayName || user?.email || 'User';

  const resolved = resolveTab(params.get('tab'));
  const tab = resolved.tab;
  const viewParam = params.get('view') as DashboardView | null;
  // Older ?view=general|schedule links land on the overview.
  const view: DashboardView = viewParam === 'reports' ? 'reports' : resolved.view ?? 'overview';
  const go = (t: TabId, v?: DashboardView) => {
    const next: Record<string, string> = {};
    if (t !== 'dashboard') next.tab = t;
    if (t === 'dashboard' && v === 'reports') next.view = v;
    setParams(next, { replace: true });
  };

  const [moreOpen, setMoreOpen] = useState(false);
  const [duplicating, setDuplicating] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [confirmStop, setConfirmStop] = useState<CampaignDelivery | null>(null);
  const [creatingWorkflow, setCreatingWorkflow] = useState(false);
  const [attaching, setAttaching] = useState(false);
  const [modalError, setModalError] = useState('');
  const [actionError, setActionError] = useState('');
  const [busyPipeline, setBusyPipeline] = useState<string | null>(null);
  const [busyDelivery, setBusyDelivery] = useState<string | null>(null);
  const [settingsMsg, setSettingsMsg] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [, setDirty] = useState(false);
  const [, setFocusKey] = useState<string | null>(null);
  const [formNonce, setFormNonce] = useState(0);
  const [sendDialog, setSendDialog] = useState<null | 'now' | 'schedule'>(null);
  const [sendAt, setSendAt] = useState('');
  const [notice, setNotice] = useState('');
  // Arrived from the workflow builder's Run (?run=<id>): say what happens next, then drop the marker.
  const startedRunId = params.get('run');
  useEffect(() => {
    if (!startedRunId) return;
    setNotice('Workflow run started. Its delivery appears under Deliveries below as it is prepared; nothing is sent until you press Send now.');
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete('run');
      next.delete('view');
      return next;
    }, { replace: true });
  }, [startedRunId, setParams]);
  const [sendTarget, setSendTarget] = useState<CampaignDeliveryRow | null>(null);

  // ─── Data ────────────────────────────────────────────────────────────
  const { data: journeyRow, isLoading, error } = useQuery({
    queryKey: ['journey', id, tenantId, environment],
    queryFn: () => fetchJourneyDetail(id!, tenantId, environment),
    enabled: Boolean(id && tenantId),
  });

  const pipelinesQuery = useQuery({
    queryKey: ['campaign-pipelines', id],
    queryFn: () => fetchCampaignPipelines(id!),
    enabled: Boolean(id),
    retry: false,
  });
  const linkMissing = pipelinesQuery.error instanceof CampaignLinkMissingError;

  // Approvals the server enforces (sql/101). Until 101 runs, the old settings JSON is shown.
  const approvalsQuery = useQuery({
    queryKey: ['campaign-approvals', id],
    queryFn: () => fetchCampaignApprovals(id!),
    enabled: Boolean(id),
  });
  const journey = useMemo(
    // Wait for the workflows: without them every approval would look changed (stale) for a moment.
    () => (journeyRow && pipelinesQuery.data ? withServerApprovals(journeyRow, approvalsQuery.data, pipelinesQuery.data) : journeyRow),
    [journeyRow, approvalsQuery.data, pipelinesQuery.data],
  );

  const execQuery = useQuery({
    queryKey: ['campaign-execution', id, pipelinesQuery.data?.map((p) => `${p.id}:${p.updated_at}`)],
    queryFn: () => fetchExecution(pipelinesQuery.data ?? []),
    enabled: Boolean(pipelinesQuery.data),
    refetchInterval: 20_000,
  });
  const pipelineExec = execQuery.data ?? EMPTY_EXECUTION;

  const { data: engagementRows = [] } = useQuery({
    queryKey: ['campaign-engagement', id],
    queryFn: () => fetchEngagement([id!]),
    enabled: Boolean(id),
    refetchInterval: 60_000,
  });

  const { data: audit, isLoading: auditLoading } = useQuery({
    queryKey: ['campaign-audit', id, tenantId, environment],
    queryFn: () => fetchResourceAuditLogs(tenantId, environment, 'journey', id!, 1, 100),
    enabled: Boolean(id && tenantId && (tab === 'logs' || tab === 'edit')),
  });

  const allPipelines = useQuery({
    queryKey: ['campaign-attachable-pipelines', tenantId, environment],
    queryFn: () => fetchAllPipelines(tenantId, environment),
    enabled: attaching,
  });

  // Prepared deliveries (D-030, SQL 105). Polls fast while one is being prepared or sent.
  const deliveriesQuery = useQuery({
    queryKey: ['campaign-deliveries', id],
    queryFn: () => fetchCampaignDeliveries(id!),
    enabled: Boolean(id),
    refetchInterval: (q) => (q.state.data?.deliveries.some((d) => ACTIVE_STAGES.has(deliveryStage(d.status))) ? 4000 : 20_000),
  });
  const prepared = deliveriesQuery.data;

  const engagement = useMemo(() => summarizeEngagement(engagementRows)[id ?? ''] ?? emptyEngagement(), [engagementRows, id]);
  // Deliveries fill in automatically: pipeline Send activities + send steps on the older campaign canvas.
  // Prepared deliveries replace the step's run numbers (preparing is not sending; sent/failed come from the people's rows).
  const exec = useMemo(() => {
    let base = pipelineExec;
    if (prepared?.deliveries.length) {
      const workflows = base.workflows.map((w) => ({ ...w, deliveries: overlayDeliveries(w.deliveries, prepared.deliveries, prepared.counts) }));
      const deliveries = workflows.flatMap((w) => w.deliveries);
      base = {
        ...base,
        workflows,
        deliveries,
        totals: {
          ...base.totals,
          targeted: deliveries.reduce((s, d) => s + d.targeted, 0),
          sent: deliveries.reduce((s, d) => s + d.sent, 0),
          failed: deliveries.reduce((s, d) => s + d.failed, 0),
        },
      };
    }
    const legacy = journey ? legacyDeliveries(journey, engagement) : [];
    return legacy.length ? { ...base, deliveries: [...base.deliveries, ...legacy] } : base;
  }, [pipelineExec, prepared, journey, engagement]);
  const status: CampaignStatus = journey ? deriveCampaignStatus(journey, exec.workflows, { deliveries: exec.deliveries }) : 'draft';
  const checklist = useMemo(() => (journey ? launchChecklist(journey, exec.workflows, { deliveries: exec.deliveries }) : null), [journey, exec]);
  const onFix = (f: CheckFix) => {
    if (f.kind === 'tab') go(f.tab);
    else if (f.kind === 'builder') navigate(pipelineHref(f.jobId, id!));
    else if (f.kind === 'href') navigate(f.href);
    else if (f.kind === 'count') {
      const d = exec.deliveries.find((x) => x.key === f.key);
      if (d) count.mutate(d);
    }
    else {
      go('dashboard');
      setFocusKey(f.key);
      setTimeout(() => document.getElementById(`delivery-${f.key}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50);
    }
  };
  const hasLegacyCanvas = useMemo(() => parseCampaignGraph(resolveJourneyVersion(journey)?.canvas_json).nodes.length > 0, [journey]);

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['journey', id] });
    queryClient.invalidateQueries({ queryKey: ['journeys'] });
    queryClient.invalidateQueries({ queryKey: ['campaign-pipelines', id] });
    queryClient.invalidateQueries({ queryKey: ['campaign-execution', id] });
    queryClient.invalidateQueries({ queryKey: ['campaign-deliveries', id] });
    queryClient.invalidateQueries({ queryKey: ['campaign-engagement', id] });
    queryClient.invalidateQueries({ queryKey: ['campaign-audit', id] });
    queryClient.invalidateQueries({ queryKey: ['campaign-approvals', id] });
    queryClient.invalidateQueries({ queryKey: ['campaign-linked-pipelines'] });
  };
  const fail = (e: Error) => setActionError(e.message);

  /** Content approval of a prepared delivery: the server's approval of its Send step, checked against what the run prepared. */
  const contentApprovalOf = (d: CampaignDeliveryRow): ContentApproval => {
    const row = (approvalsQuery.data ?? []).find((a) => a.delivery_key === d.delivery_key && a.kind === 'content');
    if (!row) {
      // Before sql/101 approvals live in the campaign settings only.
      const legacy = journey && d.delivery_key ? deliveryApproval(journey, d.delivery_key).content : undefined;
      return legacy && (legacy.status === 'approved' || legacy.status === 'rejected') ? { status: legacy.status, by: legacy.by, at: legacy.at } : { status: 'pending' };
    }
    const who = { by: row.decided_by_name ?? undefined, at: row.decided_at };
    if (row.status === 'rejected') return { status: 'rejected', ...who };
    return snapshotsEqual(row.snapshot, d.content_snapshot) ? { status: 'approved', ...who } : { status: 'changed', ...who };
  };
  const approveDelivery = (d: CampaignDeliveryRow, st: 'approved' | 'rejected') => {
    const step = exec.deliveries.find((x) => x.key === d.delivery_key);
    if (!step) {
      fail(new Error('This Send step is no longer in its workflow, so it cannot be approved. Run the workflow again.'));
      return;
    }
    approval.mutate({ d: step, kind: 'content', st });
  };

  // ─── Mutations ───────────────────────────────────────────────────────
  const lifecycle = useMutation({
    mutationFn: async (action: 'activate' | 'pause' | 'resume' | 'archive' | 'restore' | 'cancel') => {
      if (!journey) return;
      if (action === 'activate') return activateCampaign(journey, tenantId, environment);
      if (action === 'cancel') return cancelCampaign(journey, tenantId, environment, approver);
      if (action === 'pause' || action === 'resume') return setCampaignPaused(journey, action === 'pause', tenantId, environment);
      return setCampaignArchived(journey, action === 'archive', tenantId, environment);
    },
    onSuccess: () => {
      setConfirmCancel(false);
      refresh();
    },
    onError: fail,
  });

  const approval = useMutation({
    mutationFn: async ({ d, kind, st }: { d: CampaignDelivery; kind: 'content' | 'targeting' | 'both'; st: ApprovalState['status'] }) => {
      setBusyDelivery(d.key);
      const workflowJson = pipelinesQuery.data?.find((p) => p.id === d.jobId)?.workflow_json;
      await setDeliveryApproval({ journey: journey!, delivery: d, workflowJson, kind, status: st, by: approver, tenantId, environment });
    },
    onSettled: () => setBusyDelivery(null),
    onSuccess: refresh,
    onError: fail,
  });

  const count = useMutation({
    mutationFn: async (d: CampaignDelivery) => {
      setBusyDelivery(d.key);
      await countDeliveryAudience({ delivery: d, tenantId, environment });
    },
    onSettled: () => setBusyDelivery(null),
    onSuccess: () => {
      setNotice('Counting the audience: a test run that sends nothing. The number appears in a few seconds.');
      refresh();
      setTimeout(refresh, 4000);
    },
    onError: fail,
  });

  const sendJobIds = useMemo(() => exec.workflows.filter((w) => w.deliveries.length).map((w) => w.pipeline.id), [exec]);
  const send = useMutation({
    mutationFn: (at: string | null) => startCampaignSend({ journey: journey!, jobIds: sendJobIds, sendAt: at, tenantId, environment }),
    onSuccess: (r) => {
      setSendDialog(null);
      setSendAt('');
      setNotice(r.scheduled ? 'Scheduled. The workflows run at the time you picked and prepare the deliveries; nothing is sent before your Send now.' : 'Running on the server. Each delivery appears below as it is prepared; review it and press Send now.');
      refresh();
    },
    onError: (e: Error) => setModalError(e.message),
  });

  const stop = useMutation({
    mutationFn: async (d: CampaignDelivery) => {
      setBusyDelivery(d.key);
      await stopDelivery({ journey: journey!, delivery: d, tenantId, environment });
    },
    onSettled: () => {
      setBusyDelivery(null);
      setConfirmStop(null);
    },
    onSuccess: refresh,
    onError: fail,
  });

  const sendNow = useMutation({
    mutationFn: (d: CampaignDeliveryRow) => sendCampaignDelivery(d.id),
    onSuccess: (r) => {
      setSendTarget(null);
      setNotice(`Sending to ${r.targetable.toLocaleString()} ${r.targetable === 1 ? 'person' : 'people'}. Each person's status updates as the push goes out.`);
      refresh();
    },
    onError: (e: Error) => setModalError(e.message),
  });

  const documents = useMutation({
    mutationFn: async (a: { kind: 'add'; file: File } | { kind: 'remove'; doc: CampaignDocument }) => {
      if (a.kind === 'add') await addCampaignDocument({ journey: journey!, file: a.file, tenantId, environment });
      else await removeCampaignDocument({ journey: journey!, assetId: a.doc.asset_id, tenantId, environment });
    },
    onSuccess: refresh,
    onError: fail,
  });

  const createWorkflow = useMutation({
    mutationFn: ({ template, name }: { template: Parameters<typeof createCampaignPipeline>[0]['template']; name: string }) =>
      createCampaignPipeline({ campaign: journey!, tenantId, environment, template, name }),
    onSuccess: (pipeline) => {
      setCreatingWorkflow(false);
      refresh();
      navigate(pipelineHref(pipeline.id, id!));
    },
    onError: (e: Error) => setModalError(e.message),
  });

  const attach = useMutation({
    mutationFn: (ids: string[]) => attachPipelines(journey!, ids, tenantId, environment),
    onSuccess: () => {
      setAttaching(false);
      refresh();
    },
    onError: (e: Error) => setModalError(e.message),
  });

  const pipelineAction = useMutation({
    mutationFn: async ({ kind, pipelineId, enabled }: { kind: 'schedule' | 'detach'; pipelineId: string; enabled?: boolean }) => {
      setBusyPipeline(pipelineId);
      const w = exec.workflows.find((x) => x.pipeline.id === pipelineId)!;
      if (kind === 'schedule') await setPipelineScheduleEnabled(w.pipeline, Boolean(enabled));
      else await detachPipeline(journey!, w.pipeline, tenantId, environment);
    },
    onSettled: () => setBusyPipeline(null),
    onSuccess: refresh,
    onError: fail,
  });

  const removeWorkflow = useMutation({
    mutationFn: async (w: CampaignWorkflow) => {
      setBusyPipeline(w.pipeline.id);
      await deleteWorkflow({ jobId: w.pipeline.id, name: w.pipeline.name, tenantId, environment });
    },
    onSettled: () => setBusyPipeline(null),
    onSuccess: (_d, w) => { setNotice(`Deleted workflow "${w.pipeline.name}".`); refresh(); },
    onError: fail,
  });

  const duplicate = useMutation({
    mutationFn: (opts: { name: string; copyDetails: boolean; copyWorkflows: boolean }) => duplicateCampaign({ source: journey!, tenantId, environment, ...opts }),
    onSuccess: (created) => {
      setDuplicating(false);
      queryClient.invalidateQueries({ queryKey: ['journeys'] });
      navigate(`/campaigns/${created.id}`);
    },
    onError: (e: Error) => setModalError(e.message),
  });

  const remove = useMutation({
    mutationFn: async () => {
      const r = await deleteJourney(journey!.id, tenantId, environment, journey!.name);
      if (r.error) throw new Error(r.error);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['journeys'] });
      navigate('/campaigns');
    },
    onError: (e: Error) => {
      setConfirmDelete(false);
      fail(e);
    },
  });

  const saveSettings = useMutation({
    mutationFn: async (f: SettingsForm) => {
      if (f.startsAt && f.endsAt && f.endsAt < f.startsAt) throw new Error('End date must be on or after the start date');
      return updateCampaign(
        journey!,
        {
          name: f.name,
          code: f.code,
          description: f.description.trim() || null,
          startsAt: f.startsAt ? new Date(`${f.startsAt}T00:00:00`).toISOString() : null,
          endsAt: f.endsAt ? new Date(`${f.endsAt}T23:59:59`).toISOString() : null,
          owner: { name: f.ownerName, id: f.ownerId },
          approvalStatus: f.approvalStatus,
          approvalNotes: f.approvalNotes,
          meta: {
            type: f.type,
            tags: f.tags,
            timezone: f.timezone,
            priority: f.priority,
            objective: f.objective.trim() || undefined,
            primary_channel: f.primaryChannel,
            target_kpi: f.targetKpi.trim() || undefined,
            budget: f.budget.trim() || undefined,
            notes: f.notes.trim() || undefined,
          },
        },
        tenantId,
        environment,
      );
    },
    onSuccess: (_r, f) => {
      // Status is derived from the dates — patch the cached row so it flips immediately, then refetch.
      queryClient.setQueryData<JourneyRow | null>(['journey', id, tenantId, environment], (old) =>
        old
          ? {
              ...old,
              name: f.name.trim() || old.name,
              campaign_code: f.code || old.campaign_code,
              starts_at: f.startsAt ? new Date(`${f.startsAt}T00:00:00`).toISOString() : null,
              ends_at: f.endsAt ? new Date(`${f.endsAt}T23:59:59`).toISOString() : null,
            }
          : old,
      );
      setDirty(false);
      setSettingsMsg({ tone: 'ok', text: 'Saved' });
      setTimeout(() => setSettingsMsg(null), 2500);
      refresh();
    },
    onError: (e: Error) => setSettingsMsg({ tone: 'error', text: e.message }),
  });

  // ─── Render ──────────────────────────────────────────────────────────
  if (isLoading) return <div className="py-16 text-center text-sm text-slate-500">Loading campaign…</div>;
  if (error || !journey) {
    return (
      <div className="py-16 text-center">
        <p className="text-sm font-semibold text-slate-900">Campaign not found</p>
        <p className="mt-1 text-sm text-slate-500">{error instanceof Error ? error.message : 'It may have been deleted, or you do not have access.'}</p>
        <Link to="/campaigns" className="mt-4 inline-block text-sm font-semibold text-indigo-600 hover:underline">Back to Campaigns</Link>
      </div>
    );
  }

  const moreMenu = (
    <div className="relative">
      <Button variant="secondary" onClick={() => setMoreOpen((v) => !v)} className="h-[38px] px-2.5 text-xs" aria-label="More actions">
        <MoreHorizontal className="h-4 w-4" />
      </Button>
      {moreOpen && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setMoreOpen(false)} />
          <div className="absolute right-0 top-11 z-40 w-52 rounded-xl border border-slate-200 bg-white p-1 text-xs font-medium shadow-xl">
            {['sending', 'live', 'scheduled', 'failed'].includes(status) && (
              <MenuButton icon={<Pause className="h-3.5 w-3.5 text-amber-500" />} label="Pause campaign" onClick={() => { setMoreOpen(false); lifecycle.mutate('pause'); }} />
            )}
            <MenuButton icon={<Copy className="h-3.5 w-3.5 text-slate-500" />} label="Duplicate" onClick={() => { setMoreOpen(false); setModalError(''); setDuplicating(true); }} />
            {hasLegacyCanvas && (
              <Link to={`/campaigns/${journey.id}/legacy`} className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-slate-700 hover:bg-slate-50" onClick={() => setMoreOpen(false)}>
                <History className="h-3.5 w-3.5 text-slate-500" /> Open legacy canvas
              </Link>
            )}
            <MenuButton
              icon={status === 'archived' ? <ArchiveRestore className="h-3.5 w-3.5 text-slate-500" /> : <Archive className="h-3.5 w-3.5 text-slate-500" />}
              label={status === 'archived' ? 'Restore' : 'Archive'}
              onClick={() => { setMoreOpen(false); lifecycle.mutate(status === 'archived' ? 'restore' : 'archive'); }}
            />
            <div className="my-1 border-t border-slate-100" />
            <MenuButton danger icon={<Trash2 className="h-3.5 w-3.5" />} label="Delete campaign" onClick={() => { setMoreOpen(false); setConfirmDelete(true); }} />
          </div>
        </>
      )}
    </div>
  );

  return (
    <div className="space-y-6">
      <CampaignHeader
        journey={journey}
        status={status}
        exec={exec}
        engagement={engagement}
        tab={tab}
        onTab={(t) => go(t)}
        reportOpen={tab === 'dashboard' && view === 'reports'}
        onReport={() => go('dashboard', view === 'reports' ? 'overview' : 'reports')}
        actions={moreMenu}
      />

      {notice && (
        <div role="status" className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-semibold text-emerald-800">
          {notice}
          <button onClick={() => setNotice('')} aria-label="Dismiss">✕</button>
        </div>
      )}
      {actionError && (
        <div className="flex items-center justify-between rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-xs font-semibold text-red-700">
          {actionError}
          <button onClick={() => setActionError('')}>✕</button>
        </div>
      )}
      {linkMissing && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-800">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          Workflows and deliveries need <code className="font-mono font-semibold">supabase/sql/82_campaign_pipeline_link.sql</code> — run it once in the SQL editor.
        </div>
      )}

      {/* ── Overview / Report ── */}
      {tab === 'dashboard' && view === 'overview' && (
        <OverviewView
          status={status}
          exec={exec}
          engagement={engagement}
          banner={<Banner journey={journey} status={status} reason={campaignStatusReason(journey, status, exec.workflows, { deliveries: exec.deliveries })} attention={campaignAttention(journey, exec.workflows, { deliveries: exec.deliveries })} ready={Boolean(checklist?.ready)} next={checklist?.firstOpen ?? null} onFix={onFix} busy={lifecycle.isPending || send.isPending} onSendNow={() => { setModalError(''); setSendDialog('now'); }} onSchedule={() => { setModalError(''); setSendDialog('schedule'); }} onResume={() => lifecycle.mutate('resume')} onRestore={() => lifecycle.mutate('restore')} onCancel={() => setConfirmCancel(true)} onWorkflows={() => go('targeting')} onEdit={() => go('edit')} />}
          checklist={checklist ?? { items: [], ready: false }}
          onFix={onFix}
          onFocusKey={setFocusKey}
          deliveriesPanel={
            prepared?.installed ? (
              <DeliveriesLifecyclePanel
                deliveries={prepared.deliveries}
                counts={prepared.counts}
                workflowName={(d) => exec.workflows.find((w) => w.pipeline.id === d.job_id)?.pipeline.name ?? 'Workflow'}
                hrefFor={(d) => `/campaigns/${journey.id}/deliveries/${d.id}`}
                busyId={sendNow.isPending ? sendNow.variables?.id ?? null : null}
                canSend={canSend}
                onSend={(d) => { setModalError(''); setSendTarget(d); }}
                onRefresh={refresh}
                refreshing={deliveriesQuery.isFetching}
                approvalOf={contentApprovalOf}
                onApprove={approveDelivery}
                approvingKey={busyDelivery}
              />
            ) : null
          }
        />
      )}
      {sendTarget && (
        <SendNowDialog
          delivery={sendTarget}
          counts={prepared?.counts.get(sendTarget.id) ?? emptyCounts()}
          busy={sendNow.isPending}
          error={modalError}
          onClose={() => setSendTarget(null)}
          onConfirm={() => sendNow.mutate(sendTarget)}
        />
      )}
      {tab === 'dashboard' && view === 'reports' && (
        <div className="space-y-4">
          <button onClick={() => go('dashboard')} className="inline-flex items-center gap-1 text-xs font-semibold text-slate-500 hover:text-slate-800">
            <ArrowLeft className="h-3.5 w-3.5" /> Back to overview
          </button>
          <ReportsView journey={journey} status={status} onOverview={() => go('dashboard')} exec={exec} engagement={engagement} engagementRows={engagementRows} />
        </div>
      )}

      {/* ── Campaign Details ── */}
      <div hidden={tab !== 'edit'}>
        <SettingsTab
          key={`${journey.updated_at}:${formNonce}`}
          journey={journey}
          tenantId={tenantId}
          status={status}
          formId={SETTINGS_FORM_ID}
          onDirtyChange={setDirty}
          onSave={(f) => saveSettings.mutate(f)}
          onDiscard={() => { setFormNonce((n) => n + 1); setDirty(false); }}
          saving={saveSettings.isPending}
          saveMessage={settingsMsg}
          onArchive={(archived) => lifecycle.mutate(archived ? 'archive' : 'restore')}
          onDelete={() => setConfirmDelete(true)}
          workflows={exec.workflows}
          deliveries={exec.deliveries}
          aside={
            <CampaignDetailsAside
              journey={journey}
              audit={audit?.logs ?? []}
              auditLoading={auditLoading}
              docBusy={documents.isPending}
              onViewActivity={() => go('logs')}
              onUploadDocument={(file) => documents.mutate({ kind: 'add', file })}
              onRemoveDocument={(doc) => documents.mutate({ kind: 'remove', doc })}
              onOpenDocument={(doc) => openCampaignDocument(doc).catch(fail)}
            />
          }
        />
      </div>

      {/* ── Targeting and workflows ── */}
      {tab === 'targeting' && (
        <div className="space-y-6">
          <WorkflowsTab
            campaignId={journey.id}
            exec={exec}
            linkMissing={linkMissing}
            busyId={busyPipeline}
            onCreate={() => { setModalError(''); setCreatingWorkflow(true); }}
            onAttach={() => { setModalError(''); setAttaching(true); }}
            onToggleSchedule={(w, enabled) => pipelineAction.mutate({ kind: 'schedule', pipelineId: w.pipeline.id, enabled })}
            onDetach={(w) => {
              if (window.confirm(`Detach "${w.pipeline.name}" from this campaign? The pipeline and its history are kept.`)) {
                pipelineAction.mutate({ kind: 'detach', pipelineId: w.pipeline.id });
              }
            }}
            onDelete={(w) => {
              if (window.confirm(`Delete "${w.pipeline.name}"? Its steps, runs and logs are removed and this cannot be undone. Deliveries it already sent stay in the campaign's history.`)) {
                removeWorkflow.mutate(w);
              }
            }}
            deliveryStatusesOf={(runId) => (prepared?.deliveries ?? []).filter((d) => d.run_id === runId).map((d) => d.status)}
          />
        </div>
      )}

      {/* ── Logs ── */}
      {tab === 'logs' && (
        <div className="space-y-5">
          <ActivitiesAndJobs journeyId={journey.id} exec={exec} />
          <LogsTab exec={exec} audit={audit?.logs ?? []} />
        </div>
      )}

      {/* ── Modals ── */}
      {creatingWorkflow && (
        <CreateWorkflowModal
          campaignName={journey.name}
          busy={createWorkflow.isPending}
          error={modalError}
          onClose={() => setCreatingWorkflow(false)}
          onCreate={(template, name) => createWorkflow.mutate({ template, name })}
        />
      )}
      {attaching && (
        <AttachWorkflowModal
          pipelines={allPipelines.data ?? []}
          loading={allPipelines.isLoading}
          campaignId={journey.id}
          busy={attach.isPending}
          error={modalError}
          onClose={() => setAttaching(false)}
          onAttach={(ids) => attach.mutate(ids)}
        />
      )}
      {duplicating && (
        <DuplicateCampaignModal source={journey} busy={duplicate.isPending} error={modalError} onClose={() => setDuplicating(false)} onConfirm={(opts) => duplicate.mutate(opts)} />
      )}
      {sendDialog && (
        <SendDialog
          mode={sendDialog}
          audience={exec.deliveries.reduce((s, d) => s + Number(d.audience ?? 0), 0)}
          deliveries={exec.deliveries.filter((d) => d.source !== 'legacy').length}
          sendAt={sendAt}
          onSendAt={setSendAt}
          busy={send.isPending}
          error={modalError}
          onClose={() => setSendDialog(null)}
          onConfirm={() => send.mutate(sendDialog === 'schedule' ? new Date(sendAt).toISOString() : null)}
        />
      )}
      {confirmCancel && (
        <Confirm
          title="Cancel the campaign?"
          body={`"${journey.name}" stops now: running executions are canceled and every workflow schedule is switched off. Messages already sent are not recalled. History is kept; duplicate the campaign to run it again.`}
          confirmLabel={lifecycle.isPending ? 'Canceling…' : 'Cancel the campaign'}
          busy={lifecycle.isPending}
          onClose={() => setConfirmCancel(false)}
          onConfirm={() => lifecycle.mutate('cancel')}
        />
      )}
      {confirmStop && (
        <Confirm
          title={`Stop "${confirmStop.name}"?`}
          body={`Cancels the running execution of "${confirmStop.jobName}" and switches its schedule off. Messages already sent are not recalled.`}
          confirmLabel={stop.isPending ? 'Stopping…' : 'Stop delivery'}
          busy={stop.isPending}
          onClose={() => setConfirmStop(null)}
          onConfirm={() => stop.mutate(confirmStop)}
        />
      )}
      {confirmDelete && (
        <Confirm
          title={`Delete "${journey.name}"?`}
          body={`This cannot be undone. ${exec.workflows.length ? `${exec.workflows.length} linked pipeline(s) are kept and become unassigned.` : ''}`}
          confirmLabel={remove.isPending ? 'Deleting…' : 'Delete campaign'}
          busy={remove.isPending}
          onClose={() => setConfirmDelete(false)}
          onConfirm={() => remove.mutate()}
        />
      )}
    </div>
  );
}

/** One sentence of truth + the one next action. Primary = Launch (only when every check passes) or Resume/Restore. */
function Banner({
  journey,
  status,
  reason,
  attention,
  ready,
  next,
  onFix,
  busy,
  onSendNow,
  onSchedule,
  onResume,
  onRestore,
  onCancel,
  onWorkflows,
  onEdit,
}: {
  journey: JourneyRow;
  status: CampaignStatus;
  reason: string;
  /** Workflow / delivery problems: shown beside the campaign status, never as it (D-033). */
  attention: { kind: 'failed' | 'awaiting_send' | 'approval'; text: string } | null;
  ready: boolean;
  next: CheckItem | null;
  onFix: (f: CheckFix) => void;
  busy: boolean;
  onSendNow: () => void;
  onSchedule: () => void;
  onResume: () => void;
  onRestore: () => void;
  onCancel: () => void;
  onWorkflows: () => void;
  onEdit: () => void;
}) {
  const launched = journey.status === 'published';
  const preLaunch = status === 'draft';
  // Runs only prepare deliveries (Send now sends), so a launched campaign can run again within its dates.
  const canRun = preLaunch || status === 'scheduled' || status === 'live';
  const cancellable = launched && (status === 'scheduled' || status === 'live');
  const blockedTitle = ready ? undefined : `Finish the launch checklist first${next ? `: ${next.label}` : ''}`;
  return (
    <StatusBanner title={`${CAMPAIGN_STATUS_CONFIG[status].label}.`} text={attention ? `${reason} Needs attention: ${attention.text}` : reason} tone={attention?.kind === 'failed' ? 'red' : attention ? 'amber' : STATUS_BANNER_TONE[status]}>
      {preLaunch && next?.fix && (
        <Button variant="secondary" onClick={() => onFix(next.fix!)} className="text-xs">
          Next: {next.fixLabel ?? next.label}
        </Button>
      )}
      {canRun && (
        <>
          <Button variant="secondary" onClick={onSchedule} disabled={busy || !ready} className="text-xs" title={blockedTitle ?? 'Pick a date and time to run the workflows'}>
            <CalendarClock className="mr-1.5 h-3.5 w-3.5" />
            Schedule run
          </Button>
          <Button onClick={onSendNow} disabled={busy || !ready} className="text-xs" title={blockedTitle ?? 'Run the workflows now: each Send step prepares a delivery that waits for your Send now'}>
            <Play className="mr-1.5 h-3.5 w-3.5" />
            Run now
          </Button>
        </>
      )}
      {status === 'paused' && (
        <Button onClick={onResume} disabled={busy} className="text-xs">
          <Play className="mr-1.5 h-3.5 w-3.5" />
          Resume
        </Button>
      )}
      {attention?.kind === 'failed' && (
        <Button variant="secondary" onClick={onWorkflows} className="text-xs">
          View workflows
        </Button>
      )}
      {status === 'completed' && journey.ends_at && (
        <Button variant="secondary" onClick={onEdit} className="text-xs">
          Extend end date
        </Button>
      )}
      {status === 'archived' && (
        <Button variant="secondary" onClick={onRestore} disabled={busy} className="text-xs">
          <ArchiveRestore className="mr-1.5 h-3.5 w-3.5" />
          Restore
        </Button>
      )}
      {(cancellable || status === 'paused') && (
        <Button variant="ghost" onClick={onCancel} disabled={busy} className="text-xs text-slate-500 hover:text-red-700">
          Cancel campaign
        </Button>
      )}
    </StatusBanner>
  );
}

/** Confirm a campaign run (Run now / Schedule run). A run only prepares deliveries; Send now on each one sends (D-030). */
export function SendDialog({
  mode,
  audience,
  deliveries,
  sendAt,
  onSendAt,
  busy,
  error,
  onClose,
  onConfirm,
}: {
  mode: 'now' | 'schedule';
  audience: number;
  deliveries: number;
  sendAt: string;
  onSendAt: (v: string) => void;
  busy: boolean;
  error: string;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const pad = (n: number) => String(n).padStart(2, '0');
  const toLocal = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const min = toLocal(new Date(Date.now() + 5 * 60_000));
  const max = toLocal(new Date(Date.now() + 90 * 864e5));
  const at = sendAt ? new Date(sendAt) : null;
  const validAt = Boolean(at && !Number.isNaN(at.getTime()) && at.getTime() > Date.now() + 60_000 && at.getTime() < Date.now() + 90 * 864e5);
  const canConfirm = !busy && (mode === 'now' || validAt);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-xs" role="dialog" aria-modal="true" aria-labelledby="send-dialog-title">
      <div className="w-full max-w-md space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
        <h3 id="send-dialog-title" className="text-base font-bold text-slate-900">{mode === 'now' ? 'Run the campaign workflows now?' : 'Schedule the campaign run'}</h3>
        <p className="text-sm text-slate-600">
          {deliveries} Send step{deliveries === 1 ? '' : 's'}, about <strong>{audience.toLocaleString()}</strong> {audience === 1 ? 'person' : 'people'} (last count).
          The run prepares each delivery and applies the exclusions. <strong>Nothing is sent yet:</strong> you review each delivery on the Overview and press Send now.
        </p>
        {mode === 'schedule' && (
          <label className="block space-y-1 text-xs font-semibold text-slate-700">
            Run at (your local time)
            <input
              type="datetime-local"
              value={sendAt}
              min={min}
              max={max}
              onChange={(e) => onSendAt(e.target.value)}
              className="block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-normal text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
            />
            {sendAt && !validAt && <span className="font-normal text-red-600">Pick a time from 5 minutes to 90 days from now.</span>}
          </label>
        )}
        {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">{error}</p>}
        <div className="flex justify-end gap-2 border-t border-slate-100 pt-3">
          <Button variant="ghost" onClick={onClose} disabled={busy} className="text-xs">Back</Button>
          <Button onClick={onConfirm} disabled={!canConfirm} className="text-xs font-semibold">
            {busy ? (mode === 'now' ? 'Starting…' : 'Scheduling…') : mode === 'now' ? 'Run now' : 'Schedule run'}
          </Button>
        </div>
      </div>
    </div>
  );
}

function MenuButton({ icon, label, onClick, danger }: { icon: React.ReactNode; label: string; onClick: () => void; danger?: boolean }) {
  return (
    <button onClick={onClick} className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left ${danger ? 'font-semibold text-red-600 hover:bg-red-50' : 'text-slate-700 hover:bg-slate-50'}`}>
      {icon}
      {label}
    </button>
  );
}

function Confirm({ title, body, confirmLabel, busy, onClose, onConfirm }: { title: string; body: string; confirmLabel: string; busy: boolean; onClose: () => void; onConfirm: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-xs">
      <div className="w-full max-w-md space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
        <h3 className="text-base font-bold text-slate-900">{title}</h3>
        <p className="text-sm text-slate-600">{body}</p>
        <div className="flex justify-end gap-2 border-t border-slate-100 pt-3">
          <Button variant="ghost" onClick={onClose} disabled={busy} className="text-xs">Back</Button>
          <Button variant="danger" onClick={onConfirm} disabled={busy} className="text-xs font-semibold">{confirmLabel}</Button>
        </div>
      </div>
    </div>
  );
}
