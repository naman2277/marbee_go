import { useMemo, useState } from 'react';
import {
  CampaignDashboardView,
  GeneralView,
  ReportsView,
  ScheduleView,
  StatusBanner,
  STATUS_BANNER_TONE,
  type DashboardView,
} from '@/components/campaigns/CampaignDashboardView';
import { CalendarClock, Megaphone, Send } from 'lucide-react';
import { Button } from '@/components/ui';
import { CampaignStatusBadge } from '@/components/campaigns/CampaignUi';
import { SettingsTab } from '@/components/campaigns/CampaignSettingsForm';
import { SendDialog } from '@/pages/campaigns/CampaignDashboardPage';
import {
  CAMPAIGN_STATUS_CONFIG,
  CAMPAIGN_WORKFLOW_TEMPLATES,
  campaignCode,
  campaignStatusReason,
  deriveCampaignStatus,
  emptyEngagement,
  foldExecution,
  formatDate,
  launchChecklist,
  templateWorkflowJsonFor,
  type ApprovalState,
  type CampaignDelivery,
  type CampaignMeta,
  type NodeRunRow,
  type PipelineRow,
  type RunRow,
} from '@/lib/campaigns';
import type { JourneyRow } from '@/lib/journeys';

/*
 * Dev harness — campaign Dashboard with sample data, no auth / DB.
 * ?scenario= nn (default, the founder's screenshot) | new | approved | skipped | sending | live | failed | cancelled
 *            | push-ready | push-scheduled | push-sent   (Web Push, D-029 Phase B)
 * ?tab=edit shows the Edit form.
 */

const SCENARIOS = ['nn', 'new', 'approved', 'skipped', 'sending', 'live', 'failed', 'cancelled', 'push-ready', 'push-scheduled', 'push-sent'] as const;
type Scenario = (typeof SCENARIOS)[number];

const day = (offset: number, h = 10) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10) + `T${String(h).padStart(2, '0')}:00:00Z`;
const ctx = { campaignName: 'nn', campaignCode: 'CMP-2026-EBF2A2' };
const tpl = (id: string) => CAMPAIGN_WORKFLOW_TEMPLATES.find((t) => t.id === id)!;
const approvedBoth = { content: { status: 'approved' as const, by: 'Naman', at: day(-1) }, targeting: { status: 'approved' as const, by: 'Naman', at: day(-1) } };

function emailPipeline(p: Partial<PipelineRow> = {}): PipelineRow {
  return { id: 'job-email', name: 'nn — Targeting', job_type: 'journey_workflow', workflow_json: templateWorkflowJsonFor(tpl('email_blast'), ctx), schedule_cron: null, campaign_id: 'c1', pipeline_status: 'draft', created_at: day(-3), updated_at: day(-1), ...p };
}
function pushPipeline(p: Partial<PipelineRow> = {}): PipelineRow {
  return { id: 'job-push', name: 'nn — Push', job_type: 'journey_workflow', workflow_json: templateWorkflowJsonFor(tpl('scheduled_push'), ctx), schedule_cron: null, campaign_id: 'c1', pipeline_status: 'draft', created_at: day(-3), updated_at: day(-1), ...p };
}
const pushApproved = { approvals: { 'job-push:s3': approvedBoth } };

const nr = (run: string, node: string, type: string, i: number, o: number, f = 0, state = 'succeeded'): NodeRunRow => ({ run_id: run, node_id: node, node_type: type, node_label: node, state, records_in: i, records_out: o, records_failed: f, completed_at: day(-1, 12) });

