import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Pencil, Plus, Trash2, X } from 'lucide-react';
import { Badge, Button, EmptyState } from '@/components/ui';
import { ConfirmDialog } from '@/components/audiences/ConfirmDialog';
import { useAuth } from '@/contexts/AuthContext';
import {
  RULE_KINDS, SUPPRESSION_CHANNELS, cleanCondition, deleteSuppressionRule, describeRule, fetchEligibilitySummary, fetchRuleFields,
  fetchSuppressionRules, fieldLabel, operatorsFor, parseDomains, parseValueList, reorderSuppressionRules, ruleKindLabel,
  saveSuppressionRule, suppressionReasonLabel, toConditionParams, validateCondition, validateRule,
  type FieldKind, type ProfileCondition, type RuleAppliesTo, type RuleField, type RuleKind, type SuppressionRule,
} from '@/lib/preferences';

const KIND_GROUPS: { kind: FieldKind[]; label: string }[] = [
  { kind: ['text'], label: 'Text' }, { kind: ['number'], label: 'Number' }, { kind: ['date', 'datetime'], label: 'Date' },
  { kind: ['boolean'], label: 'Yes / no' }, { kind: ['json'], label: 'Other' },
];
const LIVE_CHANNELS = SUPPRESSION_CHANNELS.filter((c) => c.value !== '*');

