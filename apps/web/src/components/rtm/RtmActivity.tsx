// RTM console → Activity Log + Event Details (+ send a test event). Payloads are masked unless the member
// has customers.read (enforced in rtm_event_get, not here). 100 events per page (keyset pages), compact rows,
// condition filters (RtmActivityFilters).
import { useEffect, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, Circle, FlaskConical, Lock, RefreshCw, RotateCcw, Search, XCircle } from 'lucide-react';
import { Button } from '@/components/ui';
import { WebPushPreview } from '@/components/content-templates/channel-studio/WebPushPreview';
import { CHANNEL_LABEL, ERROR_HELP, fmtTime, type EventDetail, type EventFilters, type EventRow, type IngestResponse } from '@/lib/rtm-console';
import { cn } from '@/lib/utils';
import { RtmFailed } from './RtmFailed';
import { ConditionFilters, condCount } from './RtmActivityFilters';
import { CHANNEL_ICON } from './RtmEvents';
import { CopyButton, Drawer, Empty, ErrorCode, Field, JsonView, Loading, Notice, StatusPill, errMsg, fieldCls, inputCls, selectCls, type ScreenProps } from './RtmUi';

const PAGE = 100;
type Cursor = { at: string; id: string } | null;

export function RtmActivity({ api, qk, can, initialFilters, openEventId, onOpenEvent, samples, problems, onProblems, startTest }: ScreenProps & {
  initialFilters?: EventFilters; openEventId: string | null; onOpenEvent: (id: string | null) => void; samples?: Record<string, Record<string, unknown>>;
  problems: boolean; onProblems: (v: boolean) => void; startTest?: boolean;
}) {
  const [filters, setFiltersRaw] = useState<EventFilters>(initialFilters ?? {});
  const [search, setSearch] = useState(initialFilters?.search ?? '');
  const [cursors, setCursors] = useState<Cursor[]>([null]); // cursors[i] = start of page i
  const page = cursors.length - 1;
  const setFilters = (f: EventFilters) => { setFiltersRaw(f); setCursors([null]); };
  const [testOpen, setTestOpen] = useState(Boolean(startTest));
  const attention = useQuery({ queryKey: [...qk, 'events', 'attention-count'], queryFn: () => api.events({ failed_only: true }, null, 100), refetchInterval: 15_000 });
  const nAttention = attention.data?.length ?? 0;
  useEffect(() => { if (initialFilters) { setFiltersRaw(initialFilters); setCursors([null]); } }, [initialFilters]);
  const events = useQuery({ queryKey: [...qk, 'event-types'], queryFn: () => api.eventTypes() });
  const sources = useQuery({ queryKey: [...qk, 'sources'], queryFn: () => api.sources() });
  // One extra row tells us whether there is a next page. Only page 1 auto-refreshes (older pages stay still while you read).
  const list = useQuery({
    queryKey: [...qk, 'events', filters, cursors[page]],
    queryFn: () => api.events(filters, cursors[page], PAGE + 1),
    refetchInterval: page === 0 ? 5000 : false,
    placeholderData: keepPreviousData,
  });
  const fetched = list.data ?? [];
  const rows = fetched.slice(0, PAGE);
  const hasNext = fetched.length > PAGE;
  const next = () => { const last = rows[rows.length - 1]; if (last) setCursors([...cursors, { at: last.received_at, id: last.id }]); };
  const prev = () => setCursors(cursors.slice(0, -1));
  const filtered = condCount(filters) > 0 || Boolean(filters.search);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1" role="tablist" aria-label="Activity view">
          <button type="button" role="tab" aria-selected={!problems} onClick={() => onProblems(false)}
            className={`rounded-lg px-3 py-1.5 text-sm font-medium ${!problems ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-50'}`}>All events</button>
          <button type="button" role="tab" aria-selected={problems} onClick={() => onProblems(true)}
            className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium ${problems ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-50'}`}>
            Needs attention{nAttention > 0 && <span className={`rounded-full px-1.5 text-[11px] font-semibold ${problems ? 'bg-white/20' : 'bg-red-100 text-red-700'}`}>{nAttention >= 100 ? '99+' : nAttention}</span>}
          </button>
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant="ghost" onClick={() => void list.refetch()} aria-label="Refresh"><RefreshCw className={`h-4 w-4 ${list.isFetching ? 'animate-spin' : ''}`} /></Button>
          {can('journeys.publish') && <Button size="sm" onClick={() => setTestOpen(true)}><FlaskConical className="mr-1 h-4 w-4" />Send test event</Button>}
        </div>
      </div>
      {problems ? <RtmFailed api={api} qk={qk} can={can} onOpenEvent={(id) => onOpenEvent(id)} /> : <>
      <div className="relative flex flex-wrap items-start gap-2">
        <form className="relative" onSubmit={(e) => { e.preventDefault(); setFilters({ ...filters, search: search.trim() || undefined }); }}>
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" />
          <input className={`${fieldCls} h-9 w-72 pl-8`} placeholder="Event id, reference or customer id ↵" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search by id" />
        </form>
        <ConditionFilters filters={filters} onApply={(f) => setFilters(f)} events={events.data ?? []} sources={(sources.data ?? []).map((s) => s.code)} canPayload={can('customers.read')} />
      </div>

      {list.isLoading ? <Loading /> : list.error ? <Notice tone="error">{errMsg(list.error)}</Notice> : rows.length === 0 ? (
        <Empty title="No events found">{filtered ? 'Try removing a filter.' : 'Events your systems send appear here within a second. Try “Send test event”.'}</Empty>
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-slate-50 text-left text-[11px] uppercase tracking-wide text-slate-500"><tr>
                <th className="px-3 py-2 font-medium">Received</th><th className="px-3 py-2 font-medium">Event</th><th className="px-3 py-2 font-medium">Event id</th>
                <th className="px-3 py-2 font-medium">Customer</th><th className="px-3 py-2 font-medium">Source</th><th className="px-3 py-2 font-medium">Result</th>
                <th className="px-3 py-2 font-medium">Messages</th><th className="w-6" /></tr></thead>
              <tbody className={cn('divide-y divide-slate-100', list.isPlaceholderData && 'opacity-60')}>
                {rows.map((r) => <Row key={r.id} r={r} onOpen={() => onOpenEvent(r.id)} />)}
              </tbody>
            </table>
          </div>
          <div className="flex items-center justify-between gap-2 border-t border-slate-100 px-3 py-2 text-xs text-slate-500">
            <span>Page {page + 1} · events {page * PAGE + 1}–{page * PAGE + rows.length}{page === 0 ? ' · updates live' : ''}</span>
            <div className="flex gap-1">
              <Button size="sm" variant="ghost" onClick={prev} disabled={page === 0}><ChevronLeft className="mr-0.5 h-4 w-4" />Newer</Button>
              <Button size="sm" variant="ghost" onClick={next} disabled={!hasNext}>Older<ChevronRight className="ml-0.5 h-4 w-4" /></Button>
            </div>
          </div>
        </div>
      )}
      </>}
      {openEventId && <EventDetails api={api} qk={qk} can={can} id={openEventId} onClose={() => onOpenEvent(null)} />}
      {testOpen && <TestEvent api={api} qk={qk} can={can} samples={samples} onClose={() => setTestOpen(false)} onOpen={(id) => { setTestOpen(false); onOpenEvent(id); }} />}
    </div>
  );
}

