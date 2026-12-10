// RTM console → Mapping: which templates an event triggers, in priority order, with optional conditions.
// One event → many templates (e.g. push + email); the server sends each active, approved, matching one.
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Filter, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui';
import { ConfirmDialog } from '@/components/audiences/ConfirmDialog';
import { CHANNEL_LABEL, LIVE_CHANNELS, type Condition, type ConditionRule, type Mapping } from '@/lib/rtm-console';
import { Drawer, Empty, Field, Loading, Notice, Toggle, errMsg, inputCls, selectCls, type ScreenProps } from './RtmUi';

const OPS: { op: ConditionRule['op']; label: string; needsValue: boolean }[] = [
  { op: 'eq', label: 'equals', needsValue: true }, { op: 'neq', label: 'does not equal', needsValue: true },
  { op: 'gt', label: 'is greater than', needsValue: true }, { op: 'gte', label: 'is at least', needsValue: true },
  { op: 'lt', label: 'is less than', needsValue: true }, { op: 'lte', label: 'is at most', needsValue: true },
  { op: 'contains', label: 'contains', needsValue: true }, { op: 'in', label: 'is one of (comma-separated)', needsValue: true },
  { op: 'exists', label: 'is present', needsValue: false }, { op: 'not_exists', label: 'is missing', needsValue: false },
];

type Draft = { id: string | null; event_type_id: string; template_id: string; priority: number; condition: Condition; status: 'active' | 'inactive' };

function describe(c: Condition | null) {
  if (!c || c.rules.length === 0) return 'Always';
  return c.rules.map((r) => `${r.path} ${OPS.find((o) => o.op === r.op)?.label ?? r.op}${r.value !== undefined && r.op !== 'exists' && r.op !== 'not_exists' ? ` ${Array.isArray(r.value) ? r.value.join(', ') : String(r.value)}` : ''}`)
    .join(c.match === 'any' ? ' OR ' : ' AND ');
}

