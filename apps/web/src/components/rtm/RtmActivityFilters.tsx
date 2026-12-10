// RTM Activity → condition filters. Each condition is "field · operator · value"; all must match.
// Standard fields map to rtm_event_list filters; "Payload field" conditions run on the event payload server-side
// (needs the View customers permission — payload values can be personal data).
import { useState } from 'react';
import { Filter, Plus, Trash2, X } from 'lucide-react';
import { Button } from '@/components/ui';
import { CHANNEL_LABEL, type Channel, type DispatchStatus, type EventFilters, type EventStatus, type EventType, type PayloadOp } from '@/lib/rtm-console';
import { cn } from '@/lib/utils';
import { fieldCls } from './RtmUi';

const EVENT_STATUSES: EventStatus[] = ['COMPLETED', 'PARTIAL', 'FAILED', 'NO_MAPPING', 'REJECTED', 'DEAD_LETTER', 'RECEIVED', 'PROCESSING'];
const MESSAGE_STATUSES: DispatchStatus[] = ['DELIVERED', 'QUEUED', 'SENT', 'FAILED', 'SUPPRESSED', 'SKIPPED', 'DEAD_LETTER'];
const nice = (s: string) => s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ');

type FieldKey = 'event_name' | 'status' | 'message_status' | 'channel' | 'source_code' | 'error_code' | 'from' | 'to' | 'is_test' | 'payload';
export type Cond = { field: FieldKey; op: string; path?: string; value: string };

const FIELDS: { key: FieldKey; label: string }[] = [
  { key: 'event_name', label: 'Event' }, { key: 'status', label: 'Result' }, { key: 'message_status', label: 'Message status' },
  { key: 'channel', label: 'Channel' }, { key: 'source_code', label: 'Source' }, { key: 'error_code', label: 'Error code' },
  { key: 'from', label: 'Received after' }, { key: 'to', label: 'Received before' }, { key: 'is_test', label: 'Test events' },
  { key: 'payload', label: 'Payload field' },
];
const PAYLOAD_OPS: { op: PayloadOp; label: string }[] = [
  { op: 'eq', label: 'is' }, { op: 'neq', label: 'is not' }, { op: 'contains', label: 'contains' }, { op: 'gt', label: '>' },
  { op: 'gte', label: '≥' }, { op: 'lt', label: '<' }, { op: 'lte', label: '≤' }, { op: 'exists', label: 'is present' }, { op: 'not_exists', label: 'is missing' },
];
const opLabel = (c: Cond) => (c.field === 'payload' ? PAYLOAD_OPS.find((o) => o.op === c.op)?.label ?? c.op : 'is');

/** Filters → editable conditions (and back). */
export function toConds(f: EventFilters): Cond[] {
  const out: Cond[] = [];
  for (const k of ['event_name', 'status', 'message_status', 'channel', 'source_code', 'error_code'] as const) if (f[k]) out.push({ field: k, op: 'is', value: String(f[k]) });
  if (f.from) out.push({ field: 'from', op: 'is', value: f.from });
  if (f.to) out.push({ field: 'to', op: 'is', value: f.to });
  if (f.is_test !== undefined) out.push({ field: 'is_test', op: 'is', value: f.is_test ? 'yes' : 'no' });
  for (const c of f.conditions ?? []) out.push({ field: 'payload', op: c.op, path: c.path, value: c.value ?? '' });
  return out;
}
export function fromConds(conds: Cond[], search?: string): EventFilters {
  const f: EventFilters = {};
  for (const c of conds) {
    if (c.field === 'payload') {
      if (!c.path?.trim()) continue;
      (f.conditions ??= []).push({ path: c.path.trim().replace(/^payload\./, ''), op: c.op as PayloadOp, ...(c.op === 'exists' || c.op === 'not_exists' ? {} : { value: c.value }) });
    } else if (c.field === 'is_test') { if (c.value) f.is_test = c.value === 'yes'; }
    else if (c.field === 'from' || c.field === 'to') { if (c.value) f[c.field] = new Date(c.value).toISOString(); }
    else if (c.value) (f as Record<string, unknown>)[c.field] = c.value;
  }
  if (search?.trim()) f.search = search.trim();
  return f;
}
export const condCount = (f: EventFilters) => toConds(f).length;

