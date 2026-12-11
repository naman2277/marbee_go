import type { FilterCondition, FilterLogic } from './schema-filters';

/** What the activity row pickers can offer (the Audience builder passes these in). */
export type ActivityOptions = {
  /** Event names seen in this workspace */
  events: string[];
  /** Other saved audiences (not the one being edited) */
  audiences: { id: string; name: string }[];
};

/** A new activity row: "Did <first event> in the last 30 days". */
export function createActivityCondition(options: ActivityOptions, join: FilterLogic = 'and'): FilterCondition {
  return {
    type: 'condition',
    id: crypto.randomUUID(),
    join,
    left: {
      kind: 'rule',
      rule: {
        kind: 'event',
        event: options.events[0] ?? '',
        performed: 'did',
        operator: 'count_gte',
        value: 1,
        window: { kind: 'last', value: 30, unit: 'day' },
      },
    },
    operator: 'equals',
    right: { kind: 'literal', value: 'true' },
  };
}
