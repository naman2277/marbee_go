import type React from 'react';
import { useQuery } from '@tanstack/react-query';
import { TrendingDown, TrendingUp, UserMinus, UserPlus } from 'lucide-react';
import { fetchAudienceGrowth } from '@/lib/audiences';
import { growthChange } from '@/lib/audience-growth';
import { cn } from '@/lib/utils';

const fmtDay = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

/** Growth over the last 30 days: size line, 7 / 30-day change, joined / left, peak and low. */
export function AudienceGrowthInsights({ tenantId, environment, audienceId, refreshKey }: {
  tenantId: string;
  environment: string;
  audienceId: string;
  refreshKey?: string | null;
}) {
  const { data, isLoading } = useQuery({
    queryKey: ['audience-growth', audienceId, refreshKey],
    queryFn: () => fetchAudienceGrowth(tenantId, environment, audienceId, 30),
    enabled: Boolean(tenantId && audienceId),
    staleTime: 60_000,
  });
  const pts = data?.points ?? [];
  const w = 280;
  const h = 40;
  const counts = pts.map((p) => p.count);
  const min = counts.length ? Math.min(...counts) : 0;
  const max = counts.length ? Math.max(...counts) : 0;
  const span = max - min || 1;
  const xy = pts.map((p, i) => [pts.length > 1 ? (i / (pts.length - 1)) * w : w / 2, h - 4 - ((p.count - min) / span) * (h - 10)] as const);
  const line = xy.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const c30 = growthChange(pts, 30);
  const c7 = growthChange(pts, 7);
  const up = (c30?.abs ?? 0) >= 0;
  const tone = !c30 || c30.abs === 0 ? 'text-slate-400' : up ? 'text-emerald-500' : 'text-rose-500';

  const stat = (label: React.ReactNode, value: React.ReactNode, cls = 'text-slate-700') => (
    <div className="min-w-0">
      <p className="truncate text-[10px] font-medium text-slate-400">{label}</p>
      <p className={cn('text-[13px] font-semibold tabular-nums leading-tight', cls)}>{value}</p>
    </div>
  );
  const fmt = (c: { abs: number; pct: number | null } | null) =>
    !c ? '—' : `${c.abs > 0 ? '+' : ''}${c.abs.toLocaleString()}${c.pct != null && c.abs !== 0 ? ` (${c.pct > 0 ? '+' : ''}${c.pct}%)` : ''}`;
  const toneOf = (c: { abs: number } | null) => (!c || c.abs === 0 ? 'text-slate-500' : c.abs > 0 ? 'text-emerald-600' : 'text-rose-600');

  return (
    <div className="min-w-0 flex-1 rounded-2xl border border-slate-100 bg-white px-4 py-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Growth · last 30 days</span>
        {c30 && c30.abs !== 0 && (
          <span className={cn('inline-flex items-center gap-1 text-[11px] font-semibold', up ? 'text-emerald-600' : 'text-rose-600')}>
            {up ? <TrendingUp className="h-3.5 w-3.5" /> : <TrendingDown className="h-3.5 w-3.5" />}
            {up ? 'Growing' : 'Shrinking'}
          </span>
        )}
      </div>
      <div className="mt-2 flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="min-w-0 sm:flex-1">
          {isLoading ? (
            <div className="h-10 animate-pulse rounded-lg bg-slate-50" />
          ) : pts.length < 2 ? (
            <p className="flex h-10 items-center justify-center rounded-lg bg-slate-50 px-3 text-[11px] text-slate-400">
              Growth shows after refreshes on two different days.
            </p>
          ) : (
            <>
              <svg viewBox={`0 0 ${w} ${h}`} className={cn('h-10 w-full', tone)} preserveAspectRatio="none" role="img"
                aria-label={`Size went from ${pts[0].count} to ${pts[pts.length - 1].count}`}>
                <path d={`${line} L${w},${h} L0,${h} Z`} fill="currentColor" opacity={0.08} />
                <path d={line} fill="none" stroke="currentColor" strokeWidth={1.8} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
              </svg>
              <div className="flex justify-between text-[10px] text-slate-400">
                <span>{fmtDay(pts[0].day)} · {pts[0].count.toLocaleString()}</span>
                <span>{fmtDay(pts[pts.length - 1].day)} · {pts[pts.length - 1].count.toLocaleString()}</span>
              </div>
            </>
          )}
        </div>
        <div className="grid shrink-0 grid-cols-3 gap-x-5 gap-y-1.5 sm:border-l sm:border-slate-100 sm:pl-4">
          {stat('Last 7 days', fmt(c7), toneOf(c7))}
          {stat('Last 30 days', fmt(c30), toneOf(c30))}
          {stat('Peak · low', pts.length ? `${max.toLocaleString()} · ${min.toLocaleString()}` : '—')}
          {stat(<span className="inline-flex items-center gap-1"><UserPlus className="h-3 w-3" />Joined</span>, `+${(data?.joined ?? 0).toLocaleString()}`, 'text-emerald-600')}
          {stat(<span className="inline-flex items-center gap-1"><UserMinus className="h-3 w-3" />Left</span>, `−${(data?.left ?? 0).toLocaleString()}`, 'text-rose-600')}
          {stat('Refreshes', (data?.refreshes ?? 0).toLocaleString())}
        </div>
      </div>
    </div>
  );
}
