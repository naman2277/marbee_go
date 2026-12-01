import { useMemo, useState } from 'react';
import { AlertTriangle, Calendar, Globe2, Monitor, Radio, X } from 'lucide-react';
import type { WebAnalyticsMetrics } from '@/lib/web-analytics-types';
import { formatNumber } from '@/lib/utils';

/**
 * Web Analytics "Overview" tab: one filter row, six KPI tiles, one trend chart,
 * then ranked tables. Brand colour only for data marks (one series, one hue);
 * text stays in slate ink. Numbers come from lib/web-analytics-metrics.ts.
 */

export type DatePreset = 'today' | 'yesterday' | '7d' | '30d' | '90d' | 'custom';
export type TrendMetric = 'Pageviews' | 'Sessions' | 'Visitors';

type Props = {
  metrics: WebAnalyticsMetrics | null;
  loading: boolean;
  error: unknown;
  truncatedLimit: number | null;
  windowLabel: string;
  updatedAt: number;
  datePreset: DatePreset;
  onDatePreset: (p: DatePreset) => void;
  customFrom: string;
  customTo: string;
  onCustomFrom: (v: string) => void;
  onCustomTo: (v: string) => void;
  filterDevice: string;
  filterBrowser: string;
  filterSource: string;
  onFilterDevice: (v: string) => void;
  onFilterBrowser: (v: string) => void;
  onFilterSource: (v: string) => void;
  onClearFilters: () => void;
};

const PRESETS: { id: DatePreset; label: string }[] = [
  { id: 'today', label: 'Today' },
  { id: 'yesterday', label: 'Yesterday' },
  { id: '7d', label: '7D' },
  { id: '30d', label: '30D' },
  { id: '90d', label: '90D' },
  { id: 'custom', label: 'Custom' },
];

const selectCls = (active: boolean) =>
  `h-8 rounded-lg border px-2.5 text-xs font-medium focus:outline-hidden focus:ring-2 focus:ring-brand-500/30 ${
    active ? 'border-brand-500 bg-brand-50 text-brand-700' : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
  }`;

function formatDuration(sec: number) {
  if (!sec) return '0s';
  const m = Math.floor(sec / 60);
  return m ? `${m}m ${sec % 60}s` : `${sec}s`;
}

function Panel({ title, subtitle, action, children, className = '' }: {
  title: string; subtitle?: string; action?: React.ReactNode; children: React.ReactNode; className?: string;
}) {
  return (
    <section className={`rounded-xl border border-slate-200 bg-white ${className}`}>
      <header className="flex items-center justify-between gap-3 border-b border-slate-100 px-5 py-3.5">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
          {subtitle && <p className="text-xs text-slate-500">{subtitle}</p>}
        </div>
        {action}
      </header>
      <div className="p-5">{children}</div>
    </section>
  );
}

function Kpi({ label, value, hint, live }: { label: string; value: string; hint: string; live?: boolean }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white px-4 py-3.5">
      <p className="flex items-center gap-1.5 text-xs font-medium text-slate-500">
        {live && (
          <span className="relative flex h-2 w-2" aria-hidden>
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" />
            <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
          </span>
        )}
        {label}
      </p>
      <p className="mt-1.5 text-2xl font-semibold tabular-nums tracking-tight text-slate-900">{value}</p>
      <p className="mt-0.5 text-[11px] text-slate-400">{hint}</p>
    </div>
  );
}

