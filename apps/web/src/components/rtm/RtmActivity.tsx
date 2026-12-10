// RTM console → Activity Log + Event Details (+ send a test event). Payloads are masked unless the member
// has customers.read (enforced in rtm_event_get, not here).
import { useEffect, useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, ChevronRight, Circle, FlaskConical, Lock, RefreshCw, RotateCcw, Search, XCircle } from 'lucide-react';
import { Button } from '@/components/ui';
import { WebPushPreview } from '@/components/content-templates/channel-studio/WebPushPreview';
import { CHANNEL_LABEL, ERROR_HELP, fmtTime, type EventDetail, type EventFilters, type EventRow, type EventStatus, type IngestResponse } from '@/lib/rtm-console';
import { RtmFailed } from './RtmFailed';
import { Drawer, Empty, ErrorCode, Field, JsonView, Loading, Notice, StatusPill, errMsg, fieldCls, inputCls, selectCls, type ScreenProps } from './RtmUi';

const STATUSES: EventStatus[] = ['COMPLETED', 'PARTIAL', 'FAILED', 'NO_MAPPING', 'REJECTED', 'DEAD_LETTER', 'RECEIVED', 'PROCESSING'];
const PAGE = 50;

export function RtmActivity({ api, qk, can, initialFilters, openEventId, onOpenEvent, samples, problems, onProblems, startTest }: ScreenProps & {
  initialFilters?: EventFilters; openEventId: string | null; onOpenEvent: (id: string | null) => void; samples?: Record<string, Record<string, unknown>>;
  problems: boolean; onProblems: (v: boolean) => void; startTest?: boolean;
}) {
  const [filters, setFilters] = useState<EventFilters>(initialFilters ?? {});
  const [search, setSearch] = useState(initialFilters?.search ?? '');
  const [testOpen, setTestOpen] = useState(Boolean(startTest));
  const attention = useQuery({ queryKey: [...qk, 'events', 'attention-count'], queryFn: () => api.events({ failed_only: true }, null, 100), refetchInterval: 15_000 });
  const nAttention = attention.data?.length ?? 0;
  useEffect(() => { if (initialFilters) setFilters(initialFilters); }, [initialFilters]);
  const events = useQuery({ queryKey: [...qk, 'event-types'], queryFn: () => api.eventTypes() });
  const list = useInfiniteQuery({
    queryKey: [...qk, 'events', filters],
    queryFn: ({ pageParam }) => api.events(filters, pageParam, PAGE),
    initialPageParam: null as { at: string; id: string } | null,
    getNextPageParam: (last) => (last.length === PAGE ? { at: last[last.length - 1].received_at, id: last[last.length - 1].id } : undefined),
    refetchInterval: 5000,
  });
  const rows = list.data?.pages.flat() ?? [];

  return (
    <div className="space-y-4">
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
      <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); setFilters({ ...filters, search: search.trim() || undefined }); }}>
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" />
          <input className={`${fieldCls} w-72 pl-8`} placeholder="Search by event id or customer id" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search by id" />
        </div>
        <select className={`${fieldCls} w-56`} value={filters.event_name ?? ''} onChange={(e) => setFilters({ ...filters, event_name: e.target.value || undefined })} aria-label="Event">
          <option value="">All events</option>
          {(events.data ?? []).map((e) => <option key={e.id} value={e.event_name}>{e.event_name}</option>)}
        </select>
        <select className={`${fieldCls} w-40`} value={filters.status ?? ''} onChange={(e) => setFilters({ ...filters, status: (e.target.value || undefined) as EventStatus | undefined })} aria-label="Status">
          <option value="">Any result</option>
          {STATUSES.map((s) => <option key={s} value={s}>{s.replace(/_/g, ' ').toLowerCase()}</option>)}
        </select>
        <Button type="submit" size="sm" variant="secondary">Search</Button>
        {(Object.values(filters).some(Boolean)) && <Button size="sm" variant="ghost" onClick={() => { setFilters({}); setSearch(''); }}>Clear</Button>}
      </form>

      {list.isLoading ? <Loading /> : list.error ? <Notice tone="error">{errMsg(list.error)}</Notice> : rows.length === 0 ? (
        <Empty title="No events found">{Object.values(filters).some(Boolean) ? 'Try clearing the filters.' : 'Events your systems send appear here within a second. Try “Send test event”.'}</Empty>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs text-slate-500"><tr>
              <th className="px-4 py-2 font-medium">Received</th><th className="px-4 py-2 font-medium">Event</th><th className="px-4 py-2 font-medium">Customer</th>
              <th className="px-4 py-2 font-medium">Result</th><th className="px-4 py-2 font-medium">Messages</th><th /></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((r) => <Row key={r.id} r={r} onOpen={() => onOpenEvent(r.id)} />)}
            </tbody>
          </table>
          {list.hasNextPage && <div className="border-t border-slate-100 p-2 text-center"><Button size="sm" variant="ghost" onClick={() => void list.fetchNextPage()} disabled={list.isFetchingNextPage}>{list.isFetchingNextPage ? 'Loading…' : 'Load older events'}</Button></div>}
        </div>
      )}
      </>}
      {openEventId && <EventDetails api={api} qk={qk} can={can} id={openEventId} onClose={() => onOpenEvent(null)} />}
      {testOpen && <TestEvent api={api} qk={qk} can={can} samples={samples} onClose={() => setTestOpen(false)} onOpen={(id) => { setTestOpen(false); onOpenEvent(id); }} />}
    </div>
  );
}

