// RTM console → Dashboard. Every number comes from rtm_overview (hourly rollup kept in the same transaction
// as each state change), so the tiles equal the activity log (spec acceptance criterion 10).
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Ban, CheckCircle2, Inbox, Loader2, Send, XCircle } from 'lucide-react';
import { CHANNEL_LABEL, fmtNum, pct, type Overview } from '@/lib/rtm-console';
import { Empty, Kpi, Loading, Notice, Section, errMsg, type ScreenProps } from './RtmUi';

const RANGES = { '24h': 24, '7d': 24 * 7, '30d': 24 * 30 } as const;
type Range = keyof typeof RANGES;

export function RtmDashboard({ api, qk, onOpenEvents }: ScreenProps & { onOpenEvents: (filters: Record<string, string>) => void }) {
  const [range, setRange] = useState<Range>('24h');
  // Window start is recomputed on every refetch, so a dashboard left open keeps showing the last 24h / 7d / 30d.
  const q = useQuery({ queryKey: [...qk, 'overview', range], refetchInterval: 10_000, placeholderData: (p) => p,
    queryFn: async () => {
      const d = new Date(Date.now() - RANGES[range] * 3600_000); d.setMinutes(0, 0, 0); const from = d.toISOString();
      return { from, data: await api.overview(from) };
    } });

  if (q.isLoading) return <Loading />;
  if (q.error) return <Notice tone="error">{errMsg(q.error)}</Notice>;
  const { from, data: o } = q.data!;
  const m = o.messages;
  const attempted = m.queued;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-slate-500">Live — refreshes every 10 seconds{q.isFetching ? '…' : ''}.</p>
        <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5" role="group" aria-label="Time range">
          {(Object.keys(RANGES) as Range[]).map((r) => (
            <button key={r} type="button" onClick={() => setRange(r)} aria-pressed={range === r}
              className={`rounded-md px-3 py-1 text-xs font-semibold ${range === r ? 'bg-brand-600 text-white' : 'text-slate-600 hover:bg-slate-50'}`}>
              {r === '24h' ? 'Last 24 hours' : r === '7d' ? 'Last 7 days' : 'Last 30 days'}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Kpi label="Events accepted" value={fmtNum(o.totals.received)} icon={<Inbox className="h-3.5 w-3.5" />}
          hint={o.pending.events ? `${fmtNum(o.pending.events)} processing now` : 'all processed'} />
        <Kpi label="Events rejected" value={fmtNum(o.totals.rejected)} tone={o.totals.rejected ? 'warn' : 'default'} icon={<Ban className="h-3.5 w-3.5" />}
          hint="unknown event, bad payload, limits" />
        <Kpi label="Messages sent to channel" value={fmtNum(attempted)} icon={<Send className="h-3.5 w-3.5" />}
          hint={o.pending.messages ? `${fmtNum(o.pending.messages)} awaiting delivery report` : undefined} />
        <Kpi label="Delivered" value={fmtNum(m.delivered)} tone="good" icon={<CheckCircle2 className="h-3.5 w-3.5" />} hint={`${pct(m.delivered, attempted)} of sent`} />
        <Kpi label="Failed" value={fmtNum(m.failed)} tone={m.failed ? 'bad' : 'default'} icon={<XCircle className="h-3.5 w-3.5" />}
          hint={o.totals.dead_letter ? `${fmtNum(o.totals.dead_letter)} events dead-lettered` : undefined} />
        <Kpi label="Suppressed / skipped" value={`${fmtNum(m.suppressed)} / ${fmtNum(m.skipped)}`} icon={<AlertTriangle className="h-3.5 w-3.5" />}
          hint="consent, unsubscribes, conditions" />
      </div>

      <Section title={`Events received per ${range === '24h' ? 'hour' : range === '7d' ? '6 hours' : 'day'}`} subtitle="Accepted events (rejected ones are not counted). Hover a bar for the numbers.">
        <HourlyBars series={fillBuckets(o.series, from, range === '24h' ? 1 : range === '7d' ? 6 : 24)} />
      </Section>

      <div className="grid gap-5 lg:grid-cols-2">
        <Section title="By event" subtitle="Click a row to see its events in the Activity Log.">
          {o.by_event.length === 0 ? <Empty title="No events in this period" /> : (
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-slate-500"><th className="pb-2 font-medium">Event</th><th className="pb-2 text-right font-medium">Accepted</th>
                <th className="pb-2 text-right font-medium">Rejected</th><th className="pb-2 text-right font-medium">Delivered</th><th className="pb-2 text-right font-medium">Failed</th></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {o.by_event.map((e) => (
                  <tr key={e.event_name} className="cursor-pointer hover:bg-slate-50" onClick={() => onOpenEvents({ event_name: e.event_name })}>
                    <td className="py-2 font-mono text-xs text-slate-800">{e.event_name}</td>
                    <td className="py-2 text-right tabular-nums">{fmtNum(e.received)}</td>
                    <td className="py-2 text-right tabular-nums text-slate-600">{fmtNum(e.rejected)}</td>
                    <td className="py-2 text-right tabular-nums text-emerald-700">{fmtNum(e.delivered)}</td>
                    <td className="py-2 text-right tabular-nums text-red-700">{fmtNum(e.failed)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Section>
        <Section title="By channel" subtitle="Only Web Push sends from the RTM engine today.">
          {o.by_channel.length === 0 ? <Empty title="No messages in this period" /> : (
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-slate-500"><th className="pb-2 font-medium">Channel</th><th className="pb-2 text-right font-medium">Sent</th>
                <th className="pb-2 text-right font-medium">Delivered</th><th className="pb-2 text-right font-medium">Failed</th><th className="pb-2 text-right font-medium">Suppressed</th></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {o.by_channel.map((c) => (
                  <tr key={c.channel}>
                    <td className="py-2 font-medium text-slate-800">{CHANNEL_LABEL[c.channel] ?? c.channel}</td>
                    <td className="py-2 text-right tabular-nums">{fmtNum(c.queued)}</td>
                    <td className="py-2 text-right tabular-nums text-emerald-700">{fmtNum(c.delivered)} <span className="text-xs text-slate-500">({pct(c.delivered, c.queued)})</span></td>
                    <td className="py-2 text-right tabular-nums text-red-700">{fmtNum(c.failed)}</td>
                    <td className="py-2 text-right tabular-nums text-slate-600">{fmtNum(c.suppressed)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {o.pending.messages > 0 && <p className="mt-3 flex items-center gap-1.5 text-xs text-slate-500"><Loader2 className="h-3.5 w-3.5 animate-spin" />{fmtNum(o.pending.messages)} messages waiting for the push service’s report.</p>}
        </Section>
      </div>
    </div>
  );
}

/** Every bucket in the range (empty ones included), so the time axis is honest. Bucket = 1h / 6h / 1 day. */
function fillBuckets(series: Overview['series'], from: string, hours: number): Overview['series'] {
  const step = hours * 3600_000; const start = new Date(from).getTime(); const end = Date.now();
  const out: Overview['series'] = [];
  for (let t = start; t <= end; t += step) out.push({ hour: new Date(t).toISOString(), received: 0, rejected: 0, queued: 0, delivered: 0, failed: 0 });
  for (const r of series) {
    const i = Math.floor((new Date(r.hour).getTime() - start) / step); const b = out[i];
    if (!b) continue;
    b.received += r.received; b.rejected += r.rejected; b.queued += r.queued; b.delivered += r.delivered; b.failed += r.failed;
  }
  return out.some((b) => b.received || b.rejected) ? out : [];
}

/** Single-series bar chart (one hue, no legend — the section title names it), hover tooltip, table fallback via title. */
function HourlyBars({ series }: { series: Overview['series'] }) {
  const [hover, setHover] = useState<number | null>(null);
  if (series.length === 0) return <Empty title="No events yet">Send a test event from the Activity Log, or POST one to the API.</Empty>;
  const max = Math.max(1, ...series.map((s) => s.received));
  const W = 720; const H = 160; const gap = 2;
  const bw = Math.max(2, (W - gap * (series.length - 1)) / series.length);
  const h = hover !== null ? series[hover] : null;
  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${H + 18}`} className="h-48 w-full" role="img" aria-label={`Events received over time, peak ${max}`}>
        <line x1={0} x2={W} y1={H} y2={H} stroke="#e2e8f0" strokeWidth={1} />
        <text x={0} y={10} fontSize={10} fill="#64748b">{fmtNum(max)}</text>
        {series.map((s, i) => {
          const bh = Math.max(s.received ? 2 : 0, (s.received / max) * (H - 16));
          const x = i * (bw + gap);
          return (
            <g key={s.hour} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              <rect x={x} y={0} width={bw + gap} height={H} fill="transparent" />
              <rect x={x} y={H - bh} width={bw} height={bh} rx={Math.min(4, bw / 2)} className={hover === i ? 'fill-brand-700' : 'fill-brand-500'} />
            </g>
          );
        })}
        <text x={0} y={H + 14} fontSize={10} fill="#64748b">{new Date(series[0].hour).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit' })}</text>
        <text x={W} y={H + 14} fontSize={10} fill="#64748b" textAnchor="end">{new Date(series[series.length - 1].hour).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit' })}</text>
      </svg>
      {h && (
        <div className="pointer-events-none absolute right-2 top-0 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs shadow-lg">
          <p className="font-semibold text-slate-900">{new Date(h.hour).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</p>
          <p className="text-slate-700">Accepted <b className="tabular-nums">{fmtNum(h.received)}</b> · Rejected <b className="tabular-nums">{fmtNum(h.rejected)}</b></p>
          <p className="text-slate-700">Delivered <b className="tabular-nums">{fmtNum(h.delivered)}</b> · Failed <b className="tabular-nums">{fmtNum(h.failed)}</b></p>
        </div>
      )}
    </div>
  );
}