/** One compact line per event (≈36px), so a page of 100 stays scannable. */
function Row({ r, onOpen }: { r: EventRow; onOpen: () => void }) {
  return (
    <tr className="cursor-pointer whitespace-nowrap hover:bg-slate-50" onClick={onOpen}>
      <td className="px-3 py-1.5 tabular-nums text-slate-600">{fmtTime(r.received_at)}</td>
      <td className="px-3 py-1.5 font-mono font-semibold text-slate-900">{r.event_name}{r.is_test && <span className="ml-1.5 rounded bg-violet-50 px-1 font-sans text-[10px] font-medium text-violet-700">test</span>}</td>
      <td className="max-w-[160px] truncate px-3 py-1.5 font-mono text-slate-500" title={r.external_event_id ?? ''}>{r.external_event_id ?? '—'}</td>
      <td className="px-3 py-1.5 font-mono text-slate-600">{r.customer_ref ?? <span className="text-slate-400">—</span>}</td>
      <td className="px-3 py-1.5 text-slate-500">{r.source_code ?? '—'}</td>
      <td className="px-3 py-1.5"><span className="inline-flex items-center gap-1.5"><StatusPill status={r.status} />{r.error_code && <ErrorCode code={r.error_code} />}</span></td>
      <td className="px-3 py-1.5">
        <span className="inline-flex items-center gap-2">
          {r.dispatches.length === 0 ? <span className="text-slate-400">—</span> : r.dispatches.map((d, i) => {
            const Icon = CHANNEL_ICON[d.channel];
            return <span key={i} title={`${d.template_name} · ${CHANNEL_LABEL[d.channel] ?? d.channel}${d.error_code ? ` — ${d.error_code}` : ''}`} className="inline-flex items-center gap-1">
              {Icon && <Icon className="h-3.5 w-3.5 text-slate-400" aria-hidden />}<StatusPill status={d.status} kind="dispatch" /></span>;
          })}
        </span>
      </td>
      <td className="pr-2 text-slate-300"><ChevronRight className="h-4 w-4" /></td>
    </tr>
  );
}

