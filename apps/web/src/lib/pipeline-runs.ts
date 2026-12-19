import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';
import { logAudit } from '@/lib/audit';
import { canonicalJson } from '@/lib/campaign-approval-snapshot';

/* ================================================================
   Pipeline execution model (Phase A) — client types + hooks for the
   60_pipeline_execution_model.sql tables. Definition (data_jobs +
   data_job_versions) is kept separate from run (data_job_runs +
   node_runs + logs + artifacts).
   ================================================================ */

export type PipelineRunStatus = 'queued' | 'running' | 'paused' | 'waiting' | 'succeeded' | 'partial' | 'failed' | 'canceled';
export type PipelineTriggerSource = 'manual' | 'schedule' | 'webhook' | 'api' | 'backfill';
export type PipelineRunMode = 'full' | 'dry_run' | 'preview' | 'resume' | 'partial';

export type PipelineVersion = {
  id: string;
  job_id: string;
  version_number: number;
  snapshot: Record<string, unknown>;
  change_notes: string | null;
  published_at: string;
};

export type PipelineRun = {
  id: string;
  job_id: string;
  tenant_id: string | null;
  environment: string;
  version_id: string | null;
  version_number: number | null;
  status: string;
  trigger_source: string;
  run_mode: string;
  records_processed: number | null;
  records_failed: number | null;
  error_log: unknown;
  plan: unknown;
  stats: Record<string, unknown> | null;
  queued_at: string;
  started_at: string | null;
  completed_at: string | null;
  canceled_at: string | null;
  /** Run controls (sql/106). Absent until that script is run. */
  pause_requested_at?: string | null;
  paused_at?: string | null;
  paused_node_id?: string | null;
  pause_reason?: string | null;
};

export type PipelineNodeRun = {
  id: string;
  run_id: string;
  node_id: string;
  node_type: string;
  node_label: string | null;
  state: 'idle' | 'queued' | 'running' | 'succeeded' | 'failed' | 'skipped' | 'canceled' | 'retrying';
  attempt: number;
  records_in: number;
  records_out: number;
  records_failed: number;
  error: unknown;
  /** Facts the worker saved on the step (e.g. branch_counts: rows on each named output). */
  checkpoint?: Record<string, unknown> | null;
  started_at: string | null;
  completed_at: string | null;
};

export type PipelineRunLog = {
  id: number;
  run_id: string;
  node_id: string | null;
  level: 'debug' | 'info' | 'warn' | 'error';
  message: string;
  context: unknown;
  logged_at: string;
};

/* ---------------- versions ---------------- */

export function usePipelineVersions(jobId: string | undefined) {
  return useQuery({
    queryKey: ['pipeline-versions', jobId],
    enabled: Boolean(jobId),
    queryFn: async (): Promise<PipelineVersion[]> => {
      const { data, error } = await supabase
        .from('data_job_versions')
        .select('*')
        .eq('job_id', jobId as string)
        .order('version_number', { ascending: false });
      if (error) throw error;
      return (data ?? []) as PipelineVersion[];
    },
  });
}

export function usePublishPipelineVersion(jobId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (changeNotes?: string): Promise<number> => {
      const { data, error } = await supabase.rpc('publish_data_job_version', {
        p_job_id: jobId,
        p_change_notes: changeNotes ?? null,
      });
      if (error) throw error;
      const version = (data as { version?: number } | null)?.version ?? 0;

      const { data: job } = await supabase
        .from('data_jobs')
        .select('tenant_id, environment, name')
        .eq('id', jobId as string)
        .maybeSingle();
      if (job) {
        void logAudit({
          tenantId: job.tenant_id,
          environment: job.environment,
          action: 'publish',
          resourceType: 'data_job',
          resourceId: jobId as string,
          resourceName: job.name,
          summary: `Published pipeline v${version}`,
          metadata: { version, change_notes: changeNotes },
        });
      }
      return version;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['pipeline-versions', jobId] });
      qc.invalidateQueries({ queryKey: ['data-job', jobId] });
    },
  });
}

