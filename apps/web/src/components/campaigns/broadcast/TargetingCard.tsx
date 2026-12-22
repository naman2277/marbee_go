// "Who" of a Broadcast campaign: everyone, a customer-linked audience or custom conditions, minus
// exclusions, with the server's waterfall from the starting group down to targetable customers.
import { useEffect, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Lock, Plus, Trash2 } from 'lucide-react';
import { Button, Card } from '@/components/ui';
import { channelLabel } from '@/lib/content-templates';
import type { DraftChannel } from '@/lib/broadcast-drafts';
import {
  OPERATORS, TOUCH_CHANNELS, countTargeting, dayOf, dayStart, describeExclusion, fetchAudienceOptions, fetchCustomerFields, newCondition, newExclusion,
  operatorInput, shiftDay, targetingProblems,
  type Condition, type ConditionGroup, type CustomerField, type Exclusion, type ExclusionWindow, type Targeting, type TouchChannel, type WindowUnit,
} from '@/lib/broadcast-targeting';
import { ChannelIcon } from './ChannelBadge';

const control = 'min-w-0 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-sm';
const pill = (on: boolean) => `rounded-lg border px-3 py-1.5 text-xs font-semibold ${on ? 'border-brand-600 bg-brand-50 text-brand-700' : 'border-slate-200 text-slate-600'}`;
const UNITS: WindowUnit[] = ['hour', 'day', 'week', 'month', 'year'];
const EXCLUSION_NAMES: Record<Exclusion['kind'], string> = { received: 'Received a message', clicked: 'Clicked', opted_out: 'Opted out' };

const Solid = ({ d }: { d: string }) => (
  <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true" className="h-4 w-4 shrink-0 text-brand-600"><path fillRule="evenodd" clipRule="evenodd" d={d} /></svg>
);
const UsersSolid = () => <Solid d="M7 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM14.5 9a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM1.615 16.428a1.224 1.224 0 0 1-.569-1.175 6.002 6.002 0 0 1 11.908 0c.058.467-.172.92-.57 1.174A9.953 9.953 0 0 1 7 18a9.953 9.953 0 0 1-5.385-1.572ZM14.5 16h-.106c.07-.297.088-.611.048-.933a7.47 7.47 0 0 0-1.588-3.755 4.502 4.502 0 0 1 5.874 2.636.818.818 0 0 1-.36.98A7.465 7.465 0 0 1 14.5 16Z" />;
export const ClockSolid = () => <Solid d="M10 18a8 8 0 1 0 0-16 8 8 0 0 0 0 16Zm.75-13a.75.75 0 0 0-1.5 0v5c0 .414.336.75.75.75h4a.75.75 0 0 0 0-1.5h-3.25V5Z" />;

type Props = { tenantId: string; environment: string; channel: DraftChannel; value: Targeting; onChange: (t: Targeting) => void };

