// Who a Broadcast campaign targets (D-065): everyone, a customer-linked audience or custom conditions on
// customer fields, minus exclusions. The server (SQL 171) works out the numbers; nothing is counted here.
import { supabase } from './supabase';
import type { DraftChannel } from './broadcast-drafts';

export type TouchChannel = 'web_push' | 'email' | 'whatsapp' | 'sms' | 'rcs';
export const TOUCH_CHANNELS: TouchChannel[] = ['web_push', 'email', 'whatsapp', 'sms', 'rcs'];

export type WindowUnit = 'hour' | 'day' | 'week' | 'month' | 'year';
export type ExclusionWindow =
  | { kind: 'last'; value: number; unit: WindowUnit }
  /** Whole days in India time, like the audience engine. `end` is the day after the last day. */
  | { kind: 'between'; start: string; end: string }
  | { kind: 'before'; date: string }
  | { kind: 'after'; date: string }
  | { kind: 'all_time' };

export type ExclusionKind = 'received' | 'clicked' | 'opted_out';
/** `channels: []` means any channel. */
export type Exclusion = { id: string; kind: ExclusionKind; channels: TouchChannel[]; pick: boolean; window: ExclusionWindow };

export type FieldType = 'text' | 'number' | 'boolean' | 'date' | 'timestamp';
export type CustomerField = { key: string; label: string; type: FieldType; calculated: boolean; /** Heading in the field list, instead of the default two. */ group?: string };
export type Condition = { kind: 'property'; id: string; property: string; operator: string; value?: string; value2?: string; unit?: WindowUnit };
/** Groups nest: `A AND (B OR (C AND D))`. The top group has no id. */
export type ConditionGroup = { kind: 'group'; id?: string; operator: 'and' | 'or'; children: (Condition | ConditionGroup)[] };
/** Engine limits (sql/140): 6 levels including the condition itself, and 60 rules and groups. */
export const MAX_GROUP_DEPTH = 5;
export const MAX_NODES = 60;

export type Targeting = (
  | { kind: 'all' }
  | { kind: 'audience'; audienceId: string; audienceName: string }
  | { kind: 'custom'; conditions: ConditionGroup }
) & { exclusions?: Exclusion[] };

export type TargetingCount =
  | { ok: true; exact: boolean; total: number; blocked: number; no_contact: number; opted_out: number; excluded: number[]; targetable: number }
  | { ok: false; error: { code: string; message: string; node_id: string | null } };

const NOT_READY = 'Customer counts are not switched on for this database yet. Run SQL 171 first.';
function explain(error: { code?: string; message: string }): Error {
  if (error.code === 'PGRST202' || error.code === '42883') return new Error(NOT_READY);
  if (error.code === '57014') return new Error('Counting took too long. Try fewer conditions or a shorter period.');
  return new Error(error.message);
}

export async function countTargeting(tenantId: string, environment: string, channel: DraftChannel, targeting: Targeting): Promise<TargetingCount> {
  const { data, error } = await supabase.rpc('broadcast_targeting_count', {
    p_tenant_id: tenantId, p_environment: environment, p_channel: channel, p_targeting: targeting,
  });
  if (error) throw explain(error);
  return data as TargetingCount;
}

export type AudienceOptions = { audiences: { id: string; name: string; members: number }[]; hidden: number };

/** Audiences made of customer profiles. `hidden` counts the ones left out. */
export async function fetchAudienceOptions(tenantId: string, environment: string): Promise<AudienceOptions> {
  const { data, error } = await supabase.rpc('broadcast_audience_options', { p_tenant_id: tenantId, p_environment: environment });
  if (error) throw explain(error);
  return data as AudienceOptions;
}

const TYPES: string[] = ['text', 'number', 'boolean', 'date', 'timestamp'];
const LABELS: Record<string, string> = { dob: 'Date of birth', ltv: 'Lifetime value', rfm_segment: 'RFM segment' };
const fieldLabel = (key: string) => LABELS[key] ?? key.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