/* ---------------- runs ---------------- */

export type StartRunInput = {
  jobId: string;
  tenantId: string;
  environment: string;
  currentVersion: number;
  mode?: PipelineRunMode;
  triggerSource?: PipelineTriggerSource;
  /** run-until-node: stop after this graph node */
  untilNodeId?: string | null;
};

/**
 * Queue a real run. If the pipeline has never been published, publish v1 first
 * so the run is pinned to an immutable graph. The Phase-B worker picks up rows
 * with status 'queued'.
 */
/**
 * Runs are pinned to a published version. Publish one when there is none yet, or when the saved workflow differs
 * from the latest version (so Start always runs what you see in the builder). Trigger workflows (file, form…) start
 * their runs on the server from the job's current version, so their Start / Restart calls this too.
 */
export async function ensurePublishedVersion(jobId: string, currentVersion: number, opts?: { keepActive?: boolean }): Promise<number> {
  let versionNumber = currentVersion;
  const [{ data: jobRow }, { data: latest }] = await Promise.all([
    supabase.from('data_jobs').select('workflow_json').eq('id', jobId).maybeSingle(),
    supabase.from('data_job_versions').select('version_number, snapshot').eq('job_id', jobId)
      .order('version_number', { ascending: false }).limit(1).maybeSingle(),
  ]);
  if (latest?.version_number) versionNumber = latest.version_number as number;
  const latestGraph = (latest?.snapshot as { graph?: unknown } | null | undefined)?.graph;
  const changed = !latest || canonicalJson(latestGraph ?? null) !== canonicalJson(jobRow?.workflow_json ?? null);
  if (versionNumber < 1 || changed) {
    const { data, error } = await supabase.rpc('publish_data_job_version', {
      p_job_id: jobId,
      p_change_notes: versionNumber < 1 ? 'Auto-published on first run' : 'Auto-published on Start (workflow changed)',
    });
    if (error) throw error;
    versionNumber = (data as { version?: number } | null)?.version ?? versionNumber + 1;
  }
  if (opts?.keepActive) {
    // publish_data_job_version sets status 'published', but the server's file / form triggers only start runs for
    // workflows with status 'active' (sql/119, 152). A trigger workflow must stay 'active' to keep picking up files.
    const { error } = await supabase.from('data_jobs').update({ status: 'active' }).eq('id', jobId).neq('status', 'active');
    if (error) throw error;
  }
  return versionNumber;
}

export function useStartPipelineRun() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: StartRunInput): Promise<PipelineRun> => {
      const versionNumber = await ensurePublishedVersion(input.jobId, input.currentVersion);

      const { data: version } = await supabase
        .from('data_job_versions')
        .select('id')
        .eq('job_id', input.jobId)
        .eq('version_number', versionNumber)
        .maybeSingle();

      // Who started it (shown in Monitoring › Jobs).
      const { data: sess } = await supabase.auth.getSession();
      const { data: run, error: runErr } = await supabase
        .from('data_job_runs')
        .insert({
          triggered_by: sess.session?.user.id ?? null,
          job_id: input.jobId,
          tenant_id: input.tenantId,
          environment: input.environment,
          version_id: version?.id ?? null,
          version_number: versionNumber,
          status: 'queued',
          trigger_source: input.triggerSource ?? 'manual',
          run_mode: input.mode ?? 'full',
          until_node_id: input.untilNodeId ?? null,
          records_processed: 0,
          records_failed: 0,
        })
        .select('*')
        .single();
      if (runErr) throw runErr;

      // Kick the worker immediately; a cron fallback sweeps anything left queued.
      void supabase.functions
        .invoke('pipeline-run-worker', { body: { run_id: (run as PipelineRun).id } })
        .catch(() => {});

      return run as PipelineRun;
    },
    onSuccess: (_run, input) => {
      qc.invalidateQueries({ queryKey: ['data-job-runs', input.jobId] });
      qc.invalidateQueries({ queryKey: ['job-center'] });
    },
  });
}

