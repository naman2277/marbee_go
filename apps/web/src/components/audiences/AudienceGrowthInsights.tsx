import { useQuery } from '@tanstack/react-query';
import { TrendingDown, TrendingUp } from 'lucide-react';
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

  const first = pts[0]?.count ?? 0;
  const last = pts[pts.length - 1]?.count ?? 0;
  const signed = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toLocaleString()}`;
  const chip = (label: string, value: string, cls = 'text-slate-700') => (
    <div className="flex items-baseline justify-between gap-3">
      <span className="text-[11px] text-slate-400">{label}</span>
      <span className={cn('text-xs font-semibold tabular-nums', cls)}>{value}</span>
    </div>
  );

  return (
    <div className="flex min-w-0 flex-1 items-center gap-5 rounded-2xl border border-slate-100 bg-white px-5 py-3">
      {/* Headline */}
      <div className="shrink-0">
        <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Growth · 30 days</p>
        {pts.length < 2 ? (
          <p className="mt-1 text-sm font-semibold text-slate-400">{isLoading ? '…' : 'Not enough data'}</p>
        ) : (
          <>
            <p className="mt-0.5 flex items-baseline gap-1.5">
              <span className={cn('text-xl font-bold tabular-nums', !c30 || c30.abs === 0 ? 'text-slate-700' : up ? 'text-emerald-600' : 'text-rose-600')}>
                {c30 ? signed(c30.abs) : '0'}
              </span>
              {c30?.pct != null && c30.abs !== 0 && (
                <span className={cn('inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-semibold', up ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700')}>
                  {up ? <TrendingUp className="h-3 w-3" /> : <TrendingDown className="h-3 w-3" />}
                  {c30.pct > 0 ? '+' : ''}{c30.pct}%
                </span>
              )}
            </p>
            <p className="text-[11px] text-slate-400">{first.toLocaleString()} → {last.toLocaleString()} members</p>
          </>
        )}
      </div>

      {/* Line */}
      <div className="hidden min-w-0 flex-1 sm:block">
        {pts.length < 2 ? (
          <p className="text-center text-[11px] text-slate-400">The line appears after refreshes on two different days.</p>
        ) : (
          <>
            <svg viewBox={`0 0 ${w} ${h}`} className={cn('h-10 w-full', tone)} preserveAspectRatio="none" role="img"
              aria-label={`Size went from ${first} to ${last}`}>
              <path d={`${line} L${w},${h} L0,${h} Z`} fill="currentColor" opacity={0.08} />
              <path d={line} fill="none" stroke="currentColor" strokeWidth={1.8} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
            </svg>
            <div className="flex justify-between text-[10px] text-slate-300">
              <span>{fmtDay(pts[0].day)}</span>
              <span>{fmtDay(pts[pts.length - 1].day)}</span>
            </div>
          </>
        )}
      </div>

      {/* Details */}
      <div className="w-36 shrink-0 space-y-0.5 border-l border-slate-100 pl-4">
        {chip('Last 7 days', c7 ? signed(c7.abs) : '—', !c7 || c7.abs === 0 ? 'text-slate-500' : c7.abs > 0 ? 'text-emerald-600' : 'text-rose-600')}
        {chip('Joined', `+${(data?.joined ?? 0).toLocaleString()}`, 'text-emerald-600')}
        {chip('Left', `−${(data?.left ?? 0).toLocaleString()}`, (data?.left ?? 0) ? 'text-rose-600' : 'text-slate-500')}
        {chip('Refreshes', (data?.refreshes ?? 0).toLocaleString())}
      </div>
    </div>
  );
}
