// A saved audience's rules in plain English, joined exactly as the server joins them (sql/143):
// at the top level each row joins to everything above it, left to right; inside a group every row
// uses the group's own AND / OR. Rows without a value are skipped, as the server skips them.
import type { Audience } from './audiences';
import type { CustomerField } from './broadcast-targeting';
import { EMPTY_CATALOG, type CatalogProperty } from './cohorts/catalog';
import { explainCohort } from './cohorts/compile';
import type { CohortIR } from './cohorts/ir';
import { describeRowRule } from './schema-expressions';
import { humanizeFieldName, type FilterNode, type FilterRoot } from './schema-filters';

const OPS: Record<string, string> = {
  contains: 'contains', not_contains: 'does not contain', equals: 'is', not_equals: 'is not', starts_with: 'starts with', ends_with: 'ends with',
  gt: 'is more than', gte: 'is at least', lt: 'is less than', lte: 'is at most', is_empty: 'is empty', is_not_empty: 'has a value',
};
const isToday = (e: { kind: string; name?: string; args?: unknown[] }): boolean =>
  e.kind === 'func' && (e.name?.toLowerCase() === 'getdate' || (e.name?.toLowerCase() === 'todate' && e.args?.length === 1 && isToday(e.args[0] as { kind: string })));
type Text = { text: string; op: 'AND' | 'OR' | null };
const wrap = (t: Text, op: 'AND' | 'OR') => (t.op && t.op !== op ? `(${t.text})` : t.text);
const join = (a: Text | null, op: 'AND' | 'OR', b: Text): Text => (a ? { text: `${wrap(a, op)} ${op} ${b.op ? `(${b.text})` : b.text}`, op } : b);
const not = (t: Text): Text => ({ text: `NOT (${t.text})`, op: null });

function active(n: FilterNode): boolean {
  if (n.type === 'group') return (n.children ?? []).some(active);
  if (n.operator === 'is_empty' || n.operator === 'is_not_empty' || n.left.kind === 'rule') return true;
  if (n.right.kind === 'literal') return String(n.right.value ?? '').trim() !== '';
  return n.right.kind !== 'field' || n.right.field !== '';
}

function nodeText(n: FilterNode, label: (key: string) => string): Text {
  if (n.type === 'group') {
    const op = n.logic === 'or' ? 'OR' : 'AND';
    const all = (n.children ?? []).filter(active).reduce<Text | null>((a, c) => join(a, op, nodeText(c, label)), null) ?? { text: 'everyone', op: null };
    return n.logic === 'not' || n.logic === 'except' ? not(all) : all;
  }
  if (n.left.kind === 'rule') return { text: describeRowRule(n.left.rule), op: null };
  const field = n.left.kind === 'field' ? label(n.left.field) : 'a formula';
  const needsValue = n.operator !== 'is_empty' && n.operator !== 'is_not_empty';
  const value = n.right.kind === 'literal' ? `“${n.right.value}”` : n.right.kind === 'field' ? label(n.right.field) : isToday(n.right) ? 'today' : 'a formula';
  return { text: `${field} ${OPS[n.operator] ?? n.operator}${needsValue ? ` ${value}` : ''}`, op: null };
}

export function describeFilterRules(root: FilterRoot | null | undefined, label: (key: string) => string): Text | null {
  return (root?.children ?? []).filter(active).reduce<Text | null>((a, c) => {
    const t = nodeText(c, label);
    const negate = c.join === 'not' || c.join === 'except';
    return join(a, c.join === 'or' ? 'OR' : 'AND', negate ? not(t) : t);
  }, null);
}

/** e.g. `City is “Mumbai” AND (Orders is more than “3” OR Status is “vip”)`. */
export function describeAudienceRules(audience: Audience, fields: CustomerField[]): string {
  if (audience.creation_mode === 'list') return 'customers matched from an imported list';
  const label = (key: string) => fields.find((f) => f.key === key)?.label ?? humanizeFieldName(key);
  const ir = (audience as Audience & { ir_json?: CohortIR | null }).ir_json;
  if (ir?.root) {
    const properties = fields.map((f) => ({ key: f.key, label: f.label, type: 'string', group: '', synonyms: [], entity: 'user' }) as CatalogProperty);
    return explainCohort(ir, { ...EMPTY_CATALOG, properties }).replace(/^Customers where /, '').replace(/\.$/, '');
  }
  let rules = describeFilterRules(audience.filter_json, label);
  const search = audience.quick_search?.trim();
  if (search) rules = join(rules, 'AND', { text: `name, email, mobile or place contains “${search}”`, op: null });
  return rules?.text ?? 'every customer';
}
