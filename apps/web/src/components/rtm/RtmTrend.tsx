// Event traffic trend lines for the RTM console: one small line per event (Events cards, Overview "By event").
// Data: rtm_event_trends (hourly or daily buckets, sparse) — gaps are filled with zero here.
import { useId, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { cn } from '@/lib/utils';
import { fmtNum, type EventTrend, type RtmApi, type TrendPoint } from '@/lib/rtm-console';

export type TrendRange = '24h' | '7d' | '30d';
export const TREND_RANGES: { key: TrendRange; label: string; hint: string }[] = [
  { key: '24h', label: '24 hours', hint: 'hourly' },
  { key: '7d', label: '7 days', hint: 'daily' },
  { key: '30d', label: '30 days', hint: 'daily' },
];
const HOURS: Record<TrendRange, number> = { '24h': 24, '7d': 24 * 7, '30d': 24 * 30 };
export const bucketOf = (r: TrendRange): 'hour' | 'day' => (r === '24h' ? 'hour' : 'day');

export function trendWindow(range: TrendRange, now = new Date()) {
  const to = new Date(now);
  const from = new Date(now.getTime() - HOURS[range] * 3_600_000);
  if (bucketOf(range) === 'hour') from.setMinutes(0, 0, 0); else from.setHours(0, 0, 0, 0);
  return { from: from.toISOString(), to: to.toISOString() };
}

/** All events' trends for a range, keyed by event name. The window is recomputed on every fetch so it keeps moving. */
export function useEventTrends(api: RtmApi, qk: readonly unknown[], range: TrendRange, eventName?: string | null) {
  return useQuery({
    queryKey: [...qk, 'trends', range, eventName ?? null],
    queryFn: () => { const w = trendWindow(range); return api.trends(w.from, w.to, bucketOf(range), eventName ?? null).then((rows) => ({ ...w, rows })); },
    refetchInterval: 60_000,
  });
}

export type FilledPoint = { t: string; received: number; rejected: number; delivered: number; failed: number };

/** Dense series from sparse points: one bucket per hour/day between from and to. */
export function fillTrend(points: TrendPoint[] | undefined, from: string, to: string, bucket: 'hour' | 'day'): FilledPoint[] {
  const byT = new Map((points ?? []).map((p) => [new Date(p.t).getTime(), p]));
  const out: FilledPoint[] = [];
  const cur = new Date(from);
  if (bucket === 'hour') cur.setMinutes(0, 0, 0); else cur.setHours(0, 0, 0, 0);
  const end = new Date(to).getTime();
  for (let guard = 0; cur.getTime() <= end && guard < 2000; guard += 1) {
    const p = byT.get(cur.getTime());
    out.push({ t: cur.toISOString(), received: Number(p?.received ?? 0), rejected: Number(p?.rejected ?? 0), delivered: Number(p?.delivered ?? 0), failed: Number(p?.failed ?? 0) });
    if (bucket === 'hour') cur.setHours(cur.getHours() + 1); else cur.setDate(cur.getDate() + 1);
  }
  return out;
}

export const bucketLabel = (iso: string, bucket: 'hour' | 'day') => new Date(iso).toLocaleString(undefined, bucket === 'hour'
  ? { day: 'numeric', month: 'short', hour: 'numeric' } : { weekday: 'short', day: 'numeric', month: 'short' });

/**
 * Small trend line of events received per bucket, with a hover readout. Single series → no legend; the caller
 * names it. Thin 2px line, light area, recessive baseline; colour via `className` (text-*).
 */
export function Sparkline({ data, bucket, width = 140, height = 36, className, label }: {
  data: FilledPoint[]; bucket: 'hour' | 'day'; width?: number; height?: number; className?: string; label: string;
}) {
  const gid = useId();
  const [hover, setHover] = useState<number | null>(null);
  const { path, area, max } = useMemo(() => {
    const max = Math.max(1, ...data.map((d) => d.received));
    const n = Math.max(1, data.length - 1);
    const x = (i: number) => (i / n) * (width - 4) + 2;
    const y = (v: number) => height - 3 - (v / max) * (height - 8);
    const pts = data.map((d, i) => `${x(i).toFixed(1)},${y(d.received).toFixed(1)}`);
    return { path: pts.length ? `M${pts.join('L')}` : '', area: pts.length ? `M2,${height - 3}L${pts.join('L')}L${width - 2},${height - 3}Z` : '', max };
  }, [data, width, height]);
  const total = data.reduce((s, d) => s + d.received, 0);
  const h = hover !== null ? data[hover] : null;
  const step = data.length > 1 ? (width - 4) / (data.length - 1) : width;
  return (
    <div className={cn('relative inline-block text-brand-600', className)} style={{ width, height }} onMouseLeave={() => setHover(null)}>
      <svg width={width} height={height} role="img" aria-label={`${label}: ${fmtNum(total)} events, peak ${fmtNum(max)} per ${bucket}`}>
        <defs><linearGradient id={gid} x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor="currentColor" stopOpacity="0.18" /><stop offset="1" stopColor="currentColor" stopOpacity="0" /></linearGradient></defs>
        <line x1="2" x2={width - 2} y1={height - 3} y2={height - 3} stroke="#e2e8f0" strokeWidth="1" />
        {total > 0 && <path d={area} fill={`url(#${gid})`} />}
        {total > 0 && <path d={path} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />}
        {h && hover !== null && (
          <circle cx={(hover / Math.max(1, data.length - 1)) * (width - 4) + 2} cy={height - 3 - (h.received / max) * (height - 8)} r="3" fill="currentColor" stroke="white" strokeWidth="2" />
        )}
        {data.map((d, i) => (
          <rect key={d.t} x={Math.max(0, (i / Math.max(1, data.length - 1)) * (width - 4) + 2 - step / 2)} y="0" width={Math.max(step, 4)} height={height}
            fill="transparent" onMouseEnter={() => setHover(i)} />
        ))}
      </svg>
      {h && (
        <div className="pointer-events-none absolute bottom-full right-0 z-20 mb-1 whitespace-nowrap rounded-md bg-slate-900 px-2 py-1 text-[11px] text-white shadow-lg">
          <span className="text-slate-300">{bucketLabel(h.t, bucket)}</span> · <b>{fmtNum(h.received)}</b> received
          {h.failed > 0 && <> · <span className="text-red-300">{fmtNum(h.failed)} failed</span></>}
        </div>
      )}
    </div>
  );
}

export function RangeSwitch({ value, onChange, size = 'sm' }: { value: TrendRange; onChange: (r: TrendRange) => void; size?: 'sm' | 'xs' }) {
  return (
    <div role="group" aria-label="Trend range" className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5">
      {TREND_RANGES.map((r) => (
        <button key={r.key} type="button" aria-pressed={value === r.key} onClick={() => onChange(r.key)} title={`${r.label}, ${r.hint}`}
          className={cn('rounded-md font-medium', size === 'xs' ? 'px-2 py-0.5 text-[11px]' : 'px-2.5 py-1 text-xs',
            value === r.key ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-50')}>{r.label}</button>
      ))}
    </div>
  );
}

export const trendFor = (rows: EventTrend[] | undefined, name: string) => rows?.find((r) => r.event_name === name);