export function TargetingCard({ tenantId, environment, channel, value, onChange }: Props) {
  const exclusions = value.exclusions ?? [];
  // Switching between the three choices keeps what was already entered in each.
  const [audience, setAudience] = useState(value.kind === 'audience' ? { audienceId: value.audienceId, audienceName: value.audienceName } : { audienceId: '', audienceName: '' });
  const [conditions, setConditions] = useState<ConditionGroup>(value.kind === 'custom' ? value.conditions : { kind: 'group', operator: 'and', children: [] });

  const options = useQuery({ queryKey: ['broadcast-audiences', tenantId, environment], queryFn: () => fetchAudienceOptions(tenantId, environment), enabled: value.kind === 'audience' });
  const list = options.data?.audiences ?? [];
  const missing = value.kind === 'audience' && value.audienceId && options.data && !list.some((a) => a.id === value.audienceId);

  const setGroup = (next: ConditionGroup) => { setConditions(next); onChange({ kind: 'custom', conditions: next, exclusions }); };
  const pick = (kind: Targeting['kind']) => {
    if (kind === 'all') onChange({ kind, exclusions });
    else if (kind === 'audience') onChange({ kind, ...audience, exclusions });
    else setGroup(conditions.children.length ? conditions : { ...conditions, children: [newCondition()] });
  };
  const setExclusions = (next: Exclusion[]) => onChange({ ...value, exclusions: next });

  return (
    <Card className="space-y-4 p-4">
      <div className="space-y-3">
        <p className="flex items-center gap-1.5 text-xs font-bold text-slate-900"><UsersSolid /> Who</p>
        <div className="flex flex-wrap gap-2">
          {([['all', 'Everyone opted in'], ['audience', 'Marbee audience'], ['custom', 'Custom condition']] as const).map(([k, label]) => (
            <button key={k} type="button" aria-pressed={value.kind === k} onClick={() => pick(k)} className={pill(value.kind === k)}>{label}</button>
          ))}
        </div>

        {value.kind === 'audience' && (
          <div className="rounded-lg bg-slate-50 p-3">
            <select value={value.audienceId} aria-label="Audience" className={`${control} w-full py-2`}
              onChange={(e) => {
                const next = { audienceId: e.target.value, audienceName: list.find((a) => a.id === e.target.value)?.name ?? '' };
                setAudience(next);
                onChange({ kind: 'audience', ...next, exclusions });
              }}>
              <option value="">{options.isLoading ? 'Loading audiences…' : 'Pick an audience…'}</option>
              {missing && <option value={value.audienceId}>{value.audienceName} (not available)</option>}
              {list.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
            <p className="mt-1.5 text-[11px] text-slate-500">
              Only audiences linked to customer profiles are listed.{options.data?.hidden ? ` ${options.data.hidden} not linked ${options.data.hidden === 1 ? 'is' : 'are'} hidden.` : ''}
            </p>
            {options.error && <p role="alert" className="mt-1 text-[11px] text-red-700">{(options.error as Error).message}</p>}
          </div>
        )}
        {value.kind === 'custom' && <Conditions tenantId={tenantId} environment={environment} group={value.conditions} onChange={setGroup} />}
      </div>

      <div className="space-y-2 border-t border-slate-100 pt-4">
        <p className="text-xs font-bold text-slate-900">Exclude</p>
        <p className="flex items-center gap-2 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
          <Lock className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden />
          Customers who opted out of {channelLabel(channel)}, or never opted in, are always removed.{channel === 'rcs' && ' RCS uses the SMS opt-in.'}
        </p>
        {exclusions.map((x, i) => (
          <ExclusionRow key={x.id} value={x} onChange={(next) => setExclusions(exclusions.map((y, j) => (j === i ? next : y)))}
            onRemove={() => setExclusions(exclusions.filter((_, j) => j !== i))} />
        ))}
        {exclusions.length < 10 && (
          <div className="flex flex-wrap gap-2">
            {(['received', 'clicked', 'opted_out'] as const).map((k) => (
              <Button key={k} variant="secondary" size="sm" onClick={() => setExclusions([...exclusions, newExclusion(k)])}>
                <Plus className="mr-1 h-3.5 w-3.5" /> {EXCLUSION_NAMES[k]}{k === 'opted_out' && ' of another channel'}
              </Button>
            ))}
          </div>
        )}
      </div>

      <Waterfall tenantId={tenantId} environment={environment} channel={channel} value={value} />
    </Card>
  );
}

function Conditions({ tenantId, environment, group, onChange }: { tenantId: string; environment: string; group: ConditionGroup; onChange: (g: ConditionGroup) => void }) {
  const fields = useQuery({ queryKey: ['broadcast-customer-fields', tenantId, environment], queryFn: () => fetchCustomerFields(tenantId, environment), staleTime: 5 * 60_000 });
  const all = fields.data ?? [];
  const set = (i: number, next: Condition) => onChange({ ...group, children: group.children.map((c, j) => (j === i ? next : c)) });

  return (
    <div className="space-y-2 rounded-lg bg-slate-50 p-3">
      <label className="flex items-center gap-2 text-xs text-slate-600">
        Customers who match
        <select value={group.operator} onChange={(e) => onChange({ ...group, operator: e.target.value as 'and' | 'or' })} className={control}>
          <option value="and">all conditions</option>
          <option value="or">any condition</option>
        </select>
      </label>
      {fields.error && <p role="alert" className="text-[11px] text-red-700">{(fields.error as Error).message}</p>}
      {group.children.map((c, i) => (
        <ConditionRow key={c.id} value={c} fields={all} onChange={(next) => set(i, next)} onRemove={() => onChange({ ...group, children: group.children.filter((_, j) => j !== i) })} />
      ))}
      {group.children.length < 20 && (
        <Button variant="secondary" size="sm" onClick={() => onChange({ ...group, children: [...group.children, newCondition()] })}><Plus className="mr-1 h-3.5 w-3.5" /> Add condition</Button>
      )}
    </div>
  );
}

function ConditionRow({ value, fields, onChange, onRemove }: { value: Condition; fields: CustomerField[]; onChange: (c: Condition) => void; onRemove: () => void }) {
  const field = fields.find((f) => f.key === value.property);
  const operators = OPERATORS[field?.type ?? 'text'];
  const input = operatorInput(value.operator);
  const isDate = field?.type === 'date' || field?.type === 'timestamp';
  const type = isDate ? 'date' : field?.type === 'number' ? 'number' : 'text';
  // An operator that needs a different kind of value starts empty.
  const setOperator = (operator: string) => {
    const next = operatorInput(operator);
    onChange({ ...value, operator, value: next === input ? value.value : next === 'period' ? '30' : '', value2: undefined, unit: next === 'period' ? value.unit ?? 'day' : undefined });
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <select aria-label="Customer field" value={value.property} className={`${control} w-52`}
        onChange={(e) => {
          const next = OPERATORS[fields.find((f) => f.key === e.target.value)?.type ?? 'text'][0];
          onChange({ kind: 'property', id: value.id, property: e.target.value, operator: next.key, value: next.input === 'period' ? '30' : '', unit: next.input === 'period' ? 'day' : undefined });
        }}>
        <option value="">Pick a customer field…</option>
        {value.property && !field && <option value={value.property}>{value.property}</option>}
        <optgroup label="Customer profile">{fields.filter((f) => !f.calculated).map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}</optgroup>
        <optgroup label="Activity and purchases">{fields.filter((f) => f.calculated).map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}</optgroup>
      </select>
      <select aria-label="Condition" value={value.operator} onChange={(e) => setOperator(e.target.value)} className={control} disabled={!field}>
        {operators.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
      </select>
      {(input === 'one' || input === 'two') && (
        <input aria-label="Value" type={type} step="any" maxLength={200} value={value.value ?? ''} disabled={!field} onChange={(e) => onChange({ ...value, value: e.target.value })} className={`${control} w-44`} />
      )}
      {input === 'two' && (
        <><span className="text-xs text-slate-500">and</span>
          <input aria-label="Second value" type={type} step="any" value={value.value2 ?? ''} onChange={(e) => onChange({ ...value, value2: e.target.value })} className={`${control} w-44`} /></>
      )}
      {input === 'period' && (
        <><input aria-label="Amount of time" type="number" min={1} value={value.value ?? ''} onChange={(e) => onChange({ ...value, value: e.target.value })} className={`${control} w-20`} />
          <UnitSelect value={value.unit ?? 'day'} onChange={(unit) => onChange({ ...value, unit })} /></>
      )}
      <RemoveButton label="Remove condition" onClick={onRemove} />
    </div>
  );
}

function ExclusionRow({ value: x, onChange, onRemove }: { value: Exclusion; onChange: (x: Exclusion) => void; onRemove: () => void }) {
  const w = x.window;
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const setWindow = (window: ExclusionWindow) => onChange({ ...x, window });
  const setKind = (kind: ExclusionWindow['kind']) => setWindow(
    kind === 'last' ? { kind, value: 7, unit: 'day' }
      : kind === 'between' ? { kind, start: dayStart(shiftDay(today, -7)), end: dayStart(shiftDay(today, 1)) }
      : kind === 'all_time' ? { kind } : { kind, date: dayStart(today) });
  const toggle = (c: TouchChannel) => onChange({ ...x, channels: x.channels.includes(c) ? x.channels.filter((y) => y !== c) : [...x.channels, c] });

  return (
    <div className="space-y-2 rounded-lg border border-slate-200 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-semibold text-slate-900">{EXCLUSION_NAMES[x.kind]} {x.kind === 'opted_out' ? 'of' : 'on'}</span>
        <select aria-label="Channels" value={x.pick ? 'pick' : 'any'} onChange={(e) => onChange({ ...x, pick: e.target.value === 'pick', channels: [] })} className={control}>
          <option value="any">any channel</option>
          <option value="pick">selected channels</option>
        </select>
        {x.kind !== 'opted_out' && (
          <>
            <select aria-label="Period" value={w.kind} onChange={(e) => setKind(e.target.value as ExclusionWindow['kind'])} className={control}>
              <option value="last">in the last</option>
              <option value="between">between dates</option>
              <option value="after">since</option>
              <option value="before">before</option>
              <option value="all_time">at any time</option>
            </select>
            {w.kind === 'last' && (
              <><input aria-label="Amount of time" type="number" min={1} value={w.value || ''} onChange={(e) => setWindow({ ...w, value: Number(e.target.value) })} className={`${control} w-20`} />
                <UnitSelect value={w.unit} onChange={(unit) => setWindow({ ...w, unit })} /></>
            )}
            {w.kind === 'between' && (
              <><input aria-label="First day" type="date" value={dayOf(w.start)} onChange={(e) => setWindow({ ...w, start: dayStart(e.target.value) })} className={control} />
                <span className="text-xs text-slate-500">to</span>
                <input aria-label="Last day" type="date" value={shiftDay(dayOf(w.end), -1)} onChange={(e) => setWindow({ ...w, end: dayStart(shiftDay(e.target.value, 1)) })} className={control} /></>
            )}
            {(w.kind === 'before' || w.kind === 'after') && (
              <input aria-label="Date" type="date" value={dayOf(w.date)} onChange={(e) => setWindow({ ...w, date: dayStart(e.target.value) })} className={control} />
            )}
          </>
        )}
        <RemoveButton label="Remove exclusion" onClick={onRemove} />
      </div>
      {x.pick && (
        <div className="flex flex-wrap gap-2">
          {TOUCH_CHANNELS.map((c) => (
            <button key={c} type="button" aria-pressed={x.channels.includes(c)} onClick={() => toggle(c)} className={`inline-flex items-center gap-1.5 ${pill(x.channels.includes(c))}`}>
              <ChannelIcon channel={c} className="h-3.5 w-3.5" /> {channelLabel(c)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Waterfall({ tenantId, environment, channel, value }: Omit<Props, 'onChange'>) {
  const problems = targetingProblems(value);
  // Count what the marketer settled on, not every keystroke. Names and picker state don't change the number.
  const wanted = problems.length ? '' : JSON.stringify(value, (k, v) => (k === 'audienceName' || k === 'pick' || k === 'id' ? undefined : v));
  const [settled, setSettled] = useState(wanted);
  useEffect(() => {
    const t = setTimeout(() => setSettled(wanted), 500);
    return () => clearTimeout(t);
  }, [wanted]);
  const count = useQuery({
    queryKey: ['broadcast-targeting', tenantId, environment, channel, settled],
    // The rows are described from the same targeting the numbers were counted for.
    queryFn: async () => ({ result: await countTargeting(tenantId, environment, channel, JSON.parse(settled) as Targeting), targeting: JSON.parse(settled) as Targeting }),
    enabled: Boolean(settled), placeholderData: keepPreviousData, retry: false, staleTime: 30_000,
  });

  if (problems.length) return <p className="rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-500">{problems[0]} to see how many customers you can reach.</p>;
  if (count.error) return <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{(count.error as Error).message}</p>;
  if (!count.data) return <p role="status" className="rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-500">Counting customers…</p>;
  const { result: r, targeting } = count.data;
  const stale = settled !== wanted || count.isPlaceholderData;
  if (!r.ok) return <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{r.error.message}</p>;

  const label = channelLabel(channel);
  const steps = [
    ...(r.blocked ? [{ label: 'On the do-not-contact list', removed: r.blocked }] : []),
    { label: channel === 'email' ? 'No email address' : 'No mobile number', removed: r.no_contact },
    { label: `Opted out of ${label}, or never opted in`, removed: r.opted_out },
    ...(targeting.exclusions ?? []).map((x, i) => ({ label: describeExclusion(x, channelLabel), removed: r.excluded[i] ?? 0 })),
  ];
  let left = r.total;
  const n = (v: number) => v.toLocaleString('en-IN');
  const bar = (v: number) => (r.total ? `${Math.max(v ? 1 : 0, (v / r.total) * 100)}%` : '0%');

  return (
    <div className={`overflow-hidden rounded-lg border border-slate-200 ${stale ? 'opacity-50' : ''}`} aria-busy={stale}>
      <table className="w-full text-xs">
        <thead className="bg-slate-50 text-slate-500">
          <tr><th className="px-3 py-2 text-left font-semibold">Step</th><th className="px-3 py-2 text-right font-semibold">Removed</th><th className="px-3 py-2 text-right font-semibold">Customers left</th><th className="hidden w-1/4 px-3 py-2 sm:table-cell" /></tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          <tr>
            <td className="px-3 py-2 font-semibold text-slate-900">{targeting.kind === 'audience' ? 'Customers in this audience' : targeting.kind === 'custom' ? 'Customers matching your conditions' : 'All customers'}</td>
            <td />
            <td className="px-3 py-2 text-right font-semibold tabular-nums text-slate-900">{n(r.total)}</td>
            <Bar width={bar(r.total)} />
          </tr>
          {steps.map((s, i) => {
            left -= s.removed;
            return (
              <tr key={i}>
                <td className="px-3 py-2 text-slate-600">{s.label}</td>
                <td className={`px-3 py-2 text-right tabular-nums ${s.removed ? 'text-red-700' : 'text-slate-400'}`}>{s.removed ? `−${n(s.removed)}` : '0'}</td>
                <td className="px-3 py-2 text-right tabular-nums text-slate-600">{n(left)}</td>
                <Bar width={bar(left)} />
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          <tr className="border-t border-slate-200 bg-emerald-50 text-emerald-900">
            <td className="px-3 py-2.5 text-sm font-bold">Targetable customers</td><td />
            <td className="px-3 py-2.5 text-right text-sm font-bold tabular-nums">{r.exact ? '' : '≈ '}{n(r.targetable)}</td>
            <Bar width={bar(r.targetable)} strong />
          </tr>
        </tfoot>
      </table>
      <p className="border-t border-slate-100 px-3 py-2 text-[11px] text-slate-500">
        Counted now{r.exact ? '' : ', estimated from a sample'}. Each customer is counted at the first step that removes them.
      </p>
    </div>
  );
}

const Bar = ({ width, strong }: { width: string; strong?: boolean }) => (
  <td className="hidden px-3 py-2 sm:table-cell" aria-hidden="true"><div className={`h-1.5 rounded-full ${strong ? 'bg-emerald-600' : 'bg-brand-600/40'}`} style={{ width }} /></td>
);

const UnitSelect = ({ value, onChange }: { value: WindowUnit; onChange: (u: WindowUnit) => void }) => (
  <select aria-label="Unit of time" value={value} onChange={(e) => onChange(e.target.value as WindowUnit)} className={control}>
    {UNITS.map((u) => <option key={u} value={u}>{u}s</option>)}
  </select>
);

const RemoveButton = ({ label, onClick }: { label: string; onClick: () => void }) => (
  <button type="button" title={label} aria-label={label} onClick={onClick} className="ml-auto rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"><Trash2 className="h-3.5 w-3.5" /></button>
);
