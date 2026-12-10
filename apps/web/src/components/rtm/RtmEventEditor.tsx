// RTM console → event editor: an event Marbee accepts and the payload it carries (used by the Events screen).
// Every request has the same fixed envelope (eventName, source, eventId, customerId, timestamp, locale, payload);
// only `payload` is yours. Paste your payload (or a whole request) and its fields are detected automatically — those
// fields are what templates can personalise with. The server validates every event against this schema at ingest
// (sql/132 mirrors @rtm-engine/validate.ts).
import { useMemo, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { CheckCircle2, ClipboardPaste, Lock, Plus, Trash2, Wand2 } from 'lucide-react';
import { inferSchema, validateSchemaDefinition } from '@rtm-engine/validate.ts';
import { Button } from '@/components/ui';
import { CHANNEL_LABEL, type Channel, type SchemaField } from '@/lib/rtm-console';
import { cn } from '@/lib/utils';
import { CopyButton, Drawer, Field, Notice, Toggle, errMsg, inputCls, selectCls, type ScreenProps } from './RtmUi';

const TYPES: SchemaField['type'][] = ['string', 'number', 'integer', 'boolean', 'date', 'datetime', 'time', 'email', 'phone', 'url', 'object', 'array'];
const ALL_CHANNELS: Channel[] = ['web_push', 'email', 'sms', 'whatsapp', 'rcs', 'app_push'];

export type EventDraft = { id: string | null; event_name: string; display_name: string; description: string; category: string;
  payload_schema: SchemaField[]; supported_channels: Channel[]; status: 'active' | 'inactive' };

export const blankEvent = (): EventDraft => ({ id: null, event_name: '', display_name: '', description: '', category: 'general', payload_schema: [], supported_channels: ['web_push'], status: 'active' });

/** The fixed part of every request — the same for every event. */
const ENVELOPE: { key: string; need: 'required' | 'recommended' | 'optional'; text: string }[] = [
  { key: 'eventName', need: 'required', text: 'This event’s name, exactly as below.' },
  { key: 'eventId', need: 'recommended', text: 'Your unique id for this event. The same id twice is never sent twice.' },
  { key: 'customerId', need: 'recommended', text: 'Who gets the message: a Marbee customer id or your own customer id. Without it, email / mobile in the payload are used.' },
  { key: 'source', need: 'optional', text: 'Your source code (Settings → Connect your systems). Checked against the API key.' },
  { key: 'timestamp', need: 'optional', text: 'When it happened, ISO 8601 (e.g. 2026-12-10T10:30:00Z).' },
  { key: 'locale', need: 'optional', text: 'Language/region for dates and numbers, e.g. en-IN.' },
  { key: 'payload', need: 'required', text: 'Your data — the fields on the left. Use them in messages as {{fieldName}}.' },
];

/** Example payload built from the schema (nested paths become nested objects). */
export function sampleFromSchema(schema: SchemaField[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of schema) {
    if (!f.path) continue;
    const parts = f.path.split('.'); let cur = out;
    parts.slice(0, -1).forEach((p) => { cur[p] = (cur[p] && typeof cur[p] === 'object' ? cur[p] : {}) as Record<string, unknown>; cur = cur[p] as Record<string, unknown>; });
    const ex = f.example ?? (f.type === 'number' || f.type === 'integer' ? 1 : f.type === 'boolean' ? true : f.type === 'date' ? '2026-12-15' : f.type === 'datetime' ? '2026-12-15T08:30:00Z'
      : f.type === 'time' ? '08:30' : f.type === 'url' ? 'https://example.com' : f.type === 'email' ? 'customer@example.com' : f.type === 'array' ? [] : `sample ${parts.at(-1)}`);
    cur[parts.at(-1)!] = (f.type === 'number' || f.type === 'integer') && typeof ex === 'string' && ex.trim() !== '' && !isNaN(Number(ex)) ? Number(ex) : ex;
  }
  return out;
}

type Detected = { ok: true; fields: SchemaField[]; fresh: SchemaField[]; envelope: boolean; eventName?: string } | { ok: false; error: string } | null;

function detect(text: string, existing: SchemaField[]): Detected {
  if (!text.trim()) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return { ok: false, error: 'Not valid JSON yet — check commas and quotes.' }; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false, error: 'Paste a JSON object, e.g. { "customerName": "Rahul" }.' };
  const o = parsed as Record<string, unknown>;
  const envelope = typeof o.payload === 'object' && o.payload !== null && ('eventName' in o || 'eventId' in o || 'customerId' in o);
  const fields = inferSchema(envelope ? o.payload : o) as SchemaField[];
  const known = new Set(existing.map((f) => f.path));
  return { ok: true, fields, fresh: fields.filter((f) => !known.has(f.path)), envelope, eventName: envelope && typeof o.eventName === 'string' ? o.eventName : undefined };
}

