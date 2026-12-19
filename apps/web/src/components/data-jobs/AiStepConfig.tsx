// AI steps (AI Generate, AI Classify, AI Translate, AI Personalize): summary in the side panel + Configure popup.
// 1 AI provider (connected providers of this workspace only), 2 what the AI should do (context), 3 the prompt with
// inbound columns ({{column}}, previewed on the first inbound row), 4 the new columns it fills (name + data type).
// The server runs it per row: pipeline-run-worker/ai-step.ts (keys, credits, limits, data kept apart from the prompt).
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, ChevronDown, Plus, Settings2, Sparkles, Trash2, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import { fetchAiModelsConfig, type AiModelConfig } from '@/lib/ai-engine-config';

type Props = {
  stepType: 'ai_generate' | 'ai_classify' | 'ai_translate' | 'ai_personalize';
  config: Record<string, unknown>;
  onPatch: (patch: Record<string, unknown>) => void;
  tenantId: string | null | undefined;
  environment: string | undefined;
  inboundColumns: string[];
  inboundRows: Record<string, unknown>[];
};
type OutCol = { name: string; type: 'text' | 'number' | 'boolean' | 'date'; description?: string; fallback?: string };

const s = (v: unknown) => (v === null || v === undefined ? '' : String(v));
const TITLES: Record<Props['stepType'], string> = {
  ai_generate: 'AI Generate', ai_classify: 'AI Classify', ai_translate: 'AI Translate', ai_personalize: 'AI Personalize',
};
const LANGS: [string, string][] = [
  ['en', 'English'], ['hi', 'Hindi'], ['mr', 'Marathi'], ['ta', 'Tamil'], ['te', 'Telugu'], ['bn', 'Bengali'], ['gu', 'Gujarati'],
  ['kn', 'Kannada'], ['es', 'Spanish'], ['fr', 'French'], ['de', 'German'], ['ar', 'Arabic'], ['pt', 'Portuguese'], ['ja', 'Japanese'], ['zh', 'Chinese'],
];
const TYPES: { id: OutCol['type']; label: string }[] = [
  { id: 'text', label: 'Text' }, { id: 'number', label: 'Number' }, { id: 'boolean', label: 'Yes / No' }, { id: 'date', label: 'Date' },
];
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;

function outputsOf(c: Record<string, unknown>): OutCol[] {
  return Array.isArray(c.outputs) ? (c.outputs as OutCol[]).map((o) => ({ name: s(o.name), type: (o.type ?? 'text') as OutCol['type'], description: s(o.description), fallback: s(o.fallback) })) : [];
}
/** The prompt with {{column}} filled from a row (preview only). */
function fillPrompt(tpl: string, row: Record<string, unknown> | null) {
  if (!row) return tpl;
  return tpl.replace(/\{\{\s*([A-Za-z_][\w.]*)\s*\}\}/g, (m, k: string) => {
    const key = k.startsWith('row.') ? k.slice(4) : k;
    const v = row[key];
    return v === undefined ? m : v === null ? '' : String(v);
  });
}

function useConnectedProviders(tenantId: string | null | undefined, environment: string | undefined) {
  return useQuery({
    queryKey: ['ai-step-providers', tenantId, environment],
    enabled: Boolean(tenantId),
    staleTime: 60_000,
    queryFn: async () => (await fetchAiModelsConfig(tenantId ?? undefined, environment)).filter((m) => m.status === 'connected' && Boolean(m.id) && !m.id.startsWith('ai_')),
  });
}

