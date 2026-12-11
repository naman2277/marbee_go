import { useQuery } from '@tanstack/react-query';
import { TrendingDown, TrendingUp, UserMinus, UserPlus } from 'lucide-react';
import { fetchAudienceGrowth } from '@/lib/audiences';
import { growthChange } from '@/lib/audience-growth';
import { cn } from '@/lib/utils';

const fmtDay = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

function Change({ label, change }: { label: string; change: { abs: number; pct: number | null } | null }) {
  const tone = !change || change.abs === 0 ? 'text-slate-500' : change.abs > 0 ? 'text-emerald-600' : 'text-rose-600';
  return (
    <div>
      <p className="text-[10px] font-medium text-slate-400">{label}</p>
      <p className={cn('text-sm font-semibold tabular-nums', tone)}>
        {!change ? '—' : `${change.abs > 0 ? '+' : ''}${change.abs.toLocaleString()}`}
        {change?.pct != null && change.abs !== 0 && <span className="ml-1 text-[11px] font-medium">({change.pct > 0 ? '+' : ''}{change.pct}%)</span>}
      </p>
    </div>
  );
}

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
  const h = 64;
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

  return (
    <div className="min-w-0 flex-1 rounded-2xl border border-slate-100 bg-white p-4 lg:max-w-md">
      <div className="flex items-center justify-between">
        <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Growth · last 30 days</span>
        {c30 && c30.abs !== 0 && (
          <span className={cn('inline-flex items-center gap-1 text-xs font-semibold', up ? 'text-emerald-600' : 'text-rose-600')}>
            {up ? <TrendingUp className="h-3.5 w-3.5" /> : <TrendingDown className="h-3.5 w-3.5" />}
            {up ? 'Growing' : 'Shrinking'}
          </span>
        )}
      </div>

      {isLoading ? (
        <div className="mt-3 h-16 animate-pulse rounded-lg bg-slate-50" />
      ) : pts.length < 2 ? (
        <p className="mt-3 rounded-lg bg-slate-50 px-3 py-5 text-center text-xs text-slate-400">
          Growth shows after refreshes on two different days.
        </p>
      ) : (
        <div className="mt-2">
          <svg viewBox={`0 0 ${w} ${h}`} className={cn('h-16 w-full', tone)} preserveAspectRatio="none" role="img"
            aria-label={`Size went from ${pts[0].count} to ${pts[pts.length - 1].count}`}>
            <path d={`${line} L${w},${h} L0,${h} Z`} fill="currentColor" opacity={0.08} />
            <path d={line} fill="none" stroke="currentColor" strokeWidth={1.8} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
          </svg>
          <div className="mt-0.5 flex justify-between text-[10px] text-slate-400">
            <span>{fmtDay(pts[0].day)} · {pts[0].count.toLocaleString()}</span>
            <span>{fmtDay(pts[pts.length - 1].day)} · {pts[pts.length - 1].count.toLocaleString()}</span>
          </div>
        </div>
      )}

      <div className="mt-3 grid grid-cols-3 gap-3 border-t border-slate-100 pt-3">
        <Change label="Last 7 days" change={c7} />
        <Change label="Last 30 days" change={c30} />
        <div>
          <p className="text-[10px] font-medium text-slate-400">Peak · low</p>
          <p className="text-sm font-semibold tabular-nums text-slate-700">{pts.length ? `${max.toLocaleString()} · ${min.toLocaleString()}` : '—'}</p>
        </div>
        <div>
          <p className="flex items-center gap-1 text-[10px] font-medium text-slate-400"><UserPlus className="h-3 w-3" /> Joined</p>
          <p className="text-sm font-semibold tabular-nums text-emerald-600">+{(data?.joined ?? 0).toLocaleString()}</p>
        </div>
        <div>
          <p className="flex items-center gap-1 text-[10px] font-medium text-slate-400"><UserMinus className="h-3 w-3" /> Left</p>
          <p className="text-sm font-semibold tabular-nums text-rose-600">−{(data?.left ?? 0).toLocaleString()}</p>
        </div>
        <div>
          <p className="text-[10px] font-medium text-slate-400">Refreshes</p>
          <p className="text-sm font-semibold tabular-nums text-slate-700">{(data?.refreshes ?? 0).toLocaleString()}</p>
        </div>
      </div>
    </div>
  );
}
