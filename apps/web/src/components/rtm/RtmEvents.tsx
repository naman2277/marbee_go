// RTM console → Events: every event your systems send, and the messages each one triggers — one screen.
// (Replaces the separate Event Registry and Mapping screens.)
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, BellRing, Mail, MessageCircle, MessageSquare, Pencil, Plus, Search, Smartphone, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui';
import { ConfirmDialog } from '@/components/audiences/ConfirmDialog';
import { CHANNEL_LABEL, LIVE_CHANNELS, fmtNum, type Channel, type EventType, type Mapping } from '@/lib/rtm-console';
import { EventEditor, blankEvent, type EventDraft } from './RtmEventEditor';
import { MappingEditor, describeCondition, type MappingDraft } from './RtmMappingEditor';
import { Empty, Loading, Notice, Toggle, errMsg, fieldCls, type ScreenProps } from './RtmUi';
import { RangeSwitch, Sparkline, TREND_RANGES, bucketOf, fillTrend, trendFor, useEventTrends, type TrendRange } from './RtmTrend';

export const CHANNEL_ICON: Record<Channel, typeof Mail> = {
  web_push: BellRing, email: Mail, sms: MessageSquare, whatsapp: MessageCircle, rcs: Smartphone, app_push: Smartphone,
};

function skipReason(m: Mapping): string | null {
  if (!m.approved) return 'template not approved yet';
  if (m.template_status !== 'active') return 'template is switched off';
  if (!LIVE_CHANNELS.includes(m.channel)) return `${CHANNEL_LABEL[m.channel]} is not live yet`;
  return null;
}

