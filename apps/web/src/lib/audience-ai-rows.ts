// Pure helpers for Build with AI (no network), so node tests can load them.
import type { FilterOperator, FilterRoot } from './schema-filters.ts';
import { collectConditions, type CohortIR } from './cohorts/ir.ts';

/**
 * The local agent's cohort IR → builder rows the engine understands. Properties and metrics become field rows;
 * simple event conditions (at least N times, any time or the last N days, no event filters) become activity
 * rows (sql/143). Anything else cannot be saved as builder rows and is skipped, with its kind reported.
 */
export function irToFilterRoot(ir: CohortIR): { filter: FilterRoot; skipped: string[] } {
  const filter: FilterRoot = { type: 'group', id: crypto.randomUUID(), logic: 'and', children: [] };
  const skipped: string[] = [];
  for (const c of collectConditions(ir.root)) {
    const join = filter.children.length ? 'and' : undefined;
    if (c.kind === 'property' || c.kind === 'metric') {
      const field = c.kind === 'property' ? c.property : c.metric;
      const op = c.operator === 'is_set' ? 'is_not_empty' : c.operator === 'is_not_set' ? 'is_empty' : c.operator;
      if (!ROW_OPERATORS.has(op)) { skipped.push(`${field} ${c.operator}`); continue; }
      filter.children.push({
        type: 'condition', id: crypto.randomUUID(), join,
        left: { kind: 'field', field },
        operator: op as FilterOperator,
        right: { kind: 'literal', value: op === 'is_empty' || op === 'is_not_empty' ? '' : String(c.value ?? '') },
      });
    } else if (c.kind === 'event') {
      const w = c.window;
      const days = w.kind === 'last' ? toDays(w.value, w.unit) : w.kind === 'all_time' ? 0 : null;
      const simple = c.operator === 'count_gte' && !c.filters.length && days !== null;
      if (!simple) { skipped.push(`event "${c.event}"`); continue; }
      filter.children.push({
        type: 'condition', id: crypto.randomUUID(), join,
        left: {
          kind: 'rule',
          rule: {
            kind: 'event', event: c.event, performed: c.performed, operator: 'count_gte',
            value: c.performed === 'did' ? Math.max(1, Math.round(c.value || 1)) : 1,
            window: days ? { kind: 'last', value: days, unit: 'day' } : { kind: 'all_time' },
          },
        },
        operator: 'equals',
        right: { kind: 'literal', value: 'true' },
      });
    } else {
      skipped.push(c.kind.replace(/_/g, ' '));
    }
  }
  return { filter, skipped };
}

const ROW_OPERATORS = new Set<string>([
  'equals', 'not_equals', 'contains', 'not_contains', 'starts_with', 'ends_with', 'gt', 'gte', 'lt', 'lte', 'is_empty', 'is_not_empty',
]);

function toDays(value: number, unit: string): number | null {
  const per: Record<string, number> = { day: 1, week: 7, month: 30 };
  const n = per[unit] ? Math.round(value * per[unit]) : null;
  return n && n >= 1 && n <= 3650 ? n : null;
}
