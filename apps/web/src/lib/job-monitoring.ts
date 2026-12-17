import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';
import { diffPipelineSnapshots, type PipelineDiffEntry } from '@/lib/pipeline-versions';
import type { PipelineNodeRun, PipelineRun } from '@/lib/pipeline-runs';

/**
 * Monitoring › Jobs: read-only history of each workflow — runs, the steps each run executed,
 * published versions and audit events, with who did what. Everything is read through RLS
 * as the signed-in user (no new tables, no service calls).
 */

export type MonitoredJob = {
  id: string;
  name: string;
  status: string | null;
  job_type: string | null;
  updated_at: string | null;
  created_at: string | null;
  runs30d: number;
  failed30d: number;
  lastRun: Pick<PipelineRun, 'id' | 'status' | 'queued_at' | 'started_at' | 'completed_at' | 'trigger_source'> | null;
};

export type Person = { id: string; name: string | null; email: string | null };

export type JobRun = PipelineRun & { triggered_by?: string | null; steps: PipelineNodeRun[] };

export type JobVersion = {
  id: string;
  version_number: number;
  change_notes: string | null;
  published_at: string;
  published_by: string | null;
  changes: PipelineDiffEntry[];
};

export type JobAuditEvent = {
  id: string;
  action: string;
  user_id: string | null;
  created_at: string;
  summary: string;
};

export type JobActivity = {
  job: { id: string; name: string; status: string | null; created_at: string | null; updated_at: string | null } | null;
  runs: JobRun[];
  versions: JobVersion[];
  audit: JobAuditEvent[];
  people: Map<string, Person>;
};

const DAY = 86_400_000;

export function useMonitoredJobs(tenantId: string | null | undefined, environment: string) {
  return useQuery({
    queryKey: ['monitoring-jobs', tenantId, environment],
    enabled: Boolean(tenantId),
    refetchInterval: 30_000,
    queryFn: async (): Promise<MonitoredJob[]> => {
      const since = new Date(Date.now() - 30 * DAY).toISOString();
      const [jobsRes, runsRes] = await Promise.all([
        supabase.from('data_jobs').select('id, name, status, job_type, created_at, updated_at')
          .eq('tenant_id', tenantId as string).eq('environment', environment)
          .order('updated_at', { ascending: false }).limit(500),
        supabase.from('data_job_runs').select('id, job_id, status, queued_at, started_at, completed_at, trigger_source')
          .eq('tenant_id', tenantId as string).eq('environment', environment)
          .gte('queued_at', since).order('queued_at', { ascending: false }).limit(5000),
      ]);
      if (jobsRes.error) throw jobsRes.error;
      if (runsRes.error) throw runsRes.error;
      const byJob = new Map<string, { n: number; failed: number; last: MonitoredJob['lastRun'] }>();
      for (const r of runsRes.data ?? []) {
        const cur = byJob.get(r.job_id) ?? { n: 0, failed: 0, last: null };
        cur.n += 1;
        if (r.status === 'failed') cur.failed += 1;
        if (!cur.last) cur.last = r as MonitoredJob['lastRun'];
        byJob.set(r.job_id, cur);
      }
      return (jobsRes.data ?? []).map((j) => {
        const s = byJob.get(j.id);
        return { ...j, runs30d: s?.n ?? 0, failed30d: s?.failed ?? 0, lastRun: s?.last ?? null } as MonitoredJob;
      });
    },
  });
}