export function AiStepConfig(props: Props) {
  const { config, stepType } = props;
  const [open, setOpen] = useState(false);
  const { data: providers = [] } = useConnectedProviders(props.tenantId, props.environment);
  const outs = outputsOf(config);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  const provider = providers.find((p) => p.provider === s(config.provider));
  const promptKey = stepType === 'ai_personalize' ? 'template' : 'prompt';
  const outText = stepType === 'ai_classify' ? (s(config.output_field) || 'category')
    : stepType === 'ai_translate' ? (s(config.output_field) || (s(config.input_field) ? `${s(config.input_field)}_${s(config.target_lang) || 'en'}` : 'not set'))
    : outs.length ? outs.map((o) => o.name).join(', ') : s(config.output_field) || (stepType === 'ai_personalize' ? 'personalized_content' : 'ai_text');
  const ready = stepType === 'ai_classify' ? Boolean(s(config.input_field) && s(config.categories))
    : stepType === 'ai_translate' ? Boolean(s(config.input_field))
    : Boolean(s(config[promptKey]));

  return (
    <div className="rounded-xl border border-gray-200 bg-white">
      <div className="space-y-1.5 px-3 py-2.5 text-xs">
        <Row label="Provider" value={provider ? `${provider.providerName} · ${s(config.model) || provider.modelName}` : s(config.provider) || 'Workspace default'} />
        <Row label="Task" value={ready ? (stepType === 'ai_translate' ? `${s(config.input_field)} → ${s(config.target_lang) || 'en'}` : stepType === 'ai_classify' ? `${s(config.input_field)} into categories` : 'Prompt written') : 'Not set up'} warn={!ready} />
        <Row label="New columns" value={outText} />
      </div>
      <div className="border-t border-gray-100 p-3">
        <button type="button" onClick={() => setOpen(true)}
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white shadow-sm hover:bg-indigo-700">
          <Settings2 className="h-3.5 w-3.5" /> Configure
        </button>
      </div>
      {open && createPortal(
        <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-slate-900/40 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div role="dialog" aria-modal="true" aria-label={`Configure ${TITLES[stepType]}`} className="flex h-[88vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
            <div className="flex items-center gap-3 border-b border-gray-200 px-6 py-4">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-fuchsia-50 text-fuchsia-600"><Sparkles className="h-4 w-4" /></span>
              <div>
                <h2 className="text-sm font-semibold text-gray-900">{TITLES[stepType]}</h2>
                <p className="text-[11px] text-gray-500">
                  {props.inboundColumns.length} inbound column(s) · runs for every row on the server{props.inboundRows.length ? ' · previews use the first inbound row' : ''}
                </p>
              </div>
              <button type="button" onClick={() => setOpen(false)} aria-label="Close" className="ml-auto rounded-md p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700"><X className="h-4 w-4" /></button>
            </div>
            <Editor {...props} providers={providers} />
            <div className="flex items-center justify-between border-t border-gray-200 px-6 py-3">
              <p className="text-[11px] text-gray-400">Only the columns the prompt names are sent to the AI. Save the workflow to keep changes.</p>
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

function Editor({ stepType, config, onPatch, inboundColumns, inboundRows, providers }: Props & { providers: AiModelConfig[] }) {
  const [advanced, setAdvanced] = useState(false);
  const sample = inboundRows[0] ?? null;
  const promptKey = stepType === 'ai_personalize' ? 'template' : 'prompt';
  const outs = outputsOf(config);
  const isGen = stepType === 'ai_generate' || stepType === 'ai_personalize';
  const setOuts = (o: OutCol[]) => onPatch({ outputs: o });
  const inbound = useMemo(() => new Set(inboundColumns.map((c) => c.toLowerCase())), [inboundColumns]);
  let n = 0;
  const step = () => ++n;

  return (
    <div className="min-h-0 flex-1 space-y-4 overflow-y-auto bg-gray-50/60 px-6 py-5">
      {/* AI provider */}
      <Card step={step()} title="AI provider">
        {providers.length ? (
          <div className="grid gap-2 md:grid-cols-3">
            {providers.map((p) => {
              const on = s(config.provider) === p.provider;
              return (
                <button key={p.id} type="button" onClick={() => onPatch({ provider: p.provider, model: p.modelName })}
                  className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-left transition ${on ? 'border-indigo-300 bg-indigo-50/70 ring-1 ring-indigo-200' : 'border-gray-200 bg-white hover:border-gray-300'}`}>
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" aria-label="Connected" />
                  <span className="min-w-0">
                    <span className="block truncate text-xs font-semibold text-gray-900">{p.providerName}{p.isDefault ? ' · default' : ''}</span>
                    <span className="block truncate font-mono text-[10px] text-gray-500">{p.modelName}</span>
                  </span>
                </button>
              );
            })}
          </div>
        ) : (
          <p className="text-[11px] text-amber-700">
            No AI provider is connected for this workspace. Connect one in <Link to="/settings/ai-engine" className="font-medium underline">Settings › AI Engine</Link>;
            until then Marbee's own AI is used and charged to AI credits.
          </p>
        )}
      </Card>

      {isGen && (
        <Card step={step()} title="What should the AI do for you?">
          <textarea value={s(config.system_prompt)} onChange={(e) => onPatch({ system_prompt: e.target.value })} rows={3}
            placeholder="The full context, e.g. You are a CRM analyst for a fashion brand. For each customer, write a short subject line and decide their loyalty segment from their purchase history."
            className="w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500/30" />
        </Card>
      )}

      {isGen && (
        <Card step={step()} title="Prompt" required>
          <PromptEditor value={s(config[promptKey])} onChange={(v) => onPatch({ [promptKey]: v })} columns={inboundColumns} sample={sample} />
        </Card>
      )}

      {stepType === 'ai_classify' && (
        <Card step={step()} title="What to classify" required>
          <div className="grid gap-3 md:grid-cols-2">
            <Lbl text="Column to classify"><ColSel value={s(config.input_field)} options={inboundColumns} onChange={(v) => onPatch({ input_field: v })} /></Lbl>
            <Lbl text="Extra instructions (optional)">
              <input value={s(config.instructions)} onChange={(e) => onPatch({ instructions: e.target.value })} placeholder="e.g. Judge the customer's mood"
                className="w-full rounded-md border border-gray-200 px-2 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-indigo-500/40" />
            </Lbl>
            <Lbl text="Categories, one per line (at least two)">
              <textarea value={s(config.categories)} onChange={(e) => onPatch({ categories: e.target.value })} rows={4} placeholder={'Positive\nNeutral\nNegative'}
                className="w-full rounded-md border border-gray-200 px-2 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-indigo-500/40" />
            </Lbl>
            <Lbl text={`Sure enough at (rows below go to Unsure): ${Math.round((Number(config.confidence_threshold ?? 0.7) || 0) * 100)}%`}>
              <input type="range" min={0} max={1} step={0.05} value={Number(config.confidence_threshold ?? 0.7)} onChange={(e) => onPatch({ confidence_threshold: Number(e.target.value) })} className="w-full" />
            </Lbl>
          </div>
        </Card>
      )}

      {stepType === 'ai_translate' && (
        <Card step={step()} title="What to translate" required>
          <div className="grid gap-3 md:grid-cols-3">
            <Lbl text="Column to translate"><ColSel value={s(config.input_field)} options={inboundColumns} onChange={(v) => onPatch({ input_field: v })} /></Lbl>
            <Lbl text="From">
              <select value={s(config.source_lang) || 'auto'} onChange={(e) => onPatch({ source_lang: e.target.value })} className="w-full rounded-md border border-gray-200 bg-white px-2 py-1.5 text-xs">
                <option value="auto">Detect</option>{LANGS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </Lbl>
            <Lbl text="To">
              <select value={s(config.target_lang) || 'en'} onChange={(e) => onPatch({ target_lang: e.target.value })} className="w-full rounded-md border border-gray-200 bg-white px-2 py-1.5 text-xs">
                {LANGS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </Lbl>
          </div>
        </Card>
      )}

      {/* New columns */}
      <Card step={step()} title="New columns the AI fills"
        action={isGen ? (
          <button type="button" onClick={() => setOuts([...outs, { name: '', type: 'text' }])} disabled={outs.length >= 20}
            className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-gray-200 bg-white px-2.5 py-1 text-[11px] font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-40">
            <Plus className="h-3 w-3" /> Add column
          </button>
        ) : undefined}>
        {isGen ? (
          outs.length ? (
            <div className="rounded-lg border border-gray-200 bg-white">
              <div className="grid grid-cols-[1fr_120px_1.3fr_1fr_32px] gap-2 rounded-t-lg bg-gray-50 px-3 py-2 text-[10px] font-semibold uppercase tracking-wider text-gray-400">
                <span>Column name</span><span>Data type</span><span>What goes in it (helps the AI)</span><span title="Used when the AI fails for a row; the row goes to Failed with this value">Fallback if AI fails</span><span />
              </div>
              {outs.map((o, i) => {
                const bad = o.name !== '' && !NAME_RE.test(o.name);
                const clash = o.name !== '' && inbound.has(o.name.toLowerCase());
                return (
                  <div key={i} className="grid grid-cols-[1fr_120px_1.3fr_1fr_32px] items-start gap-2 border-t border-gray-100 px-3 py-2">
                    <div>
                      <input value={o.name} onChange={(e) => setOuts(outs.map((x, j) => (j === i ? { ...x, name: e.target.value.trim() } : x)))} placeholder="e.g. subject_line" spellCheck={false}
                        className={`w-full rounded-md border px-2 py-1 font-mono text-[11px] focus:outline-none focus:ring-1 focus:ring-indigo-500/40 ${bad ? 'border-red-300' : 'border-gray-200'}`} />
                      {bad && <p className="mt-0.5 text-[10px] text-red-600">Letters, digits and _ only; start with a letter</p>}
                      {clash && !bad && <p className="mt-0.5 text-[10px] text-amber-600">Replaces the inbound column with this name</p>}
                    </div>
                    <select value={o.type} onChange={(e) => setOuts(outs.map((x, j) => (j === i ? { ...x, type: e.target.value as OutCol['type'] } : x)))}
                      className="rounded-md border border-gray-200 bg-white px-2 py-1 text-[11px]">
                      {TYPES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
                    </select>
                    <input value={o.description ?? ''} onChange={(e) => setOuts(outs.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)))} placeholder="e.g. a subject line under 50 characters"
                      className="rounded-md border border-gray-200 px-2 py-1 text-[11px] focus:outline-none focus:ring-1 focus:ring-indigo-500/40" />
                    <FallbackInput type={o.type} value={o.fallback ?? ''} onChange={(v) => setOuts(outs.map((x, j) => (j === i ? { ...x, fallback: v } : x)))} />
                    <button type="button" aria-label="Remove column" onClick={() => setOuts(outs.filter((_, j) => j !== i))} className="rounded-md p-1.5 text-gray-400 hover:bg-red-50 hover:text-red-600"><Trash2 className="h-3.5 w-3.5" /></button>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-gray-500">
              One text column:
              <input value={s(config.output_field)} onChange={(e) => onPatch({ output_field: e.target.value.trim() })} placeholder={stepType === 'ai_personalize' ? 'personalized_content' : 'ai_text'}
                className="w-56 rounded-md border border-gray-200 px-2 py-1 font-mono text-[11px] focus:outline-none focus:ring-1 focus:ring-indigo-500/40" />
              <span>Fallback if AI fails</span>
              <input value={s(config.output_fallback)} onChange={(e) => onPatch({ output_fallback: e.target.value })} placeholder="e.g. Hello there"
                className="w-48 rounded-md border border-gray-200 px-2 py-1 text-[11px] focus:outline-none focus:ring-1 focus:ring-indigo-500/40" />
              <span>· or <b>Add column</b> to fill several columns with their own data type.</span>
            </div>
          )
        ) : (
          <div className="flex flex-wrap items-center gap-3 text-[11px] text-gray-600">
            <label className="flex items-center gap-2">{stepType === 'ai_classify' ? 'Category column' : 'Translation column'}
              <input value={s(config.output_field)} onChange={(e) => onPatch({ output_field: e.target.value.trim() })}
                placeholder={stepType === 'ai_classify' ? 'category' : `${s(config.input_field) || 'column'}_${s(config.target_lang) || 'en'}`}
                className="w-48 rounded-md border border-gray-200 px-2 py-1 font-mono text-[11px] focus:outline-none focus:ring-1 focus:ring-indigo-500/40" />
              <span className="text-gray-400">Text</span>
            </label>
            <label className="flex items-center gap-2">Fallback if AI fails
              <input value={s(config.output_fallback)} onChange={(e) => onPatch({ output_fallback: e.target.value })} placeholder={stepType === 'ai_classify' ? 'e.g. Unknown' : 'e.g. keep empty'}
                className="w-40 rounded-md border border-gray-200 px-2 py-1 text-[11px] focus:outline-none focus:ring-1 focus:ring-indigo-500/40" />
            </label>
            {stepType === 'ai_classify' && (
              <label className="flex items-center gap-2">Confidence column
                <input value={s(config.confidence_field)} onChange={(e) => onPatch({ confidence_field: e.target.value.trim() })} placeholder={`${s(config.output_field) || 'category'}_confidence`}
                  className="w-48 rounded-md border border-gray-200 px-2 py-1 font-mono text-[11px] focus:outline-none focus:ring-1 focus:ring-indigo-500/40" />
                <span className="text-gray-400">Number</span>
              </label>
            )}
          </div>
        )}
        <p className="mt-2 text-[11px] text-gray-400">Rows the AI answered go to <b>Done</b> with the new columns; rows it could not answer go to <b>Failed</b> with the same columns filled with the fallback (empty when none) and <span className="font-mono">_ai_error</span>{stepType === 'ai_classify' ? '; unsure answers go to Unsure' : ''}.</p>
      </Card>

      {/* Advanced */}
      <div>
        <button type="button" onClick={() => setAdvanced(!advanced)} className="inline-flex items-center gap-1 text-[11px] font-medium text-gray-500 hover:text-gray-800">
          <ChevronDown className={`h-3.5 w-3.5 transition ${advanced ? '' : '-rotate-90'}`} /> Advanced
        </button>
        {advanced && (
          <div className="mt-2 grid gap-3 rounded-lg border border-gray-200 bg-white p-3 md:grid-cols-3">
            <Lbl text="Model (optional)">
              <input value={s(config.model)} onChange={(e) => onPatch({ model: e.target.value.trim() })} placeholder="Provider's default"
                className="w-full rounded-md border border-gray-200 px-2 py-1 font-mono text-[11px]" />
            </Lbl>
            {stepType !== 'ai_classify' && (
              <Lbl text={`Creativity (temperature): ${Number(config.temperature ?? 0.7)}`}>
                <input type="range" min={0} max={1.5} step={0.1} value={Number(config.temperature ?? 0.7)} onChange={(e) => onPatch({ temperature: Number(e.target.value) })} className="w-full" />
              </Lbl>
            )}
            <Lbl text="Max rows per run (up to 10,000; extra rows go to Failed, not sent)">
              <input type="number" min={1} max={10000} value={Number(config.max_rows ?? 1000)} onChange={(e) => onPatch({ max_rows: Math.min(10000, Math.max(1, Number(e.target.value) || 1000)) })}
                className="w-full rounded-md border border-gray-200 px-2 py-1 text-xs" />
            </Lbl>
          </div>
        )}
      </div>
    </div>
  );
}

function PromptEditor({ value, onChange, columns, sample }: { value: string; onChange: (v: string) => void; columns: string[]; sample: Record<string, unknown> | null }) {
  const ref = useRef<HTMLTextAreaElement | null>(null);
  const [q, setQ] = useState('');
  const insert = (col: string) => {
    const tag = `{{${col}}}`;
    const el = ref.current;
    if (!el) { onChange(value + tag); return; }
    const a = el.selectionStart ?? value.length, b = el.selectionEnd ?? value.length;
    onChange(value.slice(0, a) + tag + value.slice(b));
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(a + tag.length, a + tag.length); });
  };
  const used = new Set([...value.matchAll(/\{\{\s*([A-Za-z_][\w.]*)\s*\}\}/g)].map((m) => m[1]));
  const unknown = [...used].filter((u) => columns.length && !columns.includes(u.startsWith('row.') ? u.slice(4) : u));
  const shown = columns.filter((c) => c.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="grid gap-3 md:grid-cols-[1fr_220px]">
      <div className="space-y-2">
        <textarea ref={ref} value={value} onChange={(e) => onChange(e.target.value)} rows={7} spellCheck={false}
          placeholder={'e.g. Write a friendly subject line for {{first_name}} from {{city}} who last bought {{last_product}}. Then decide their segment.'}
          className="w-full rounded-lg border border-gray-200 bg-white px-3 py-2 font-mono text-[12px] leading-relaxed focus:outline-none focus:ring-2 focus:ring-indigo-500/30" />
        {unknown.length > 0 && <p className="text-[11px] text-amber-600">Not an inbound column: {unknown.map((u) => `{{${u}}}`).join(', ')} (sent as empty)</p>}
        <div className="rounded-lg border border-dashed border-gray-200 bg-white px-3 py-2">
          <p className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-gray-400">Preview with the first inbound row</p>
          <p className="whitespace-pre-wrap text-[11px] text-gray-700">{value ? (sample ? fillPrompt(value, sample) : 'Run the workflow once to preview with real values.') : '—'}</p>
        </div>
      </div>
      <div className="rounded-lg border border-gray-200 bg-white">
        <div className="border-b border-gray-100 p-2">
          <p className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-gray-400">Inbound columns · click to insert</p>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" className="w-full rounded-md border border-gray-200 px-2 py-1 text-[11px]" />
        </div>
        <div className="max-h-56 overflow-y-auto p-1">
          {shown.map((c) => (
            <button key={c} type="button" onClick={() => insert(c)}
              className={`block w-full truncate rounded px-2 py-1 text-left font-mono text-[11px] hover:bg-indigo-50 hover:text-indigo-700 ${used.has(c) ? 'text-indigo-700' : 'text-gray-700'}`}>
              {`{{${c}}}`}
            </button>
          ))}
          {!shown.length && <p className="px-2 py-2 text-[11px] text-gray-400">{columns.length ? 'No match' : 'Run the workflow once to list the inbound columns'}</p>}
        </div>
      </div>
    </div>
  );
}

/** Fallback value of an output column, typed like the column. */
function FallbackInput({ type, value, onChange }: { type: OutCol['type']; value: string; onChange: (v: string) => void }) {
  const cls = 'w-full rounded-md border border-gray-200 bg-white px-2 py-1 text-[11px] focus:outline-none focus:ring-1 focus:ring-indigo-500/40';
  if (type === 'boolean') {
    return (
      <select value={value} onChange={(e) => onChange(e.target.value)} className={cls} aria-label="Fallback if AI fails">
        <option value="">Empty</option><option value="true">Yes</option><option value="false">No</option>
      </select>
    );
  }
  return <input type={type === 'number' ? 'number' : type === 'date' ? 'date' : 'text'} value={value} onChange={(e) => onChange(e.target.value)}
    placeholder={type === 'text' ? 'e.g. Hi there' : 'Empty'} aria-label="Fallback if AI fails" className={cls} />;
}

function Card({ step, title, required, action, children }: { step: number; title: string; required?: boolean; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
      <div className="mb-3 flex items-center gap-2">
        <span className="flex h-5 w-5 items-center justify-center rounded-full bg-indigo-600 text-[10px] font-bold text-white">{step}</span>
        <h3 className="text-sm font-semibold text-gray-900">{title}{required && <span className="ml-0.5 text-red-500">*</span>}</h3>
        {action && <div className="ml-auto">{action}</div>}
      </div>
      {children}
    </section>
  );
}
function Lbl({ text, children }: { text: string; children: React.ReactNode }) {
  return <label className="block space-y-1 text-[11px] text-gray-600"><span>{text}</span>{children}</label>;
}
function ColSel({ value, options, onChange }: { value: string; options: string[]; onChange: (v: string) => void }) {
  if (!options.length) {
    return <input value={value} onChange={(e) => onChange(e.target.value.trim())} placeholder="column name" className="w-full rounded-md border border-gray-200 px-2 py-1.5 font-mono text-[11px]" />;
  }
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} className="w-full rounded-md border border-gray-200 bg-white px-2 py-1.5 font-mono text-[11px]">
      <option value="">Pick a column…</option>
      {value && !options.includes(value) && <option value={value}>{value} (not found)</option>}
      {options.map((o) => <option key={o} value={o}>{o}</option>)}
    </select>
  );
}