export function RtmEvents({ api, qk, can }: ScreenProps) {
  const qc = useQueryClient();
  const events = useQuery({ queryKey: [...qk, 'event-types'], queryFn: () => api.eventTypes() });
  const maps = useQuery({ queryKey: [...qk, 'mappings'], queryFn: () => api.mappings() });
  const templates = useQuery({ queryKey: [...qk, 'templates'], queryFn: () => api.templates() });
  const [search, setSearch] = useState('');
  const [range, setRange] = useState<TrendRange>('24h');
  const trends = useEventTrends(api, qk, range);
  const [editEvent, setEditEvent] = useState<EventDraft | null>(null);
  const [editMap, setEditMap] = useState<MappingDraft | null>(null);
  const [delEvent, setDelEvent] = useState<EventType | null>(null);
  const [delMap, setDelMap] = useState<Mapping | null>(null);
  const canWrite = can('journeys.write');
  const refresh = () => qc.invalidateQueries({ queryKey: qk });

  const toggle = useMutation({
    mutationFn: (m: Mapping) => api.saveMapping({ id: m.id, event_type_id: m.event_type_id, template_id: m.template_id, priority: m.priority, condition: m.condition, status: m.status === 'active' ? 'inactive' : 'active' }),
    onSuccess: refresh,
  });
  const removeMap = useMutation({ mutationFn: (id: string) => api.deleteMapping(id), onSuccess: () => { setDelMap(null); void refresh(); } });
  const removeEvent = useMutation({ mutationFn: (id: string) => api.deleteEventType(id), onSuccess: () => { setDelEvent(null); void refresh(); } });

  const byEvent = useMemo(() => {
    const g = new Map<string, Mapping[]>();
    for (const m of maps.data ?? []) g.set(m.event_type_id, [...(g.get(m.event_type_id) ?? []), m]);
    for (const list of g.values()) list.sort((a, b) => a.priority - b.priority);
    return g;
  }, [maps.data]);

  if (events.isLoading || maps.isLoading) return <Loading />;
  if (events.error) return <Notice tone="error">{errMsg(events.error)}</Notice>;
  const q = search.trim().toLowerCase();
  const rows = (events.data ?? []).filter((e) => !q || e.event_name.toLowerCase().includes(q) || e.display_name.toLowerCase().includes(q))
    .sort((a, b) => a.display_name.localeCompare(b.display_name));
  const editingEvent = editMap ? events.data?.find((e) => e.id === editMap.event_type_id) : undefined;
  const mutError = toggle.error ?? removeMap.error ?? removeEvent.error;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <input className={`${fieldCls} w-72 pl-9`} placeholder="Search events" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search events" />
          </div>
          <span className="flex items-center gap-2 text-xs text-slate-500">Trend <RangeSwitch value={range} onChange={setRange} /></span>
        </div>
        {canWrite && <Button onClick={() => setEditEvent(blankEvent())}><Plus className="mr-1 h-4 w-4" />New event</Button>}
      </div>
      {mutError && <Notice tone="error">{errMsg(mutError)}</Notice>}

      {rows.length === 0 ? (
        <Empty title={q ? 'No events match your search' : 'No events yet'}>
          {q ? 'Try another name.' : 'Add the events your systems will send — for example “Flight booking confirmed”. Then choose which messages each one sends.'}
        </Empty>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {rows.map((e) => {
            const list = byEvent.get(e.id) ?? [];
            const series = trends.data ? fillTrend(trendFor(trends.data.rows, e.event_name)?.points, trends.data.from, trends.data.to, bucketOf(range)) : [];
            const inRange = series.reduce((n, x) => n + x.received, 0);
            const rangeLabel = TREND_RANGES.find((r) => r.key === range)!;
            return (
              <article key={e.id} className="flex flex-col rounded-2xl border border-slate-200 bg-white shadow-sm">
                <header className="flex items-start justify-between gap-3 px-5 pt-4">
                  <div className="min-w-0">
                    <h3 className="flex items-center gap-2 font-semibold text-slate-900">
                      <span className="truncate">{e.display_name}</span>
                      {e.status !== 'active' && <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">Off</span>}
                    </h3>
                    <p className="mt-0.5 truncate font-mono text-[11px] text-slate-500">{e.event_name}</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <div className="text-right" title={`Events received per ${bucketOf(range)} — ${rangeLabel.label}`}>
                      <Sparkline data={series} bucket={bucketOf(range)} label={`${e.display_name} events, ${rangeLabel.label}`} width={120} height={32} />
                      <p className="text-[10px] leading-tight text-slate-500"><b className="text-slate-700">{fmtNum(inRange)}</b> in {rangeLabel.label} · {rangeLabel.hint}</p>
                    </div>
                    <button type="button" onClick={() => setEditEvent({ ...e, description: e.description ?? '' })} aria-label={`Edit ${e.display_name}`}
                      className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"><Pencil className="h-4 w-4" /></button>
                    {canWrite && <button type="button" onClick={() => setDelEvent(e)} aria-label={`Delete ${e.display_name}`}
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"><Trash2 className="h-4 w-4" /></button>}
                  </div>
                </header>
                <p className="px-5 pt-1 text-xs text-slate-500">{e.payload_schema.length} data fields · {fmtNum(e.received_7d)} received in the last 7 days</p>

                <div className="mt-3 flex-1 border-t border-slate-100 px-5 py-3">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Sends</p>
                  {list.length === 0 ? (
                    <p className="mt-2 text-sm text-slate-500">Nothing yet — events are received but no message goes out.</p>
                  ) : (
                    <ul className="mt-2 space-y-1.5">
                      {list.map((m) => {
                        const Icon = CHANNEL_ICON[m.channel] ?? BellRing;
                        const warn = m.status === 'active' ? skipReason(m) : null;
                        return (
                          <li key={m.id} className="flex items-center gap-3 rounded-lg px-2 py-1.5 hover:bg-slate-50">
                            <Icon className="h-4 w-4 shrink-0 text-slate-400" aria-hidden />
                            <button type="button" className="min-w-0 flex-1 text-left" disabled={!canWrite}
                              onClick={() => setEditMap({ id: m.id, event_type_id: m.event_type_id, template_id: m.template_id, priority: m.priority, condition: m.condition ?? { match: 'all', rules: [] }, status: m.status })}>
                              <p className={`truncate text-sm ${m.status === 'active' ? 'text-slate-900' : 'text-slate-400'}`}>{m.template_name}</p>
                              {(m.condition?.rules.length ?? 0) > 0 && <p className="truncate text-[11px] text-slate-500">Only when {describeCondition(m.condition)}</p>}
                              {warn && <p className="flex items-center gap-1 text-[11px] text-amber-700"><AlertTriangle className="h-3 w-3" />Won’t send: {warn}</p>}
                            </button>
                            <Toggle checked={m.status === 'active'} disabled={!canWrite || toggle.isPending} onChange={() => toggle.mutate(m)} label={`Send ${m.template_name}`} />
                            {canWrite && <button type="button" aria-label={`Stop sending ${m.template_name}`} onClick={() => setDelMap(m)}
                              className="rounded p-1 text-slate-300 hover:text-red-600"><Trash2 className="h-3.5 w-3.5" /></button>}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
                {canWrite && (
                  <footer className="border-t border-slate-100 px-5 py-2.5">
                    <button type="button" className="inline-flex items-center gap-1 text-sm font-medium text-brand-700 hover:text-brand-800"
                      onClick={() => setEditMap({ id: null, event_type_id: e.id, template_id: '', priority: (list.at(-1)?.priority ?? 0) + 10, condition: { match: 'all', rules: [] }, status: 'active' })}>
                      <Plus className="h-4 w-4" />Add a message
                    </button>
                  </footer>
                )}
              </article>
            );
          })}
        </div>
      )}

      {editEvent && <EventEditor api={api} draft={editEvent} readOnly={!canWrite} onClose={() => setEditEvent(null)} onSaved={() => { setEditEvent(null); void refresh(); }} />}
      {editMap && <MappingEditor api={api} draft={editMap} templates={templates.data ?? []} eventName={editingEvent?.display_name ?? ''}
        schema={editingEvent?.payload_schema.map((f) => f.path) ?? []} onClose={() => setEditMap(null)} onSaved={() => { setEditMap(null); void refresh(); }} />}
      <ConfirmDialog open={Boolean(delEvent)} title={`Delete “${delEvent?.display_name ?? ''}”?`} confirmLabel="Delete event" loadingLabel="Deleting…"
        message="New events with this name will be refused, and the messages linked to it stop. Events already received stay in Activity."
        onConfirm={() => { if (delEvent) removeEvent.mutate(delEvent.id); }} onCancel={() => setDelEvent(null)} loading={removeEvent.isPending} />
      <ConfirmDialog open={Boolean(delMap)} title={`Stop sending “${delMap?.template_name ?? ''}”?`} confirmLabel="Remove" loadingLabel="Removing…"
        message="This message will no longer go out for this event. The template itself is kept. To pause instead, use the switch."
        onConfirm={() => { if (delMap) removeMap.mutate(delMap.id); }} onCancel={() => setDelMap(null)} loading={removeMap.isPending} />
    </div>
  );
}