/** Ranked rows with a single-hue share bar behind the label. */
function RankList({ rows, empty, unit }: {
  rows: { key: string; label: string; sub?: string; value: number; share: number; right?: string }[];
  empty: string;
  unit: string;
}) {
  if (!rows.length) return <p className="py-8 text-center text-xs text-slate-400">{empty}</p>;
  return (
    <ul className="space-y-1">
      {rows.map((r) => (
        <li key={r.key} className="group relative flex items-center justify-between gap-3 overflow-hidden rounded-lg px-3 py-2 text-sm hover:bg-slate-50" title={`${r.label}: ${formatNumber(r.value)} ${unit}`}>
          <span className="absolute inset-y-1 left-0 rounded-r-md bg-brand-50 group-hover:bg-brand-100" style={{ width: `${Math.max(2, Math.min(100, r.share))}%` }} aria-hidden />
          <span className="relative min-w-0">
            <span className="block truncate font-medium text-slate-800">{r.label}</span>
            {r.sub && <span className="block truncate text-[11px] text-slate-500">{r.sub}</span>}
          </span>
          <span className="relative shrink-0 text-right tabular-nums">
            <span className="font-semibold text-slate-900">{formatNumber(r.value)}</span>
            {r.right && <span className="ml-2 text-xs text-slate-500">{r.right}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}

function TrendChart({ data, metric }: { data: WebAnalyticsMetrics['timeSeries']; metric: TrendMetric }) {
  const [hover, setHover] = useState<number | null>(null);
  const key = metric === 'Pageviews' ? 'pageviews' : metric === 'Sessions' ? 'sessions' : 'visitors';
  const values = data.map((d) => d[key]);
  const max = Math.max(1, ...values);
  // Whole-number gridlines only: a halfway line appears when it is a whole number.
  const ticks = max % 2 === 0 ? [max, max / 2, 0] : [max, 0];
  const labelEvery = Math.max(1, Math.ceil(data.length / 8));
  if (!data.length) return <p className="py-16 text-center text-xs text-slate-400">No activity in this period.</p>;
  return (
    <div className="relative">
      <div className="flex gap-3">
        <div className="flex h-48 flex-col justify-between py-0.5 text-right text-[10px] tabular-nums text-slate-400" aria-hidden>
          {ticks.map((t, i) => <span key={i}>{formatNumber(t)}</span>)}
        </div>
        <div className="relative flex-1">
          <div className="pointer-events-none absolute inset-0 flex flex-col justify-between" aria-hidden>
            {ticks.map((_, i) => <div key={i} className="border-t border-slate-100" />)}
          </div>
          <div className="relative flex h-48 items-end gap-[2px]" role="img" aria-label={`${metric} over time`} onMouseLeave={() => setHover(null)}>
            {data.map((d, i) => (
              <div key={d.time} className="flex h-full flex-1 items-end justify-center" onMouseEnter={() => setHover(i)}>
                <div
                  className={`w-full max-w-[36px] rounded-t-[4px] transition-colors ${hover === i ? 'bg-brand-700' : 'bg-brand-500'}`}
                  style={{ height: values[i] ? `${Math.max(2, (values[i] / max) * 100)}%` : '0%' }}
                />
              </div>
            ))}
          </div>
          {hover !== null && (
            <div
              className="pointer-events-none absolute -top-2 z-10 -translate-x-1/2 -translate-y-full rounded-lg bg-slate-900 px-2.5 py-1.5 text-xs text-white shadow-lg"
              style={{ left: `${((hover + 0.5) / data.length) * 100}%` }}
            >
              <p className="font-medium">{data[hover].time}</p>
              <p className="tabular-nums text-slate-300">
                {formatNumber(data[hover].pageviews)} pageviews · {formatNumber(data[hover].sessions)} sessions · {formatNumber(data[hover].visitors)} visitors
              </p>
            </div>
          )}
          <div className="mt-2 flex gap-[2px] text-[10px] text-slate-400" aria-hidden>
            {data.map((d, i) => (
              <span key={d.time} className="flex-1 truncate text-center">{i % labelEvery === 0 ? d.time : ''}</span>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

export function WebAnalyticsOverview(p: Props) {
  const [metric, setMetric] = useState<TrendMetric>('Pageviews');
  const [geo, setGeo] = useState<'country' | 'state' | 'city'>('country');
  const m = p.metrics;
  const filters = [p.filterDevice, p.filterBrowser, p.filterSource].filter(Boolean).length;

  const geoRows = useMemo(() => {
    if (!m) return [];
    if (geo === 'country') return m.countries.slice(0, 8).map((c) => ({ key: c.code, label: c.name, value: c.visitors, share: c.percentage, right: `${c.percentage}%` }));
    if (geo === 'state') return m.regions.slice(0, 8).map((r) => ({ key: `${r.region}|${r.country}`, label: r.region, sub: r.country, value: r.visitors, share: r.percentage, right: `${r.percentage}%` }));
    return m.cities.slice(0, 8).map((c) => ({ key: `${c.city}|${c.country}`, label: c.city, sub: c.country, value: c.visitors, share: c.percentage, right: `${c.percentage}%` }));
  }, [m, geo]);

  const topPageViews = Math.max(1, ...(m?.topPages.map((x) => x.pageviews) ?? [1]));
  const topSourceSessions = Math.max(1, ...(m?.trafficSources.map((x) => x.sessions) ?? [1]));
  const dash = (v: string) => (p.loading && !m ? '—' : v);

  return (
    <div className="space-y-5">
      {/* Filter row: date range first, then dimensions */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center rounded-lg border border-slate-200 bg-white p-0.5" role="group" aria-label="Date range">
          {PRESETS.map((x) => (
            <button
              key={x.id}
              type="button"
              onClick={() => p.onDatePreset(x.id)}
              aria-pressed={p.datePreset === x.id}
              className={`h-7 rounded-md px-2.5 text-xs font-medium transition ${p.datePreset === x.id ? 'bg-brand-600 text-white' : 'text-slate-600 hover:bg-slate-100'}`}
            >
              {x.label}
            </button>
          ))}
        </div>
        {p.datePreset === 'custom' && (
          <div className="flex items-center gap-1.5">
            <input type="date" aria-label="From" value={p.customFrom} onChange={(e) => p.onCustomFrom(e.target.value)} className={selectCls(false)} />
            <span className="text-xs text-slate-400">to</span>
            <input type="date" aria-label="To" value={p.customTo} onChange={(e) => p.onCustomTo(e.target.value)} className={selectCls(false)} />
          </div>
        )}
        <span className="mx-1 hidden h-5 w-px bg-slate-200 sm:block" aria-hidden />
        <select aria-label="Device" value={p.filterDevice} onChange={(e) => p.onFilterDevice(e.target.value)} className={selectCls(!!p.filterDevice)}>
          <option value="">All devices</option>
          <option value="Desktop">Desktop</option>
          <option value="Mobile">Mobile</option>
          <option value="Tablet">Tablet</option>
        </select>
        <select aria-label="Browser" value={p.filterBrowser} onChange={(e) => p.onFilterBrowser(e.target.value)} className={selectCls(!!p.filterBrowser)}>
          <option value="">All browsers</option>
          <option value="Chrome">Chrome</option>
          <option value="Edge">Edge</option>
          <option value="Safari">Safari</option>
          <option value="Firefox">Firefox</option>
        </select>
        <select aria-label="Source" value={p.filterSource} onChange={(e) => p.onFilterSource(e.target.value)} className={selectCls(!!p.filterSource)}>
          <option value="">All sources</option>
          <option value="direct">Direct</option>
          <option value="organic">Organic search</option>
          <option value="social">Social</option>
          <option value="email">Email</option>
          <option value="referral">Referral</option>
        </select>
        {filters > 0 && (
          <button type="button" onClick={p.onClearFilters} className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-xs font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-800">
            <X className="h-3.5 w-3.5" /> Clear {filters} filter{filters > 1 ? 's' : ''}
          </button>
        )}
        <span className="ml-auto flex items-center gap-1.5 text-xs text-slate-500">
          <Calendar className="h-3.5 w-3.5 text-slate-400" />
          {p.windowLabel}
          {p.updatedAt ? <span className="text-slate-400">· updated {new Date(p.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span> : null}
        </span>
      </div>

      {!!p.error && (
        <div role="alert" className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          Could not load analytics: {p.error instanceof Error ? p.error.message : String(p.error)}
        </div>
      )}
      {p.truncatedLimit && (
        <div role="status" className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          This range has more than {formatNumber(p.truncatedLimit)} events, so these numbers use the most recent {formatNumber(p.truncatedLimit)}. Pick a shorter range for exact totals.
        </div>
      )}

      {/* KPI tiles */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Kpi live label="Active now" value={dash(formatNumber(m?.activeVisitorsNow ?? 0))} hint="Visitors in the last 5 min" />
        <Kpi label="Visitors" value={dash(formatNumber(m?.uniqueVisitors ?? 0))} hint={m ? `${m.newVsReturning.returningPercent}% returning` : 'Unique browsers'} />
        <Kpi label="Sessions" value={dash(formatNumber(m?.totalSessions ?? 0))} hint={m ? `${m.pagesPerSession} pages / session` : 'Visits'} />
        <Kpi label="Pageviews" value={dash(formatNumber(m?.totalPageviews ?? 0))} hint="Pages loaded" />
        <Kpi label="Avg. session" value={dash(formatDuration(m?.avgSessionDurationSec ?? 0))} hint="First to last event" />
        <Kpi label="Bounce rate" value={dash(`${m?.bounceRatePercent ?? 0}%`)} hint="Sessions with one page" />
      </div>

      {/* Trend */}
      <Panel
        title="Traffic over time"
        subtitle={p.windowLabel}
        action={
          <div className="flex rounded-lg border border-slate-200 p-0.5" role="group" aria-label="Chart metric">
            {(['Pageviews', 'Sessions', 'Visitors'] as TrendMetric[]).map((x) => (
              <button key={x} type="button" aria-pressed={metric === x} onClick={() => setMetric(x)}
                className={`h-7 rounded-md px-2.5 text-xs font-medium ${metric === x ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'}`}>
                {x}
              </button>
            ))}
          </div>
        }
      >
        <TrendChart data={m?.timeSeries ?? []} metric={metric} />
      </Panel>

      {/* Pages + sources */}
      <div className="grid gap-5 lg:grid-cols-2">
        <Panel title="Top pages" subtitle="Pageviews · bounce rate of sessions landing there">
          <RankList
            unit="pageviews"
            empty="No pageviews in this period."
            rows={(m?.topPages ?? []).map((x) => ({
              key: x.path, label: x.path, sub: `${formatNumber(x.uniqueVisitors)} visitors${x.avgTimeOnPageSec ? ` · ${formatDuration(x.avgTimeOnPageSec)} on page` : ''}`,
              value: x.pageviews, share: (x.pageviews / topPageViews) * 100, right: `${x.bounceRate}% bounce`,
            }))}
          />
        </Panel>
        <Panel title="Traffic sources" subtitle="Sessions · conversion rate">
          <RankList
            unit="sessions"
            empty="No visits in this period."
            rows={(m?.trafficSources ?? []).slice(0, 8).map((x) => ({
              key: x.source, label: x.source, sub: `${x.medium}${x.campaign !== '—' ? ` · ${x.campaign}` : ''}`,
              value: x.sessions, share: (x.sessions / topSourceSessions) * 100, right: `${x.conversionRate}% conv.`,
            }))}
          />
        </Panel>
      </div>

      {/* Audience */}
      <div className="grid gap-5 lg:grid-cols-3">
        <Panel title="Devices" subtitle="Share of sessions" action={<Monitor className="h-4 w-4 text-slate-400" />}>
          <RankList unit="sessions" empty="No sessions yet." rows={(m?.devices ?? []).map((d) => ({ key: d.name, label: d.name, value: d.count, share: d.percentage, right: `${d.percentage}%` }))} />
        </Panel>
        <Panel title="Browsers" subtitle="Share of sessions">
          <RankList unit="sessions" empty="No sessions yet." rows={(m?.browsers ?? []).slice(0, 6).map((d) => ({ key: d.name, label: d.name, value: d.count, share: d.percentage, right: `${d.percentage}%` }))} />
        </Panel>
        <Panel
          title="Locations"
          subtitle="Share of visitors"
          action={
            <div className="flex rounded-lg border border-slate-200 p-0.5" role="group" aria-label="Location level">
              {(['country', 'state', 'city'] as const).map((x) => (
                <button key={x} type="button" aria-pressed={geo === x} onClick={() => setGeo(x)}
                  className={`h-6 rounded-md px-2 text-[11px] font-medium capitalize ${geo === x ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'}`}>
                  {x}
                </button>
              ))}
            </div>
          }
        >
          <RankList unit="visitors" empty="No location data yet." rows={geoRows} />
        </Panel>
      </div>

      {/* Events + campaigns */}
      <div className="grid gap-5 lg:grid-cols-2">
        <Panel title="Events" subtitle="Custom events tracked by the SDK" action={<Radio className="h-4 w-4 text-slate-400" />}>
          {m?.customEvents.length ? (
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-slate-500">
                  <th className="pb-2 font-medium">Event</th>
                  <th className="pb-2 text-right font-medium">Count</th>
                  <th className="pb-2 text-right font-medium">Users</th>
                  <th className="pb-2 text-right font-medium">Last seen</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {m.customEvents.slice(0, 8).map((e) => (
                  <tr key={e.eventName}>
                    <td className="py-2 font-mono text-xs text-slate-800">{e.eventName}</td>
                    <td className="py-2 text-right tabular-nums text-slate-900">{formatNumber(e.count)}</td>
                    <td className="py-2 text-right tabular-nums text-slate-600">{formatNumber(e.uniqueUsers)}</td>
                    <td className="py-2 text-right text-xs text-slate-500">{new Date(e.lastFiredAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <p className="py-8 text-center text-xs text-slate-400">No custom events in this period.</p>}
        </Panel>
        <Panel title="UTM campaigns" subtitle="Sessions by campaign, source and medium" action={<Globe2 className="h-4 w-4 text-slate-400" />}>
          {m?.utmBreakdown.some((u) => u.campaign !== '—') ? (
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-slate-500">
                  <th className="pb-2 font-medium">Campaign</th>
                  <th className="pb-2 font-medium">Source / medium</th>
                  <th className="pb-2 text-right font-medium">Sessions</th>
                  <th className="pb-2 text-right font-medium">Bounce</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {m.utmBreakdown.filter((u) => u.campaign !== '—').slice(0, 8).map((u) => (
                  <tr key={`${u.campaign}|${u.source}|${u.medium}`}>
                    <td className="py-2 font-medium text-slate-800">{u.campaign}</td>
                    <td className="py-2 text-xs text-slate-500">{u.source} / {u.medium}</td>
                    <td className="py-2 text-right tabular-nums text-slate-900">{formatNumber(u.sessions)}</td>
                    <td className="py-2 text-right tabular-nums text-slate-600">{u.bounceRate}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <p className="py-8 text-center text-xs text-slate-400">No visits with a utm_campaign tag in this period.</p>}
        </Panel>
      </div>
    </div>
  );
}
