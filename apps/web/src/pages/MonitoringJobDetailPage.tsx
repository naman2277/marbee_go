import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useLocation } from 'react-router-dom';
import { backTarget, fromHere, jobFactoryHref } from '@/lib/job-factory';
import { ArrowLeft, ChevronDown, ExternalLink, GitCommit, History, PlayCircle, User } from 'lucide-react';
import { Card } from '@/components/ui';
import { StatusPill } from '@/components/data/StatusPill';
import { ExecutionLogTable } from '@/components/data-jobs/ExecutionLogTable';
import { runFailureReasons } from '@/lib/error-log';
import {
  describeChange, durationMs, formatDuration, formatStamp, personLabel, startedByLabel, useJobActivity, type JobRun,
} from '@/lib/job-monitoring';
import { cn } from '@/lib/utils';

type Tab = 'runs' | 'changes';

/** Monitoring › Jobs › one workflow: every run with its steps, and every change with who made it. */
export function MonitoringJobDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const back = backTarget(useLocation().state) ?? { to: jobFactoryHref('jobs'), title: 'Back to Job Factory › Jobs' };
  const [limit, setLimit] = useState(50);
  const { data, isLoading, error } = useJobActivity(id, limit);
  const [tab, setTab] = useState<Tab>('runs');
  const [open, setOpen] = useState<string | null>(null);
  const [status, setStatus] = useState<'all' | 'failed' | 'completed'>('all');

  const runs = useMemo(() => (data?.runs ?? []).filter((r) =>
    status === 'all' ? true : status === 'failed' ? r.status === 'failed' : r.status !== 'failed'), [data, status]);

  const stats = useMemo(() => {
    const all = data?.runs ?? [];
    const done = all.map((r) => durationMs(r.started_at, r.completed_at)).filter((d): d is number => d != null);
    return {
      runs: all.length,
      failed: all.filter((r) => r.status === 'failed').length,
      rows: all.reduce((a, r) => a + (r.records_processed ?? 0), 0),
      avg: done.length ? Math.round(done.reduce((a, b) => a + b, 0) / done.length) : null,
    };
  }, [data]);

  // Changes timeline: published versions + audit events, newest first.
  const changes = useMemo(() => {
    if (!data) return [];
    const items = [
      ...data.versions.map((v) => ({
        key: `v-${v.id}`, at: v.published_at, who: v.published_by, icon: 'version' as const,
        title: `Published v${v.version_number}`, notes: v.change_notes, lines: v.changes.map(describeChange),
      })),
      ...data.audit.filter((a) => a.action !== 'publish').map((a) => ({
        key: `a-${a.id}`, at: a.created_at, who: a.user_id, icon: 'audit' as const,
        title: a.summary, notes: null as string | null, lines: [] as string[],
      })),
      ...(data.job?.created_at ? [{ key: 'created', at: data.job.created_at, who: null, icon: 'audit' as const, title: 'Workflow created', notes: null, lines: [] }] : []),
    ];
    return items.sort((a, b) => b.at.localeCompare(a.at));
  }, [data]);

  if (isLoading) return <div className="p-8 text-sm text-slate-500">Loading…</div>;
  if (error || !data?.job) return <div className="p-8 text-sm text-red-600">{error ? (error as Error).message : 'Workflow not found.'}</div>;
  const people = data.people;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <button onClick={() => navigate(back.to)} title={back.title} className="mb-1 inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-800">
            <ArrowLeft className="h-3.5 w-3.5" /> {back.to.includes('tab=schedules') ? 'Schedules' : 'Jobs'}
          </button>
          <h1 className="text-xl font-semibold text-slate-900">{data.job.name}</h1>
          <p className="text-xs text-slate-500">Created {formatStamp(data.job.created_at)} · Last modified {formatStamp(data.job.updated_at)}</p>
        </div>
        <Link to={`/data/jobs/${data.job.id}`} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50">
          Open workflow <ExternalLink className="h-3.5 w-3.5" />
        </Link>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[
          { label: `Runs (last ${data.runs.length})`, value: stats.runs.toLocaleString() },
          { label: 'Failed', value: stats.failed.toLocaleString(), bad: stats.failed > 0 },
          { label: 'Rows processed', value: stats.rows.toLocaleString() },
          { label: 'Average run time', value: formatDuration(stats.avg) },
        ].map((t) => (
          <Card key={t.label} className="p-4">
            <p className="text-xs text-slate-500">{t.label}</p>
            <p className={cn('mt-1 text-2xl font-semibold tabular-nums', t.bad ? 'text-red-600' : 'text-slate-900')}>{t.value}</p>
          </Card>
        ))}
      </div>

      <div className="flex items-center gap-1 border-b border-slate-200">
        {([['runs', 'Run history', PlayCircle], ['changes', 'Changes', History]] as const).map(([k, label, Icon]) => (
          <button key={k} onClick={() => setTab(k)}
            className={cn('-mb-px inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm', tab === k ? 'border-brand-600 font-semibold text-slate-900' : 'border-transparent text-slate-500 hover:text-slate-800')}>
            <Icon className="h-4 w-4" /> {label}
            <span className="text-xs text-slate-400">{k === 'runs' ? data.runs.length : changes.length}</span>
          </button>
        ))}
        {tab === 'runs' && (
          <select value={status} onChange={(e) => setStatus(e.target.value as typeof status)} className="ml-auto rounded-lg border border-slate-200 px-2 py-1 text-xs">
            <option value="all">All runs</option>
            <option value="failed">Failed only</option>
            <option value="completed">Not failed</option>
          </select>
        )}
      </div>

      {tab === 'runs' ? (
        <Card className="overflow-hidden p-0">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-[11px] uppercase tracking-wide text-slate-400">
              <tr>
                <th className="w-8 px-3 py-2" />
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium">Started</th>
                <th className="px-3 py-2 font-medium">Finished</th>
                <th className="px-3 py-2 font-medium">Took</th>
                <th className="px-3 py-2 font-medium">Started by</th>
                <th className="px-3 py-2 font-medium">Version</th>
                <th className="px-3 py-2 text-right font-medium">Steps</th>
                <th className="px-3 py-2 text-right font-medium">Rows</th>
                <th className="px-3 py-2 text-right font-medium">Failed rows</th>
                <th className="px-3 py-2 font-medium">Why it failed</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((r) => <RunRow key={r.id} run={r} people={people} open={open === r.id} onToggle={() => setOpen(open === r.id ? null : r.id)} />)}
              {!runs.length && <tr><td colSpan={11} className="px-4 py-8 text-center text-sm text-slate-400">No runs yet.</td></tr>}
            </tbody>
          </table>
          {data.runs.length >= limit && (
            <div className="border-t border-slate-100 p-2 text-center">
              <button onClick={() => setLimit(limit + 50)} className="text-xs font-medium text-brand-600 hover:underline">Load older runs</button>
            </div>
          )}
        </Card>
      ) : (
        <Card className="p-4">
          <ol className="space-y-4">
            {changes.map((c) => (
              <li key={c.key} className="flex gap-3">
                <span className={cn('mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full', c.icon === 'version' ? 'bg-indigo-50 text-indigo-600' : 'bg-slate-100 text-slate-500')}>
                  {c.icon === 'version' ? <GitCommit className="h-3.5 w-3.5" /> : <History className="h-3.5 w-3.5" />}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-slate-900">{c.title}</p>
                  <p className="flex items-center gap-1 text-xs text-slate-500">
                    <User className="h-3 w-3" /> {personLabel(people, c.who, 'Unknown')} · {formatStamp(c.at)}
                  </p>
                  {c.notes && <p className="mt-1 text-xs italic text-slate-600">“{c.notes}”</p>}
                  {c.lines.length > 0 && (
                    <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-slate-600">
                      {c.lines.slice(0, 12).map((l, i) => <li key={i}>{l}</li>)}
                      {c.lines.length > 12 && <li>…and {c.lines.length - 12} more</li>}
                    </ul>
                  )}
                </div>
              </li>
            ))}
            {!changes.length && <li className="text-sm text-slate-400">No changes recorded.</li>}
          </ol>
          <p className="mt-4 border-t border-slate-100 pt-3 text-[11px] text-slate-400">
            Shows published versions (with the steps that changed) and audited actions. Unpublished draft edits are not listed.
          </p>
        </Card>
      )}
    </div>
  );
}