/** Suppression rules stored as data and applied server-side, in order, after legal opt-outs and consent (D-056). */
export function SuppressionRulesTab() {
  const { tenantId, environment, hasPermission } = useAuth();
  const queryClient = useQueryClient();
  const canWrite = hasPermission('customers.write');
  const [editing, setEditing] = useState<SuppressionRule | 'new' | null>(null);
  const [deleting, setDeleting] = useState<SuppressionRule | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [previewChannel, setPreviewChannel] = useState('email');
  const [previewPurpose, setPreviewPurpose] = useState<'marketing' | 'transactional'>('marketing');

  const { data: rules, isLoading, error } = useQuery({
    queryKey: ['suppression-rules', tenantId, environment],
    queryFn: () => fetchSuppressionRules(tenantId, environment),
    enabled: Boolean(tenantId),
  });
  const preview = useQuery({
    queryKey: ['eligibility-summary', tenantId, environment, previewChannel, previewPurpose, rules?.map((r) => `${r.id}:${r.enabled}`).join()],
    queryFn: () => fetchEligibilitySummary(tenantId, environment, previewChannel, previewPurpose),
    enabled: Boolean(tenantId),
    staleTime: 60_000,
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['suppression-rules'] });

  const reorder = useMutation({
    mutationFn: (ids: string[]) => reorderSuppressionRules(tenantId, environment, ids),
    onSuccess: refresh,
    onError: (e) => setErr((e as Error).message),
  });
  const toggle = useMutation({
    mutationFn: (r: SuppressionRule) => saveSuppressionRule({ tenantId, environment, id: r.id, name: r.name, kind: r.kind, params: r.params, appliesTo: r.applies_to, channels: r.channels, enabled: !r.enabled }),
    onSuccess: refresh,
    onError: (e) => setErr((e as Error).message),
  });
  const remove = useMutation({
    mutationFn: (r: SuppressionRule) => deleteSuppressionRule(tenantId, environment, r),
    onSuccess: () => { setDeleting(null); refresh(); },
    onError: (e) => { setDeleting(null); setErr((e as Error).message); },
  });

  const move = (i: number, d: -1 | 1) => {
    if (!rules) return;
    const ids = rules.map((r) => r.id);
    [ids[i], ids[i + d]] = [ids[i + d], ids[i]];
    reorder.mutate(ids);
  };

  const s = preview.data;
  const ruleCounts = s?.rules ?? {};

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
      <div className="space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-gray-900">Suppression rules</h2>
            <p className="text-sm text-gray-500">Checked in order after opt-outs and consent. The first rule that matches is the reason shown on the delivery.</p>
          </div>
          {canWrite && <Button size="sm" onClick={() => setEditing('new')}><Plus className="mr-1.5 h-4 w-4" />New rule</Button>}
        </div>
        {err && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{err}</p>}
        {isLoading ? (
          <div className="py-12 text-center text-sm text-gray-400">Loading…</div>
        ) : error ? (
          <EmptyState title="Couldn't load rules" description={(error as Error).message} />
        ) : !rules?.length ? (
          <EmptyState title="No rules yet" description="Add a frequency cap, block a domain or skip recent failures. Legal opt-outs and consent are always enforced without a rule." />
        ) : (
          <ol className="space-y-2">
            {rules.map((r, i) => (
              <li key={r.id} className={`flex items-center gap-3 rounded-xl border bg-white p-3 ${r.enabled ? 'border-gray-200' : 'border-dashed border-gray-200 opacity-60'}`}>
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-gray-100 text-xs font-semibold text-gray-600">{i + 1}</span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate font-medium text-gray-900">{r.name}</span>
                    <Badge variant="default">{ruleKindLabel(r.kind)}</Badge>
                    {ruleCounts[r.id] ? <span className="text-xs text-amber-600">{ruleCounts[r.id].toLocaleString()} suppressed now</span> : null}
                  </div>
                  <p className="truncate text-xs text-gray-500">{describeRule(r)}</p>
                </div>
                {canWrite && (
                  <div className="flex shrink-0 items-center gap-1">
                    <button type="button" title="Move up" disabled={i === 0 || reorder.isPending} onClick={() => move(i, -1)} className="rounded p-1 text-gray-400 hover:bg-gray-100 disabled:opacity-30"><ArrowUp className="h-4 w-4" /></button>
                    <button type="button" title="Move down" disabled={i === rules.length - 1 || reorder.isPending} onClick={() => move(i, 1)} className="rounded p-1 text-gray-400 hover:bg-gray-100 disabled:opacity-30"><ArrowDown className="h-4 w-4" /></button>
                    <label className="mx-1 flex items-center gap-1 text-xs text-gray-500">
                      <input type="checkbox" checked={r.enabled} disabled={toggle.isPending} onChange={() => toggle.mutate(r)} />On
                    </label>
                    <button type="button" title="Edit" onClick={() => setEditing(r)} className="rounded p-1 text-gray-400 hover:bg-gray-100"><Pencil className="h-4 w-4" /></button>
                    <button type="button" title="Delete" onClick={() => setDeleting(r)} className="rounded p-1 text-gray-400 hover:bg-red-50 hover:text-red-600"><Trash2 className="h-4 w-4" /></button>
                  </div>
                )}
              </li>
            ))}
          </ol>
        )}
      </div>

      <aside className="h-fit space-y-3 rounded-xl border border-gray-200 bg-white p-4">
        <h3 className="text-sm font-semibold text-gray-900">Who would be suppressed today</h3>
        <div className="flex gap-2">
          <select value={previewChannel} onChange={(e) => setPreviewChannel(e.target.value)} className="flex-1 rounded-lg border border-gray-200 px-2 py-1.5 text-sm" aria-label="Preview channel">
            {LIVE_CHANNELS.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
          </select>
          <select value={previewPurpose} onChange={(e) => setPreviewPurpose(e.target.value as 'marketing' | 'transactional')} className="flex-1 rounded-lg border border-gray-200 px-2 py-1.5 text-sm" aria-label="Preview purpose">
            <option value="marketing">Marketing</option><option value="transactional">Transactional</option>
          </select>
        </div>
        {preview.isLoading ? (
          <p className="text-sm text-gray-400">Checking profiles…</p>
        ) : preview.error ? (
          <p className="text-sm text-red-600">{(preview.error as Error).message}</p>
        ) : s ? (
          <>
            <p className="text-2xl font-bold tabular-nums text-gray-900">{s.eligible.toLocaleString()}<span className="text-sm font-normal text-gray-400"> / {s.checked.toLocaleString()} reachable</span></p>
            <ul className="space-y-1 text-sm">
              {Object.entries(s.reasons).sort((a, b) => b[1] - a[1]).map(([code, n]) => (
                <li key={code} className="flex justify-between"><span className="text-gray-600">{suppressionReasonLabel(code)}</span><span className="tabular-nums text-gray-900">{n.toLocaleString()}</span></li>
              ))}
              {Object.values(ruleCounts).reduce((a, b) => a + b, 0) > 0 && (
                <li className="flex justify-between"><span className="text-gray-600">Suppression rules</span><span className="tabular-nums text-gray-900">{Object.values(ruleCounts).reduce((a, b) => a + b, 0).toLocaleString()}</span></li>
              )}
            </ul>
            <p className="text-xs text-gray-400">The same check runs when a campaign is prepared. Checks up to 200,000 profiles.</p>
          </>
        ) : null}
      </aside>

      {editing && (
        <RuleEditor
          rule={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); refresh(); }}
        />
      )}
      <ConfirmDialog
        open={Boolean(deleting)}
        title="Delete this rule?"
        message={deleting ? `"${deleting.name}" will stop applying to new sends.` : ''}
        loading={remove.isPending}
        onConfirm={() => deleting && remove.mutate(deleting)}
        onCancel={() => setDeleting(null)}
      />
    </div>
  );
}

