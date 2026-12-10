// RTM console → Failed & Retry: what went wrong, grouped by reason, with bulk retry.
// Retry is safe: messages already handed to a channel are never sent twice (server-side idempotency).
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui';
import { CHANNEL_LABEL, ERROR_HELP, ERROR_TITLE, fmtNum, fmtTime, type EventFilters } from '@/lib/rtm-console';
import { Empty, ErrorCode, Loading, Notice, Section, StatusPill, errMsg, type ScreenProps } from './RtmUi';

const RETRYABLE = ['FAILED', 'PARTIAL', 'DEAD_LETTER'];

export function RtmFailed({ api, qk, can, onOpenEvent }: ScreenProps & { onOpenEvent: (id: string) => void }) {
  const qc = useQueryClient();
  const since = new Date(Date.now() - 7 * 86400_000).toISOString();
  const [code, setCode] = useState<string | null>(null);
  const summary = useQuery({ queryKey: [...qk, 'failures'], queryFn: () => api.failureSummary(since), refetchInterval: 15_000 });
  const filters: EventFilters = { failed_only: true, from: since, ...(code ? { error_code: code } : {}) };
  const list = useQuery({ queryKey: [...qk, 'events', 'failed', code], queryFn: () => api.events(filters, null, 200), refetchInterval: 15_000 });
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const retry = useMutation({
    mutationFn: (ids: string[]) => api.retry(ids),
    onSuccess: () => { setPicked(new Set()); void qc.invalidateQueries({ queryKey: qk }); },
  });
  const canRetry = can('journeys.publish');
  const retryable = (list.data ?? []).filter((r) => RETRYABLE.includes(r.status));

  if (summary.isLoading) return <Loading />;
  if (summary.error) return <Notice tone="error">{errMsg(summary.error)}</Notice>;
  const s = summary.data!;
  const reasons = new Map<string, number>();
  for (const e of s.events) if (e.error_code) reasons.set(e.error_code, (reasons.get(e.error_code) ?? 0) + e.count);
  // Cards count EVENTS once each (an event's error_code is its first failed message's code). Message-level counts,
  // including suppressions (a correct decision, not a failure), are shown below as information only.

  return (
    <div className="space-y-5">
      <Section title="What went wrong (last 7 days)" subtitle="Click a reason to filter the list below.">
        {reasons.size === 0 ? <Empty title="All good">Nothing needs your attention.</Empty> : (
          <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
            {[...reasons.entries()].sort((a, b) => b[1] - a[1]).map(([c, n]) => (
              <button key={c} type="button" onClick={() => setCode(code === c ? null : c)} aria-pressed={code === c}
                className={`rounded-lg border p-3 text-left ${code === c ? 'border-brand-500 bg-brand-50' : 'border-slate-200 hover:bg-slate-50'}`}>
                <div className="flex items-start justify-between gap-2"><p className="text-sm font-semibold text-slate-900">{ERROR_TITLE[c] ?? c}</p><span className="text-lg font-bold tabular-nums text-slate-900">{fmtNum(n)}</span></div>
                <p className="mt-1 text-xs text-slate-600">{ERROR_HELP[c] ?? ''}</p>
                <p className="mt-1.5 font-mono text-[10px] text-slate-400">{c}</p>
              </button>
            ))}
          </div>
        )}
        {s.messages.length > 0 && (
          <p className="mt-3 text-xs text-slate-500">Messages not sent (suppressed = unsubscribed, no consent or frequency limit — working as intended): {s.messages.map((m) => `${fmtNum(m.count)} ${m.status.toLowerCase()} on ${CHANNEL_LABEL[m.channel] ?? m.channel}${m.error_code ? ` (${m.error_code})` : ''}`).join(' · ')}</p>
        )}
      </Section>

      <Section title={code ? `Events with ${code}` : 'Events to look at'} subtitle="Failed sends can be retried safely — nobody gets a message twice. Refused events can’t: fix the cause, then ask the sender to resend."
        action={canRetry && retryable.length > 0 ? (
          <div className="flex gap-2">
            {picked.size > 0 && <Button size="sm" onClick={() => retry.mutate([...picked])} disabled={retry.isPending}><RotateCcw className="mr-1 h-4 w-4" />Retry {picked.size} selected</Button>}
            <Button size="sm" variant="secondary" onClick={() => retry.mutate(retryable.slice(0, 500).map((r) => r.id))} disabled={retry.isPending}>Retry all {fmtNum(Math.min(retryable.length, 500))} retryable</Button>
          </div>) : undefined}>
        {retry.isSuccess && <div className="mb-3"><Notice tone="success">{retry.data} event(s) queued for another try.</Notice></div>}
        {retry.error && <div className="mb-3"><Notice tone="error">{errMsg(retry.error)}</Notice></div>}
        {list.isLoading ? <Loading /> : (list.data ?? []).length === 0 ? <Empty title="No matching events" /> : (
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-slate-500"><tr><th className="w-8 pb-2" /><th className="pb-2 font-medium">Received</th><th className="pb-2 font-medium">Event</th><th className="pb-2 font-medium">Status</th><th className="pb-2 font-medium">Reason</th><th className="pb-2 text-right font-medium">Attempts</th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {(list.data ?? []).map((r) => {
                const can2 = canRetry && RETRYABLE.includes(r.status);
                const reason = r.error_code ?? r.dispatches.find((d) => d.error_code)?.error_code ?? null;
                return (
                  <tr key={r.id} className="hover:bg-slate-50">
                    <td className="py-2">{can2 && <input type="checkbox" aria-label={`Select ${r.external_event_id}`} checked={picked.has(r.id)}
                      onChange={(e) => { const n = new Set(picked); if (e.target.checked) n.add(r.id); else n.delete(r.id); setPicked(n); }} />}</td>
                    <td className="cursor-pointer whitespace-nowrap py-2 text-xs text-slate-600" onClick={() => onOpenEvent(r.id)}>{fmtTime(r.received_at)}</td>
                    <td className="cursor-pointer py-2" onClick={() => onOpenEvent(r.id)}><p className="font-mono text-xs font-semibold text-slate-900">{r.event_name}</p><p className="font-mono text-[11px] text-slate-500">{r.external_event_id}</p></td>
                    <td className="py-2"><StatusPill status={r.status} /></td>
                    <td className="py-2"><ErrorCode code={reason} /></td>
                    <td className="py-2 text-right tabular-nums text-slate-600">{r.attempts}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Section>
    </div>
  );
}
