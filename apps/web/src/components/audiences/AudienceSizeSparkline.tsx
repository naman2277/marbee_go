import { TrendingDown, TrendingUp } from 'lucide-react';
import { cn } from '@/lib/utils';

/** A small line of daily member counts with the change over the period ("+20%"). Nothing until 2+ days exist. */
export function AudienceSizeSparkline({ points, days = 30 }: { points?: number[]; days?: number }) {
  if (!points || points.length < 2) {
    return <span className="text-[10px] text-slate-300">No trend yet</span>;
  }
  const w = 88;
  const h = 28;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min || 1;
  const step = w / (points.length - 1);
  const xy = points.map((v, i) => [i * step, h - 3 - ((v - min) / span) * (h - 6)] as const);
  const line = xy.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const area = `${line} L${w},${h} L0,${h} Z`;
  const first = points[0];
  const last = points[points.length - 1];
  const up = last > first;
  const flat = last === first;
  const pct = first ? Math.round(((last - first) / first) * 100) : null;
  const tone = flat ? 'text-slate-400' : up ? 'text-emerald-600' : 'text-rose-600';
  const label = flat ? 'No change' : pct === null ? `+${last.toLocaleString()}` : `${up ? '+' : ''}${pct}%`;
  const Icon = up ? TrendingUp : TrendingDown;
  return (
    <div className="flex flex-col items-end gap-0.5" title={`${first.toLocaleString()} → ${last.toLocaleString()} over the last ${points.length} days with a refresh (up to ${days})`}>
      <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} className={tone} aria-hidden>
        <path d={area} fill="currentColor" opacity={0.08} />
        <path d={line} fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinejoin="round" strokeLinecap="round" />
        <circle cx={xy[xy.length - 1][0]} cy={xy[xy.length - 1][1]} r={2.2} fill="currentColor" />
      </svg>
      <span className={cn('inline-flex items-center gap-0.5 text-[10px] font-semibold tabular-nums', tone)}>
        {!flat && <Icon className="h-3 w-3" />}
        {label} <span className="font-normal text-slate-400">· {days}d</span>
      </span>
    </div>
  );
}
