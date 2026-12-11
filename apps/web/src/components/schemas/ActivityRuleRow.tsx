import { X } from 'lucide-react';
import type { AudienceRowRule } from '@/lib/schema-expressions';
import type { FilterCondition } from '@/lib/schema-filters';
import type { ActivityOptions } from '@/lib/audience-activity';

type RowKind = 'did' | 'did_not' | 'in' | 'not_in' | 'reachable';

const KIND_LABELS: { id: RowKind; label: string }[] = [
  { id: 'did', label: 'Did event' },
  { id: 'did_not', label: 'Did not do event' },
  { id: 'in', label: 'Is in audience' },
  { id: 'not_in', label: 'Is not in audience' },
  { id: 'reachable', label: 'Reachable on' },
];

const WINDOWS = [0, 1, 7, 14, 30, 60, 90, 180, 365];
const TIMES = [1, 2, 3, 5, 10];
const CHANNELS: { id: 'email' | 'sms' | 'whatsapp' | 'web_push'; label: string }[] = [
  { id: 'email', label: 'Email' },
  { id: 'whatsapp', label: 'WhatsApp' },
  { id: 'sms', label: 'SMS' },
  { id: 'web_push', label: 'Web push' },
];

const selectCls =
  'h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-800 shadow-2xs transition focus:border-brand-400 focus:outline-hidden focus:ring-1 focus:ring-brand-200';

function rowKind(rule: AudienceRowRule): RowKind {
  if (rule.kind === 'event') return rule.performed === 'did_not' ? 'did_not' : 'did';
  if (rule.kind === 'cohort') return rule.member ? 'in' : 'not_in';
  return 'reachable';
}

function ruleForKind(kind: RowKind, prev: AudienceRowRule, options: ActivityOptions): AudienceRowRule {
  const prevEvent = prev.kind === 'event' ? prev : null;
  const prevCohort = prev.kind === 'cohort' ? prev.cohortId : '';
  switch (kind) {
    case 'did':
    case 'did_not':
      return {
        kind: 'event',
        event: prevEvent?.event ?? options.events[0] ?? '',
        performed: kind,
        operator: 'count_gte',
        value: kind === 'did' ? (prevEvent?.value ?? 1) : 1,
        window: prevEvent?.window ?? { kind: 'last', value: 30, unit: 'day' },
      };
    case 'in':
    case 'not_in': {
      const cohortId = prevCohort || options.audiences[0]?.id || '';
      return { kind: 'cohort', cohortId, member: kind === 'in', cohortName: options.audiences.find((a) => a.id === cohortId)?.name };
    }
    default:
      return { kind: 'reachable', channel: 'email' };
  }
}

/** A builder row for an engine rule, in the same style as a field row. */
export function ActivityRuleRow({
  condition,
  options,
  onChange,
  onRemove,
}: {
  condition: FilterCondition;
  options: ActivityOptions;
  onChange: (c: FilterCondition) => void;
  onRemove: () => void;
}) {
  if (condition.left.kind !== 'rule') return null;
  const rule = condition.left.rule;
  const setRule = (next: AudienceRowRule) => onChange({ ...condition, left: { kind: 'rule', rule: next } });
  const kind = rowKind(rule);
  const knownEvent = rule.kind === 'event' && options.events.includes(rule.event);
  const knownAudience = rule.kind === 'cohort' && options.audiences.some((a) => a.id === rule.cohortId);

  return (
    <div className="flex items-center gap-2 rounded-xl border border-slate-200/90 bg-white p-2 shadow-2xs transition hover:border-slate-300">
      <div className="w-40 shrink-0">
        <select
          aria-label="Activity type"
          value={kind}
          onChange={(e) => setRule(ruleForKind(e.target.value as RowKind, rule, options))}
          className={selectCls}
        >
          {KIND_LABELS.map((k) => (
            <option key={k.id} value={k.id}>
              {k.label}
            </option>
          ))}
        </select>
      </div>

      {rule.kind === 'event' && (
        <>
          <div className="min-w-0 flex-1">
            <select
              aria-label="Event"
              value={rule.event}
              onChange={(e) => setRule({ ...rule, event: e.target.value })}
              className={selectCls}
            >
              {!rule.event && <option value="">Pick an event…</option>}
              {rule.event && !knownEvent && <option value={rule.event}>{rule.event}</option>}
              {options.events.map((ev) => (
                <option key={ev} value={ev}>
                  {ev}
                </option>
              ))}
            </select>
          </div>
          {rule.performed === 'did' && (
            <div className="w-32 shrink-0">
              <select
                aria-label="How many times"
                value={rule.value}
                onChange={(e) => setRule({ ...rule, value: Number(e.target.value) })}
                className={selectCls}
              >
                {(TIMES.includes(rule.value) ? TIMES : [...TIMES, rule.value]).map((n) => (
                  <option key={n} value={n}>
                    {n === 1 ? 'at least once' : `at least ${n} times`}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="w-36 shrink-0">
            <select
              aria-label="When"
              value={rule.window.kind === 'last' ? rule.window.value : 0}
              onChange={(e) => {
                const days = Number(e.target.value);
                setRule({ ...rule, window: days > 0 ? { kind: 'last', value: days, unit: 'day' } : { kind: 'all_time' } });
              }}
              className={selectCls}
            >
              {WINDOWS.map((d) => (
                <option key={d} value={d}>
                  {d === 0 ? 'any time' : d === 1 ? 'in the last day' : `in the last ${d} days`}
                </option>
              ))}
            </select>
          </div>
        </>
      )}

      {rule.kind === 'cohort' && (
        <div className="min-w-0 flex-1">
          <select
            aria-label="Audience"
            value={rule.cohortId}
            onChange={(e) => setRule({ ...rule, cohortId: e.target.value, cohortName: options.audiences.find((a) => a.id === e.target.value)?.name })}
            className={selectCls}
          >
            {!rule.cohortId && <option value="">Pick an audience…</option>}
            {rule.cohortId && !knownAudience && <option value={rule.cohortId}>Unknown audience</option>}
            {options.audiences.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </div>
      )}

      {rule.kind === 'reachable' && (
        <div className="min-w-0 flex-1">
          <select
            aria-label="Channel"
            value={rule.channel}
            onChange={(e) => setRule({ ...rule, channel: e.target.value as typeof rule.channel })}
            className={selectCls}
          >
            {CHANNELS.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
        </div>
      )}

      <button
        type="button"
        title="Remove rule"
        onClick={onRemove}
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-rose-50 hover:text-rose-600 transition"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