function scenarioData(s: Scenario): { exec: ReturnType<typeof foldExecution>; journey: Partial<JourneyRow>; meta: CampaignMeta } {
  switch (s) {
    case 'new':
      return { exec: foldExecution([], [], []), journey: { status: 'draft' }, meta: {} };
    case 'approved':
      return { exec: foldExecution([emailPipeline()], [], []), journey: { status: 'published' }, meta: { approvals: { 'job-email:s5': approvedBoth } } };
    case 'skipped': {
      // What the server really does today: no executor for action_email → step "skipped", input passed through.
      const runs: RunRow[] = [{ id: 'r1', job_id: 'job-email', status: 'succeeded', run_mode: 'full', trigger_source: 'manual', started_at: day(-1, 11), completed_at: day(-1, 11) }];
      const nodes = [nr('r1', 's2', 'source', 0, 5200), nr('r1', 's3', 'decision_suppression', 5200, 5000), nr('r1', 's5', 'action_email', 5000, 5000, 0, 'skipped')];
      return { exec: foldExecution([emailPipeline()], runs, nodes), journey: { status: 'published' }, meta: { approvals: { 'job-email:s5': approvedBoth } } };
    }
    case 'sending': {
      const runs: RunRow[] = [{ id: 'r2', job_id: 'job-email', status: 'running', run_mode: 'full', trigger_source: 'manual', started_at: day(0, 9), completed_at: null }];
      return { exec: foldExecution([emailPipeline()], runs, [nr('r2', 's5', 'action_email', 5000, 1200, 0, 'running')]), journey: { status: 'published' }, meta: { approvals: { 'job-email:s5': approvedBoth } } };
    }
    case 'failed': {
      const runs: RunRow[] = [{ id: 'r3', job_id: 'job-email', status: 'failed', run_mode: 'full', trigger_source: 'schedule', started_at: day(-1, 9), completed_at: day(-1, 9) }];
      return { exec: foldExecution([emailPipeline()], runs, [nr('r3', 's2', 'source', 0, 0, 0, 'failed')]), journey: { status: 'published' }, meta: { approvals: { 'job-email:s5': approvedBoth } } };
    }
    case 'live': {
      // Sample of a campaign that has really sent (once a channel is connected): a recurring email.
      const runs: RunRow[] = [
        { id: 'r4', job_id: 'job-email', status: 'succeeded', run_mode: 'full', trigger_source: 'schedule', started_at: day(-1, 9), completed_at: day(-1, 10), records_processed: 125000 },
        { id: 'p1', job_id: 'job-email', status: 'succeeded', run_mode: 'dry_run', trigger_source: 'manual', started_at: day(-2, 9), completed_at: day(-2, 9) },
      ];
      const nodes = [nr('r4', 's2', 'source', 0, 125000), nr('r4', 's3', 'decision_suppression', 125000, 118000), nr('r4', 's5', 'action_email', 117400, 116900, 500), nr('p1', 's5', 'action_email', 117000, 117000, 0, 'skipped')];
      const p = emailPipeline({ schedule_cron: '0 9 * * *', schedule_enabled: true, next_run_at: day(1, 9), pipeline_status: 'started' });
      return { exec: foldExecution([p], runs, nodes), journey: { status: 'published', starts_at: day(-5), ends_at: day(25) }, meta: { approvals: { 'job-email:s5': approvedBoth } } };
    }
    case 'push-ready': {
      // Approved and counted by a dry run: Send now / Schedule are enabled.
      const runs: RunRow[] = [{ id: 'd1', job_id: 'job-push', status: 'succeeded', run_mode: 'dry_run', trigger_source: 'manual', started_at: day(0, 8), completed_at: day(0, 8) }];
      return { exec: foldExecution([pushPipeline()], runs, [nr('d1', 's3', 'action_push', 4210, 4210, 0, 'skipped')]), journey: { status: 'draft' }, meta: pushApproved };
    }
    case 'push-scheduled': {
      const runs: RunRow[] = [
        { id: 's1', job_id: 'job-push', status: 'scheduled', run_mode: 'full', trigger_source: 'manual', started_at: day(0, 8), completed_at: null, scheduled_for: day(2, 9) },
        { id: 'd1', job_id: 'job-push', status: 'succeeded', run_mode: 'dry_run', trigger_source: 'manual', started_at: day(0, 7), completed_at: day(0, 7) },
      ];
      return { exec: foldExecution([pushPipeline()], runs, [nr('d1', 's3', 'action_push', 4210, 4210, 0, 'skipped')]), journey: { status: 'published' }, meta: pushApproved };
    }
    case 'push-sent': {
      // Send now ran: the push step queued 3,980 devices, 230 people had no subscription.
      const runs: RunRow[] = [{ id: 'r9', job_id: 'job-push', status: 'succeeded', run_mode: 'full', trigger_source: 'manual', started_at: day(0, 9), completed_at: day(0, 9), records_processed: 3980 }];
      return { exec: foldExecution([pushPipeline()], runs, [nr('r9', 's2', 'source', 0, 4210), nr('r9', 's3', 'action_push', 4210, 3980)]), journey: { status: 'published' }, meta: pushApproved };
    }
    case 'cancelled':
      return { exec: foldExecution([emailPipeline()], [], []), journey: { status: 'published', ends_at: day(-1) }, meta: { cancelled_at: day(-1), cancelled_by: 'Naman' } };
    default:
      // The founder's screenshot: published, one email delivery, nothing approved, never run, no dates.
      return { exec: foldExecution([emailPipeline()], [], []), journey: { status: 'published' }, meta: {} };
  }
}

