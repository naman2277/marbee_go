// Pieces of the "Who" card shared by every Broadcast channel, Web Push included: exclusions, the
// waterfall and the plain-English summary.
import { useEffect, useState } from 'react';
import { Lock, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui';
import { channelLabel } from '@/lib/content-templates';
import { TOUCH_CHANNELS, dayOf, dayStart, newExclusion, shiftDay, type Exclusion, type ExclusionWindow, type TouchChannel, type WindowUnit } from '@/lib/broadcast-targeting';
import { ChannelIcon } from './ChannelBadge';

export const control = 'min-w-0 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-sm';
export const pill = (on: boolean) => `rounded-lg border px-3 py-1.5 text-xs font-semibold ${on ? 'border-brand-600 bg-brand-50 text-brand-700' : 'border-slate-200 text-slate-600'}`;
const UNITS: WindowUnit[] = ['hour', 'day', 'week', 'month', 'year'];
const EXCLUSION_NAMES: Record<Exclusion['kind'], string> = { received: 'Received a message', clicked: 'Clicked', opted_out: 'Opted out' };

/** The value once it has stopped changing for half a second. */
export function useSettled(value: string): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setSettled(value), 500);
    return () => clearTimeout(t);
  }, [value]);
  return settled;
}

export const Note = ({ error, children }: { error?: boolean; children: React.ReactNode }) => (
  <p role={error ? 'alert' : 'status'} className={`rounded-lg border px-3 py-2 text-xs ${error ? 'border-red-200 bg-red-50 text-red-700' : 'border-slate-200 text-slate-500'}`}>{children}</p>
);

/** `always`: who is removed no matter what, shown locked. */
export function ExclusionEditor({ value, onChange, always }: { value: Exclusion[]; onChange: (x: Exclusion[]) => void; always: string }) {
  return (
    <div className="space-y-2 border-t border-slate-100 pt-4">
      <p className="text-xs font-bold text-slate-900">Exclude</p>
      <p className="flex items-center gap-2 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
        <Lock className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden /> {always}
      </p>
      {value.map((x, i) => (
        <ExclusionRow key={x.id} value={x} onChange={(next) => onChange(value.map((y, j) => (j === i ? next : y)))} onRemove={() => onChange(value.filter((_, j) => j !== i))} />
      ))}
      {value.length < 10 && (
        <div className="flex flex-wrap gap-2">
          {(['received', 'clicked', 'opted_out'] as const).map((k) => (
            <Button key={k} variant="secondary" size="sm" onClick={() => onChange([...value, newExclusion(k)])}>
              <Plus className="mr-1 h-3.5 w-3.5" /> {EXCLUSION_NAMES[k]}{k === 'opted_out' && ' of another channel'}
            </Button>
          ))}
        </div>
      )}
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

type WaterfallProps = {
  start: string; total: number; steps: { label: string; removed: number }[];
  finalLabel: string; unit: string; note: React.ReactNode; exact?: boolean; stale?: boolean;
};

/** From everyone in the group down to who is left; the last number is total minus every step. */
export function WaterfallTable({ start, total, steps, finalLabel, unit, note, exact = true, stale = false }: WaterfallProps) {
  let left = total;
  const n = (v: number) => v.toLocaleString('en-IN');
  const bar = (v: number) => (total ? `${Math.max(v ? 1 : 0, (v / total) * 100)}%` : '0%');
  const rows = steps.map((s) => ({ ...s, left: (left -= s.removed) }));

  return (
    <div className={`overflow-hidden rounded-lg border border-slate-200 ${stale ? 'opacity-50' : ''}`} aria-busy={stale}>
      <table className="w-full text-xs">
        <thead className="bg-slate-50 text-slate-500">
          <tr><th className="px-3 py-2 text-left font-semibold">Step</th><th className="px-3 py-2 text-right font-semibold">Removed</th><th className="px-3 py-2 text-right font-semibold">{unit}</th><th className="hidden w-1/4 px-3 py-2 sm:table-cell" /></tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          <tr>
            <td className="px-3 py-2 font-semibold text-slate-900">{start}</td>
            <td />
            <td className="px-3 py-2 text-right font-semibold tabular-nums text-slate-900">{n(total)}</td>
            <Bar width={bar(total)} />
          </tr>
          {rows.map((s, i) => (
            <tr key={i}>
              <td className="px-3 py-2 text-slate-600">{s.label}</td>
              <td className={`px-3 py-2 text-right tabular-nums ${s.removed ? 'text-red-700' : 'text-slate-400'}`}>{s.removed ? `−${n(s.removed)}` : '0'}</td>
              <td className="px-3 py-2 text-right tabular-nums text-slate-600">{n(s.left)}</td>
              <Bar width={bar(s.left)} />
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="border-t border-slate-200 bg-emerald-50 text-emerald-900">
            <td className="px-3 py-2.5 text-sm font-bold">{finalLabel}</td><td />
            <td className="px-3 py-2.5 text-right text-sm font-bold tabular-nums">{exact ? '' : '≈ '}{n(left)}</td>
            <Bar width={bar(left)} strong />
          </tr>
        </tfoot>
      </table>
      <p className="border-t border-slate-100 px-3 py-2 text-[11px] text-slate-500">{note}</p>
    </div>
  );
}

/** The whole card in plain English: who, minus whom, and how many are left. */
export function PlainSummary({ targeting, excluding, final }: { targeting: string; excluding: string[]; final: string }) {
  return (
    <div className="space-y-1.5 rounded-lg bg-slate-100 px-3 py-2.5 text-xs leading-relaxed text-black" aria-live="polite">
      <p><strong>Who we are targeting:</strong> {targeting}</p>
      <div>
        <strong>Who is left out:</strong>
        <ul className="list-disc pl-5">{excluding.map((x, i) => <li key={i}>{x}</li>)}</ul>
      </div>
      <p><strong>Final targetable audience:</strong> {final}</p>
    </div>
  );
}

const Bar = ({ width, strong }: { width: string; strong?: boolean }) => (
  <td className="hidden px-3 py-2 sm:table-cell" aria-hidden="true"><div className={`h-1.5 rounded-full ${strong ? 'bg-emerald-600' : 'bg-brand-600/40'}`} style={{ width }} /></td>
);

export const UnitSelect = ({ value, onChange }: { value: WindowUnit; onChange: (u: WindowUnit) => void }) => (
  <select aria-label="Unit of time" value={value} onChange={(e) => onChange(e.target.value as WindowUnit)} className={control}>
    {UNITS.map((u) => <option key={u} value={u}>{u}s</option>)}
  </select>
);

export const RemoveButton = ({ label, onClick }: { label: string; onClick: () => void }) => (
  <button type="button" title={label} aria-label={label} onClick={onClick} className="ml-auto rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"><Trash2 className="h-3.5 w-3.5" /></button>
);