function RunRow({ run, people, open, onToggle }: { run: JobRun; people: Parameters<typeof personLabel>[0]; open: boolean; onToggle: () => void }) {
  const location = useLocation();
  const reasons = run.status === 'failed' ? runFailureReasons(run.error_log) : [];
  const failedRows = run.records_failed ?? run.steps.reduce((a, s) => a + (s.records_failed ?? 0), 0);
  return (
    <>
      <tr onClick={onToggle} className={cn('cursor-pointer border-t border-slate-100 hover:bg-slate-50', open && 'bg-slate-50')}>
        <td className="px-3 py-2"><ChevronDown className={cn('h-4 w-4 text-slate-400 transition-transform', !open && '-rotate-90')} /></td>
        <td className="px-3 py-2"><StatusPill status={run.status} /></td>
        <td className="px-3 py-2 text-xs text-slate-700">{formatStamp(run.started_at ?? run.queued_at)}</td>
        <td className="px-3 py-2 text-xs text-slate-700">{formatStamp(run.completed_at ?? run.canceled_at)}</td>
        <td className="px-3 py-2 font-mono text-xs text-slate-600">{formatDuration(durationMs(run.started_at, run.completed_at))}</td>
        <td className="px-3 py-2 text-xs text-slate-700">{startedByLabel(people, run)}</td>
        <td className="px-3 py-2 text-xs text-slate-600">{run.version_number ? `v${run.version_number}` : 'Draft'}</td>
        <td className="px-3 py-2 text-right font-mono text-xs tabular-nums">{run.steps.length}</td>
        <td className="px-3 py-2 text-right font-mono text-xs tabular-nums">{(run.records_processed ?? 0).toLocaleString()}</td>
        <td className="px-3 py-2 text-right font-mono text-xs tabular-nums">{failedRows > 0 ? <span className="text-red-600">{failedRows.toLocaleString()}</span> : '0'}</td>
        <td className="max-w-[280px] truncate px-3 py-2 text-xs text-red-700" title={reasons.join(' · ')}>{reasons.join(' · ')}</td>
      </tr>
      {open && (
        <tr className="bg-slate-50/60">
          <td colSpan={11} className="px-4 pb-4 pt-1">
            <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500">
              <span>Queued {formatStamp(run.queued_at)}</span>
              <span>Mode: {run.run_mode}</span>
              <span>Trigger: {run.trigger_source}</span>
              <span>Environment: {run.environment}</span>
              <Link to={`/monitoring/runs/${run.id}`} state={fromHere(location.pathname, 'Job history')} className="ml-auto inline-flex items-center gap-1 font-medium text-brand-600 hover:underline">
                Open run with canvas <ExternalLink className="h-3 w-3" />
              </Link>
            </div>
            <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
              <ExecutionLogTable
                notices={run.status === 'failed' ? (reasons.length ? reasons : ['No reason was recorded for this run']).map((m) => ({ tone: 'error' as const, label: 'Run', message: m })) : []}
                rows={run.steps.map((n) => ({
                  key: n.id,
                  nodeId: n.node_id,
                  title: n.node_label ?? n.node_id,
                  status: n.state,
                  ms: durationMs(n.started_at, n.completed_at),
                  rowsIn: n.records_in,
                  rowsOut: n.records_out,
                  rowsError: n.records_failed,
                  summary: [
                    n.started_at ? `${formatStamp(n.started_at)} → ${formatStamp(n.completed_at)}` : '',
                    n.attempt > 1 ? `attempt ${n.attempt}` : '',
                    n.error ? (typeof n.error === 'string' ? n.error : String((n.error as { message?: unknown }).message ?? JSON.stringify(n.error))) : '',
                  ].filter(Boolean).join(' · '),
                }))}
                emptyText="No steps ran in this run."
              />
            </div>
          </td>
        </tr>
      )}
    </>
  );
}
