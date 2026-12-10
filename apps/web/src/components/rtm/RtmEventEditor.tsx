// RTM console → event editor: an event Marbee accepts and the payload it carries (used by the Events screen).
// Every request has the same fixed envelope (eventName, source, eventId, customerId, timestamp, locale, email, mobile, token, payload);
// only `payload` is yours. Paste your payload (or a whole request) and its fields are detected automatically — those
// fields are what templates can personalise with. The server validates every event against this schema at ingest
// (sql/132 mirrors @rtm-engine/validate.ts).
import { useEffect, useMemo, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Check, CheckCircle2, ChevronLeft, ChevronRight, ClipboardPaste, Lock, Plus, Trash2, Wand2, X, Zap } from 'lucide-react';
import { inferSchema, validateSchemaDefinition } from '@rtm-engine/validate.ts';
import { Button } from '@/components/ui';
import { CHANNEL_LABEL, type Channel, type SchemaField } from '@/lib/rtm-console';
import { REQUEST_FIELDS, exampleRequest } from '@/lib/rtm-request';
import { cn } from '@/lib/utils';
import { CopyButton, Field, Notice, Toggle, errMsg, inputCls, selectCls, type ScreenProps } from './RtmUi';

const TYPES: SchemaField['type'][] = ['string', 'number', 'integer', 'boolean', 'date', 'datetime', 'time', 'email', 'phone', 'url', 'object', 'array'];
const ALL_CHANNELS: Channel[] = ['web_push', 'email', 'sms', 'whatsapp', 'rcs', 'app_push'];

export type EventDraft = { id: string | null; event_name: string; display_name: string; description: string; category: string;
  payload_schema: SchemaField[]; supported_channels: Channel[]; status: 'active' | 'inactive' };

export const blankEvent = (): EventDraft => ({ id: null, event_name: '', display_name: '', description: '', category: 'general', payload_schema: [], supported_channels: ['web_push'], status: 'active' });

/** The fixed part of every request — the same for every event (shared with the API reference). */
const ENVELOPE = REQUEST_FIELDS;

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
  const envelope = typeof o.payload === 'object' && o.payload !== null && ['eventName', 'eventId', 'customerId', 'email', 'mobile', 'token'].some((k) => k in o);
  const fields = inferSchema(envelope ? o.payload : o) as SchemaField[];
  const known = new Set(existing.map((f) => f.path));
  return { ok: true, fields, fresh: fields.filter((f) => !known.has(f.path)), envelope, eventName: envelope && typeof o.eventName === 'string' ? o.eventName : undefined };
}

