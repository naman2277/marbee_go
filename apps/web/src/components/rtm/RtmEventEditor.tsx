// RTM console → event editor: an event Marbee accepts and the payload schema it must match (used by the Events screen).
// The server validates every event against this schema at ingest (sql/132 mirrors @rtm-engine/validate.ts).
import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Plus, Trash2, Wand2 } from 'lucide-react';
import { inferSchema, validateSchemaDefinition } from '@rtm-engine/validate.ts';
import { Button } from '@/components/ui';
import { CHANNEL_LABEL, type Channel, type SchemaField } from '@/lib/rtm-console';
import { Drawer, Field, Notice, Toggle, errMsg, inputCls, selectCls, type ScreenProps } from './RtmUi';

const TYPES: SchemaField['type'][] = ['string', 'number', 'integer', 'boolean', 'date', 'datetime', 'time', 'email', 'phone', 'url', 'object', 'array'];
const ALL_CHANNELS: Channel[] = ['web_push', 'email', 'sms', 'whatsapp', 'rcs', 'app_push'];

export type EventDraft = { id: string | null; event_name: string; display_name: string; description: string; category: string;
  payload_schema: SchemaField[]; supported_channels: Channel[]; status: 'active' | 'inactive' };

export const blankEvent = (): EventDraft => ({ id: null, event_name: '', display_name: '', description: '', category: 'general', payload_schema: [], supported_channels: ['web_push'], status: 'active' });