function Row({ r, onOpen }: { r: EventRow; onOpen: () => void }) {
  return (
    <tr className="cursor-pointer hover:bg-slate-50" onClick={onOpen}>
      <td className="whitespace-nowrap px-4 py-2.5 text-xs text-slate-600">{fmtTime(r.received_at)}</td>
      <td className="px-4 py-2.5"><p className="font-mono text-xs font-semibold text-slate-900">{r.event_name}</p>
        <p className="font-mono text-[11px] text-slate-500">{r.external_event_id}{r.is_test && <span className="ml-1 rounded bg-violet-50 px-1 text-violet-700">test</span>}</p></td>
      <td className="px-4 py-2.5 text-xs text-slate-600"><p>{r.customer_ref ?? <span className="text-slate-400">—</span>}</p><p className="text-[11px] text-slate-400">via {r.source_code ?? 'unknown'}</p></td>
      <td className="px-4 py-2.5"><StatusPill status={r.status} />{r.error_code && <div className="mt-1"><ErrorCode code={r.error_code} /></div>}</td>
      <td className="px-4 py-2.5">
        <div className="flex flex-wrap gap-1">
          {r.dispatches.length === 0 ? <span className="text-xs text-slate-400">—</span> : r.dispatches.map((d, i) => (
            <span key={i} title={`${d.template_name}${d.error_code ? ` — ${d.error_code}` : ''}`} className="inline-flex items-center gap-1 text-xs text-slate-700">
              {CHANNEL_LABEL[d.channel] ?? d.channel}<StatusPill status={d.status} kind="dispatch" />
            </span>
          ))}
        </div>
      </td>
      <td className="px-2 text-slate-300"><ChevronRight className="h-4 w-4" /></td>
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

function DetailBody({ e, retryMsg }: { e: EventDetail; retryMsg: string | null }) {
  const [tab, setTab] = useState<'payload' | 'masked'>(e.can_see_pii && e.payload ? 'payload' : 'masked');
  // Event-level steps only: each message's own steps are shown in its card, so nothing appears twice.
  const stages = [...e.history].sort((a, b) => a.at.localeCompare(b.at));
  return (
    <div className="space-y-5">
      {retryMsg && <Notice tone="success">{retryMsg}</Notice>}
      <div className="flex flex-wrap items-center gap-3">
        <StatusPill status={e.status} />{e.is_test && <span className="rounded bg-violet-50 px-1.5 py-0.5 text-xs text-violet-700">Test event</span>}
        <span className="text-xs text-slate-500">Received {fmtTime(e.received_at)} from <b>{e.source_code ?? '—'}</b> · attempts {e.attempts}{e.next_attempt_at && e.status === 'RECEIVED' ? ` · next try ${fmtTime(e.next_attempt_at)}` : ''}</span>
      </div>
      {e.error_code && (
        <Notice tone={e.status === 'NO_MAPPING' ? 'info' : 'error'}>
          <p><ErrorCode code={e.error_code} /> {e.error_detail}</p>
          {ERROR_HELP[e.error_code] && <p className="mt-0.5 text-xs">{ERROR_HELP[e.error_code]}</p>}
          {e.validation && <ul className="mt-1 list-disc pl-4 text-xs">{e.validation.map((v, i) => <li key={i}><code>{v.field}</code> {v.message}</li>)}</ul>}
        </Notice>
      )}

      <div className="grid gap-5 lg:grid-cols-5">
        <div className="lg:col-span-2">
          <p className="mb-2 text-sm font-semibold text-slate-900">Journey</p>
          <ol className="relative space-y-3 border-l border-slate-200 pl-4">
            {stages.map((s, i) => {
              const bad = ['FAILED', 'REJECTED', 'DEAD_LETTER'].includes(s.stage);
              const good = ['COMPLETED', 'DELIVERED'].includes(s.stage);
              const Icon = bad ? XCircle : good ? CheckCircle2 : Circle;
              return (
                <li key={i} className="relative">
                  <Icon className={`absolute -left-[23px] top-0.5 h-3.5 w-3.5 bg-white ${bad ? 'text-red-600' : good ? 'text-emerald-600' : 'text-slate-400'}`} />
                  <p className="text-xs font-semibold text-slate-800">{STAGE_LABEL[s.stage] ?? s.stage}</p>
                  <p className="text-[11px] text-slate-500">{fmtTime(s.at)}{s.detail ? ` · ${s.detail}` : ''}</p>
                </li>
              );
            })}
          </ol>
        </div>
        <div className="space-y-3 lg:col-span-3">
          <p className="text-sm font-semibold text-slate-900">Messages ({e.dispatches.length})</p>
          {e.dispatches.length === 0 && <p className="text-sm text-slate-500">No message was created for this event.</p>}
          {e.dispatches.map((d) => (
            <div key={d.id} className="rounded-xl border border-slate-200 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-medium text-slate-900">{d.template_name} <span className="text-xs font-normal text-slate-500">· {CHANNEL_LABEL[d.channel] ?? d.channel}{d.template_version ? ` · v${d.template_version}` : ''} · {d.category}</span></p>
                <StatusPill status={d.status} kind="dispatch" />
              </div>
              <p className="mt-1 text-xs text-slate-500">To {d.recipient_label ?? 'unknown'}{d.queued_at ? ` · handed to channel ${fmtTime(d.queued_at)}` : ''}{d.delivered_at ? ` · delivered ${fmtTime(d.delivered_at)}` : ''}</p>
              {d.error_code && <p className="mt-1 text-xs text-red-700"><ErrorCode code={d.error_code} /> {d.error_detail ?? ERROR_HELP[d.error_code] ?? ''}</p>}
              {d.history.length > 0 && <p className="mt-1 text-[11px] text-slate-500">{d.history.map((h) => `${STAGE_LABEL[h.stage] ?? h.stage} ${fmtTime(h.at)}`).join(' → ')}</p>}
              {d.provider_response && <p className="mt-1 text-xs text-slate-600">Devices: {String(d.provider_response.devices_delivered ?? 0)} delivered / {String(d.provider_response.devices ?? 0)}{d.provider_response.last_error ? ` · last error ${String(d.provider_response.last_error)}` : ''}</p>}
              {d.rendered ? (d.channel === 'web_push' ? (
                <div className="mt-2"><WebPushPreview siteName="your website" content={{ title: String(d.rendered.title ?? ''), body: String(d.rendered.body ?? ''),
                  icon_url: String(d.rendered.icon_url ?? '') || undefined, image_url: String(d.rendered.image_url ?? '') || undefined,
                  action_url: String(d.rendered.click_url ?? ''), actions: (d.rendered.actions as { title?: string; url?: string }[]) ?? [] }} /></div>
              ) : <div className="mt-2"><JsonView value={d.rendered} maxHeight={200} /></div>)
                : d.status !== 'SKIPPED' && !e.can_see_pii && <p className="mt-1 flex items-center gap-1 text-xs text-slate-500"><Lock className="h-3 w-3" />Personalised content needs the “View customers” permission.</p>}
            </div>
          ))}
        </div>
      </div>

      <div>
        <div className="mb-2 flex items-center gap-2">
          <p className="text-sm font-semibold text-slate-900">Payload</p>
          {e.can_see_pii && e.payload && <div className="inline-flex rounded-lg border border-slate-200 p-0.5 text-xs">
            <button type="button" className={`rounded px-2 py-0.5 ${tab === 'payload' ? 'bg-slate-900 text-white' : 'text-slate-600'}`} onClick={() => setTab('payload')}>Full</button>
            <button type="button" className={`rounded px-2 py-0.5 ${tab === 'masked' ? 'bg-slate-900 text-white' : 'text-slate-600'}`} onClick={() => setTab('masked')}>Masked</button>
          </div>}
          {!e.can_see_pii && <span className="flex items-center gap-1 text-xs text-slate-500"><Lock className="h-3 w-3" />Personal data masked</span>}
          {!e.payload_retained && <span className="text-xs text-slate-500">Full payload deleted after 30 days</span>}
        </div>
        <JsonView value={tab === 'payload' && e.payload ? e.payload : e.payload_masked ?? {}} />
      </div>
    </div>
  );
}

function TestEvent({ api, qk, samples, onClose, onOpen }: ScreenProps & { samples?: Record<string, Record<string, unknown>>; onClose: () => void; onOpen: (id: string) => void }) {
  const qc = useQueryClient();
  const events = useQuery({ queryKey: [...qk, 'event-types'], queryFn: () => api.eventTypes() });
  const [name, setName] = useState('');
  const [customerId, setCustomerId] = useState('');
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
      return api.sendTest({ eventName: name, eventId: `TEST_${Date.now()}`, ...(customerId.trim() ? { customerId: customerId.trim() } : {}), timestamp: new Date().toISOString(), payload: p });
    },
    onSuccess: (r) => { setRes(r); void qc.invalidateQueries({ queryKey: qk }); },
  });
  return (
    <Drawer open title="Send a test event" subtitle="Runs the full engine — validation, mapping, consent, sending — and is marked as a test." onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Close</Button><Button onClick={() => send.mutate()} disabled={!name || send.isPending}>{send.isPending ? 'Sending…' : 'Send test event'}</Button></>}>
      <div className="space-y-3">
        <Notice tone="warn">A test event sends a <b>real</b> message to the customer you name, if they have a Web Push subscription.</Notice>
        <Field label="Event"><select className={selectCls} value={name} onChange={(e) => pick(e.target.value)}>{(events.data ?? []).map((e) => <option key={e.id} value={e.event_name}>{e.event_name}</option>)}</select></Field>
        <Field label="Customer id" hint="Your Marbee customer id or the external id (e.g. CUST_98765). Leave blank to use email/mobile from the payload."><input className={`${inputCls} font-mono`} value={customerId} onChange={(e) => setCustomerId(e.target.value)} /></Field>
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