export function EventEditor({ api, draft: initial, readOnly, onClose, onSaved }: { api: ScreenProps['api']; draft: EventDraft; readOnly: boolean; onClose: () => void; onSaved: () => void }) {
  const [d, setD] = useState<EventDraft>(initial);
  const [paste, setPaste] = useState('');
  const [added, setAdded] = useState<number | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [step, setStep] = useState(1);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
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

  const request = useMemo(() => exampleRequest(d.event_name, sampleFromSchema(d.payload_schema)), [d.event_name, d.payload_schema]);
  const requestText = JSON.stringify(request, null, 2);

  const step1Ok = nameOk && Boolean(d.display_name.trim()) && d.supported_channels.length > 0;
  const step2Ok = schemaErrors.length === 0;
  const canSave = step1Ok && step2Ok && !save.isPending;
  const STEPS = [
    { n: 1, label: 'Details', text: 'Name, category, channels', ok: step1Ok },
    { n: 2, label: 'Payload', text: `${d.payload_schema.length} field${d.payload_schema.length === 1 ? '' : 's'}`, ok: step2Ok },
    { n: 3, label: 'Review', text: 'Request your system sends', ok: true },
  ];
  const reach = (n: number) => n === 1 || (n === 2 && (step1Ok || Boolean(initial.id))) || (n === 3 && ((step1Ok && step2Ok) || Boolean(initial.id)));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-[2px]" onClick={onClose} role="presentation">
      <div role="dialog" aria-modal="true" aria-label={initial.id ? 'Edit event' : 'New event'} onClick={(e) => e.stopPropagation()}
        className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
        {/* ------------------------------------------------ header + stepper */}
        <header className="border-b border-slate-200 px-6 pb-4 pt-5">
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-700"><Zap className="h-5 w-5" /></span>
              <div className="min-w-0">
                <h2 className="truncate text-base font-bold text-slate-900">{initial.id ? initial.display_name || initial.event_name : 'New event'}</h2>
                <p className="text-xs text-slate-500">{readOnly ? 'View only' : 'An event your system sends to Marbee, and the data it carries.'}</p>
              </div>
            </div>
            <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100" aria-label="Close"><X className="h-4 w-4" /></button>
          </div>
          <ol className="mt-4 grid grid-cols-3 gap-2">
            {STEPS.map((x) => {
              const active = step === x.n; const done = step > x.n && x.ok;
              return (
                <li key={x.n}>
                  <button type="button" disabled={!reach(x.n)} onClick={() => setStep(x.n)} aria-current={active ? 'step' : undefined}
                    className={cn('flex w-full items-center gap-2.5 rounded-xl border px-3 py-2 text-left transition disabled:cursor-not-allowed disabled:opacity-50',
                      active ? 'border-brand-300 bg-brand-50/70' : 'border-slate-200 hover:bg-slate-50')}>
                    <span className={cn('flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-bold',
                      done ? 'bg-emerald-600 text-white' : active ? 'bg-brand-600 text-white' : 'bg-slate-100 text-slate-500')}>
                      {done ? <Check className="h-3.5 w-3.5" /> : x.n}</span>
                    <span className="min-w-0">
                      <span className={cn('block text-xs font-bold', active ? 'text-brand-800' : 'text-slate-800')}>{x.label}</span>
                      <span className="block truncate text-[10px] text-slate-500">{x.text}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </header>

        {/* ------------------------------------------------ body */}
        <fieldset disabled={readOnly} className="min-h-0 flex-1 overflow-y-auto bg-slate-50/50 px-6 py-5">
          {msg && <div className="mb-4"><Notice tone="error">{msg}</Notice></div>}

          {step === 1 && (
            <div className="space-y-4">
              <div className="rounded-2xl border border-slate-200 bg-white p-4">
                <p className="mb-3 text-xs font-bold uppercase tracking-wider text-slate-500">Identity</p>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Event name" hint="Exactly what your system sends as eventName" error={d.event_name && !nameOk ? 'Use UPPER_SNAKE_CASE, 3–64 characters' : null}>
                    <input className={`${inputCls} font-mono`} value={d.event_name} onChange={(e) => setD({ ...d, event_name: e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '_') })} placeholder="FLIGHT_BOOKING_CONFIRMED" disabled={readOnly || Boolean(initial.id)} autoFocus={!initial.id} />
                  </Field>
                  <Field label="Friendly name" hint="How it appears in the console"><input className={inputCls} value={d.display_name} onChange={(e) => setD({ ...d, display_name: e.target.value })} placeholder="Flight booking confirmed" /></Field>
                  <Field label="Category"><input className={inputCls} value={d.category} onChange={(e) => setD({ ...d, category: e.target.value })} placeholder="booking, payment…" /></Field>
                  <Field label="Description"><input className={inputCls} value={d.description} onChange={(e) => setD({ ...d, description: e.target.value })} placeholder="When is this sent?" /></Field>
                </div>
              </div>
              <div className="rounded-2xl border border-slate-200 bg-white p-4">
                <p className="text-xs font-bold uppercase tracking-wider text-slate-500">Channels</p>
                <p className="mb-3 mt-0.5 text-xs text-slate-500">Which messages this event may trigger. Only Web Push sends today.</p>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {ALL_CHANNELS.map((c) => {
                    const on = d.supported_channels.includes(c);
                    return (
                      <button key={c} type="button" aria-pressed={on} onClick={() => setD({ ...d, supported_channels: on ? d.supported_channels.filter((x) => x !== c) : [...d.supported_channels, c] })}
                        className={cn('flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-xs font-semibold transition',
                          on ? 'border-brand-400 bg-brand-50 text-brand-800' : 'border-slate-200 text-slate-600 hover:border-slate-300')}>
                        {CHANNEL_LABEL[c]}
                        <span className={cn('flex h-4 w-4 items-center justify-center rounded border', on ? 'border-brand-600 bg-brand-600 text-white' : 'border-slate-300 bg-white')}>{on && <Check className="h-3 w-3" />}</span>
                      </button>
                    );
                  })}
                </div>
                {d.supported_channels.length === 0 && <p className="mt-2 text-xs text-red-600">Pick at least one channel.</p>}
              </div>
              <div className="flex items-center justify-between rounded-2xl border border-slate-200 bg-white p-4">
                <div><p className="text-sm font-semibold text-slate-800">Accept this event</p>
                  <p className="text-xs text-slate-500">{d.status === 'active' ? 'On — Marbee accepts and processes it.' : 'Off — requests with this event are refused.'}</p></div>
                <Toggle checked={d.status === 'active'} onChange={(v) => setD({ ...d, status: v ? 'active' : 'inactive' })} label="Event active" />
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-4">
              <div className="rounded-2xl border border-dashed border-brand-300 bg-white p-4">
                <div className="flex items-start gap-3">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-brand-700"><ClipboardPaste className="h-4 w-4" /></span>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-slate-800">Paste an example payload</p>
                    <p className="text-xs text-slate-500">Your data only, or a whole request — the fields are detected and added below.</p>
                  </div>
                </div>
                <textarea className={`${inputCls} mt-3 h-32 font-mono text-xs`} value={paste} aria-label="Your payload JSON"
                  placeholder={'{\n  "customerName": "Rahul",\n  "booking": { "pnr": "PNR123", "amount": 4599.5 }\n}'}
                  onChange={(e) => { setPaste(e.target.value); setAdded(null); }}
                  onPaste={(e) => { const t = e.clipboardData.getData('text'); setTimeout(() => addDetected(t), 0); }} />
                {det && !det.ok && <p className="mt-1 text-xs text-amber-700">{det.error}</p>}
                {det?.ok && (
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <p className="text-xs text-slate-600"><CheckCircle2 className="mr-1 inline h-3.5 w-3.5 text-emerald-600" />{det.fields.length} field{det.fields.length === 1 ? '' : 's'} detected{det.envelope ? ' (from the request’s payload)' : ''}
                      {added !== null && added > 0 && <> · <b>{added} added</b></>}</p>
                    {det.fresh.length > 0 && <Button size="sm" onClick={() => addDetected(paste)}><Wand2 className="mr-1 h-3.5 w-3.5" />Add {det.fresh.length} new field{det.fresh.length === 1 ? '' : 's'}</Button>}
                  </div>
                )}
              </div>

              <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
                <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
                  <div><p className="text-sm font-semibold text-slate-800">Payload fields <span className="font-normal text-slate-400">({d.payload_schema.length})</span></p>
                    <p className="text-xs text-slate-500">Used in messages as <code className="rounded bg-slate-100 px-1">{'{{event.payload.fieldName}}'}</code>. <Lock className="inline h-3 w-3" /> Private = masked in logs.</p></div>
                  <Button size="sm" variant="secondary" onClick={() => setD({ ...d, payload_schema: [...d.payload_schema, { path: '', type: 'string', required: false }] })}><Plus className="mr-1 h-3.5 w-3.5" />Add field</Button>
                </div>
                {d.payload_schema.length === 0 ? (
                  <p className="px-4 py-8 text-center text-sm text-slate-500">No fields yet — paste an example above, or add them one by one.</p>
                ) : (
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 text-left text-[11px] text-slate-500"><tr>
                      <th className="px-4 py-2 font-medium">Field</th><th className="px-2 py-2 font-medium">Type</th><th className="px-2 py-2 font-medium">Example</th>
                      <th className="px-2 py-2 text-center font-medium">Required</th><th className="px-2 py-2 text-center font-medium" title="Personal data — masked in logs and the dashboard">Private</th><th /></tr></thead>
                    <tbody className="divide-y divide-slate-100">
                      {d.payload_schema.map((f, i) => (
                        <tr key={i} className="hover:bg-slate-50/60">
                          <td className="px-4 py-1.5"><input className={`${inputCls} h-8 py-1 font-mono text-xs`} value={f.path} placeholder="customerName or hotel.name" aria-label="Field path" onChange={(e) => setField(i, { path: e.target.value.trim() })} /></td>
                          <td className="px-2 py-1.5"><select className={`${selectCls} h-8 py-1 text-xs`} value={f.type} aria-label="Field type" onChange={(e) => setField(i, { type: e.target.value as SchemaField['type'] })}>
                            {TYPES.map((t) => <option key={t} value={t}>{t}</option>)}</select></td>
                          <td className="px-2 py-1.5"><input className={`${inputCls} h-8 py-1 text-xs`} value={f.example === undefined || f.example === null ? '' : typeof f.example === 'object' ? JSON.stringify(f.example) : String(f.example)} placeholder="example" aria-label="Example value" onChange={(e) => setField(i, { example: e.target.value })} /></td>
                          <td className="px-2 py-1.5 text-center"><input type="checkbox" aria-label={`${f.path} required`} checked={Boolean(f.required)} onChange={(e) => setField(i, { required: e.target.checked })} /></td>
                          <td className="px-2 py-1.5 text-center"><input type="checkbox" aria-label={`${f.path} private`} checked={Boolean(f.pii)} onChange={(e) => setField(i, { pii: e.target.checked })} /></td>
                          <td className="pr-3"><button type="button" aria-label="Remove field" onClick={() => setD({ ...d, payload_schema: d.payload_schema.filter((_, j) => j !== i) })}
                            className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"><Trash2 className="h-4 w-4" /></button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {schemaErrors.length > 0 && d.payload_schema.length > 0 && <div className="p-3"><Notice tone="warn">{schemaErrors.map((e) => `${e.field} ${e.message}`).join(' · ')}</Notice></div>}
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="grid gap-4 lg:grid-cols-5">
              <div className="space-y-3 lg:col-span-2">
                <div className="rounded-2xl border border-slate-200 bg-white p-4">
                  <p className="text-xs font-bold uppercase tracking-wider text-slate-500">Summary</p>
                  <dl className="mt-2 space-y-1.5 text-xs">
                    <div className="flex justify-between gap-2"><dt className="text-slate-500">Event</dt><dd className="truncate font-mono font-semibold text-slate-800">{d.event_name || '—'}</dd></div>
                    <div className="flex justify-between gap-2"><dt className="text-slate-500">Name</dt><dd className="truncate text-slate-800">{d.display_name || '—'}</dd></div>
                    <div className="flex justify-between gap-2"><dt className="text-slate-500">Fields</dt><dd className="text-slate-800">{d.payload_schema.length} ({d.payload_schema.filter((x) => x.required).length} required)</dd></div>
                    <div className="flex justify-between gap-2"><dt className="text-slate-500">Channels</dt><dd className="text-right text-slate-800">{d.supported_channels.map((c) => CHANNEL_LABEL[c]).join(', ') || '—'}</dd></div>
                    <div className="flex justify-between gap-2"><dt className="text-slate-500">Status</dt><dd className="text-slate-800">{d.status === 'active' ? 'Accepting' : 'Off'}</dd></div>
                  </dl>
                </div>
                <div className="rounded-2xl border border-slate-200 bg-white p-4">
                  <p className="text-xs font-bold uppercase tracking-wider text-slate-500">Request fields</p>
                  <dl className="mt-2 space-y-1.5">
                    {ENVELOPE.map((x) => (
                      <div key={x.key} className="flex gap-2 text-[11px]">
                        <dt className="w-24 shrink-0"><code className="font-mono font-semibold text-slate-800">{x.key}</code>
                          <span className={cn('ml-1', x.need === 'required' ? 'text-red-600' : x.need === 'recommended' ? 'text-amber-700' : 'text-slate-400')}>{x.need === 'required' ? '*' : x.need === 'recommended' ? '•' : ''}</span></dt>
                        <dd className="text-slate-600">{x.text}</dd>
                      </div>
                    ))}
                  </dl>
                  <p className="mt-2 text-[10px] text-slate-400"><span className="text-red-600">*</span> required · <span className="text-amber-700">•</span> recommended</p>
                </div>
              </div>
              <div className="lg:col-span-3">
                <div className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-950">
                  <div className="flex items-center justify-between gap-2 border-b border-slate-800 px-4 py-2">
                    <p className="text-xs font-semibold text-slate-300">POST /rtm-events · sample request</p>
                    <CopyButton text={requestText} label="Copy" />
                  </div>
                  <pre className="max-h-[420px] overflow-auto p-4 font-mono text-[11px] leading-relaxed text-slate-100">{requestText}</pre>
                </div>
                <p className="mt-2 text-xs text-slate-500">Every event uses this same shape — only <code className="rounded bg-slate-100 px-1">payload</code> changes.</p>
              </div>
            </div>
          )}
        </fieldset>

        {/* ------------------------------------------------ footer */}
        <footer className="flex items-center justify-between gap-2 border-t border-slate-200 bg-white px-6 py-3">
          <Button variant="secondary" onClick={() => (step === 1 ? onClose() : setStep(step - 1))}>{step === 1 ? 'Cancel' : <><ChevronLeft className="mr-1 h-4 w-4" />Back</>}</Button>
          <div className="flex items-center gap-2">
            {!readOnly && initial.id && step < 3 && <Button variant="secondary" onClick={() => save.mutate()} disabled={!canSave}>{save.isPending ? 'Saving…' : 'Save'}</Button>}
            {step < 3
              ? <Button onClick={() => setStep(step + 1)} disabled={step === 1 ? !step1Ok : !step2Ok}>Next<ChevronRight className="ml-1 h-4 w-4" /></Button>
              : readOnly ? <Button onClick={onClose}>Close</Button>
              : <Button onClick={() => save.mutate()} disabled={!canSave}>{save.isPending ? 'Saving…' : initial.id ? 'Save event' : 'Create event'}</Button>}
          </div>
        </footer>
      </div>
    </div>
  );
}
