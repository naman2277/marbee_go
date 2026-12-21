import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search } from 'lucide-react';
import { PageHeader, Card } from '@/components/ui';
import { StatusPill } from '@/components/data/StatusPill';
import { useAuth } from '@/contexts/AuthContext';
import { durationMs, formatDuration, formatStamp, useMonitoredJobs } from '@/lib/job-monitoring';
import { cn } from '@/lib/utils';
import { fromHere, jobFactoryHref } from '@/lib/job-factory';

/** Monitoring › Job Factory › Workflows: every workflow with how it has been running. Click one for its full history. */
export function MonitoringJobsPage({ embedded = false }: { embedded?: boolean } = {}) {
  const { tenantId, environment } = useAuth();
  const navigate = useNavigate();
  const { data, isLoading, error } = useMonitoredJobs(tenantId, environment);
  const [q, setQ] = useState('');
  const [onlyFailing, setOnlyFailing] = useState(false);

  const rows = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (data ?? []).filter((j) => (!s || j.name.toLowerCase().includes(s)) && (!onlyFailing || j.lastRun?.status === 'failed'));
  }, [data, q, onlyFailing]);

  const totals = useMemo(() => {
    const all = data ?? [];
    return {
      jobs: all.length,
      runs: all.reduce((a, j) => a + j.runs30d, 0),
      failed: all.reduce((a, j) => a + j.failed30d, 0),
      failingNow: all.filter((j) => j.lastRun?.status === 'failed').length,
    };
  }, [data]);

  return (
    <div className="space-y-4">
      {!embedded && <PageHeader title="Jobs" description="How every workflow has run: each run, each step, who started it and what changed." />}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[
          { label: 'Workflows', value: totals.jobs },
          { label: 'Runs · last 30 days', value: totals.runs },
          { label: 'Failed runs · 30 days', value: totals.failed, bad: totals.failed > 0 },
          { label: 'Last run failed', value: totals.failingNow, bad: totals.failingNow > 0 },
        ].map((t) => (
          <Card key={t.label} className="p-4">
            <p className="text-xs text-slate-500">{t.label}</p>
            <p className={cn('mt-1 text-2xl font-semibold tabular-nums', t.bad ? 'text-red-600' : 'text-slate-900')}>{t.value.toLocaleString()}</p>
          </Card>
        ))}
      </div>

      <Card className="overflow-hidden p-0">
        <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 px-4 py-2.5">
          <div className="flex flex-1 items-center gap-2 rounded-lg border border-slate-200 px-2.5 py-1.5">
            <Search className="h-3.5 w-3.5 text-slate-400" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search workflows…" className="w-full bg-transparent text-sm outline-none" />
          </div>
          <label className="flex items-center gap-1.5 text-xs text-slate-600">
            <input type="checkbox" checked={onlyFailing} onChange={(e) => setOnlyFailing(e.target.checked)} /> Only where the last run failed
          </label>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-[11px] uppercase tracking-wide text-slate-400">
              <tr>
                <th className="px-4 py-2 font-medium">Workflow</th>
                <th className="px-4 py-2 font-medium">Last run</th>
                <th className="px-4 py-2 font-medium">Started</th>
                <th className="px-4 py-2 font-medium">Took</th>
                <th className="px-4 py-2 font-medium">Trigger</th>
                <th className="px-4 py-2 text-right font-medium">Runs · 30d</th>
                <th className="px-4 py-2 text-right font-medium">Failed · 30d</th>
                <th className="px-4 py-2 font-medium">Last modified</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((j) => (
                <tr key={j.id} onClick={() => navigate(`/monitoring/jobs/${j.id}`, { state: fromHere(jobFactoryHref('jobs'), 'Job Factory › Jobs') })} className="cursor-pointer border-t border-slate-50 hover:bg-slate-50">
                  <td className="px-4 py-2 font-medium text-slate-800">{j.name}</td>
                  <td className="px-4 py-2">{j.lastRun ? <StatusPill status={j.lastRun.status} /> : <span className="text-xs text-slate-400">Never ran</span>}</td>
                  <td className="px-4 py-2 text-xs text-slate-600">{formatStamp(j.lastRun?.started_at ?? j.lastRun?.queued_at)}</td>
                  <td className="px-4 py-2 font-mono text-xs text-slate-600">{formatDuration(durationMs(j.lastRun?.started_at, j.lastRun?.completed_at))}</td>
                  <td className="px-4 py-2 text-xs text-slate-600">{j.lastRun?.trigger_source ?? '—'}</td>
                  <td className="px-4 py-2 text-right font-mono text-xs tabular-nums">{j.runs30d}</td>
                  <td className="px-4 py-2 text-right font-mono text-xs tabular-nums">{j.failed30d > 0 ? <span className="text-red-600">{j.failed30d}</span> : '0'}</td>
                  <td className="px-4 py-2 text-xs text-slate-600">{formatStamp(j.updated_at)}</td>
                </tr>
              ))}
              {!rows.length && (
                <tr><td colSpan={8} className="px-4 py-8 text-center text-sm text-slate-400">
                  {isLoading ? 'Loading…' : error ? `Could not load workflows: ${(error as Error).message}` : 'No workflows match.'}
                </td></tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