function RuleEditor({ rule, onClose, onSaved }: { rule: SuppressionRule | null; onClose: () => void; onSaved: () => void }) {
  const { tenantId, environment } = useAuth();
  const [name, setName] = useState(rule?.name ?? '');
  const legacy = rule?.kind === 'field_equals';
  const [kind, setKind] = useState<RuleKind>(legacy ? 'profile_condition' : (rule?.kind ?? 'frequency_cap'));
  const [params, setParams] = useState<Record<string, unknown>>(rule ? (legacy ? toConditionParams(rule.kind, rule.params) : rule.params) : RULE_KINDS[0].defaults);
  const fieldsQuery = useQuery({ queryKey: ['suppression-rule-fields'], queryFn: fetchRuleFields, staleTime: 5 * 60_000 });
  const fields = fieldsQuery.data ?? [];
  const [domainsText, setDomainsText] = useState(rule && Array.isArray(rule.params.domains) ? (rule.params.domains as string[]).join('\n') : '');
  const [appliesTo, setAppliesTo] = useState<RuleAppliesTo>(rule?.applies_to ?? 'marketing');
  const [channels, setChannels] = useState<string[]>(rule?.channels ?? []);
  const [err, setErr] = useState<string | null>(null);

  const finalParams = kind === 'domain_block' ? { domains: parseDomains(domainsText) }
    : kind === 'profile_condition' ? { match: params.match === 'any' ? 'any' : 'all', conditions: ((params.conditions ?? []) as ProfileCondition[]).map((c) => cleanCondition(c, fields)) }
    : params;
  const save = useMutation({
    mutationFn: () => saveSuppressionRule({ tenantId, environment, id: rule?.id, name, kind, params: finalParams, appliesTo, channels, enabled: rule?.enabled ?? true }),
    onSuccess: onSaved,
    onError: (e) => setErr((e as Error).message),
  });
  const submit = () => {
    const v = validateRule(kind, finalParams, name)
      ?? (kind === 'profile_condition' ? ((finalParams.conditions ?? []) as ProfileCondition[]).map((c) => validateCondition(c, fields)).find(Boolean) ?? null : null);
    if (v) { setErr(v); return; }
    setErr(null);
    save.mutate();
  };
  const set = (k: string, v: unknown) => setParams((p) => ({ ...p, [k]: v }));
  const input = 'mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button type="button" className="absolute inset-0 bg-slate-900/50" aria-label="Close" onClick={onClose} />
      <div className="relative max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4">
          <h2 className="text-lg font-bold text-slate-900">{rule ? 'Edit rule' : 'New suppression rule'}</h2>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"><X className="h-5 w-5" /></button>
        </div>
        <div className="space-y-4 p-6 text-sm">
          <label className="block"><span className="font-medium text-slate-700">Name</span>
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} className={input} placeholder="Max 3 marketing messages a week" />
          </label>
          <div>
            <span className="font-medium text-slate-700">Rule type</span>
            <div className="mt-1 grid grid-cols-2 gap-2">
              {RULE_KINDS.map((k) => (
                <button key={k.value} type="button" onClick={() => { setKind(k.value); if (!rule || rule.kind !== k.value) setParams(k.defaults); }}
                  className={`rounded-lg border p-2 text-left ${kind === k.value ? 'border-indigo-400 ring-1 ring-indigo-200' : 'border-slate-200'}`}>
                  <span className="block font-medium text-slate-800">{k.label}</span>
                  <span className="block text-xs text-slate-500">{k.hint}</span>
                </button>
              ))}
            </div>
          </div>

          {kind === 'frequency_cap' && (
            <div className="grid grid-cols-3 gap-2">
              <label className="block"><span className="text-slate-700">Max messages</span><input type="number" min={1} max={100} value={Number(params.max ?? 3)} onChange={(e) => set('max', Number(e.target.value))} className={input} /></label>
              <label className="block"><span className="text-slate-700">In days</span><input type="number" min={1} max={90} value={Number(params.days ?? 7)} onChange={(e) => set('days', Number(e.target.value))} className={input} /></label>
              <label className="block"><span className="text-slate-700">Count</span>
                <select value={String(params.scope ?? 'channel')} onChange={(e) => set('scope', e.target.value)} className={input}><option value="channel">This channel</option><option value="all">All channels</option></select>
              </label>
            </div>
          )}
          {kind === 'recent_bounce' && (
            <label className="block"><span className="text-slate-700">Failed in the last (days)</span><input type="number" min={1} max={365} value={Number(params.days ?? 30)} onChange={(e) => set('days', Number(e.target.value))} className={input} /></label>
          )}
          {kind === 'domain_block' && (
            <label className="block"><span className="text-slate-700">Domains (one per line)</span><textarea rows={4} value={domainsText} onChange={(e) => setDomainsText(e.target.value)} className={`${input} font-mono text-xs`} placeholder={'competitor.com\nmailinator.com'} /></label>
          )}
          {kind === 'profile_condition' && (
            fieldsQuery.isLoading ? <p className="text-slate-400">Loading profile fields…</p>
              : fieldsQuery.error ? <p className="text-red-600">{(fieldsQuery.error as Error).message}</p>
              : <ConditionsEditor
                  fields={fields}
                  match={params.match === 'any' ? 'any' : 'all'}
                  conditions={(params.conditions ?? []) as ProfileCondition[]}
                  onChange={(match, conditions) => setParams({ match, conditions })}
                />
          )}

          <div>
            <span className="font-medium text-slate-700">Channels</span>
            <div className="mt-1 flex flex-wrap gap-2">
              {LIVE_CHANNELS.map((c) => (
                <label key={c.value} className="flex items-center gap-1.5 rounded-lg border border-slate-200 px-2 py-1">
                  <input type="checkbox" checked={channels.includes(c.value)} onChange={(e) => setChannels((cs) => (e.target.checked ? [...cs, c.value] : cs.filter((x) => x !== c.value)))} />{c.label}
                </label>
              ))}
            </div>
            <span className="text-xs text-slate-400">None ticked = every channel.</span>
          </div>
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-0.5" checked={appliesTo === 'all'} onChange={(e) => setAppliesTo(e.target.checked ? 'all' : 'marketing')} />
            <span><span className="font-medium text-slate-700">Also apply to transactional messages</span><span className="block text-xs text-slate-500">Off by default: order updates and OTPs should still go out.</span></span>
          </label>
          {err && <p className="text-red-600">{err}</p>}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={onClose}>Cancel</Button>
            <Button onClick={submit} disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save rule'}</Button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Profile conditions: any field (custom fields included), typed operators, match all / any. Max 10 conditions. */
