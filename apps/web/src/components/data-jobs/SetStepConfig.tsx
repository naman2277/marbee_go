// Union / Intersection / Exclusion: summary in the side panel + Configure popup. The popup checks the inputs the way the
// server does (row-steps checkSetInputs): identity column in every input, field names, value types, strict columns.
import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, CheckCircle2, Info, Settings2, X, XCircle } from 'lucide-react';
import { VennExclude, VennIntersect, VennUnion } from '@/components/icons/VennIcons';
import { checkSetInputs, listSetting, profileInput, type SetIssue } from '@/lib/row-steps';

const s = (v: unknown) => (v === null || v === undefined ? '' : String(v));

/** columns: what the link carries, known even before a run (falls back to the rows' keys). */
export type SetInput = { source: string; label: string; rows: Record<string, unknown>[]; columns?: string[] };
type SetStep = 'set_union' | 'set_intersection' | 'set_exclusion';
const STEP_NAME: Record<SetStep, 'Union' | 'Intersection' | 'Exclusion'> = { set_union: 'Union', set_intersection: 'Intersection', set_exclusion: 'Exclusion' };
const STEP_ICON = { set_union: VennUnion, set_intersection: VennIntersect, set_exclusion: VennExclude };
const STEP_BLURB: Record<SetStep, string> = {
  set_union: 'the rows of both inputs clubbed into one stream, one row per person',
  set_intersection: 'only the people found in both inputs go ahead, from the primary set',
  set_exclusion: 'the primary set minus anyone found in the exclusion set',
};

/** The primary input first (Union: its row wins when a person is in both; Intersection: its rows go ahead). */
function ordered(stepType: SetStep, config: Record<string, unknown>, inputs: SetInput[]): SetInput[] {
  const p = s(config.primary_source);
  void stepType;
  if (!p || inputs[1]?.source !== p) return inputs;
  return [inputs[1], inputs[0], ...inputs.slice(2)];
}
type Props = {
  stepType: SetStep;
  config: Record<string, unknown>;
  onPatch: (patch: Record<string, unknown>) => void;
  inputs: SetInput[];
};

const INPUT = 'h-9 w-full rounded-lg border border-gray-200 bg-white px-3 text-xs text-gray-800 focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20';

