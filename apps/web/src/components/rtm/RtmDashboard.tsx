// RTM console → Overview. A setup checklist until everything is connected, then four plain numbers, the
// volume chart and the busiest events. Every number comes from rtm_overview (hourly rollup kept in the same
// transaction as each state change), so it always equals the Activity list.
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, ChevronRight, Circle, Inbox, Send } from 'lucide-react';
import { Button } from '@/components/ui';
import { fmtNum, pct, type Overview } from '@/lib/rtm-console';
import { Empty, Kpi, Loading, Notice, Section, errMsg, type ScreenProps } from './RtmUi';

const RANGES = { '24h': 24, '7d': 24 * 7, '30d': 24 * 30 } as const;
type Range = keyof typeof RANGES;
type Go = (tab: 'activity' | 'events' | 'templates' | 'settings', opts?: { problems?: boolean; event_name?: string; test?: boolean }) => void;

export function RtmDashboard({ api, qk, can, onGo }: ScreenProps & { onGo: Go }) {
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
  const problems = m.failed + o.totals.rejected + o.totals.dead_letter;

  return (
    <div className="space-y-6">
      <SetupChecklist api={api} qk={qk} can={can} onGo={onGo} />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-2 text-sm text-slate-500"><span className="relative flex h-2 w-2"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" /><span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" /></span>Live</p>
        <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5" role="group" aria-label="Time range">
          {(Object.keys(RANGES) as Range[]).map((r) => (
            <button key={r} type="button" onClick={() => setRange(r)} aria-pressed={range === r}
              className={`rounded-md px-3 py-1 text-xs font-semibold ${range === r ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-50'}`}>
              {r === '24h' ? '24 hours' : r === '7d' ? '7 days' : '30 days'}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi label="Events received" value={fmtNum(o.totals.received)} icon={<Inbox className="h-3.5 w-3.5" />}
          hint={o.pending.events ? `${fmtNum(o.pending.events)} being processed` : 'from your systems'} />
        <Kpi label="Messages sent" value={fmtNum(m.queued)} icon={<Send className="h-3.5 w-3.5" />}
          hint={m.suppressed || m.skipped ? `${fmtNum(m.suppressed + m.skipped)} held back (opt-outs, conditions)` : 'to customers'} />
        <Kpi label="Delivered" value={pct(m.delivered, m.queued)} tone="good" icon={<CheckCircle2 className="h-3.5 w-3.5" />}
          hint={`${fmtNum(m.delivered)} of ${fmtNum(m.queued)} messages`} />
        <button type="button" onClick={() => onGo('activity', { problems: true })} className="text-left" aria-label="Open events that need attention">
          <Kpi label="Needs attention" value={fmtNum(problems)} tone={problems ? 'bad' : 'default'} icon={<AlertTriangle className="h-3.5 w-3.5" />}
            hint={problems ? 'Click to see what went wrong' : 'Nothing to fix'} />
        </button>
      </div>

      <Section title="Events over time" subtitle="Hover a bar to see the numbers.">
        <HourlyBars series={fillBuckets(o.series, from, range === '24h' ? 1 : range === '7d' ? 6 : 24)} />
      </Section>

      <Section title="Busiest events" subtitle="Click an event to see each one in Activity.">
        {o.by_event.length === 0 ? <Empty title="Nothing in this period" /> : (
          <ul className="divide-y divide-slate-100">
            {o.by_event.slice(0, 8).map((e) => {
              const bad = (e.failed ?? 0) + (e.rejected ?? 0);
              return (
                <li key={e.event_name}>
                  <button type="button" onClick={() => onGo('activity', { event_name: e.event_name })} className="flex w-full items-center gap-4 py-2.5 text-left hover:bg-slate-50">
                    <span className="min-w-0 flex-1 truncate font-mono text-xs text-slate-800">{e.event_name}</span>
                    <span className="w-24 text-right text-sm tabular-nums text-slate-900">{fmtNum(e.received)} <span className="text-xs text-slate-500">received</span></span>
                    <span className="w-24 text-right text-sm tabular-nums text-emerald-700">{fmtNum(e.delivered)} <span className="text-xs text-slate-500">delivered</span></span>
                    <span className={`w-20 text-right text-sm tabular-nums ${bad ? 'text-red-700' : 'text-slate-400'}`}>{bad ? `${fmtNum(bad)} issues` : 'no issues'}</span>
                    <ChevronRight className="h-4 w-4 text-slate-300" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </Section>
    </div>
  );
}

/** Six steps from nothing to a delivered message. Hidden once every step is done. */
function SetupChecklist({ api, qk, onGo }: ScreenProps & { onGo: Go }) {
  const events = useQuery({ queryKey: [...qk, 'event-types'], queryFn: () => api.eventTypes() });
  const templates = useQuery({ queryKey: [...qk, 'templates'], queryFn: () => api.templates() });
  const maps = useQuery({ queryKey: [...qk, 'mappings'], queryFn: () => api.mappings() });
  const sources = useQuery({ queryKey: [...qk, 'sources'], queryFn: () => api.sources() });
  const tested = useQuery({ queryKey: [...qk, 'events', 'any'], queryFn: () => api.events({}, null, 1) });
  if ([events, templates, maps, sources, tested].some((x) => x.isLoading || x.error)) return null;
  const steps: { done: boolean; title: string; text: string; action: string; go: () => void }[] = [
    { done: (events.data ?? []).length > 0, title: 'Add an event', text: 'Tell Marbee which events your systems will send.', action: 'Add event', go: () => onGo('events') },
    { done: (templates.data ?? []).length > 0, title: 'Write a message', text: 'Create the message customers receive, with personal details.', action: 'New template', go: () => onGo('templates') },
    { done: (templates.data ?? []).some((t) => t.approved_version), title: 'Get it approved', text: 'A second team member checks it before it can go out.', action: 'Open templates', go: () => onGo('templates') },
    { done: (maps.data ?? []).some((x) => x.status === 'active'), title: 'Connect message to event', text: 'Choose which messages each event sends.', action: 'Open events', go: () => onGo('events') },
    { done: (sources.data ?? []).some((s) => s.keys.some((k) => !k.revoked_at)), title: 'Create an API key', text: 'Give your developers a key to send events.', action: 'Get API key', go: () => onGo('settings') },
    { done: (tested.data ?? []).length > 0, title: 'Send a test event', text: 'See the whole journey before going live.', action: 'Send test', go: () => onGo('activity', { test: true }) },
  ];
  const doneCount = steps.filter((s) => s.done).length;
  if (doneCount === steps.length) return null;
  const next = steps.findIndex((s) => !s.done);
  return (
    <section className="rounded-2xl border border-brand-100 bg-gradient-to-br from-brand-50 to-white p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-base font-semibold text-slate-900">Get set up</h3>
        <p className="text-sm text-slate-600">{doneCount} of {steps.length} done</p>
      </div>
      <div className="mt-2 h-1.5 rounded-full bg-white"><div className="h-1.5 rounded-full bg-brand-500" style={{ width: `${(doneCount / steps.length) * 100}%` }} /></div>
      <ol className="mt-4 grid gap-2 md:grid-cols-2 xl:grid-cols-3">
        {steps.map((s, i) => (
          <li key={s.title} className={`flex items-start gap-3 rounded-xl border bg-white p-3 ${i === next ? 'border-brand-300 shadow-sm' : 'border-slate-200'}`}>
            {s.done ? <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" /> : <Circle className="mt-0.5 h-5 w-5 shrink-0 text-slate-300" />}
            <div className="min-w-0 flex-1">
              <p className={`text-sm font-semibold ${s.done ? 'text-slate-500 line-through' : 'text-slate-900'}`}>{i + 1}. {s.title}</p>
              {!s.done && <p className="mt-0.5 text-xs text-slate-500">{s.text}</p>}
              {i === next && <Button size="sm" className="mt-2" onClick={s.go}>{s.action}</Button>}
            </div>
          </li>
        ))}
      </ol>
    </section>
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
  if (series.length === 0) return <Empty title="No events yet">Send a test event to see it here.</Empty>;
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