export function usePipelineRun(runId: string | undefined) {
  return useQuery({
    queryKey: ['pipeline-run', runId],
    enabled: Boolean(runId),
    queryFn: async () => {
      const [{ data: run }, { data: nodeRuns }, { data: logs }] = await Promise.all([
        supabase.from('data_job_runs').select('*').eq('id', runId as string).maybeSingle(),
        supabase.from('data_job_node_runs').select('*').eq('run_id', runId as string),
        supabase
          .from('data_job_run_logs')
          .select('*')
          .eq('run_id', runId as string)
          .order('logged_at', { ascending: true })
          .limit(1000),
      ]);
      return {
        run: (run ?? null) as PipelineRun | null,
        nodeRuns: (nodeRuns ?? []) as PipelineNodeRun[],
        logs: (logs ?? []) as PipelineRunLog[],
      };
    },
  });
}

/** Request cooperative cancellation; the worker observes this between nodes. */
export function useCancelPipelineRun() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (runId: string): Promise<void> => {
      const { error } = await supabase
        .from('data_job_runs')
        .update({ status: 'canceled', canceled_at: new Date().toISOString() })
        .eq('id', runId)
        .in('status', ['queued', 'running']);
      if (error) throw error;
    },
    onSuccess: (_data, runId) => {
      qc.invalidateQueries({ queryKey: ['pipeline-run', runId] });
      qc.invalidateQueries({ queryKey: ['job-center'] });
    },
  });
}

/* ---------------- run controls: Start / Pause / Resume / Stop (sql/106) ---------------- */

export const ACTIVE_RUN_STATUSES = ['queued', 'running', 'paused', 'waiting'] as const;