const STAGE_LABEL: Record<string, string> = {
  RECEIVED: 'Received', VALIDATED: 'Validated against schema', MAPPED: 'Matched templates', PERSONALIZED: 'Personalised',
  COMPLETED: 'Completed', PARTIAL: 'Partly sent', FAILED: 'Failed', REJECTED: 'Rejected', NO_MAPPING: 'No template mapped',
  RETRY_SCHEDULED: 'Retry scheduled', RETRY_REQUESTED: 'Retry requested', DEAD_LETTER: 'Moved to dead letter', QUEUED: 'Handed to channel', DELIVERED: 'Delivered',
};

export function EventDetails({ api, qk, can, id, onClose }: ScreenProps & { id: string; onClose: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: [...qk, 'event', id], queryFn: () => api.event(id), refetchInterval: (query) => {
    const s = query.state.data?.status; const d = query.state.data?.dispatches ?? [];
    return s === 'RECEIVED' || s === 'PROCESSING' || d.some((x) => x.status === 'QUEUED' || x.status === 'SENT') ? 2000 : false;
  } });
  const retry = useMutation({ mutationFn: () => api.retry([id]), onSuccess: () => qc.invalidateQueries({ queryKey: qk }) });
  const e = q.data;
  return (
    <Drawer open wide title={e ? e.event_name : 'Event'} onClose={onClose}
      subtitle={e && <span className="font-mono">{e.reference_id} · eventId {e.external_event_id}</span>}
      footer={e && ['FAILED', 'PARTIAL', 'DEAD_LETTER'].includes(e.status) && can('journeys.publish')
        ? <><span className="mr-auto text-xs text-slate-500">Retry re-processes the event. Messages already handed to a channel are never sent twice.</span>
            <Button onClick={() => retry.mutate()} disabled={retry.isPending}><RotateCcw className="mr-1 h-4 w-4" />{retry.isPending ? 'Retrying…' : 'Retry event'}</Button></>
        : undefined}>
      {q.isLoading ? <Loading /> : q.error ? <Notice tone="error">{errMsg(q.error)}</Notice> : e && <DetailBody e={e} retryMsg={retry.isSuccess ? `Retry queued (${retry.data} event).` : retry.error ? errMsg(retry.error) : null} />}
    </Drawer>
  );
}

type Dispatch = EventDetail['dispatches'][number];