export function DevCampaignDashboardPage() {
  const params = new URLSearchParams(window.location.search);
  const scenario = (SCENARIOS as readonly string[]).includes(params.get('scenario') ?? '') ? (params.get('scenario') as Scenario) : 'nn';
  const editTab = params.get('tab') === 'edit';
  const data = useMemo(() => scenarioData(scenario), [scenario]);
  const exec = data.exec;
  const [view, setView] = useState<DashboardView>((params.get('view') as DashboardView) || 'general');
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const [sendDialog, setSendDialog] = useState<null | 'now' | 'schedule'>(null);
  const [sendAt, setSendAt] = useState('');
  const [journey, setJourney] = useState<JourneyRow>(
    () =>
      ({
        id: 'ebf2a2e1-0000-4000-8000-000000000001',
        tenant_id: 't',
        environment: 'production',
        name: 'nn',
        description: null,
        status: 'published',
        folder_path: '/',
        starts_at: null,
        ends_at: null,
        current_version_id: null,
        entry_trigger_config: {},
        created_at: day(-3),
        updated_at: day(-1),
        ...data.journey,
        settings: { journey_type: 'campaign', campaign_owner: 'Naman', campaign: { type: 'Promotional', priority: 'Medium', timezone: 'Asia/Calcutta', ...data.meta } } as JourneyRow['settings'],
      }) as JourneyRow,
  );
  const status = deriveCampaignStatus(journey, exec.workflows, { deliveries: exec.deliveries });
  const checklist = launchChecklist(journey, exec.workflows, { deliveries: exec.deliveries });

  const approve = (d: CampaignDelivery, kind: 'content' | 'targeting' | 'both', st: ApprovalState['status']) =>
    setJourney((j) => {
      const s = j.settings as unknown as { campaign: { approvals?: Record<string, Record<string, ApprovalState>> } };
      const current = { ...(s.campaign.approvals?.[d.key] ?? {}) };
      (kind === 'both' ? ['content', 'targeting'] : [kind]).forEach((k) => (current[k] = { status: st, by: 'Dev user', at: new Date().toISOString() }));
      return { ...j, settings: { ...j.settings, campaign: { ...s.campaign, approvals: { ...(s.campaign.approvals ?? {}), [d.key]: current } } } as JourneyRow['settings'] };
    });

  return (
    <div className="min-h-screen bg-slate-50 p-6">
      {sendDialog && (
        <SendDialog
          mode={sendDialog}
          audience={exec.deliveries.reduce((s, d) => s + Number(d.audience ?? 0), 0)}
          deliveries={exec.deliveries.length}
          sendAt={sendAt}
          onSendAt={setSendAt}
          busy={false}
          error=""
          onClose={() => setSendDialog(null)}
          onConfirm={() => { alert(`Would ${sendDialog === 'now' ? 'send now' : `schedule for ${new Date(sendAt).toISOString()}`}`); setSendDialog(null); }}
        />
      )}
      <div className="mb-4 flex flex-wrap gap-1.5 text-[11px]">
        {SCENARIOS.map((s) => (
          <a key={s} href={`?scenario=${s}`} className={`rounded-full px-2.5 py-1 font-semibold ${s === scenario ? 'bg-indigo-600 text-white' : 'bg-white text-slate-600 ring-1 ring-slate-200'}`}>
            {s}
          </a>
        ))}
      </div>
      {/* Mirrors the real page header (CampaignDashboardPage) for visual review. */}
      <header className="mb-6 space-y-4">
        <div className="flex items-start gap-3.5">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 text-white shadow-sm"><Megaphone className="h-5 w-5" /></div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-xl font-semibold tracking-tight text-slate-900">{journey.name}</h1>
              <CampaignStatusBadge status={status} size="sm" />
            </div>
            <p className="mt-1 text-xs text-slate-500">
              <span className="font-mono text-slate-400">{campaignCode(journey)}</span> • {journey.settings?.campaign_owner}
              {(journey.starts_at || journey.ends_at) && ` • ${formatDate(journey.starts_at)} → ${formatDate(journey.ends_at)}`}
            </p>
          </div>
        </div>
        <nav className="flex gap-6 border-b border-slate-200">
          {['Dashboard', 'Edit', 'Targeting & workflows', 'Logs'].map((t, i) => (
            <span key={t} className={`relative pb-2.5 pt-1 text-sm font-medium ${i === 0 ? 'text-slate-900' : 'text-slate-500'}`}>
              {t}
              {i === 0 && <span className="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-indigo-600" />}
            </span>
          ))}
        </nav>
      </header>
      {editTab ? (
        <SettingsTab
          journey={journey}
          tenantId="dev"
          status={status}
          formId="dev-settings"
          onDirtyChange={() => undefined}
          onSave={(f) => alert(`Would save: ${f.code} · ${f.startsAt} → ${f.endsAt}`)}
          onArchive={() => undefined}
          onDelete={() => undefined}
        />
      ) : (
        <CampaignDashboardView
          view={view}
          onViewChange={setView}
          banner={
            <StatusBanner title={`${CAMPAIGN_STATUS_CONFIG[status].label}.`} tone={STATUS_BANNER_TONE[status]} text={campaignStatusReason(journey, status, exec.workflows, { deliveries: exec.deliveries })}>
              {checklist.firstOpen?.fix && ['draft', 'in_review', 'approved', 'blocked'].includes(status) && (
                <Button variant="secondary" className="text-xs">Next: {checklist.firstOpen.fixLabel ?? checklist.firstOpen.label}</Button>
              )}
              {['draft', 'in_review', 'approved', 'blocked'].includes(status) && (
                <>
                  <Button variant="secondary" disabled={!checklist.ready} onClick={() => setSendDialog('schedule')} className="text-xs"><CalendarClock className="mr-1.5 h-3.5 w-3.5" />Schedule</Button>
                  <Button disabled={!checklist.ready} onClick={() => setSendDialog('now')} className="text-xs"><Send className="mr-1.5 h-3.5 w-3.5" />Send now</Button>
                </>
              )}
            </StatusBanner>
          }
        >
          {view === 'general' && (
            <GeneralView
              journey={journey}
              status={status}
              exec={exec}
              engagement={emptyEngagement()}
              channels={[...new Set(exec.deliveries.map((d) => d.channel))]}
              busyKey={null}
              docBusy={false}
              approver="Dev user"
              refreshing={false}
              focusKey={focusKey}
              onFocusKey={setFocusKey}
              onFix={(f) => console.info('fix', f)}
              onRefresh={() => undefined}
              onEdit={() => undefined}
              onUploadDocument={() => undefined}
              onOpenDocument={() => undefined}
              onRemoveDocument={() => undefined}
              onApproval={approve}
              onStop={() => undefined}
            />
          )}
          {view === 'schedule' && <ScheduleView journey={journey} exec={exec} />}
          {view === 'reports' && <ReportsView journey={journey} status={status} onOverview={() => setView('general')} exec={exec} engagement={emptyEngagement()} engagementRows={[]} />}
        </CampaignDashboardView>
      )}
    </div>
  );
}
