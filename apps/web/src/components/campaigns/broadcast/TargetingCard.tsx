// "Who" of a Broadcast campaign: everyone, a customer-linked audience or custom conditions, minus
// exclusions, with the server's waterfall from the starting group down to targetable customers.
import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { Button, Card } from '@/components/ui';
import { channelLabel } from '@/lib/content-templates';
import { fetchAudience } from '@/lib/audiences';
import { describeAudienceRules } from '@/lib/audience-rules-text';
import type { DraftChannel } from '@/lib/broadcast-drafts';
import {
  MAX_GROUP_DEPTH, MAX_NODES, OPERATORS, countNodes, countTargeting, describeConditions, describeExclusion, excludedPeople, fetchAudienceOptions, fetchCustomerFields, newCondition, newGroup, operatorInput, targetingProblems,
  type Condition, type ConditionGroup, type CustomerField, type Exclusion, type Targeting,
} from '@/lib/broadcast-targeting';
import { ExclusionEditor, Note, PlainSummary, RemoveButton, UnitSelect, WaterfallTable, control, pill, useSettled } from './TargetingParts';

const Solid = ({ d }: { d: string }) => (
  <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true" className="h-4 w-4 shrink-0 text-brand-600"><path fillRule="evenodd" clipRule="evenodd" d={d} /></svg>
);
const UsersSolid = () => <Solid d="M7 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM14.5 9a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM1.615 16.428a1.224 1.224 0 0 1-.569-1.175 6.002 6.002 0 0 1 11.908 0c.058.467-.172.92-.57 1.174A9.953 9.953 0 0 1 7 18a9.953 9.953 0 0 1-5.385-1.572ZM14.5 16h-.106c.07-.297.088-.611.048-.933a7.47 7.47 0 0 0-1.588-3.755 4.502 4.502 0 0 1 5.874 2.636.818.818 0 0 1-.36.98A7.465 7.465 0 0 1 14.5 16Z" />;
export const ClockSolid = () => <Solid d="M10 18a8 8 0 1 0 0-16 8 8 0 0 0 0 16Zm.75-13a.75.75 0 0 0-1.5 0v5c0 .414.336.75.75.75h4a.75.75 0 0 0 0-1.5h-3.25V5Z" />;

const customerFieldsQuery = (tenantId: string, environment: string) =>
  ({ queryKey: ['broadcast-customer-fields', tenantId, environment], queryFn: () => fetchCustomerFields(tenantId, environment), staleTime: 5 * 60_000 });

type Props = { tenantId: string; environment: string; channel: DraftChannel; value: Targeting; onChange: (t: Targeting) => void };

export function TargetingCard({ tenantId, environment, channel, value, onChange }: Props) {
  const exclusions = value.exclusions ?? [];
  // Switching between the three choices keeps what was already entered in each.
  const [audience, setAudience] = useState(value.kind === 'audience' ? { audienceId: value.audienceId, audienceName: value.audienceName } : { audienceId: '', audienceName: '' });
  const [conditions, setConditions] = useState<ConditionGroup>(value.kind === 'custom' ? value.conditions : { kind: 'group', operator: 'and', children: [] });

  const options = useQuery({ queryKey: ['broadcast-audiences', tenantId, environment], queryFn: () => fetchAudienceOptions(tenantId, environment), enabled: value.kind === 'audience' });
  const fields = useQuery({ ...customerFieldsQuery(tenantId, environment), enabled: value.kind !== 'all' });
  const audienceId = value.kind === 'audience' ? value.audienceId : '';
  const picked = useQuery({ queryKey: ['audience', audienceId], queryFn: () => fetchAudience(audienceId), enabled: Boolean(audienceId), staleTime: 60_000 });
  const label = channelLabel(channel);

  const problems = targetingProblems(value);
  // Count what the marketer settled on, not every keystroke. Names and picker state don't change the number.
  const wanted = problems.length ? '' : JSON.stringify(value, (k, v) => (k === 'audienceName' || k === 'pick' || k === 'id' ? undefined : v));
  const settled = useSettled(wanted);
  const count = useQuery({
    queryKey: ['broadcast-targeting', tenantId, environment, channel, settled],
    // The rows are described from the same targeting the numbers were counted for.
    queryFn: async () => ({ result: await countTargeting(tenantId, environment, channel, JSON.parse(settled) as Targeting), targeting: JSON.parse(settled) as Targeting }),
    enabled: Boolean(settled), placeholderData: keepPreviousData, retry: false, staleTime: 30_000,
  });
  const result = count.data?.result.ok ? count.data.result : null;
  const counted = count.data?.targeting ?? value;
  const stale = settled !== wanted || count.isPlaceholderData;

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

      <ExclusionEditor value={exclusions} onChange={setExclusions}
        always={`Customers who opted out of ${label}, or never opted in, are always removed.${channel === 'rcs' ? ' RCS uses the SMS opt-in.' : ''}`} />

      {problems.length > 0 ? <Note>{problems[0]} to see how many customers you can reach.</Note>
        : count.error ? <Note error>{(count.error as Error).message}</Note>
        : !count.data ? <Note>Counting customers…</Note>
        : !result ? <Note error>{count.data.result.ok ? '' : count.data.result.error.message}</Note>
        : (
          <WaterfallTable stale={stale} exact={result.exact} total={result.total} unit="Customers left" finalLabel="Targetable customers"
            start={counted.kind === 'audience' ? 'Customers in this audience' : counted.kind === 'custom' ? 'Customers matching your conditions' : 'All customers'}
            steps={[
              ...(result.blocked ? [{ label: 'On the do-not-contact list', removed: result.blocked }] : []),
              { label: channel === 'email' ? 'No email address' : 'No mobile number', removed: result.no_contact },
              { label: `Opted out of ${label}, or never opted in`, removed: result.opted_out },
              ...(counted.exclusions ?? []).map((x, i) => ({ label: describeExclusion(x, channelLabel), removed: result.excluded[i] ?? 0 })),
            ]}
            note={`Counted now${result.exact ? '' : ', estimated from a sample'}. Each customer is counted at the first step that removes them.`} />
        )}

      <PlainSummary
        targeting={value.kind === 'all' ? `Everyone who has opted in to ${label}.`
          : value.kind === 'audience' ? (value.audienceName ? `Customers in the audience “${value.audienceName}”.${picked.data && !fields.isLoading ? ` Its rules: ${describeAudienceRules(picked.data, fields.data ?? [])}.` : ''}` : 'No audience picked yet.')
          : describeConditions(value.conditions, fields.data ?? [])}
        excluding={[
          `Customers who opted out of ${label}, or never opted in`,
          `Customers with no ${channel === 'email' ? 'email address' : 'mobile number'}, or on the do-not-contact list`,
          ...exclusions.map((x) => excludedPeople(x, channelLabel)),
        ]}
        final={problems.length ? `${problems[0]} to see the number.`
          : !result || stale ? (count.error || (count.data && !result) ? 'Not available.' : 'Counting…')
          : `${result.exact ? '' : 'About '}${result.targetable.toLocaleString('en-IN')} customer${result.targetable === 1 ? '' : 's'} out of ${result.total.toLocaleString('en-IN')}.`} />
    </Card>
  );
}