function useCheck(stepType: Props['stepType'], config: Record<string, unknown>, raw: SetInput[]) {
  return useMemo(() => {
    const inputs = ordered(stepType, config, raw);
    if (inputs.length !== 2) {
      return { keys: [] as string[], issues: [{ level: 'error', message: `${STEP_NAME[stepType]} takes exactly 2 incoming links; this step has ${inputs.length}. Connect ${stepType === 'set_exclusion' ? 'the primary set and the exclusion set' : 'one primary and one secondary stream'}.` }] as SetIssue[], columns: [] as string[], empty: false };
    }
    const streams = inputs.map((i) => i.rows);
    const labels = inputs.map((i) => i.label);
    if (!streams.some((r) => r.length)) return { keys: [] as string[], issues: [] as SetIssue[], columns: [] as string[], empty: true };
    try {
      return { ...checkSetInputs(streams, config, STEP_NAME[stepType], labels), empty: false };
    } catch (e) {
      return { keys: [], issues: [{ level: 'error', message: e instanceof Error ? e.message : String(e) }] as SetIssue[], columns: [], empty: false };
    }
  }, [stepType, config, raw]);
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
  const Icon = STEP_ICON[stepType];
  const primaryLabel = ordered(stepType, config, props.inputs)[0]?.label;

  return (
    <div className="rounded-xl border border-gray-200 bg-white">
      <div className="space-y-1.5 px-3 py-2.5 text-xs">
        <Row label="Identity" value={s(config.key_fields) || (check.keys.length ? `${check.keys.join(', ')} (found)` : 'Not set')} warn={!s(config.key_fields) && !check.keys.length} />
        <Row label="Primary" value={primaryLabel || 'Connect two streams'} warn={!primaryLabel} />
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
          <div role="dialog" aria-modal="true" aria-label={`Configure ${STEP_NAME[stepType]}`} className="flex h-[88vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
            <div className="flex items-center gap-3 border-b border-gray-200 px-6 py-4">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600"><Icon className="h-4 w-4" /></span>
              <div>
                <h2 className="text-sm font-semibold text-gray-900">{STEP_NAME[stepType]}</h2>
                <p className="text-[11px] text-gray-500">{props.inputs.length} incoming stream(s) · {STEP_BLURB[stepType]}</p>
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

function Editor({ stepType, config, onPatch, inputs: raw, check }: Props & { check: ReturnType<typeof useCheck> }) {
  const isUnion = stepType === 'set_union';
  const isExcl = stepType === 'set_exclusion';
  const name = STEP_NAME[stepType];
  const inputs = ordered(stepType, config, raw);
  const profiles = useMemo(() => inputs.map((i) => (i.rows.length ? profileInput(i.rows) : null)), [inputs]);
  const live = profiles.filter(Boolean) as Map<string, Set<string>>[];
  const columns = useMemo(() => {
    const out: string[] = [];
    for (const p of live) for (const c of p.keys()) if (!out.includes(c)) out.push(c);
    return out;
  }, [live]);
  const common = columns.filter((c) => live.every((p) => p.has(c)));
  const keys = listSetting(config.key_fields);
  const key = keys.join(', ');
  const keyOptions = [...new Set([...keys, ...common])];
  const toggleKey = (c: string) => onPatch({ key_fields: (keys.includes(c) ? keys.filter((k) => k !== c) : [...keys, c]).join(', ') });
  let n = 0;

  return (
    <div className="min-h-0 flex-1 space-y-4 overflow-y-auto bg-gray-50/60 px-6 py-5">
      {(
        <Card step={++n} title={isExcl ? 'Primary set and exclusion set' : 'Primary and secondary set'} hint={isUnion ? 'When a person is in both, the row from the primary set is kept.' : isExcl ? 'People in the exclusion set are removed from the primary set.' : 'The rows that go ahead come from the primary set.'}>
          {raw.length === 2 ? (
            <div className="grid gap-2 md:grid-cols-2">
              {raw.map((inp) => {
                const isPrimary = inputs[0]?.source === inp.source;
                return (
                  <button key={inp.source} type="button" onClick={() => onPatch({ primary_source: inp.source })}
                    className={`rounded-lg border px-3 py-2.5 text-left transition ${isPrimary ? 'border-indigo-300 bg-indigo-50/70 ring-1 ring-indigo-200' : 'border-gray-200 bg-white hover:border-gray-300'}`}>
                    <span className={`inline-block rounded px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider ${isPrimary ? 'bg-indigo-600 text-white' : 'bg-gray-100 text-gray-500'}`}>{isPrimary ? 'Primary' : isExcl ? 'Exclusion set' : 'Secondary'}</span>
                    <span className="mt-1.5 block truncate text-xs font-semibold text-gray-900">{inp.label || 'Input'}</span>
                    <span className="block text-[11px] text-gray-500">{inp.rows.length ? `${inp.rows.length.toLocaleString('en-IN')} row(s) in the last run` : 'No rows yet'}{!isPrimary ? ' · click to make primary' : ''}</span>
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="flex items-center gap-2 rounded-lg bg-red-50 px-3 py-2 text-[11px] text-red-800"><XCircle className="h-3.5 w-3.5" /> {name} takes exactly 2 incoming links; this step has {raw.length}.</p>
          )}
        </Card>
      )}

      <Card step={++n} title="Identity columns" hint="The column(s) that identify the same person in both inputs. Pick one or more.">
        <div className="space-y-2">
          {keyOptions.length ? (
            <div className="flex flex-wrap gap-1.5">
              {keyOptions.map((c) => {
                const on = keys.includes(c);
                return (
                  <button key={c} type="button" onClick={() => toggleKey(c)} aria-pressed={on}
                    className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 font-mono text-[11px] transition ${on ? 'border-indigo-300 bg-indigo-600 text-white' : 'border-gray-200 bg-white text-gray-700 hover:border-indigo-300'}`}>
                    {on && <CheckCircle2 className="h-3 w-3" />}{c}{!common.includes(c) ? ' ⚠' : ''}
                  </button>
                );
              })}
            </div>
          ) : (
            <input value={key} onChange={(e) => onPatch({ key_fields: e.target.value.trim() })} placeholder="customer_id" spellCheck={false} className={`${INPUT} font-mono`} aria-label="Identity column" />
          )}
          <p className="text-[11px] text-gray-500">
            {keys.length ? <>Same person = same <b>{keys.join(' + ')}</b>.</> : <>None picked: found automatically (customer_id, id or email){check.keys.length ? <> · now <span className="font-mono">{check.keys.join(', ')}</span></> : ''}.</>}
            {!live.length && ' Run the workflow once to list the columns.'}
          </p>
        </div>
      </Card>

        <p className="flex items-start gap-1.5 rounded-lg border border-gray-200 bg-white px-4 py-3 text-[11px] leading-relaxed text-gray-600"><Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gray-400" />
          <span>{isExcl ? <>Exclusion needs the <b>identity column(s)</b> in both inputs, with the same kind of value. Other columns may differ: the exclusion set can be just a list of ids or emails.</>
            : <>{name} needs the <b>same structure</b> in both inputs: the same columns, with the same names and kinds of value. The check below shows anything that differs.</>}</span></p>

      <Card step={++n} title={isUnion ? 'Duplicates' : isExcl ? 'What comes out' : 'Which values come out'}>
        {isUnion ? (
          <label className="flex cursor-pointer items-start gap-2.5">
            <input type="checkbox" checked={config.remove_duplicates !== false} onChange={(e) => onPatch({ remove_duplicates: e.target.checked })} className="mt-0.5 h-4 w-4 accent-indigo-600" />
            <span className="text-xs text-gray-700">Keep one row per person <span className="block text-[11px] text-gray-500">When the same identity is in both inputs, the row from the primary set is kept. Off: every row of both inputs is kept.</span></span>
          </label>
        ) : isExcl ? (
          <p className="flex items-start gap-1.5 text-[11px] leading-relaxed text-gray-600"><Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gray-400" />
            <span>People in the primary set who are not in the exclusion set (same identity) go ahead on the main output, with their rows unchanged. The people removed go to the <b>Excluded</b> output.</span></p>
        ) : (
          <p className="flex items-start gap-1.5 text-[11px] leading-relaxed text-gray-600"><Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gray-400" />
            Only the people found in both inputs (same identity) go ahead. Their row comes from the primary set; people in only one input are left out.</p>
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
              <p className="flex items-center gap-2 rounded-lg bg-emerald-50 px-3 py-2 text-[11px] text-emerald-800"><CheckCircle2 className="h-3.5 w-3.5" /> {isExcl ? 'The inputs line up: both carry the identity column(s) with the same kind of value.' : 'The inputs line up: same identity column, field names and value types.'}</p>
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
                          if (!kinds) return <td key={k} className={`px-3 py-1.5 ${isExcl && !isKey ? 'text-gray-300' : 'text-red-600'}`}>{isExcl && !isKey ? 'not in this input' : 'missing'}</td>;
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