export function EventEditor({ api, draft: initial, readOnly, onClose, onSaved }: { api: ScreenProps['api']; draft: EventDraft; readOnly: boolean; onClose: () => void; onSaved: () => void }) {
  const [d, setD] = useState<EventDraft>(initial);
  const [paste, setPaste] = useState('');
  const [added, setAdded] = useState<number | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => api.saveEventType({ ...d, description: d.description || null }),
    onSuccess: onSaved, onError: (e) => setMsg(errMsg(e)),
  });
  const schemaErrors = validateSchemaDefinition(d.payload_schema);
  const nameOk = /^[A-Z][A-Z0-9_]{2,63}$/.test(d.event_name);
  const setField = (i: number, patch: Partial<SchemaField>) => setD({ ...d, payload_schema: d.payload_schema.map((f, j) => (j === i ? { ...f, ...patch } : f)) });
  const det = useMemo(() => detect(paste, d.payload_schema), [paste, d.payload_schema]);

  const addDetected = (text: string) => {
    const r = detect(text, d.payload_schema);
    if (!r || !r.ok) return;
    setD((x) => ({ ...x, payload_schema: [...x.payload_schema, ...r.fresh], event_name: x.event_name || (r.eventName && /^[A-Z][A-Z0-9_]{2,63}$/.test(r.eventName) ? r.eventName : x.event_name) }));
    setAdded(r.fresh.length);
  };

  const request = useMemo(() => ({
    eventName: d.event_name || 'YOUR_EVENT_NAME', source: 'YOUR_SOURCE', eventId: 'ORDER-10045-CONFIRMED', customerId: 'CUST_98765',
    timestamp: '2026-12-10T10:30:00Z', locale: 'en-IN', payload: sampleFromSchema(d.payload_schema),
  }), [d.event_name, d.payload_schema]);
  const requestText = JSON.stringify(request, null, 2);

  return (
    <Drawer open wide title={initial.id ? initial.display_name || initial.event_name : 'New event'} subtitle="Name the event, then describe its payload — paste one and the fields are detected for you."
      onClose={onClose} footer={readOnly ? <Button variant="secondary" onClick={onClose}>Close</Button> : <>
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button onClick={() => save.mutate()} disabled={save.isPending || !nameOk || !d.display_name.trim() || schemaErrors.length > 0 || d.supported_channels.length === 0}>
          {save.isPending ? 'Saving…' : 'Save event'}</Button></>}>
      <fieldset disabled={readOnly} className="grid gap-6 lg:grid-cols-5">
        {/* ------------------------------------------------ left: the event + its fields */}
        <div className="space-y-4 lg:col-span-3">
          {msg && <Notice tone="error">{msg}</Notice>}
          <section className="space-y-3">
            <p className="text-xs font-bold uppercase tracking-wider text-slate-500">1 · The event</p>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Event name" hint="Exactly what your system sends as eventName" error={d.event_name && !nameOk ? 'Use UPPER_SNAKE_CASE, 3–64 characters' : null}>
                <input className={`${inputCls} font-mono`} value={d.event_name} onChange={(e) => setD({ ...d, event_name: e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '_') })} placeholder="FLIGHT_BOOKING_CONFIRMED" disabled={readOnly || Boolean(initial.id)} />
              </Field>
              <Field label="Friendly name"><input className={inputCls} value={d.display_name} onChange={(e) => setD({ ...d, display_name: e.target.value })} placeholder="Flight booking confirmed" /></Field>
              <Field label="Category"><input className={inputCls} value={d.category} onChange={(e) => setD({ ...d, category: e.target.value })} placeholder="booking, payment…" /></Field>
              <Field label="Status">
                <div className="flex h-9 items-center gap-2"><Toggle checked={d.status === 'active'} onChange={(v) => setD({ ...d, status: v ? 'active' : 'inactive' })} label="Event active" />
                  <span className="text-sm text-slate-700">{d.status === 'active' ? 'On — accepted' : 'Off — refused'}</span></div>
              </Field>
            </div>
            <Field label="Description"><input className={inputCls} value={d.description} onChange={(e) => setD({ ...d, description: e.target.value })} placeholder="When is this sent?" /></Field>
            <Field label="Channels this event can trigger">
              <div className="flex flex-wrap gap-1.5">
                {ALL_CHANNELS.map((c) => {
                  const on = d.supported_channels.includes(c);
                  return <button key={c} type="button" aria-pressed={on} onClick={() => setD({ ...d, supported_channels: on ? d.supported_channels.filter((x) => x !== c) : [...d.supported_channels, c] })}
                    className={`rounded-full border px-2.5 py-1 text-xs font-medium ${on ? 'border-brand-600 bg-brand-50 text-brand-700' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}>{CHANNEL_LABEL[c]}</button>;
                })}
              </div>
            </Field>
          </section>

          <section className="rounded-xl border border-slate-200">
            <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-4 py-2.5">
              <div><p className="text-xs font-bold uppercase tracking-wider text-slate-500">3 · Payload fields ({d.payload_schema.length})</p>
                <p className="text-xs text-slate-500">Available in messages as <code className="rounded bg-slate-100 px-1">{'{{fieldName}}'}</code>. Required fields must be in every event.</p></div>
              <Button size="sm" variant="secondary" onClick={() => setD({ ...d, payload_schema: [...d.payload_schema, { path: '', type: 'string', required: false }] })}><Plus className="mr-1 h-3.5 w-3.5" />Field</Button>
            </div>
            {d.payload_schema.length === 0 ? (
              <p className="px-4 py-6 text-center text-sm text-slate-500">No fields yet — paste your payload on the right and they appear here.</p>
            ) : (
              <table className="w-full text-xs">
                <thead className="text-left text-[11px] text-slate-500"><tr>
                  <th className="px-3 py-1.5 font-medium">Field</th><th className="px-2 py-1.5 font-medium">Type</th><th className="px-2 py-1.5 font-medium">Example</th>
                  <th className="px-2 py-1.5 text-center font-medium">Required</th><th className="px-2 py-1.5 text-center font-medium" title="Personal data — masked in logs and the dashboard">Private</th><th /></tr></thead>
                <tbody className="divide-y divide-slate-100">
                  {d.payload_schema.map((f, i) => (
                    <tr key={i}>
                      <td className="px-3 py-1"><input className={`${inputCls} h-8 py-1 font-mono text-xs`} value={f.path} placeholder="customerName or hotel.name" aria-label="Field path" onChange={(e) => setField(i, { path: e.target.value.trim() })} /></td>
                      <td className="px-2 py-1"><select className={`${selectCls} h-8 py-1 text-xs`} value={f.type} aria-label="Field type" onChange={(e) => setField(i, { type: e.target.value as SchemaField['type'] })}>
                        {TYPES.map((t) => <option key={t} value={t}>{t}</option>)}</select></td>
                      <td className="px-2 py-1"><input className={`${inputCls} h-8 py-1 text-xs`} value={f.example === undefined || f.example === null ? '' : typeof f.example === 'object' ? JSON.stringify(f.example) : String(f.example)} placeholder="example" aria-label="Example value" onChange={(e) => setField(i, { example: e.target.value })} /></td>
                      <td className="px-2 py-1 text-center"><input type="checkbox" aria-label={`${f.path} required`} checked={Boolean(f.required)} onChange={(e) => setField(i, { required: e.target.checked })} /></td>
                      <td className="px-2 py-1 text-center"><input type="checkbox" aria-label={`${f.path} private`} checked={Boolean(f.pii)} onChange={(e) => setField(i, { pii: e.target.checked })} /></td>
                      <td className="pr-2"><button type="button" aria-label="Remove field" onClick={() => setD({ ...d, payload_schema: d.payload_schema.filter((_, j) => j !== i) })}
                        className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"><Trash2 className="h-4 w-4" /></button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {schemaErrors.length > 0 && d.payload_schema.length > 0 && <div className="p-3"><Notice tone="warn">{schemaErrors.map((e) => `${e.field} ${e.message}`).join(' · ')}</Notice></div>}
          </section>
        </div>

        {/* ------------------------------------------------ right: fixed request format + paste your payload */}
        <div className="space-y-4 lg:col-span-2">
          <section className="rounded-xl border border-slate-200 bg-slate-50/60 p-4">
            <div className="flex items-start justify-between gap-2">
              <div><p className="text-xs font-bold uppercase tracking-wider text-slate-500">2 · Paste your payload</p>
                <p className="mt-0.5 text-xs text-slate-500">Your data only, or a whole request — fields are detected automatically.</p></div>
              <ClipboardPaste className="h-4 w-4 text-slate-400" />
            </div>
            <textarea className={`${inputCls} mt-2 h-40 font-mono text-xs`} value={paste} aria-label="Your payload JSON"
              placeholder={'{\n  "customerName": "Rahul",\n  "booking": { "pnr": "PNR123", "amount": 4599.5 }\n}'}
              onChange={(e) => { setPaste(e.target.value); setAdded(null); }}
              onPaste={(e) => { const t = e.clipboardData.getData('text'); setTimeout(() => addDetected(t), 0); }} />
            {det && !det.ok && <p className="mt-1 text-xs text-amber-700">{det.error}</p>}
            {det?.ok && (
              <div className="mt-2 space-y-2">
                <p className="text-xs text-slate-600">
                  <CheckCircle2 className="mr-1 inline h-3.5 w-3.5 text-emerald-600" />{det.fields.length} field{det.fields.length === 1 ? '' : 's'} detected{det.envelope ? ' (from the request’s payload)' : ''}
                  {added !== null && added > 0 && <> · <b>{added} added</b> to the list</>}
                </p>
                <div className="flex flex-wrap gap-1">
                  {det.fields.map((f) => (
                    <span key={f.path} className={cn('inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[11px]', det.fresh.some((x) => x.path === f.path) ? 'border-amber-200 bg-amber-50 text-amber-800' : 'border-slate-200 bg-white text-slate-600')}>
                      {f.pii && <Lock className="h-2.5 w-2.5" />}{f.path}<span className="text-slate-400">{f.type}</span>
                    </span>
                  ))}
                </div>
                {det.fresh.length > 0 && <Button size="sm" onClick={() => addDetected(paste)}><Wand2 className="mr-1 h-3.5 w-3.5" />Add {det.fresh.length} new field{det.fresh.length === 1 ? '' : 's'}</Button>}
                <p className="text-[11px] text-slate-500">Private (<Lock className="inline h-2.5 w-2.5" />) is pre-ticked for names, emails and phone numbers. Adjust types and required on the left.</p>
              </div>
            )}
          </section>

          <section className="rounded-xl border border-slate-200 p-4">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-bold uppercase tracking-wider text-slate-500">Request format</p>
              <CopyButton text={requestText} label="Copy sample request" />
            </div>
            <p className="mt-0.5 text-xs text-slate-500">Every event uses this same shape. Only <code className="rounded bg-slate-100 px-1">payload</code> changes per event.</p>
            <pre className="mt-2 max-h-64 overflow-auto rounded-lg bg-slate-950 p-3 font-mono text-[11px] leading-relaxed text-slate-100">{requestText}</pre>
            <dl className="mt-3 space-y-1.5">
              {ENVELOPE.map((x) => (
                <div key={x.key} className="flex gap-2 text-[11px]">
                  <dt className="w-24 shrink-0"><code className="font-mono font-semibold text-slate-800">{x.key}</code>
                    <span className={cn('ml-1', x.need === 'required' ? 'text-red-600' : x.need === 'recommended' ? 'text-amber-700' : 'text-slate-400')}>{x.need === 'required' ? '*' : x.need === 'recommended' ? '•' : ''}</span></dt>
                  <dd className="text-slate-600">{x.text}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-2 text-[10px] text-slate-400"><span className="text-red-600">*</span> required · <span className="text-amber-700">•</span> recommended</p>
          </section>
        </div>
      </fieldset>
    </Drawer>
  );
}
