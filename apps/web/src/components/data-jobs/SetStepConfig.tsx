// Union / Intersection: summary in the side panel + Configure popup. The popup checks the inputs the way the
// server does (row-steps checkSetInputs): identity column in every input, field names, value types, strict columns.
import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, CheckCircle2, Info, Settings2, SquaresIntersect, SquaresUnite, X, XCircle } from 'lucide-react';
import { checkSetInputs, profileInput, type SetIssue } from '@/lib/row-steps';

export type SetInput = { label: string; rows: Record<string, unknown>[] };
type Props = {
  stepType: 'set_union' | 'set_intersection';
  config: Record<string, unknown>;
  onPatch: (patch: Record<string, unknown>) => void;
  inputs: SetInput[];
};

const s = (v: unknown) => (v === null || v === undefined ? '' : String(v));
const INPUT = 'h-9 w-full rounded-lg border border-gray-200 bg-white px-3 text-xs text-gray-800 focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20';

function useCheck(stepType: Props['stepType'], config: Record<string, unknown>, inputs: SetInput[]) {
  return useMemo(() => {
    const streams = inputs.map((i) => i.rows);
    const labels = inputs.map((i) => i.label);
    if (!streams.some((r) => r.length)) return { keys: [] as string[], issues: [] as SetIssue[], columns: [] as string[], empty: true };
    try {
      return { ...checkSetInputs(streams, config, stepType === 'set_union' ? 'Union' : 'Intersection', labels), empty: false };
    } catch (e) {
      return { keys: [], issues: [{ level: 'error', message: e instanceof Error ? e.message : String(e) }] as SetIssue[], columns: [], empty: false };
    }
  }, [stepType, config, inputs]);
}