/** Custom conditions on customer fields: also used by the Web Push composer. */
export function Conditions({ tenantId, environment, group, onChange, extraFields = [], who = 'Customers' }: {
  tenantId: string; environment: string; group: ConditionGroup; onChange: (g: ConditionGroup) => void; extraFields?: CustomerField[]; who?: string;
}) {
  const fields = useQuery(customerFieldsQuery(tenantId, environment));
  return (
    <>
      {fields.error && <p role="alert" className="text-[11px] text-red-700">{(fields.error as Error).message}</p>}
      <GroupBox group={group} depth={1} full={countNodes(group) >= MAX_NODES} fields={[...extraFields, ...(fields.data ?? [])]} who={who} onChange={onChange} />
    </>
  );
}

/** One AND / OR group; groups inside it are drawn the same way, one level in. */
function GroupBox({ group, depth, full, fields, who, onChange, onRemove }: {
  group: ConditionGroup; depth: number; full: boolean; fields: CustomerField[]; who: string; onChange: (g: ConditionGroup) => void; onRemove?: () => void;
}) {
  const set = (i: number, next: Condition | ConditionGroup) => onChange({ ...group, children: group.children.map((c, j) => (j === i ? next : c)) });
  // An inner group goes away with its last condition.
  const remove = (i: number) => {
    const children = group.children.filter((_, j) => j !== i);
    if (!children.length && onRemove) onRemove();
    else onChange({ ...group, children });
  };
  const add = (child: Condition | ConditionGroup) => onChange({ ...group, children: [...group.children, child] });
  const word = group.operator === 'and' ? 'AND' : 'OR';

  return (
    <div role="group" aria-label={depth === 1 ? 'Conditions' : `Group, level ${depth}`}
      className={`space-y-2 rounded-lg p-3 ${depth === 1 ? 'bg-slate-50' : `border border-l-4 border-slate-200 ${group.operator === 'and' ? 'border-l-brand-600' : 'border-l-amber-500'} ${depth % 2 ? 'bg-slate-50' : 'bg-white'}`}`}>
      <div className="flex items-center gap-2 text-xs text-slate-600">
        <label className="flex items-center gap-2">
          {depth === 1 ? `${who} who match` : 'Match'}
          <select aria-label="Match all or any" value={group.operator} onChange={(e) => onChange({ ...group, operator: e.target.value as 'and' | 'or' })} className={control}>
            <option value="and">all of these (AND)</option>
            <option value="or">any of these (OR)</option>
          </select>
        </label>
        {onRemove && <RemoveButton label="Remove group" onClick={onRemove} />}
      </div>
      {group.children.map((c, i) => (
        <div key={c.id ?? i} className="space-y-2">
          {i > 0 && <p className={`w-fit rounded px-1.5 py-0.5 text-[11px] font-bold ${group.operator === 'and' ? 'bg-brand-50 text-brand-700' : 'bg-amber-50 text-amber-800'}`}>{word}</p>}
          {c.kind === 'group'
            ? <GroupBox group={c} depth={depth + 1} full={full} fields={fields} who={who} onChange={(next) => set(i, next)} onRemove={() => remove(i)} />
            : <ConditionRow value={c} fields={fields} onChange={(next) => set(i, next)} onRemove={() => remove(i)} />}
        </div>
      ))}
      {full ? <p className="text-[11px] text-slate-500">You have reached the limit of {MAX_NODES} conditions and groups.</p> : (
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" size="sm" onClick={() => add(newCondition())}><Plus className="mr-1 h-3.5 w-3.5" /> Add condition</Button>
          {depth < MAX_GROUP_DEPTH && (
            <Button variant="secondary" size="sm" onClick={() => add(newGroup(group.operator === 'and' ? 'or' : 'and'))}><Plus className="mr-1 h-3.5 w-3.5" /> Add group</Button>
          )}
        </div>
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
        {[...new Set(fields.map((f) => f.group).filter(Boolean))].map((g) => (
          <optgroup key={g} label={g}>{fields.filter((f) => f.group === g).map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}</optgroup>
        ))}
        <optgroup label="Customer profile">{fields.filter((f) => !f.group && !f.calculated).map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}</optgroup>
        <optgroup label="Activity and purchases">{fields.filter((f) => !f.group && f.calculated).map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}</optgroup>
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
