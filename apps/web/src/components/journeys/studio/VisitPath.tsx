import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Loader2, X } from 'lucide-react';
import { describeEvent, fetchVisit, stepDef, when, type JourneyVisit, type PathEvent } from '@/lib/journey-engine';
import { cn } from '@/lib/utils';

const DOT = { ok: 'bg-emerald-500', wait: 'bg-amber-500', bad: 'bg-red-500', skip: 'bg-slate-400', plain: 'bg-slate-300' };
const MESSAGE: Record<string, string> = { delivered: 'Delivered', queued: 'On its way', failed: 'Not delivered', cancelled: 'Cancelled before sending' };
export const VISIT_STATUS: Record<string, { label: string; cls: string }> = {
  inside: { label: 'Inside', cls: 'bg-amber-50 text-amber-800' }, completed: { label: 'Completed', cls: 'bg-emerald-50 text-emerald-700' },
  exited: { label: 'Left early', cls: 'bg-slate-100 text-slate-700' }, failed: { label: 'Failed', cls: 'bg-red-50 text-red-700' },
};
export const visitStatus = (status: string) => VISIT_STATUS[status] ?? VISIT_STATUS.inside;
export const VisitBadge = ({ status }: { status: string }) => <span className={cn('whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-semibold', visitStatus(status).cls)}>{visitStatus(status).label}</span>;

/** Where a person is now, in one line. */
export function whereNow(v: { status: string; step: string | null; step_state: string; next_run_at: string | null; exit_reason: string | null; last_error: string | null; state?: string | null }): string {
  if (visitStatus(v.status) !== VISIT_STATUS.inside) return v.last_error || v.exit_reason || '';
  if (v.state === 'paused') return `At "${v.step ?? 'a step'}". The journey is paused.`;
  const until = v.next_run_at && new Date(v.next_run_at).getTime() > Date.now() + 60_000 ? `, until ${when(v.next_run_at)}` : '';
  const what = v.last_error ? 'Trying again at' : v.step_state === 'task' ? 'Waiting for an answer at' : v.step_state === 'event' ? 'Waiting for something to happen at' : v.step_state === 'wait' || v.step_state === 'hold' ? 'Waiting at' : 'At';
  return `${what} "${v.step ?? 'a step'}"${v.step_state === 'task' ? '' : until}${v.last_error ? `: ${v.last_error}` : ''}`;
}

export function PathTimeline({ history, messages = {} }: { history: PathEvent[]; messages?: Record<string, string> }) {
  const groups: { node: string | null; label: string | null; type: string | null; events: PathEvent[] }[] = [];
  for (const e of history) {
    const last = groups[groups.length - 1];
    if (last && last.node === e.node_id) last.events.push(e); else groups.push({ node: e.node_id, label: e.label, type: e.type, events: [e] });
  }
  if (!groups.length) return <p className="py-6 text-center text-xs text-slate-500">No steps recorded. Step details are kept for a limited time after a visit ends.</p>;
  return (
    <ol className="space-y-0">
      {groups.map((g, i) => {
        const Icon = stepDef(g.type ?? '').icon;
        return (
          <li key={i} className="relative flex gap-3 pb-5 last:pb-0">
            {i < groups.length - 1 && <span className="absolute bottom-0 left-[13px] top-7 w-px bg-slate-200" />}
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg" style={{ background: `${stepDef(g.type ?? '').tint}1a`, color: stepDef(g.type ?? '').tint }}><Icon className="h-3.5 w-3.5" /></span>
            <div className="min-w-0 flex-1">
              <p className="flex flex-wrap items-center gap-2 text-xs font-semibold text-slate-900">{g.label ?? 'Step'}
                {g.node && messages[g.node] && <span className={cn('rounded-full px-2 py-0.5 text-[10px]', messages[g.node] === 'delivered' ? 'bg-emerald-50 text-emerald-700' : messages[g.node] === 'failed' ? 'bg-red-50 text-red-700' : 'bg-slate-100 text-slate-600')}>{MESSAGE[messages[g.node]]}</span>}
              </p>
              <ul className="mt-1 space-y-1">
                {g.events.filter((e) => e.event !== 'entered' || i === 0 || g.events.length === 1).map((e, k) => {
                  const d = describeEvent(e);
                  return (
                    <li key={k} className="flex items-start gap-2 text-[11px] text-slate-600">
                      <span className={cn('mt-1 h-1.5 w-1.5 shrink-0 rounded-full', DOT[d.tone])} />
                      <span className="min-w-0 flex-1 break-words">{d.text}</span>
                      {e.at && <time dateTime={e.at} className="shrink-0 tabular-nums text-slate-400">{when(e.at)}</time>}
                    </li>
                  );
                })}
              </ul>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

export function VisitSummary({ v }: { v: JourneyVisit }) {
  return (
    <div className="mb-4 space-y-1 rounded-xl border border-slate-200 bg-slate-50/60 p-3 text-xs text-slate-600">
      <p className="flex items-center gap-2"><VisitBadge status={v.status} />{v.goal_reached_at && <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold text-indigo-700">Goal reached</span>}<span className="text-slate-500">Version {v.version_no}</span></p>
      <p>{whereNow(v)}</p>
      <p className="text-slate-500">Entered {when(v.entered_at)}{v.completed_at ? `, ended ${when(v.completed_at)}` : ''}</p>
    </div>
  );
}

/** One person's path, step by step. */
export function VisitDrawer({ instanceId, name, onClose, onRemove }: { instanceId: string; name: string; onClose: () => void; onRemove?: () => void }) {
  const q = useQuery({ queryKey: ['journey-visit', instanceId], queryFn: () => fetchVisit(instanceId), refetchInterval: 20_000, retry: false });
  useEffect(() => {
    const f = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', f);
    return () => document.removeEventListener('keydown', f);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/30" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside role="dialog" aria-modal="true" aria-label={`Path of ${name}`} className="flex h-full w-full max-w-md flex-col bg-white shadow-2xl">
        <header className="flex items-center gap-3 border-b border-slate-100 px-5 py-4">
          <div className="min-w-0 flex-1"><h2 className="truncate text-sm font-semibold text-slate-900">{name}</h2>{q.data && <Link to={`/customers/${q.data.customer_id}`} className="text-xs font-medium text-indigo-600 hover:underline">Open the customer's page</Link>}</div>
          <button type="button" autoFocus onClick={onClose} aria-label="Close" className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"><X className="h-4 w-4" /></button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto p-5">
          {q.isLoading ? <p className="flex items-center gap-2 text-xs text-slate-500"><Loader2 className="h-4 w-4 animate-spin" /> Loading the path…</p>
            : q.error ? <p role="alert" className="text-xs text-red-700">{q.error.message}</p>
            : q.data && <><VisitSummary v={q.data} /><PathTimeline history={q.data.history} messages={q.data.messages} /></>}
        </div>
        {onRemove && q.data && visitStatus(q.data.status) === VISIT_STATUS.inside && (
          <footer className="border-t border-slate-100 px-5 py-3"><button type="button" onClick={onRemove} className="text-xs font-medium text-red-600 hover:text-red-800">Take this person out of the journey</button></footer>
        )}
      </aside>
    </div>
  );
}