export function SetStepConfig(props: Props) {
  const { stepType, config } = props;
  const [open, setOpen] = useState(false);
  const isUnion = stepType === 'set_union';
  const check = useCheck(stepType, config, props.inputs);
  const errors = check.issues.filter((i) => i.level === 'error').length;
  const warns = check.issues.length - errors;
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);
  const Icon = isUnion ? SquaresUnite : SquaresIntersect;

  return (
    <div className="rounded-xl border border-gray-200 bg-white">
      <div className="space-y-1.5 px-3 py-2.5 text-xs">
        <Row label="Identity" value={s(config.key_fields) || (check.keys.length ? `${check.keys.join(', ')} (found)` : 'Not set')} warn={!s(config.key_fields) && !check.keys.length} />
        <Row label="Columns" value={s(config.column_mode) === 'strict' ? 'Strict: same in every input' : 'Flexible: missing ones left empty'} />
        {isUnion && <Row label="Duplicates" value={config.remove_duplicates === false ? 'Kept' : 'One row per person'} />}
        <Row label="Inputs" value={`${props.inputs.length} connected${check.empty ? '' : errors ? ` · ${errors} problem(s)` : warns ? ` · ${warns} warning(s)` : ' · line up'}`} warn={errors > 0 || warns > 0} />
      </div>
      <div className="border-t border-gray-100 p-3">
        <button type="button" onClick={() => setOpen(true)}
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white shadow-sm hover:bg-indigo-700">
          <Settings2 className="h-3.5 w-3.5" /> Configure
        </button>
      </div>
      {open && createPortal(
        <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-slate-900/40 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div role="dialog" aria-modal="true" aria-label={`Configure ${isUnion ? 'Union' : 'Intersection'}`} className="flex h-[88vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
            <div className="flex items-center gap-3 border-b border-gray-200 px-6 py-4">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600"><Icon className="h-4 w-4" /></span>
              <div>
                <h2 className="text-sm font-semibold text-gray-900">{isUnion ? 'Union' : 'Intersection'}</h2>
                <p className="text-[11px] text-gray-500">{props.inputs.length} incoming stream(s) · {isUnion ? 'everyone from every input, as one stream' : 'only the people found in every input'}</p>
              </div>
              <button type="button" onClick={() => setOpen(false)} aria-label="Close" className="ml-auto rounded-md p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700"><X className="h-4 w-4" /></button>
            </div>
            <Editor {...props} check={check} />
            <div className="flex items-center justify-between border-t border-gray-200 px-6 py-3">
              <p className="text-[11px] text-gray-400">The check uses the rows from the last run. Save the workflow to keep changes.</p>
              <button type="button" onClick={() => setOpen(false)} className="rounded-lg bg-indigo-600 px-5 py-2 text-xs font-semibold text-white hover:bg-indigo-700">Done</button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}

function Row({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <div className="flex gap-2">
      <span className="w-20 shrink-0 text-gray-400">{label}</span>
      <span className={`min-w-0 flex-1 truncate ${warn ? 'text-amber-600' : 'text-gray-700'}`} title={value}>{value}</span>
    </div>
  );
}

function Editor({ stepType, config, onPatch, inputs, check }: Props & { check: ReturnType<typeof useCheck> }) {
  const isUnion = stepType === 'set_union';
  const strict = s(config.column_mode) === 'strict';
  const profiles = useMemo(() => inputs.map((i) => (i.rows.length ? profileInput(i.rows) : null)), [inputs]);
  const live = profiles.filter(Boolean) as Map<string, Set<string>>[];
  const columns = useMemo(() => {
    const out: string[] = [];
    for (const p of live) for (const c of p.keys()) if (!out.includes(c)) out.push(c);
    return out;
  }, [live]);
  const common = columns.filter((c) => live.every((p) => p.has(c)));
  const key = s(config.key_fields);
  const keyOptions = [...new Set([...(key ? [key] : []), ...common])];
  let n = 0;

  return (
    <div className="min-h-0 flex-1 space-y-4 overflow-y-auto bg-gray-50/60 px-6 py-5">
      <Card step={++n} title="Identity column" hint="The column that identifies the same person in every input. Every input must have it.">
        <div className="grid gap-3 md:grid-cols-2">
          {keyOptions.length ? (
            <select value={key} onChange={(e) => onPatch({ key_fields: e.target.value })} className={`${INPUT} font-mono`} aria-label="Identity column">
              <option value="">Find automatically (customer_id, id or email){check.keys.length && !key ? ` · ${check.keys.join(', ')}` : ''}</option>
              {keyOptions.map((c) => <option key={c} value={c}>{c}{!common.includes(c) ? ' (not in every input)' : ''}</option>)}
            </select>
          ) : (
            <input value={key} onChange={(e) => onPatch({ key_fields: e.target.value.trim() })} placeholder="customer_id" spellCheck={false} className={`${INPUT} font-mono`} aria-label="Identity column" />
          )}
          <p className="self-center text-[11px] text-gray-500">
            {live.length ? <>Columns in every input: <span className="font-mono text-gray-700">{common.slice(0, 6).join(', ') || 'none'}{common.length > 6 ? '…' : ''}</span></> : 'Run the workflow once to list the columns of each input.'}
          </p>
        </div>
      </Card>

      <Card step={++n} title="Columns" hint="What to do when the inputs do not have the same columns.">
        <div className="grid gap-2 md:grid-cols-2">
          {([['flexible', 'Flexible', 'Inputs may have different columns. A column an input does not have is left empty for its rows.'],
            ['strict', 'Strict', 'Every input must have exactly the same columns, names and value types; otherwise the step stops.']] as const).map(([id, title, body]) => {
            const on = (id === 'strict') === strict;
            return (
              <button key={id} type="button" onClick={() => onPatch({ column_mode: id })}
                className={`rounded-lg border px-3 py-2.5 text-left transition ${on ? 'border-indigo-300 bg-indigo-50/70 ring-1 ring-indigo-200' : 'border-gray-200 bg-white hover:border-gray-300'}`}>
                <span className="flex items-center gap-2 text-xs font-semibold text-gray-900">
                  <span className={`h-3.5 w-3.5 rounded-full border-2 ${on ? 'border-indigo-600 bg-indigo-600 shadow-[inset_0_0_0_2px_white]' : 'border-gray-300'}`} />{title}
                </span>
                <span className="mt-1 block text-[11px] leading-relaxed text-gray-500">{body}</span>
              </button>
            );
          })}
        </div>
      </Card>

      <Card step={++n} title={isUnion ? 'Duplicates' : 'Which values come out'}>
        {isUnion ? (
          <label className="flex cursor-pointer items-start gap-2.5">
            <input type="checkbox" checked={config.remove_duplicates !== false} onChange={(e) => onPatch({ remove_duplicates: e.target.checked })} className="mt-0.5 h-4 w-4 accent-indigo-600" />
            <span className="text-xs text-gray-700">Keep one row per person <span className="block text-[11px] text-gray-500">When the same identity is in several inputs, the row from the first input is kept.</span></span>
          </label>
        ) : (
          <p className="flex items-start gap-1.5 text-[11px] leading-relaxed text-gray-600"><Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gray-400" />
            Rows come from the first input. Values it does not have are filled from the matching rows of the other inputs.</p>
        )}
      </Card>

      <Card step={++n} title="Input check" hint="Checked again on the server when the workflow runs.">
        {check.empty ? (
          <p className="text-[11px] text-gray-400">Run the workflow once: the check uses the rows that reached this step.</p>
        ) : (
          <div className="space-y-3">
            {check.issues.length ? (
              <ul className="space-y-1.5">
                {check.issues.map((i, k) => (
                  <li key={k} className={`flex items-start gap-2 rounded-lg px-3 py-2 text-[11px] leading-relaxed ${i.level === 'error' ? 'bg-red-50 text-red-800' : 'bg-amber-50 text-amber-800'}`}>
                    {i.level === 'error' ? <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />}<span>{i.message}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="flex items-center gap-2 rounded-lg bg-emerald-50 px-3 py-2 text-[11px] text-emerald-800"><CheckCircle2 className="h-3.5 w-3.5" /> The inputs line up: same identity column, field names and value types.</p>
            )}
            <div className="max-h-80 overflow-auto rounded-lg border border-gray-200">
              <table className="w-full text-left text-[11px]">
                <thead className="sticky top-0 bg-gray-50 text-[10px] font-semibold uppercase tracking-wider text-gray-500">
                  <tr><th className="px-3 py-2">Column</th>{inputs.map((i, k) => <th key={k} className="px-3 py-2 normal-case tracking-normal" title={i.label}><span className="block max-w-[140px] truncate">{k + 1}. {i.label || `Input ${k + 1}`}</span></th>)}</tr>
                </thead>
                <tbody>
                  {columns.slice(0, 60).map((c) => {
                    const isKey = check.keys.includes(c);
                    return (
                      <tr key={c} className={`border-t border-gray-100 ${isKey ? 'bg-indigo-50/50' : 'bg-white'}`}>
                        <td className="px-3 py-1.5 font-mono text-gray-800">{c}{isKey && <span className="ml-1.5 rounded bg-indigo-100 px-1 py-0.5 font-sans text-[9px] font-semibold text-indigo-700">IDENTITY</span>}</td>
                        {profiles.map((p, k) => {
                          if (!p) return <td key={k} className="px-3 py-1.5 text-gray-300">no rows</td>;
                          const kinds = p.get(c);
                          if (!kinds) return <td key={k} className={`px-3 py-1.5 ${isKey || strict ? 'text-red-600' : 'text-amber-600'}`}>missing</td>;
                          const list = [...kinds];
                          return <td key={k} className="px-3 py-1.5 text-gray-600">{list.length ? list.join(' / ') : <span className="text-gray-300">empty</span>}</td>;
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}

function Card({ step, title, hint, children }: { step: number; title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
      <div className="mb-3 flex items-center gap-2">
        <span className="flex h-5 w-5 items-center justify-center rounded-full bg-indigo-600 text-[10px] font-bold text-white">{step}</span>
        <h3 className="text-sm font-semibold text-gray-900">{title}</h3>
        {hint && <span className="text-[11px] text-gray-400">· {hint}</span>}
      </div>
      {children}
    </section>
  );
}