export async function fetchCustomerFields(tenantId: string, environment: string): Promise<CustomerField[]> {
  const { data, error } = await supabase.rpc('audience_field_catalog', { p_tenant_id: tenantId, p_environment: environment });
  if (error) throw explain(error);
  return ((data ?? []) as { key: string; dtype: string | null; calculated: boolean }[])
    .filter((f) => f.dtype && TYPES.includes(f.dtype))
    .map((f) => ({ key: f.key, label: fieldLabel(f.key), type: f.dtype as FieldType, calculated: f.calculated }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

type Input = 'none' | 'one' | 'two' | 'period';
export type Operator = { key: string; label: string; input: Input };
const SET: Operator[] = [{ key: 'is_set', label: 'has a value', input: 'none' }, { key: 'is_not_set', label: 'is empty', input: 'none' }];
const DATE: Operator[] = [
  { key: 'in_last', label: 'in the last', input: 'period' }, { key: 'in_next', label: 'in the next', input: 'period' },
  { key: 'gte', label: 'on or after', input: 'one' }, { key: 'lt', label: 'before', input: 'one' }, { key: 'between', label: 'between', input: 'two' }, ...SET,
];
export const OPERATORS: Record<FieldType, Operator[]> = {
  text: [
    { key: 'equals', label: 'is', input: 'one' }, { key: 'not_equals', label: 'is not', input: 'one' },
    { key: 'contains', label: 'contains', input: 'one' }, { key: 'not_contains', label: 'does not contain', input: 'one' },
    { key: 'starts_with', label: 'starts with', input: 'one' }, ...SET,
  ],
  number: [
    { key: 'equals', label: 'equals', input: 'one' }, { key: 'gt', label: 'more than', input: 'one' }, { key: 'gte', label: 'at least', input: 'one' },
    { key: 'lt', label: 'less than', input: 'one' }, { key: 'lte', label: 'at most', input: 'one' }, { key: 'between', label: 'between', input: 'two' }, ...SET,
  ],
  boolean: [{ key: 'is_true', label: 'is yes', input: 'none' }, { key: 'is_false', label: 'is no', input: 'none' }],
  date: DATE,
  timestamp: DATE,
};
export const operatorInput = (key: string): Input => Object.values(OPERATORS).flat().find((o) => o.key === key)?.input ?? 'one';

// Short ids keep a large set of conditions well under the size limit of a draft.
const shortId = () => crypto.randomUUID().slice(0, 8);
export const newGroup = (operator: 'and' | 'or'): ConditionGroup => ({ kind: 'group', id: shortId(), operator, children: [newCondition()] });
export const countNodes = (g: ConditionGroup): number => g.children.reduce((n, c) => n + (c.kind === 'group' ? countNodes(c) : 1), 1);
export const newCondition = (): Condition => ({ kind: 'property', id: shortId(), property: '', operator: 'equals', value: '' });
export const newExclusion = (kind: ExclusionKind): Exclusion =>
  ({ id: shortId(), kind, channels: [], pick: false, window: kind === 'opted_out' ? { kind: 'all_time' } : { kind: 'last', value: 7, unit: 'day' } });

// ---- whole days in India time
export const dayStart = (day: string) => (day ? `${day}T00:00:00+05:30` : '');
export const dayOf = (iso: string) => iso.slice(0, 10);
export function shiftDay(day: string, by: number): string {
  if (!day) return '';
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + by);
  return d.toISOString().slice(0, 10);
}

const wholeNumber = (v: unknown) => Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 100000;

function incomplete(n: Condition | ConditionGroup): boolean {
  if (n.kind === 'group') return !n.children.length || n.children.some(incomplete);
  const input = operatorInput(n.operator);
  return !n.property || (input !== 'none' && !String(n.value ?? '').trim()) || (input === 'two' && !String(n.value2 ?? '').trim())
    || (input === 'period' && !wholeNumber(n.value));
}

/** What still has to be filled in before the server can count (and the draft can be saved). */
export function targetingProblems(t: Targeting): string[] {
  const out: string[] = [];
  if (t.kind === 'audience' && !t.audienceId) out.push('Pick an audience');
  if (t.kind === 'custom') {
    if (!t.conditions.children.length) out.push('Add a condition');
    else if (incomplete(t.conditions)) out.push('Complete every condition');
  }
  for (const x of t.exclusions ?? []) {
    if (x.pick && !x.channels.length) { out.push('Pick a channel for every exclusion'); break; }
  }
  for (const { window: w } of t.exclusions ?? []) {
    if (w.kind === 'last' && !wholeNumber(w.value)) { out.push('Exclusion periods need a whole number, 1 or more'); break; }
    if ((w.kind === 'between' && (!w.start || !w.end)) || ((w.kind === 'before' || w.kind === 'after') && !w.date)) { out.push('Pick the dates for every exclusion'); break; }
    if (w.kind === 'between' && w.end <= w.start) { out.push('The last day must not be before the first day'); break; }
  }
  return out;
}

const niceDay = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`;
type ChannelName = (c: TouchChannel) => string;
const orList = (items: string[]) => (items.length > 1 ? `${items.slice(0, -1).join(', ')} or ${items[items.length - 1]}` : items[0]);
const whereText = (x: Exclusion, name: ChannelName) => (x.channels.length ? orList(x.channels.map(name)) : x.pick ? '(pick a channel)' : 'any channel');

function whenText(w: ExclusionWindow): string {
  if (w.kind === 'last') return `in the last ${plural(Number(w.value) || 0, w.unit)}`;
  if (w.kind === 'between') return w.start && w.end ? `from ${niceDay(dayOf(w.start))} to ${niceDay(shiftDay(dayOf(w.end), -1))}` : '(pick the dates)';
  if (w.kind === 'all_time') return 'at any time';
  return w.date ? `${w.kind === 'before' ? 'before' : 'since'} ${niceDay(dayOf(w.date))}` : '(pick a date)';
}

/** A waterfall row. */
export function describeExclusion(x: Exclusion, channelName: ChannelName): string {
  if (x.kind === 'opted_out') return `Opted out of ${whereText(x, channelName)}`;
  return `${x.kind === 'received' ? 'Received a message on' : 'Clicked on'} ${whereText(x, channelName)} ${whenText(x.window)}`;
}

/** The same exclusion as a line of the plain-English summary. */
export function excludedPeople(x: Exclusion, channelName: ChannelName): string {
  if (x.kind === 'opted_out') return `Anyone who opted out of ${whereText(x, channelName)}`;
  return `Anyone who ${x.kind === 'received' ? 'received a message' : 'clicked'} on ${whereText(x, channelName)} ${whenText(x.window)}`;
}

function conditionText(c: Condition, fields: CustomerField[]): string {
  const f = fields.find((x) => x.key === c.property);
  if (!c.property) return '(pick a customer field)';
  const o = OPERATORS[f?.type ?? 'text'].find((x) => x.key === c.operator);
  const isDate = f?.type === 'date' || f?.type === 'timestamp';
  const show = (v?: string) => (!String(v ?? '').trim() ? '(add a value)' : isDate ? niceDay(dayOf(String(v))) : f?.type === 'number' ? String(v) : `“${v}”`);
  const input = o?.input ?? 'none';
  const value = input === 'one' ? ` ${show(c.value)}` : input === 'two' ? ` ${show(c.value)} and ${show(c.value2)}`
    : input === 'period' ? ` ${c.value ? plural(Number(c.value), c.unit ?? 'day') : '(add a number)'}` : '';
  const verb = f?.type === 'number' || isDate ? (input === 'none' ? '' : 'is ') : '';
  return `${f?.label ?? fieldLabel(c.property)} ${verb}${(o?.label ?? c.operator).replace(/^equals$/, '')}${value}`.replace(/ {2,}/g, ' ');
}

// Brackets around every inner group with more than one condition, so AND and OR never mix unbracketed.
function groupText(g: ConditionGroup, fields: CustomerField[]): string {
  const parts = g.children.map((c) => {
    if (c.kind === 'property') return conditionText(c, fields);
    const inner = groupText(c, fields);
    return c.children.length > 1 ? `(${inner})` : inner;
  });
  return parts.join(g.operator === 'and' ? ' AND ' : ' OR ');
}

/** "Customers where City is “Mumbai” AND (Orders count is at least 3 OR Loyalty member is yes)." */
export function describeConditions(g: ConditionGroup, fields: CustomerField[]): string {
  return g.children.length ? `Customers where ${groupText(g, fields)}.` : 'No condition added yet.';
}