export function useJobActivity(jobId: string | undefined, runLimit = 50) {
  return useQuery({
    queryKey: ['job-activity', jobId, runLimit],
    enabled: Boolean(jobId),
    refetchInterval: 15_000,
    queryFn: async (): Promise<JobActivity> => {
      const id = jobId as string;
      const [jobRes, runsRes, versRes, auditRes] = await Promise.all([
        supabase.from('data_jobs').select('id, name, status, created_at, updated_at').eq('id', id).maybeSingle(),
        supabase.from('data_job_runs').select('*').eq('job_id', id).order('queued_at', { ascending: false }).limit(runLimit),
        supabase.from('data_job_versions').select('id, version_number, change_notes, published_at, published_by, snapshot')
          .eq('job_id', id).order('version_number', { ascending: false }).limit(50),
        supabase.from('audit_logs').select('id, action, user_id, created_at, metadata')
          .eq('resource_type', 'data_job').eq('resource_id', id).order('created_at', { ascending: false }).limit(100),
      ]);
      if (jobRes.error) throw jobRes.error;
      if (runsRes.error) throw runsRes.error;
      const runs = (runsRes.data ?? []) as (PipelineRun & { triggered_by?: string | null })[];

      const steps = new Map<string, PipelineNodeRun[]>();
      if (runs.length) {
        const { data: nodeRuns } = await supabase.from('data_job_node_runs').select('*')
          .in('run_id', runs.map((r) => r.id)).limit(5000);
        for (const n of (nodeRuns ?? []) as PipelineNodeRun[]) {
          const list = steps.get(n.run_id) ?? [];
          list.push(n);
          steps.set(n.run_id, list);
        }
        for (const list of steps.values()) list.sort((a, b) => (a.started_at ?? '').localeCompare(b.started_at ?? ''));
      }

      // Versions: what changed against the previous one (rows are newest first).
      const rawVers = (versRes.data ?? []) as (Omit<JobVersion, 'changes'> & { snapshot: Record<string, unknown> })[];
      const versions: JobVersion[] = rawVers.map((v, i) => ({
        id: v.id, version_number: v.version_number, change_notes: v.change_notes,
        published_at: v.published_at, published_by: v.published_by,
        changes: diffPipelineSnapshots(rawVers[i + 1]?.snapshot, v.snapshot),
      }));

      const audit: JobAuditEvent[] = ((auditRes.data ?? []) as { id: string; action: string; user_id: string | null; created_at: string; metadata: Record<string, unknown> | null }[])
        .map((a) => ({ id: a.id, action: a.action, user_id: a.user_id, created_at: a.created_at, summary: String(a.metadata?.summary ?? a.action) }));

      const ids = [...new Set([
        ...runs.map((r) => r.triggered_by), ...versions.map((v) => v.published_by), ...audit.map((a) => a.user_id),
      ].filter(Boolean))] as string[];
      const people = new Map<string, Person>();
      if (ids.length) {
        const { data: profiles } = await supabase.from('profiles').select('id, name, email').in('id', ids);
        for (const p of (profiles ?? []) as Person[]) people.set(p.id, p);
      }

      return {
        job: jobRes.data ?? null,
        runs: runs.map((r) => ({ ...r, steps: steps.get(r.id) ?? [] })),
        versions,
        audit,
        people,
      };
    },
  });
}

export function personLabel(people: Map<string, Person>, id: string | null | undefined, fallback = '—'): string {
  if (!id) return fallback;
  const p = people.get(id);
  return p?.name || p?.email || 'A teammate';
}

/** Who or what started a run: the user, else the trigger (schedule, webhook, API…). */
export function startedByLabel(people: Map<string, Person>, run: { triggered_by?: string | null; trigger_source?: string | null }): string {
  if (run.triggered_by) return personLabel(people, run.triggered_by);
  const src = (run.trigger_source ?? '').toLowerCase();
  if (!src) return 'System';
  if (src.includes('schedule') || src.includes('cron')) return 'Schedule';
  return src.charAt(0).toUpperCase() + src.slice(1).replace(/_/g, ' ');
}

export function durationMs(start: string | null | undefined, end: string | null | undefined): number | null {
  if (!start || !end) return null;
  const d = new Date(end).getTime() - new Date(start).getTime();
  return Number.isFinite(d) && d >= 0 ? d : null;
}

export function formatDuration(ms: number | null): string {
  if (ms == null) return '—';
  if (ms < 1000) return `${ms}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${Math.round(s % 60)}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

export function formatStamp(ts: string | null | undefined): string {
  if (!ts) return '—';
  return new Date(ts).toLocaleString(undefined, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

const CHANGE_WORDS: Record<PipelineDiffEntry['kind'], string> = {
  node_added: 'Added step',
  node_removed: 'Removed step',
  node_retyped: 'Changed step type',
  node_relabeled: 'Renamed step',
  node_reconfigured: 'Changed settings of',
  edge_added: 'Connected',
  edge_removed: 'Disconnected',
};

export function describeChange(c: PipelineDiffEntry): string {
  return `${CHANGE_WORDS[c.kind] ?? c.kind} ${c.ref}${c.detail ? ` (${c.detail})` : ''}`;
}