/** The workflow's latest run (live: polled every 3 s while it is queued, running or paused). */
/** idleMs: how often to check for a new run when none is going (a started trigger workflow checks more often). */
export function useLatestPipelineRun(jobId: string | undefined, idleMs = 15000) {
  return useQuery({
    queryKey: ['pipeline-latest-run', jobId],
    enabled: Boolean(jobId),
    queryFn: async (): Promise<PipelineRun | null> => {
      const { data, error } = await supabase
        .from('data_job_runs')
        .select('*')
        .eq('job_id', jobId as string)
        .order('queued_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      return (data ?? null) as PipelineRun | null;
    },
    refetchInterval: (q) => {
      const st = (q.state.data as PipelineRun | null | undefined)?.status;
      return st && (ACTIVE_RUN_STATUSES as readonly string[]).includes(st) ? 3000 : idleMs;
    },
  });
}

/** Statuses of the deliveries a run prepared (campaign Send steps). Polled while one still waits for Send now. */
export function useRunDeliveryStatuses(runId: string | undefined) {
  return useQuery({
    queryKey: ['run-delivery-statuses', runId],
    enabled: Boolean(runId),
    queryFn: async (): Promise<string[]> => {
      const { data, error } = await supabase.from('deliveries').select('status').eq('run_id', runId as string);
      // Older databases (before sql/105) have no deliveries.run_id: nothing waits for Send now there.
      if (error) return [];
      return (data ?? []).map((d) => String((d as { status: string }).status));
    },
    refetchInterval: (q) => ((q.state.data ?? []).some((s) => ['preparing', 'suppressing', 'ready', 'sending'].includes(s)) ? 10_000 : false),
  });
}

/**
 * Delete a workflow (D-033). Its runs, versions, logs and approvals go with it (ON DELETE CASCADE);
 * deliveries and who-got-what (customer_delivery_log) are kept for the campaign's history.
 * Refused while a run is in progress or scheduled, or a delivery it prepared still waits for Send now:
 * stop the run or cancel the delivery first.
 */
export async function deleteWorkflow(input: { jobId: string; name: string; tenantId: string; environment: string }): Promise<void> {
  const { data: busyRuns, error: runErr } = await supabase
    .from('data_job_runs')
    .select('id')
    .eq('job_id', input.jobId)
    .in('status', [...ACTIVE_RUN_STATUSES, 'scheduled'])
    .limit(1);
  if (runErr) throw runErr;
  if (busyRuns?.length) throw new Error(`"${input.name}" has a run in progress or scheduled. Stop it first, then delete.`);

  const { data: pending, error: dErr } = await supabase
    .from('deliveries')
    .select('id')
    .eq('job_id', input.jobId)
    .in('status', ['preparing', 'suppressing', 'ready', 'sending'])
    .limit(1);
  // Before sql/105 there is no deliveries.job_id: nothing can be waiting.
  if (!dErr && pending?.length) throw new Error(`A delivery from "${input.name}" still waits for Send now. Send or cancel it first, then delete.`);

  const { data: gone, error } = await supabase.from('data_jobs').delete().eq('id', input.jobId).eq('tenant_id', input.tenantId).select('id');
  if (error) throw error;
  // Row security hides what you may not delete: nothing deleted, no error.
  if (!gone?.length) throw new Error(`"${input.name}" was not deleted: you do not have permission, or it no longer exists.`);
  for (const k of ['data_job_draft_', 'data_job_exec_log_', 'data_job_run_history_', 'data_job_versions_', 'marbee.canvasZoom.']) {
    try { localStorage.removeItem(`${k}${input.jobId}`); } catch { /* private mode */ }
  }
  void logAudit({
    tenantId: input.tenantId,
    environment: input.environment,
    action: 'delete',
    resourceType: 'data_job',
    resourceId: input.jobId,
    resourceName: input.name,
    summary: `Deleted workflow "${input.name}"`,
  });
}

const controlsMissing = (e: { code?: string; message?: string }) =>
  e.code === 'PGRST202' || e.code === '42883' || /(pause|resume|stop)_pipeline_run/.test(e.message ?? '');

async function runControl(fn: 'pause_pipeline_run' | 'resume_pipeline_run' | 'stop_pipeline_run', runId: string): Promise<string> {
  const { data, error } = await supabase.rpc(fn, { p_run_id: runId });
  if (error) {
    throw new Error(controlsMissing(error) ? 'Pause, Resume and Stop need database script 106. Ask an admin to run it.' : error.message);
  }
  return String((data as { status?: string } | null)?.status ?? '');
}

export function usePipelineRunControls(jobId: string | undefined) {
  const qc = useQueryClient();
  const refresh = (runId: string) => {
    qc.invalidateQueries({ queryKey: ['pipeline-latest-run', jobId] });
    qc.invalidateQueries({ queryKey: ['pipeline-run', runId] });
    qc.invalidateQueries({ queryKey: ['data-job-runs', jobId] });
    qc.invalidateQueries({ queryKey: ['job-center'] });
  };
  const pause = useMutation({
    mutationFn: (runId: string) => runControl('pause_pipeline_run', runId),
    onSuccess: (_s, runId) => refresh(runId),
  });
  const resume = useMutation({
    mutationFn: async (runId: string) => {
      const st = await runControl('resume_pipeline_run', runId);
      // Kick the worker now; the cron sweep picks it up otherwise.
      if (st === 'queued') void supabase.functions.invoke('pipeline-run-worker', { body: { run_id: runId } }).catch(() => {});
      return st;
    },
    onSuccess: (_s, runId) => refresh(runId),
  });
  const stop = useMutation({
    mutationFn: (runId: string) => runControl('stop_pipeline_run', runId),
    onSuccess: (_s, runId) => refresh(runId),
  });
  return { pause, resume, stop };
}