/** Event details: key facts on top, then Messages / Timeline / Payload tabs (one thing at a time). */
function DetailBody({ e, retryMsg }: { e: EventDetail; retryMsg: string | null }) {
  const [view, setView] = useState<'messages' | 'timeline' | 'payload'>(e.dispatches.length ? 'messages' : 'timeline');
  const [raw, setRaw] = useState<'payload' | 'masked'>(e.can_see_pii && e.payload ? 'payload' : 'masked');
  const stages = [...e.history].sort((a, b) => a.at.localeCompare(b.at));
  const facts: [string, React.ReactNode][] = [
    ['Result', <span key="r" className="inline-flex items-center gap-1.5"><StatusPill status={e.status} />{e.is_test && <span className="rounded bg-violet-50 px-1.5 py-0.5 text-[11px] text-violet-700">Test</span>}</span>],
    ['Received', fmtTime(e.received_at)],
    ['Finished', e.completed_at ? fmtTime(e.completed_at) : e.next_attempt_at && e.status === 'RECEIVED' ? `next try ${fmtTime(e.next_attempt_at)}` : '—'],
    ['Attempts', String(e.attempts)],
    ['Source', e.source_code ?? '—'],
    ['Customer', <span key="c" className="font-mono">{e.customer_ref ?? '—'}</span>],
    ['Event id', <span key="i" className="font-mono">{e.external_event_id ?? '—'}</span>],
    ['Reference', <span key="f" className="inline-flex items-center gap-1"><span className="max-w-[150px] truncate font-mono" title={e.reference_id}>{e.reference_id}</span><CopyButton text={e.reference_id} label="" /></span>],
  ];
  const tabs: { key: typeof view; label: string }[] = [
    { key: 'messages', label: `Messages (${e.dispatches.length})` }, { key: 'timeline', label: 'Timeline' }, { key: 'payload', label: 'Payload' },
  ];
  return (
    <div className="space-y-4">
      {retryMsg && <Notice tone="success">{retryMsg}</Notice>}
      <dl className="grid grid-cols-2 gap-x-6 gap-y-3 rounded-xl border border-slate-200 bg-slate-50/60 p-4 sm:grid-cols-4">
        {facts.map(([k, v]) => (
          <div key={k} className="min-w-0"><dt className="text-[11px] font-medium uppercase tracking-wide text-slate-500">{k}</dt><dd className="mt-0.5 truncate text-sm text-slate-900">{v}</dd></div>
        ))}
      </dl>
      {e.error_code && (
        <Notice tone={e.status === 'NO_MAPPING' ? 'info' : 'error'}>
          <p><ErrorCode code={e.error_code} /> {e.error_detail}</p>
          {ERROR_HELP[e.error_code] && <p className="mt-0.5 text-xs">{ERROR_HELP[e.error_code]}</p>}
          {e.validation && <ul className="mt-1 list-disc pl-4 text-xs">{e.validation.map((v, i) => <li key={i}><code>{v.field}</code> {v.message}</li>)}</ul>}
        </Notice>
      )}

      <nav className="flex gap-5 border-b border-slate-200" aria-label="Event details">
        {tabs.map((t) => (
          <button key={t.key} type="button" onClick={() => setView(t.key)} aria-current={view === t.key ? 'page' : undefined}
            className={cn('-mb-px border-b-2 pb-2 text-sm font-medium', view === t.key ? 'border-brand-600 text-brand-700' : 'border-transparent text-slate-500 hover:text-slate-800')}>{t.label}</button>
        ))}
      </nav>

      {view === 'messages' && (e.dispatches.length === 0
        ? <p className="text-sm text-slate-500">No message was created for this event.</p>
        : <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">{e.dispatches.map((d, i) => <MessageItem key={d.id} d={d} canSeePii={e.can_see_pii} defaultOpen={e.dispatches.length === 1 || i === 0} />)}</div>)}

      {view === 'timeline' && (
        <ol className="relative ml-2 space-y-3 border-l border-slate-200 pl-5">
          {stages.map((s, i) => {
            const bad = ['FAILED', 'REJECTED', 'DEAD_LETTER'].includes(s.stage);
            const good = ['COMPLETED', 'DELIVERED'].includes(s.stage);
            const Icon = bad ? XCircle : good ? CheckCircle2 : Circle;
            return (
              <li key={i} className="relative">
                <Icon className={`absolute -left-[27px] top-0.5 h-3.5 w-3.5 bg-white ${bad ? 'text-red-600' : good ? 'text-emerald-600' : 'text-slate-400'}`} />
                <p className="text-sm font-medium text-slate-800">{STAGE_LABEL[s.stage] ?? s.stage}</p>
                <p className="text-xs text-slate-500">{fmtTime(s.at)}{s.detail ? ` · ${s.detail}` : ''}</p>
              </li>
            );
          })}
        </ol>
      )}

      {view === 'payload' && (
        <div>
          <div className="mb-2 flex flex-wrap items-center gap-2">
            {e.can_see_pii && e.payload && <div className="inline-flex rounded-lg border border-slate-200 p-0.5 text-xs">
              <button type="button" className={`rounded px-2 py-0.5 ${raw === 'payload' ? 'bg-slate-900 text-white' : 'text-slate-600'}`} onClick={() => setRaw('payload')}>Full</button>
              <button type="button" className={`rounded px-2 py-0.5 ${raw === 'masked' ? 'bg-slate-900 text-white' : 'text-slate-600'}`} onClick={() => setRaw('masked')}>Masked</button>
            </div>}
            {!e.can_see_pii && <span className="flex items-center gap-1 text-xs text-slate-500"><Lock className="h-3 w-3" />Personal data masked</span>}
            {!e.payload_retained && <span className="text-xs text-slate-500">Full payload deleted after 30 days</span>}
          </div>
          <JsonView value={raw === 'payload' && e.payload ? e.payload : e.payload_masked ?? {}} maxHeight={420} />
        </div>
      )}
    </div>
  );
}

function MessageItem({ d, canSeePii, defaultOpen }: { d: Dispatch; canSeePii: boolean; defaultOpen: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const Icon = CHANNEL_ICON[d.channel];
  const pr = d.provider_response;
  const rows: [string, React.ReactNode][] = [
    ['Recipient', d.recipient_label ?? '—'],
    ['Template', `${d.template_name}${d.template_version ? ` · v${d.template_version}` : ''}`],
    ['Type', d.category === 'marketing' ? 'Marketing' : 'Transactional'],
    ['Handed to channel', d.queued_at ? fmtTime(d.queued_at) : '—'],
    ['Delivered', d.delivered_at ? fmtTime(d.delivered_at) : d.failed_at ? <span className="text-red-700">failed {fmtTime(d.failed_at)}</span> : '—'],
    ...(pr ? [['Devices', `${String(pr.devices_delivered ?? 0)} of ${String(pr.devices ?? 0)} delivered${pr.last_error ? ` · last error ${String(pr.last_error)}` : ''}`] as [string, React.ReactNode]] : []),
  ];
  return (
    <div>
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-slate-50">
        {Icon && <Icon className="h-4 w-4 shrink-0 text-slate-400" aria-hidden />}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium text-slate-900">{d.template_name}</span>
          <span className="block truncate text-xs text-slate-500">{CHANNEL_LABEL[d.channel] ?? d.channel} · to {d.recipient_label ?? 'unknown'}</span>
        </span>
        <StatusPill status={d.status} kind="dispatch" />
        <ChevronDown className={cn('h-4 w-4 text-slate-400 transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <div className="grid gap-4 border-t border-slate-100 bg-slate-50/40 px-4 py-3 md:grid-cols-2">
          <div className="space-y-3">
            {d.error_code && <Notice tone="error"><p><ErrorCode code={d.error_code} /> {d.error_detail ?? ERROR_HELP[d.error_code] ?? ''}</p></Notice>}
            <dl className="space-y-1.5 text-xs">
              {rows.map(([k, v]) => <div key={k} className="flex gap-3"><dt className="w-32 shrink-0 text-slate-500">{k}</dt><dd className="min-w-0 text-slate-800">{v}</dd></div>)}
            </dl>
            {d.history.length > 0 && (
              <div>
                <p className="text-[11px] font-medium uppercase tracking-wide text-slate-500">Steps</p>
                <ol className="mt-1 space-y-0.5 text-xs text-slate-700">{d.history.map((h, i) => <li key={i}><span className="tabular-nums text-slate-500">{fmtTime(h.at)}</span> · {STAGE_LABEL[h.stage] ?? h.stage}{h.detail ? ` — ${h.detail}` : ''}</li>)}</ol>
              </div>
            )}
          </div>
          <div>
            {d.rendered ? (d.channel === 'web_push'
              ? <WebPushPreview siteName="your website" content={{ title: String(d.rendered.title ?? ''), body: String(d.rendered.body ?? ''),
                  icon_url: String(d.rendered.icon_url ?? '') || undefined, image_url: String(d.rendered.image_url ?? '') || undefined,
                  action_url: String(d.rendered.click_url ?? ''), actions: (d.rendered.actions as { title?: string; url?: string }[]) ?? [] }} />
              : <JsonView value={d.rendered} maxHeight={220} />)
              : d.status !== 'SKIPPED' && !canSeePii ? <p className="flex items-center gap-1 text-xs text-slate-500"><Lock className="h-3 w-3" />Personalised content needs the “View customers” permission.</p>
              : <p className="text-xs text-slate-400">No content — this message was not personalised.</p>}
          </div>
        </div>
      )}
    </div>
  );
}

function TestEvent({ api, qk, samples, onClose, onOpen }: ScreenProps & { samples?: Record<string, Record<string, unknown>>; onClose: () => void; onOpen: (id: string) => void }) {
  const qc = useQueryClient();
  const events = useQuery({ queryKey: [...qk, 'event-types'], queryFn: () => api.eventTypes() });
  const [name, setName] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [to, setTo] = useState({ email: '', mobile: '', token: '' });
  const [payload, setPayload] = useState('');
  const [res, setRes] = useState<IngestResponse | null>(null);
  const pick = (n: string) => {
    setName(n);
    const et = events.data?.find((e) => e.event_name === n);
    const sample = samples?.[n] ?? Object.fromEntries((et?.payload_schema ?? []).filter((f) => !f.path.includes('.')).map((f) => [f.path, f.example ?? '']));
    setPayload(JSON.stringify(sample, null, 2));
  };
  useEffect(() => { if (!name && events.data?.[0]) pick(events.data[0].event_name); });
  const send = useMutation({
    mutationFn: async () => {
      let p: unknown;
      try { p = JSON.parse(payload); } catch { throw new Error('Payload is not valid JSON'); }
      const contacts = Object.fromEntries(Object.entries(to).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v));
      return api.sendTest({ eventName: name, eventId: `TEST_${Date.now()}`, ...(customerId.trim() ? { customerId: customerId.trim() } : {}), ...contacts, timestamp: new Date().toISOString(), payload: p });
    },
    onSuccess: (r) => { setRes(r); void qc.invalidateQueries({ queryKey: qk }); },
  });
  return (
    <Drawer open title="Send a test event" subtitle="Runs the full engine — validation, mapping, consent, sending — and is marked as a test." onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Close</Button><Button onClick={() => send.mutate()} disabled={!name || send.isPending}>{send.isPending ? 'Sending…' : 'Send test event'}</Button></>}>
      <div className="space-y-3">
        <Notice tone="warn">A test event sends a <b>real</b> message: to the push token you give, or to the customer you name if they have a Web Push subscription.</Notice>
        <Field label="Event"><select className={selectCls} value={name} onChange={(e) => pick(e.target.value)}>{(events.data ?? []).map((e) => <option key={e.id} value={e.event_name}>{e.event_name}</option>)}</select></Field>
        <fieldset className="space-y-2 rounded-xl border border-slate-200 p-3">
          <legend className="px-1 text-xs font-semibold text-slate-700">Send to (all optional; no customer needed)</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            <Field label="Push token" hint="From the Marbee SDK in your site: Web Push goes to that browser only."><input className={`${inputCls} font-mono`} value={to.token} onChange={(e) => setTo({ ...to, token: e.target.value })} /></Field>
            <Field label="Customer id" hint="Marbee id or your own (e.g. CUST_98765)."><input className={`${inputCls} font-mono`} value={customerId} onChange={(e) => setCustomerId(e.target.value)} /></Field>
            <Field label="Email"><input className={inputCls} type="email" value={to.email} onChange={(e) => setTo({ ...to, email: e.target.value })} /></Field>
            <Field label="Mobile" hint="With country code, e.g. +919876543210"><input className={inputCls} value={to.mobile} onChange={(e) => setTo({ ...to, mobile: e.target.value })} /></Field>
          </div>
        </fieldset>
        <Field label="Payload"><textarea className={`${inputCls} h-56 font-mono text-xs`} value={payload} onChange={(e) => setPayload(e.target.value)} /></Field>
        {send.error && <Notice tone="error">{errMsg(send.error)}</Notice>}
        {res && (res.success
          ? <Notice tone="success"><p>{res.status === 'DUPLICATE' ? 'Duplicate — already received.' : 'Accepted.'} Reference <code>{res.referenceId}</code></p>
              <button type="button" className="mt-1 text-xs font-semibold underline" onClick={async () => { const rows = await api.events({ search: res.referenceId }); if (rows[0]) onOpen(rows[0].id); }}>Open its journey →</button></Notice>
          : <Notice tone="error"><p><ErrorCode code={res.error?.code} /> {res.error?.message}</p>
              {res.error?.fields && <ul className="mt-1 list-disc pl-4 text-xs">{res.error.fields.map((f, i) => <li key={i}><code>{f.field}</code> {f.message}</li>)}</ul>}</Notice>)}
      </div>
    </Drawer>
  );
}
