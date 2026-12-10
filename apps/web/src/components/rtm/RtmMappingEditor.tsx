// RTM console → Mapping: which templates an event triggers, in priority order, with optional conditions.
// One event → many templates (e.g. push + email); the server sends each active, approved, matching one.
import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui';
import { CHANNEL_LABEL, type Condition, type ConditionRule, type Mapping } from '@/lib/rtm-console';
import { Drawer, Field, Notice, Toggle, errMsg, fieldCls, inputCls, selectCls, type ScreenProps } from './RtmUi';

const OPS: { op: ConditionRule['op']; label: string; needsValue: boolean }[] = [
  { op: 'eq', label: 'equals', needsValue: true }, { op: 'neq', label: 'does not equal', needsValue: true },
  { op: 'gt', label: 'is greater than', needsValue: true }, { op: 'gte', label: 'is at least', needsValue: true },
  { op: 'lt', label: 'is less than', needsValue: true }, { op: 'lte', label: 'is at most', needsValue: true },
  { op: 'contains', label: 'contains', needsValue: true }, { op: 'in', label: 'is one of (comma-separated)', needsValue: true },
  { op: 'exists', label: 'is present', needsValue: false }, { op: 'not_exists', label: 'is missing', needsValue: false },
];

export type MappingDraft = { id: string | null; event_type_id: string; template_id: string; priority: number; condition: Condition; status: 'active' | 'inactive' };

export function describeCondition(c: Condition | null) {
  if (!c || c.rules.length === 0) return 'Always';
  return c.rules.map((r) => `${r.path} ${OPS.find((o) => o.op === r.op)?.label ?? r.op}${r.value !== undefined && r.op !== 'exists' && r.op !== 'not_exists' ? ` ${Array.isArray(r.value) ? r.value.join(', ') : String(r.value)}` : ''}`)
    .join(c.match === 'any' ? ' OR ' : ' AND ');
}

export function MappingEditor({ api, draft: initial, templates, eventName, schema, onClose, onSaved }: {
  api: ScreenProps['api']; draft: MappingDraft; templates: { id: string; name: string; channel: Mapping['channel']; status: string; approved_version: unknown }[];
  eventName: string; schema: string[]; onClose: () => void; onSaved: () => void;
}) {
  const [d, setD] = useState<MappingDraft>(initial);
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
    <Drawer open title={d.id ? 'Edit message' : 'Add a message'} subtitle={<>Sent when <b>{eventName}</b> arrives</>} onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={() => save.mutate()} disabled={!d.template_id || save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button></>}>
      <div className="space-y-4">
        {save.error && <Notice tone="error">{errMsg(save.error)}</Notice>}
        <Field label="Message template" hint="Only approved, switched-on templates are sent.">
          <select className={selectCls} value={d.template_id} onChange={(e) => setD({ ...d, template_id: e.target.value })}>
            <option value="">Choose a message…</option>
            {templates.map((t) => <option key={t.id} value={t.id}>{t.name} — {CHANNEL_LABEL[t.channel]}{t.approved_version ? '' : ' (not approved yet)'}{t.status === 'active' ? '' : ' (inactive)'}</option>)}
          </select>
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Send order" hint="Lower numbers go first"><input className={inputCls} inputMode="numeric" value={d.priority} onChange={(e) => setD({ ...d, priority: parseInt(e.target.value, 10) || 0 })} /></Field>
          <Field label="Sending"><div className="flex h-9 items-center gap-2"><Toggle checked={d.status === 'active'} onChange={(v) => setD({ ...d, status: v ? 'active' : 'inactive' })} label="Sending on" /><span className="text-sm text-slate-700">{d.status === 'active' ? 'On' : 'Paused'}</span></div></Field>
        </div>
        <div className="rounded-xl border border-slate-200 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-semibold text-slate-900">Conditions (optional)</p>
            <select className={`${fieldCls} w-44 text-xs`} value={d.condition.match} onChange={(e) => setD({ ...d, condition: { ...d.condition, match: e.target.value as 'all' | 'any' } })} aria-label="Match">
              <option value="all">all rules match</option><option value="any">any rule matches</option>
            </select>
          </div>
          {d.condition.rules.length === 0 && <p className="mt-2 text-sm text-slate-500">No conditions — sent every time this event arrives.</p>}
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
          <p className="mt-2 text-xs text-slate-500">Pick a data field from the event, e.g. send only when <code>amount</code> is greater than 5000.</p>
        </div>
      </div>
    </Drawer>
  );
}