export function ConditionsEditor({ fields, match, conditions, onChange, label = 'Skip profiles that match' }: {
  fields: RuleField[]; match: 'all' | 'any'; conditions: ProfileCondition[];
  onChange: (match: 'all' | 'any', conditions: ProfileCondition[]) => void; label?: string;
}) {
  // Stable row keys so removing a row never shifts another row's typed text.
  const nextKey = useRef(0);
  const [keys, setKeys] = useState<number[]>(() => conditions.map(() => nextKey.current++));
  const kindOf = (field: string) => fields.find((f) => f.field === field)?.kind;
  const update = (i: number, c: ProfileCondition) => onChange(match, conditions.map((x, j) => (j === i ? c : x)));
  const add = () => {
    setKeys((k) => [...k, nextKey.current++]);
    onChange(match, [...conditions, { field: fields[0]?.field ?? 'city', op: operatorsFor(fields[0]?.kind)[0].value, value: '' }]);
  };
  const removeAt = (i: number) => {
    setKeys((k) => k.filter((_, j) => j !== i));
    onChange(match, conditions.filter((_, j) => j !== i));
  };
  const sel = 'w-full rounded-lg border border-slate-200 px-2 py-2 text-sm';

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-700">
        <span className="font-medium">{label}</span>
        <select value={match} onChange={(e) => onChange(e.target.value === 'any' ? 'any' : 'all', conditions)} className="rounded-lg border border-slate-200 px-2 py-1 text-sm" aria-label="Match mode">
          <option value="all">all</option><option value="any">any</option>
        </select>
        <span>of these conditions</span>
      </div>
      {conditions.map((c, i) => {
        const kind = kindOf(c.field);
        const ops = operatorsFor(kind);
        const input = ops.find((o) => o.value === c.op)?.input ?? 'none';
        return (
          <div key={keys[i] ?? i} className="flex items-start gap-2 rounded-lg bg-slate-50 p-2">
            {i > 0 && <span className="mt-2 w-8 shrink-0 text-xs font-semibold uppercase text-slate-400">{match === 'any' ? 'or' : 'and'}</span>}
            {i === 0 && conditions.length > 1 && <span className="w-8 shrink-0" />}
            <div className="grid flex-1 grid-cols-1 gap-2 sm:grid-cols-3">
              <select value={c.field} aria-label="Profile field" className={sel}
                onChange={(e) => {
                  const nk = kindOf(e.target.value);
                  const keepOp = operatorsFor(nk).some((o) => o.value === c.op) && nk === kind;
                  update(i, keepOp ? { ...c, field: e.target.value } : { field: e.target.value, op: operatorsFor(nk)[0].value, value: '' });
                }}>
                {!kind && <option value={c.field}>{fieldLabel(c.field)} (removed)</option>}
                {KIND_GROUPS.map((g) => {
                  const list = fields.filter((f) => g.kind.includes(f.kind));
                  return list.length ? (
                    <optgroup key={g.label} label={g.label}>
                      {list.map((f) => <option key={f.field} value={f.field}>{fieldLabel(f.field)}</option>)}
                    </optgroup>
                  ) : null;
                })}
              </select>
              <select value={c.op} aria-label="Condition" className={sel} onChange={(e) => update(i, { field: c.field, op: e.target.value, value: c.value, values: c.values })}>
                {ops.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
              <ConditionValue key={`${c.field}:${input}`} input={input} condition={c} onChange={(next) => update(i, next)} />
            </div>
            <button type="button" title="Remove condition" disabled={conditions.length === 1} onClick={() => removeAt(i)}
              className="mt-1.5 rounded p-1 text-slate-400 hover:bg-white hover:text-red-600 disabled:opacity-30"><X className="h-4 w-4" /></button>
          </div>
        );
      })}
      {conditions.length < 10 && (
        <button type="button" onClick={add} className="flex items-center gap-1 text-sm font-medium text-indigo-600 hover:text-indigo-700">
          <Plus className="h-4 w-4" />Add condition
        </button>
      )}
      <p className="text-xs text-slate-400">Text matches ignore upper/lower case. Custom profile fields appear here once published.</p>
    </div>
  );
}

