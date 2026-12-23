import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Download, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui';
import { DailyBars, FunnelBars, KpiCard, SectionCard } from '@/components/campaigns/CampaignUi';
import { JourneyMap, usePublishedCanvas } from '@/components/journeys/studio/JourneyMap';
import { StateBadge } from '@/components/journeys/studio/JourneyStudio';
import { useAuth } from '@/contexts/AuthContext';
import { setBreadcrumbOverride } from '@/lib/breadcrumb-override';
import { fetchJourneyDetail, journeyType, resolveJourneyVersion } from '@/lib/journeys';
import { fetchJourneyReport, fetchJourneyStats, readCanvas, reportCsv, reportSteps, spanText, stepDef, when, type JourneyReport, type ReportStep } from '@/lib/journey-engine';

const PERIODS: [number, string][] = [[7, 'Last 7 days'], [30, 'Last 30 days'], [90, 'Last 90 days'], [365, 'Last 12 months']];
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 1000) / 10}%` : '—');
const num = (n?: number | null) => (n ?? 0).toLocaleString();
type Metric = 'entered' | 'completed' | 'left' | 'goal' | 'delivered' | 'clicked';
const METRICS: [Metric, string, string][] = [['entered', 'Entered', 'bg-indigo-500'], ['completed', 'Completed', 'bg-emerald-500'], ['left', 'Left early or failed', 'bg-slate-400'], ['goal', 'Reached the goal', 'bg-violet-500'], ['delivered', 'Messages delivered', 'bg-emerald-500'], ['clicked', 'Messages clicked', 'bg-sky-500']];

function Table({ head, rows, empty, min = 560 }: { head: string[]; rows: ReactNode[][]; empty: string; min?: number }) {
  if (!rows.length) return <p className="text-xs text-slate-500">{empty}</p>;
  return (
    <div className="-mx-5 -my-5 overflow-x-auto"><table className="w-full text-xs" style={{ minWidth: min }}>
      <thead><tr className="border-b border-slate-100 bg-slate-50/70 text-[10px] font-semibold uppercase tracking-wider text-slate-500">{head.map((h, i) => <th key={h} className={`px-3 py-2.5 first:pl-5 last:pr-5 ${i ? 'text-right' : 'text-left'}`}>{h}</th>)}</tr></thead>
      <tbody className="divide-y divide-slate-100">{rows.map((r, i) => <tr key={i} className="hover:bg-indigo-50/40">{r.map((c, k) => <td key={k} className={`px-3 py-2 first:pl-5 last:pr-5 ${k ? 'text-right tabular-nums text-slate-600' : 'font-medium text-slate-800'}`}>{c}</td>)}</tr>)}</tbody>
    </table></div>
  );
}
function StepName({ s }: { s: ReportStep }) {
  const D = stepDef(s.type);
  return <span className="flex items-center gap-2"><D.icon className="h-3.5 w-3.5 shrink-0" style={{ color: D.tint }} /><span>{s.label}{s.old && <span className="ml-1.5 text-[10px] font-normal text-slate-500">older version</span>}</span></span>;
}

export function JourneyReportPage() {
  const { id = '' } = useParams();
  const { tenantId, environment } = useAuth();
  const navigate = useNavigate();
  const [days, setDays] = useState(30);
  const [metric, setMetric] = useState<Metric>('entered');
  const q = useQuery({ queryKey: ['journey', id, tenantId, environment], queryFn: () => fetchJourneyDetail(id, tenantId, environment), enabled: Boolean(id && tenantId) });
  const statsQ = useQuery({ queryKey: ['journey-stats', id], queryFn: () => fetchJourneyStats(id), refetchInterval: 15_000, retry: false, enabled: Boolean(q.data) });
  const rq = useQuery({ queryKey: ['journey-report', id, days], queryFn: () => fetchJourneyReport(id, days), staleTime: 60_000, retry: false, enabled: Boolean(q.data), placeholderData: (old) => old });
  const s = statsQ.data, r = rq.data, name = q.data?.name;
  const published = usePublishedCanvas(id, s?.version_no);
  useEffect(() => {
    if (name) setBreadcrumbOverride({ path: `/journeys/${id}/report`, crumbs: [{ label: 'Journeys', path: '/journeys' }, { label: name, path: `/journeys/${id}` }, { label: 'Report' }] });
    return () => setBreadcrumbOverride(null);
  }, [id, name]);
  const draft = useMemo(() => readCanvas(resolveJourneyVersion(q.data)?.canvas_json), [q.data]);
  const steps = useMemo(() => reportSteps(published.data ? readCanvas(published.data).nodes : draft.nodes, s, r), [published.data, draft, s, r]);
  const people = useCallback((step: string) => navigate(`/journeys/${id}?tab=customers&status=inside&step=${encodeURIComponent(step)}`), [navigate, id]);

  if (q.isLoading) return <p className="py-16 text-center text-sm text-slate-500">Loading the report…</p>;
  if (q.error || !q.data || journeyType(q.data) !== 'flow') return <div className="space-y-2 py-16 text-center text-sm text-slate-600"><p role="alert">{q.error?.message ?? 'This journey does not exist or you do not have access.'}</p><Link to="/journeys" className="font-medium text-indigo-600 hover:underline">Back to Journeys</Link></div>;
  const error = rq.error ?? statsQ.error;
  const download = () => {
    if (!r || !s) return;
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['\uFEFF', reportCsv(name ?? '', steps, r)], { type: 'text/csv' }));
    a.download = `${(name ?? 'journey').replace(/[^\p{L}\p{N}]+/gu, '-').toLowerCase()}-report.csv`; a.click(); URL.revokeObjectURL(a.href);
  };
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link to={`/journeys/${id}`} className="mb-1 inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:underline"><ArrowLeft className="h-3.5 w-3.5" />Back to the journey</Link>
          <h1 className="flex flex-wrap items-center gap-2.5 text-2xl font-extrabold tracking-tight text-slate-900">{name} report{s && <StateBadge state={s.state} />}</h1>
        </div>
        <div className="flex items-center gap-2">
          <select aria-label="Period" value={days} onChange={(e) => setDays(Number(e.target.value))} className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs font-medium text-slate-700 focus:border-indigo-400 focus:outline-none">{PERIODS.map(([d, l]) => <option key={d} value={d}>{l}</option>)}</select>
          <Button variant="secondary" className="text-xs" disabled={rq.isFetching} onClick={() => { void rq.refetch(); void statsQ.refetch(); }}><RefreshCw className={`mr-1.5 h-4 w-4 ${rq.isFetching ? 'animate-spin' : ''}`} />Refresh</Button>
          <Button variant="secondary" className="text-xs" disabled={!r?.people || !s} onClick={download}><Download className="mr-1.5 h-4 w-4" />Download CSV</Button>
        </div>
      </div>
      {error && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-xs font-medium text-red-700">{error.message}</p>}
      {!error && (!r || !s) ? <p className="py-12 text-center text-sm text-slate-500">Working out the report…</p>
        : r?.people && s?.totals ? <Body r={r} steps={steps} metric={metric} setMetric={setMetric} map={<JourneyMap journeyId={id} name={name ?? 'Journey'} stats={s} draft={draft} tenantId={tenantId} environment={environment} onPeople={people} />} inside={s.totals.inside} onPeople={people} />
        : !error && <SectionCard><p className="py-8 text-center text-sm text-slate-500">The report fills once the journey is published and people enter.</p></SectionCard>}
    </div>
  );
}

function Body({ r, steps, metric, setMetric, map, inside, onPeople }: { r: JourneyReport; steps: ReportStep[]; metric: Metric; setMetric: (m: Metric) => void; map: ReactNode; inside: number; onPeople: (id: string) => void }) {
  const p = r.people!, label = (id: string) => steps.find((s) => s.id === id) ?? { id, label: 'Removed step', type: '', old: true } as ReportStep;
  const days = r.daily.map((d) => ({ date: d.day, value: metric === 'delivered' || metric === 'clicked' ? r.message_days[d.day]?.[metric] ?? 0 : d[metric] }));
  const pushes = steps.filter((s) => s.type === 'send_web_push'), now = steps.filter((s) => r.now[s.id]), calls = steps.filter((s) => r.calls[s.id]);
  const forks = steps.filter((s) => r.paths.some((x) => x.node === s.id));
  const M = METRICS.find(([k]) => k === metric)!;
  const sampled = r.sample < p.entered ? ` Based on the newest ${num(r.sample)} people.` : '';
  const best = Math.max(...r.click_hours);
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <KpiCard group="In this period" label="Entered" value={p.entered} hint={p.anonymous ? `${num(p.anonymous)} anonymous` : undefined} />
        <KpiCard group="Of these" label="Still inside" value={p.inside} tone="amber" hint={pct(p.inside, p.entered)} />
        <KpiCard group="Of these" label="Completed" value={p.completed} tone="emerald" hint={pct(p.completed, p.entered)} />
        <KpiCard group="Of these" label="Left early or failed" value={p.exited + p.failed} tone={p.failed ? 'red' : 'slate'} hint={p.failed ? `${num(p.failed)} failed` : pct(p.exited, p.entered)} />
        <KpiCard group="Of these" label="Reached the goal" value={p.goal} tone="indigo" hint={r.duration.goal_median != null ? `usually after ${spanText(r.duration.goal_median)}` : pct(p.goal, p.entered)} />
        <KpiCard group="Time" label="Usual visit" value={spanText(r.duration.median)} hint={r.duration.p90 != null ? `9 of 10 within ${spanText(r.duration.p90)}` : 'nobody completed yet'} />
      </div>

      <SectionCard title="Day by day" action={<select aria-label="What to show per day" value={metric} onChange={(e) => setMetric(e.target.value as Metric)} className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700">{METRICS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>}>
        <DailyBars days={days} color={M[2]} />
        <div className="mt-1.5 flex justify-between text-[10px] text-slate-500"><span>{days[0]?.date}</span><span>Highest day: {num(Math.max(0, ...days.map((d) => d.value)))}. Total: {num(days.reduce((a, d) => a + d.value, 0))}</span><span>{days.at(-1)?.date}</span></div>
        {metric !== 'delivered' && metric !== 'clicked' && metric !== 'entered' && <p className="mt-2 text-[11px] text-slate-500">Shown on the day the person entered.</p>}
      </SectionCard>

      <SectionCard title="The journey now" action={<span className="text-xs text-slate-500">{num(inside)} people inside. Choose a step to see who.</span>}><div className="-mx-5 -my-5 overflow-hidden rounded-b-2xl">{map}</div></SectionCard>

      <SectionCard title="Where people are now">
        <Table empty="Nobody is inside at this moment." head={['Step', 'People', 'Share', 'Due now', 'Within an hour', 'Within a day', 'Later', 'Trying again', 'Longest here since']} min={820}
          rows={now.map((s) => { const n = r.now[s.id]; return [<button type="button" onClick={() => onPeople(s.id)} className="hover:text-indigo-700"><StepName s={s} /></button>, num(n.n), pct(n.n, inside), num(n.due), num(n.hour), num(n.day), num(n.later), num(n.retrying), when(n.oldest)]; })} />
      </SectionCard>

      <SectionCard title="Every step" action={<span className="text-xs text-slate-500">Counts since the first publish. Times from this period.</span>}>
        <Table empty="No steps yet." head={['Step', 'Entered', 'Of all who entered', 'Passed', 'Here now', 'Left early', 'Failed', 'Usual time here', '9 of 10 within']} min={860}
          rows={steps.map((s) => [<StepName s={s} />, num(s.c?.entered), pct(s.c?.entered ?? 0, steps.find((x) => x.type === 'entry')?.c?.entered ?? 0), num(s.c?.passed), num(s.c?.waiting), num(s.c?.exited), <span className={s.c?.failed ? 'font-semibold text-red-700' : ''}>{num(s.c?.failed)}</span>, spanText(r.times[s.id]?.median), spanText(r.times[s.id]?.p90)])} />
      </SectionCard>

      {pushes.length > 0 && <SectionCard title="Web push messages" action={<span className="text-xs text-slate-500">Since the first publish</span>}>
        <Table empty="" head={['Message', 'Sent to', 'Delivered', 'Not delivered', 'Not sent', 'Clicked', 'Click rate']} min={720}
          rows={pushes.map((s) => [<span><StepName s={s} />{s.title && <span className="ml-5.5 block font-normal text-slate-500">{s.title}</span>}</span>, num(s.c?.queued), num(s.c?.delivered), num(s.c?.not_delivered), num(s.c?.skipped), num(s.c?.clicked), pct(s.c?.clicked ?? 0, s.c?.delivered ?? 0)])} />
      </SectionCard>}

      <div className="grid gap-5 lg:grid-cols-2">
        <SectionCard title="Clicks by hour of the day">
          {best > 0 ? <><DailyBars days={r.click_hours.map((v, h) => ({ date: `${String(h).padStart(2, '0')}:00`, value: v }))} color="bg-sky-500" /><div className="mt-1.5 flex justify-between text-[10px] text-slate-500"><span>00:00</span><span>06:00</span><span>12:00</span><span>18:00</span><span>23:00</span></div><p className="mt-2 text-[11px] text-slate-500">Most clicks at {String(r.click_hours.indexOf(best)).padStart(2, '0')}:00 ({r.timezone}).</p></> : <p className="text-xs text-slate-500">No clicks in this period.</p>}
        </SectionCard>
        <SectionCard title="Browsers">
          <Table min={320} empty="No messages delivered in this period." head={['Browser', 'Delivered', 'Clicked', 'Click rate']} rows={r.browsers.map((b) => [b.name, num(b.delivered), num(b.clicked), pct(b.clicked, b.delivered)])} />
        </SectionCard>
      </div>

      {forks.length > 0 && <SectionCard title="Which way people went" action={<span className="text-xs text-slate-500">In this period.{sampled}</span>}>
        <div className="grid gap-6 lg:grid-cols-2">{forks.map((s) => { const rows = r.paths.filter((x) => x.node === s.id), sum = rows.reduce((a, x) => a + x.n, 0); return (
          <div key={s.id}><div className="mb-2.5 text-xs font-semibold text-slate-800"><StepName s={s} /></div>
            <FunnelBars rows={rows.map((x) => ({ label: s.outs[x.out] ?? x.out.replace(/^cat:/, ''), value: x.n, color: 'bg-indigo-500' }))} />
            <p className="mt-2 text-[11px] text-slate-500">{rows.map((x) => `${s.outs[x.out] ?? x.out.replace(/^cat:/, '')}: ${pct(x.n, sum)} of people${x.goal ? `, ${pct(x.goal, x.n)} reached the goal` : ''}`).join('. ')}.</p></div>); })}</div>
      </SectionCard>}

      {calls.length > 0 && <SectionCard title="AI, webhooks and offers">
        <Table empty="" head={['Step', 'Calls', 'Worked', 'Failed', 'Waiting', 'Needed another try', 'Average time']} min={720}
          rows={calls.map((s) => { const c = r.calls[s.id]; return [<span><StepName s={s} />{c.last_error && <span className="ml-5.5 block font-normal text-red-700">{c.last_error}</span>}</span>, num(c.calls), num(c.done), num(c.failed), num(c.open), num(c.retried), spanText(c.seconds)]; })} />
      </SectionCard>}

      <SectionCard title="Why messages were not sent, and why people left or failed" action={<span className="text-xs text-slate-500">In this period.{sampled}</span>}>
        <Table empty="Nothing to report: every message was sent and nobody left early or failed." head={['Reason', 'What happened', 'Step', 'People']} rows={r.problems.map((x) => [x.why, { skipped: 'Message not sent', failed: 'Failed', retry: 'Tried again', exited: 'Left early', would_skip: 'Sent. Blocking would skip it' }[x.event] ?? x.event, label(x.node).label, num(x.n)])} />
      </SectionCard>

      <SectionCard title="Versions" action={<span className="text-xs text-slate-500">People who entered in this period</span>}>
        <Table empty="Nobody entered in this period." head={['Version', 'Entered', 'Still inside', 'Completed', 'Left early or failed', 'Reached the goal']} rows={r.versions.map((v) => [`Version ${v.version_no}`, num(v.entered), num(v.inside), `${num(v.completed)} (${pct(v.completed, v.entered)})`, `${num(v.left)} (${pct(v.left, v.entered)})`, `${num(v.goal)} (${pct(v.goal, v.entered)})`])} />
      </SectionCard>
      <p className="text-[11px] text-slate-500">Step details are kept for 90 days after a visit ends, so times, ways and reasons cover at most that long. AI and webhook calls are kept for 30 days. Times are in {r.timezone}.</p>
    </div>
  );
}