function ValueInput({ c, set, events, sources, payloadFields }: { c: Cond; set: (p: Partial<Cond>) => void; events: EventType[]; sources: string[]; payloadFields: string[] }) {
  const sel = (opts: { v: string; l: string }[], ph: string) => (
    <select className={`${fieldCls} h-8 w-52 py-1 text-xs`} value={c.value} onChange={(e) => set({ value: e.target.value })} aria-label="Value">
      <option value="">{ph}</option>{opts.map((o) => <option key={o.v} value={o.v}>{o.l}</option>)}
    </select>
  );
  switch (c.field) {
    case 'event_name': return sel(events.map((e) => ({ v: e.event_name, l: e.event_name })), 'Choose event');
    case 'status': return sel(EVENT_STATUSES.map((s) => ({ v: s, l: nice(s) })), 'Choose result');
    case 'message_status': return sel(MESSAGE_STATUSES.map((s) => ({ v: s, l: nice(s) })), 'Choose status');
    case 'channel': return sel((Object.keys(CHANNEL_LABEL) as Channel[]).map((ch) => ({ v: ch, l: CHANNEL_LABEL[ch] })), 'Choose channel');
    case 'source_code': return sel([...sources, 'CONSOLE_TEST'].map((s) => ({ v: s, l: s })), 'Choose source');
    case 'is_test': return sel([{ v: 'yes', l: 'Only test events' }, { v: 'no', l: 'Hide test events' }], 'Choose');
    case 'from': case 'to': {
      const local = c.value ? new Date(new Date(c.value).getTime() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '';
      return <input type="datetime-local" className={`${fieldCls} h-8 w-52 py-1 text-xs`} value={local} onChange={(e) => set({ value: e.target.value ? new Date(e.target.value).toISOString() : '' })} aria-label="Date and time" />;
    }
    case 'error_code': return <input className={`${fieldCls} h-8 w-52 py-1 font-mono text-xs`} placeholder="e.g. CONSENT_MISSING" value={c.value} onChange={(e) => set({ value: e.target.value.toUpperCase() })} aria-label="Error code" />;
    case 'payload': return (
      <>
        <input list="rtm-payload-fields" className={`${fieldCls} h-8 w-44 py-1 font-mono text-xs`} placeholder="e.g. booking.amount" value={c.path ?? ''} onChange={(e) => set({ path: e.target.value })} aria-label="Payload field" />
        <datalist id="rtm-payload-fields">{payloadFields.map((p) => <option key={p} value={p} />)}</datalist>
        <select className={`${fieldCls} h-8 w-28 py-1 text-xs`} value={c.op} onChange={(e) => set({ op: e.target.value })} aria-label="Operator">
          {PAYLOAD_OPS.map((o) => <option key={o.op} value={o.op}>{o.label}</option>)}
        </select>
        {c.op !== 'exists' && c.op !== 'not_exists' && <input className={`${fieldCls} h-8 w-36 py-1 text-xs`} placeholder="Value" value={c.value} onChange={(e) => set({ value: e.target.value })} aria-label="Value" />}
      </>
    );
  }
}

/** "Filter" button + panel to build conditions; active conditions show as removable chips next to it. */
export function ConditionFilters({ filters, onApply, events, sources, canPayload }: {
  filters: EventFilters; onApply: (f: EventFilters) => void; events: EventType[]; sources: string[]; canPayload: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Cond[]>([]);
  const active = toConds(filters);
  const payloadFields = [...new Set(events.flatMap((e) => e.payload_schema.map((f) => f.path)))].sort();
  const fields = FIELDS.filter((f) => f.key !== 'payload' || canPayload);
  const begin = () => { setDraft(active.length ? active : [{ field: 'event_name', op: 'is', value: '' }]); setOpen(true); };
  const apply = (conds: Cond[]) => { onApply(fromConds(conds, filters.search)); setOpen(false); };
  const chip = (c: Cond) => {
    const f = FIELDS.find((x) => x.key === c.field)!;
    const v = c.field === 'from' || c.field === 'to' ? new Date(c.value).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
      : c.field === 'is_test' ? (c.value === 'yes' ? 'only' : 'hidden') : ['status', 'message_status'].includes(c.field) ? nice(c.value) : c.field === 'channel' ? CHANNEL_LABEL[c.value as Channel] : c.value;
    return c.field === 'payload' ? <><span className="font-mono">{c.path}</span> {opLabel(c)} {c.op !== 'exists' && c.op !== 'not_exists' && <b>{c.value}</b>}</> : <>{f.label} {c.field === 'from' || c.field === 'to' ? '' : 'is'} <b>{v}</b></>;
  };
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <button type="button" onClick={() => (open ? setOpen(false) : begin())} aria-expanded={open}
        className={cn('inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-sm font-medium', active.length ? 'border-brand-300 bg-brand-50 text-brand-800' : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50')}>
        <Filter className="h-4 w-4" />Filter{active.length > 0 && <span className="rounded-full bg-brand-600 px-1.5 text-[11px] text-white">{active.length}</span>}
      </button>
      {active.map((c, i) => (
        <span key={i} className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-white py-0.5 pl-2.5 pr-1 text-xs text-slate-700">
          {chip(c)}
          <button type="button" aria-label="Remove filter" onClick={() => apply(active.filter((_, j) => j !== i))} className="rounded-full p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"><X className="h-3 w-3" /></button>
        </span>
      ))}
      {active.length > 1 && <button type="button" onClick={() => apply([])} className="text-xs text-slate-500 underline-offset-2 hover:underline">Clear all</button>}

      {open && (
        <div className="absolute left-0 top-full z-30 mt-2 w-[min(720px,calc(100vw-3rem))] max-w-full rounded-xl border border-slate-200 bg-white p-4 shadow-xl">
          <p className="text-sm font-semibold text-slate-900">Show events where</p>
          <p className="text-xs text-slate-500">All conditions must match.{!canPayload && ' Payload-field conditions need the View customers permission.'}</p>
          <div className="mt-3 space-y-2">
            {draft.map((c, i) => (
              <div key={i} className="flex flex-wrap items-center gap-2">
                <span className="w-10 text-right text-[11px] font-semibold uppercase text-slate-400">{i === 0 ? 'Where' : 'And'}</span>
                <select className={`${fieldCls} h-8 w-40 py-1 text-xs`} value={c.field} aria-label="Field"
                  onChange={(e) => { const field = e.target.value as FieldKey; setDraft(draft.map((x, j) => (j === i ? { field, op: field === 'payload' ? 'eq' : 'is', value: '', path: '' } : x))); }}>
                  {fields.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
                </select>
                {c.field !== 'payload' && <span className="text-xs text-slate-500">{c.field === 'from' || c.field === 'to' ? '' : 'is'}</span>}
                <ValueInput c={c} set={(p) => setDraft(draft.map((x, j) => (j === i ? { ...x, ...p } : x)))} events={events} sources={sources} payloadFields={payloadFields} />
                <button type="button" aria-label="Remove condition" onClick={() => setDraft(draft.filter((_, j) => j !== i))} className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"><Trash2 className="h-3.5 w-3.5" /></button>
              </div>
            ))}
          </div>
          <div className="mt-3 flex items-center justify-between gap-2 border-t border-slate-100 pt-3">
            <button type="button" onClick={() => setDraft([...draft, { field: canPayload ? 'payload' : 'status', op: canPayload ? 'eq' : 'is', value: '', path: '' }])}
              className="inline-flex items-center gap-1 text-sm font-medium text-brand-700 hover:text-brand-800"><Plus className="h-4 w-4" />Add condition</button>
            <div className="flex gap-2">
              <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
              <Button size="sm" onClick={() => apply(draft)}>Apply</Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