export function RtmMappings({ api, qk, can }: ScreenProps) {
  const qc = useQueryClient();
  const maps = useQuery({ queryKey: [...qk, 'mappings'], queryFn: () => api.mappings() });
  const events = useQuery({ queryKey: [...qk, 'event-types'], queryFn: () => api.eventTypes() });
  const templates = useQuery({ queryKey: [...qk, 'templates'], queryFn: () => api.templates() });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [del, setDel] = useState<Mapping | null>(null);
  const canWrite = can('journeys.write');
  const refresh = () => qc.invalidateQueries({ queryKey: qk });
  const toggle = useMutation({
    mutationFn: (m: Mapping) => api.saveMapping({ id: m.id, event_type_id: m.event_type_id, template_id: m.template_id, priority: m.priority, condition: m.condition, status: m.status === 'active' ? 'inactive' : 'active' }),
    onSuccess: refresh,
  });
  const remove = useMutation({ mutationFn: (id: string) => api.deleteMapping(id), onSuccess: () => { setDel(null); void refresh(); } });

  const grouped = useMemo(() => {
    const g = new Map<string, { event_type_id: string; event_name: string; rows: Mapping[] }>();
    for (const e of events.data ?? []) g.set(e.id, { event_type_id: e.id, event_name: e.event_name, rows: [] });
    for (const m of maps.data ?? []) g.get(m.event_type_id)?.rows.push(m);
    return [...g.values()].sort((a, b) => a.event_name.localeCompare(b.event_name));
  }, [maps.data, events.data]);

  if (maps.isLoading || events.isLoading) return <Loading />;
  if (maps.error) return <Notice tone="error">{errMsg(maps.error)}</Notice>;
  const mutError = toggle.error ?? remove.error;

  return (
    <div className="space-y-4">
      <p className="text-sm text-slate-600">When an event arrives, each <b>active</b> mapping is checked in priority order (lowest number first). A template is sent only if it is active, has an approved version, its channel is live and the condition matches.</p>
      {mutError && <Notice tone="error">{errMsg(mutError)}</Notice>}
      {grouped.length === 0 ? <Empty title="No events registered">Register an event first, then map templates to it.</Empty> : grouped.map((g) => (
        <div key={g.event_type_id} className="rounded-xl border border-slate-200 bg-white">
          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-2.5">
            <p className="font-mono text-xs font-semibold text-slate-900">{g.event_name}</p>
            {canWrite && <Button size="sm" variant="secondary" onClick={() => setDraft({ id: null, event_type_id: g.event_type_id, template_id: '', priority: (g.rows.at(-1)?.priority ?? 0) + 10, condition: { match: 'all', rules: [] }, status: 'active' })}>
              <Plus className="mr-1 h-3.5 w-3.5" />Map template</Button>}
          </div>
          {g.rows.length === 0 ? <p className="px-4 py-3 text-sm text-slate-500">No templates mapped — events are recorded as <b>NO_MAPPING</b> and nothing is sent.</p> : (
            <ul className="divide-y divide-slate-100">
              {g.rows.map((m) => {
                const warn = !m.approved ? 'no approved version' : m.template_status !== 'active' ? 'template inactive' : !LIVE_CHANNELS.includes(m.channel) ? 'channel not live yet' : null;
                return (
                  <li key={m.id} className="flex flex-wrap items-center gap-3 px-4 py-2.5 text-sm">
                    <span className="w-10 text-xs tabular-nums text-slate-500" title="Priority">#{m.priority}</span>
                    <ArrowRight className="h-4 w-4 text-slate-300" />
                    <button type="button" className="min-w-0 flex-1 text-left" disabled={!canWrite}
                      onClick={() => setDraft({ id: m.id, event_type_id: m.event_type_id, template_id: m.template_id, priority: m.priority, condition: m.condition ?? { match: 'all', rules: [] }, status: m.status })}>
                      <p className="font-medium text-slate-900">{m.template_name} <span className="text-xs font-normal text-slate-500">· {CHANNEL_LABEL[m.channel]}</span></p>
                      <p className="flex items-center gap-1 text-xs text-slate-500"><Filter className="h-3 w-3" />{describe(m.condition)}</p>
                    </button>
                    {warn && m.status === 'active' && <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[11px] text-amber-800">Will be skipped: {warn}</span>}
                    <Toggle checked={m.status === 'active'} disabled={!canWrite || toggle.isPending} onChange={() => toggle.mutate(m)} label={`Mapping ${m.template_name} active`} />
                    {canWrite && <button type="button" aria-label={`Remove mapping ${m.template_name}`} onClick={() => setDel(m)} className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"><Trash2 className="h-4 w-4" /></button>}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ))}
      <ConfirmDialog open={Boolean(del)} title="Remove this mapping?" confirmLabel="Remove mapping" loadingLabel="Removing…"
        message={`${del?.template_name ?? ''} will no longer be sent for this event. The template itself is kept. Tip: switch the mapping off instead if you may need it again.`}
        onConfirm={() => { if (del) remove.mutate(del.id); }} onCancel={() => setDel(null)} loading={remove.isPending} />
      {draft && <MappingEditor api={api} draft={draft} templates={templates.data ?? []} eventName={grouped.find((g) => g.event_type_id === draft.event_type_id)?.event_name ?? ''}
        schema={events.data?.find((e) => e.id === draft.event_type_id)?.payload_schema.map((f) => f.path) ?? []}
        onClose={() => setDraft(null)} onSaved={() => { setDraft(null); void refresh(); }} />}
    </div>
  );
}

function MappingEditor({ api, draft: initial, templates, eventName, schema, onClose, onSaved }: {
  api: ScreenProps['api']; draft: Draft; templates: { id: string; name: string; channel: Mapping['channel']; status: string; approved_version: unknown }[];
  eventName: string; schema: string[]; onClose: () => void; onSaved: () => void;
}) {
  const [d, setD] = useState<Draft>(initial);
  const save = useMutation({
    mutationFn: () => api.saveMapping({ ...d, condition: d.condition.rules.length ? d.condition : null }),
    onSuccess: onSaved,
  });
  const setRule = (i: number, patch: Partial<ConditionRule>) => setD({ ...d, condition: { ...d.condition, rules: d.condition.rules.map((r, j) => (j === i ? { ...r, ...patch } : r)) } });
  const parseValue = (op: ConditionRule['op'], raw: string): unknown => {
    if (op === 'in') return raw.split(',').map((x) => x.trim()).filter(Boolean);
    if (raw.trim() !== '' && !isNaN(Number(raw)) && ['gt', 'gte', 'lt', 'lte', 'eq', 'neq'].includes(op)) return Number(raw);
    if (raw === 'true' || raw === 'false') return raw === 'true';
    return raw;
  };
  return (
    <Drawer open title={d.id ? 'Edit mapping' : 'Map a template'} subtitle={<span className="font-mono">{eventName}</span>} onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={() => save.mutate()} disabled={!d.template_id || save.isPending}>{save.isPending ? 'Saving…' : 'Save mapping'}</Button></>}>
      <div className="space-y-4">
        {save.error && <Notice tone="error">{errMsg(save.error)}</Notice>}
        <Field label="Template">
          <select className={selectCls} value={d.template_id} onChange={(e) => setD({ ...d, template_id: e.target.value })}>
            <option value="">Choose a template…</option>
            {templates.map((t) => <option key={t.id} value={t.id}>{t.name} — {CHANNEL_LABEL[t.channel]}{t.approved_version ? '' : ' (not approved yet)'}{t.status === 'active' ? '' : ' (inactive)'}</option>)}
          </select>
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Priority" hint="Lower runs first"><input className={inputCls} inputMode="numeric" value={d.priority} onChange={(e) => setD({ ...d, priority: parseInt(e.target.value, 10) || 0 })} /></Field>
          <Field label="Status"><div className="flex h-9 items-center gap-2"><Toggle checked={d.status === 'active'} onChange={(v) => setD({ ...d, status: v ? 'active' : 'inactive' })} label="Mapping active" /><span className="text-sm text-slate-700">{d.status === 'active' ? 'Active' : 'Inactive'}</span></div></Field>
        </div>
        <div className="rounded-xl border border-slate-200 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-semibold text-slate-900">Send only when</p>
            <select className={`${selectCls} w-44 text-xs`} value={d.condition.match} onChange={(e) => setD({ ...d, condition: { ...d.condition, match: e.target.value as 'all' | 'any' } })} aria-label="Match">
              <option value="all">all rules match</option><option value="any">any rule matches</option>
            </select>
          </div>
          {d.condition.rules.length === 0 && <p className="mt-2 text-sm text-slate-500">No rules — the template is sent for every event.</p>}
          <div className="mt-2 space-y-2">
            {d.condition.rules.map((r, i) => {
              const op = OPS.find((o) => o.op === r.op)!;
              return (
                <div key={i} className="grid grid-cols-12 gap-2">
                  <input list="rtm-schema-paths" className={`${inputCls} col-span-4 font-mono text-xs`} value={r.path} placeholder="amount" onChange={(e) => setRule(i, { path: e.target.value.trim() })} aria-label="Field" />
                  <select className={`${selectCls} col-span-4 text-xs`} value={r.op} onChange={(e) => setRule(i, { op: e.target.value as ConditionRule['op'] })} aria-label="Operator">
                    {OPS.map((o) => <option key={o.op} value={o.op}>{o.label}</option>)}
                  </select>
                  <input className={`${inputCls} col-span-3 text-xs`} disabled={!op.needsValue} value={r.value === undefined ? '' : Array.isArray(r.value) ? r.value.join(', ') : String(r.value)}
                    onChange={(e) => setRule(i, { value: parseValue(r.op, e.target.value) })} aria-label="Value" />
                  <button type="button" aria-label="Remove rule" className="col-span-1 rounded p-1 text-slate-400 hover:text-red-600" onClick={() => setD({ ...d, condition: { ...d.condition, rules: d.condition.rules.filter((_, j) => j !== i) } })}><Trash2 className="h-4 w-4" /></button>
                </div>
              );
            })}
          </div>
          <datalist id="rtm-schema-paths">{schema.map((p) => <option key={p} value={p} />)}</datalist>
          <Button size="sm" variant="secondary" className="mt-2" onClick={() => setD({ ...d, condition: { ...d.condition, rules: [...d.condition.rules, { path: schema[0] ?? '', op: 'eq', value: '' }] } })}><Plus className="mr-1 h-3.5 w-3.5" />Rule</Button>
          <p className="mt-2 text-xs text-slate-500">Paths read the payload (e.g. <code>amount</code>, <code>hotel.name</code>); use <code>event.source</code> for event fields.</p>
        </div>
      </div>
    </Drawer>
  );
}