function ConditionValue({ input, condition: c, onChange }: { input: string; condition: ProfileCondition; onChange: (c: ProfileCondition) => void }) {
  const [listText, setListText] = useState((c.values ?? []).join(', '));
  const box = 'w-full rounded-lg border border-slate-200 px-2 py-2 text-sm';
  switch (input) {
    case 'none': return <span />;
    case 'list':
      return <input value={listText} aria-label="Values" placeholder="Delhi, Mumbai, Pune" className={box}
        onChange={(e) => { setListText(e.target.value); onChange({ ...c, values: parseValueList(e.target.value) }); }} />;
    case 'number_range':
    case 'date_range': {
      const t = input === 'date_range' ? 'date' : 'number';
      return (
        <div className="flex items-center gap-1">
          <input type={t} value={c.value ?? ''} aria-label="From" className={box} onChange={(e) => onChange({ ...c, value: e.target.value })} />
          <span className="text-slate-400">–</span>
          <input type={t} value={c.value2 ?? ''} aria-label="To" className={box} onChange={(e) => onChange({ ...c, value2: e.target.value })} />
        </div>
      );
    }
    case 'days':
      return <input type="number" min={1} value={c.value ?? ''} aria-label="Days" placeholder="Days" className={box} onChange={(e) => onChange({ ...c, value: e.target.value })} />;
    default:
      return <input type={input === 'number' ? 'number' : input === 'date' ? 'date' : 'text'} value={c.value ?? ''} maxLength={500} aria-label="Value" className={box}
        onChange={(e) => onChange({ ...c, value: e.target.value })} />;
  }
}