export function EventEditor({ api, draft: initial, readOnly, onClose, onSaved }: { api: ScreenProps['api']; draft: EventDraft; readOnly: boolean; onClose: () => void; onSaved: () => void }) {
  const [d, setD] = useState<EventDraft>(initial);
  const [sample, setSample] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => api.saveEventType({ ...d, description: d.description || null }),
    onSuccess: onSaved, onError: (e) => setMsg(errMsg(e)),
  });
  const schemaErrors = validateSchemaDefinition(d.payload_schema);
  const nameOk = /^[A-Z][A-Z0-9_]{2,63}$/.test(d.event_name);
  const setField = (i: number, patch: Partial<SchemaField>) => setD({ ...d, payload_schema: d.payload_schema.map((f, j) => (j === i ? { ...f, ...patch } : f)) });

  const infer = () => {
    try {
      const parsed = JSON.parse(sample);
      const fields = inferSchema(parsed.payload && typeof parsed.payload === 'object' ? parsed.payload : parsed) as SchemaField[];
      const known = new Set(d.payload_schema.map((f) => f.path));
      setD({ ...d, payload_schema: [...d.payload_schema, ...fields.filter((f) => !known.has(f.path))] });
      if (parsed.eventName && !d.event_name) setD((x) => ({ ...x, event_name: String(parsed.eventName) }));
      setMsg(null);
    } catch { setMsg('Sample is not valid JSON'); }
  };

  return (
    <Drawer open wide title={initial.id ? initial.display_name || initial.event_name : 'New event'} subtitle="Describe the event and the data it carries. Events that don’t match are refused, so bad data never reaches customers."
      onClose={onClose} footer={readOnly ? <Button variant="secondary" onClick={onClose}>Close</Button> : <>
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button onClick={() => save.mutate()} disabled={save.isPending || !nameOk || !d.display_name.trim() || schemaErrors.length > 0 || d.supported_channels.length === 0}>
          {save.isPending ? 'Saving…' : 'Save event'}</Button></>}>
      <fieldset disabled={readOnly} className="space-y-4">
        {msg && <Notice tone="error">{msg}</Notice>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Event name" hint="Exactly what your system sends as eventName, e.g. FLIGHT_BOOKING_CONFIRMED" error={d.event_name && !nameOk ? 'Use UPPER_SNAKE_CASE, 3–64 characters' : null}>
            <input className={`${inputCls} font-mono`} value={d.event_name} onChange={(e) => setD({ ...d, event_name: e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '_') })} placeholder="FLIGHT_BOOKING_CONFIRMED" />
          </Field>
          <Field label="Friendly name"><input className={inputCls} value={d.display_name} onChange={(e) => setD({ ...d, display_name: e.target.value })} placeholder="Flight booking confirmed" /></Field>
          <Field label="Category"><input className={inputCls} value={d.category} onChange={(e) => setD({ ...d, category: e.target.value })} /></Field>
          <Field label="Status">
            <div className="flex h-9 items-center gap-2"><Toggle checked={d.status === 'active'} onChange={(v) => setD({ ...d, status: v ? 'active' : 'inactive' })} label="Event active" />
              <span className="text-sm text-slate-700">{d.status === 'active' ? 'On — events are accepted' : 'Off — events are refused'}</span></div>
          </Field>
        </div>
        <Field label="Description"><input className={inputCls} value={d.description} onChange={(e) => setD({ ...d, description: e.target.value })} /></Field>
        <Field label="Channels this event can trigger">
          <div className="flex flex-wrap gap-1.5">
            {ALL_CHANNELS.map((c) => {
              const on = d.supported_channels.includes(c);
              return <button key={c} type="button" aria-pressed={on} onClick={() => setD({ ...d, supported_channels: on ? d.supported_channels.filter((x) => x !== c) : [...d.supported_channels, c] })}
                className={`rounded-full border px-2.5 py-1 text-xs font-medium ${on ? 'border-brand-600 bg-brand-50 text-brand-700' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}>{CHANNEL_LABEL[c]}</button>;
            })}
          </div>
        </Field>

        <div className="rounded-xl border border-slate-200">
          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-2">
            <div><p className="text-sm font-semibold text-slate-900">Data fields</p><p className="text-xs text-slate-500">What each event carries. Use them in messages as {"{{fieldName}}"}.</p></div>
            <Button size="sm" variant="secondary" onClick={() => setD({ ...d, payload_schema: [...d.payload_schema, { path: '', type: 'string', required: false }] })}><Plus className="mr-1 h-3.5 w-3.5" />Field</Button>
          </div>
          <div className="space-y-2 p-3">
            {d.payload_schema.length === 0 && <p className="text-sm text-slate-500">No fields yet. Add them, or paste a sample event below.</p>}
            {d.payload_schema.map((f, i) => (
              <div key={i} className="grid grid-cols-12 items-center gap-2">
                <input className={`${inputCls} col-span-4 font-mono text-xs`} value={f.path} placeholder="customerName or hotel.name" aria-label="Field path"
                  onChange={(e) => setField(i, { path: e.target.value.trim() })} />
                <select className={`${selectCls} col-span-2 text-xs`} value={f.type} aria-label="Field type" onChange={(e) => setField(i, { type: e.target.value as SchemaField['type'] })}>
                  {TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
                <input className={`${inputCls} col-span-3 text-xs`} value={f.example === undefined ? '' : String(f.example)} placeholder="example" aria-label="Example value"
                  onChange={(e) => setField(i, { example: e.target.value })} />
                <label className="col-span-1 flex items-center gap-1 text-[11px] text-slate-600"><input type="checkbox" checked={Boolean(f.required)} onChange={(e) => setField(i, { required: e.target.checked })} />Required</label>
                <label className="col-span-1 flex items-center gap-1 text-[11px] text-slate-600" title="Personal data — hidden in logs and the dashboard"><input type="checkbox" checked={Boolean(f.pii)} onChange={(e) => setField(i, { pii: e.target.checked })} />Private</label>
                <button type="button" aria-label="Remove field" onClick={() => setD({ ...d, payload_schema: d.payload_schema.filter((_, j) => j !== i) })}
                  className="col-span-1 justify-self-end rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"><Trash2 className="h-4 w-4" /></button>
              </div>
            ))}
            {schemaErrors.length > 0 && d.payload_schema.length > 0 && <Notice tone="warn">{schemaErrors.map((e) => `${e.field} ${e.message}`).join(' · ')}</Notice>}
          </div>
        </div>

        <Field label="Quick start: paste a sample event" hint="Paste the JSON your system sends (the whole request or just the payload). Fields that already exist are kept.">
          <textarea className={`${inputCls} h-28 font-mono text-xs`} value={sample} onChange={(e) => setSample(e.target.value)} placeholder='{ "eventName": "FLIGHT_BOOKING_CONFIRMED", "payload": { "customerName": "Rahul" } }' />
        </Field>
        <Button size="sm" variant="secondary" onClick={infer} disabled={!sample.trim()}><Wand2 className="mr-1 h-3.5 w-3.5" />Add fields from sample</Button>
      </fieldset>
    </Drawer>
  );
}
