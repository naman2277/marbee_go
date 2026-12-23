// AI steps (AI Generate, AI Classify, AI Translate, AI Personalize): summary in the side panel + Configure popup.
// 1 AI provider (connected providers of this workspace only), 2 what the AI should do (context), 3 the prompt with
// inbound columns ({{column}}, previewed on the first inbound row), 4 the new columns it fills (name + data type).
// The server runs it per row: pipeline-run-worker/ai-step.ts (keys, credits, limits, data kept apart from the prompt).
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, ChevronDown, Info, Plus, Settings2, Sparkles, Trash2, X } from 'lucide-react';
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
  /** In a journey the step runs for one person at a time. */
  journey?: boolean;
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
                  {props.journey ? 'Runs once for each person who reaches this step' : `${props.inboundColumns.length} inbound column(s) · runs for every row on the server`}{props.inboundRows.length ? ' · previews use the first inbound row' : ''}
                </p>
              </div>
              <button type="button" onClick={() => setOpen(false)} aria-label="Close" className="ml-auto rounded-md p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700"><X className="h-4 w-4" /></button>
            </div>
            <Editor {...props} providers={providers} />
            <div className="flex items-center justify-between border-t border-gray-200 px-6 py-3">
              <p className="text-[11px] text-gray-400">Only the {props.journey ? 'fields' : 'columns'} the prompt names are sent to the AI. {props.journey ? 'Changes are saved with the journey.' : 'Save the workflow to keep changes.'}</p>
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

const INPUT = 'h-9 w-full rounded-lg border border-gray-200 bg-white px-3 text-xs text-gray-800 placeholder:text-gray-400 focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20';
const AREA = 'w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-xs leading-relaxed text-gray-800 placeholder:text-gray-400 focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20';

function Editor({ stepType, config, onPatch, inboundColumns, inboundRows, providers, journey }: Props & { providers: AiModelConfig[] }) {
  const [advanced, setAdvanced] = useState(false);
  const sample = inboundRows[0] ?? null;
  const promptKey = stepType === 'ai_personalize' ? 'template' : 'prompt';
  const outs = outputsOf(config);
  const isGen = stepType === 'ai_generate' || stepType === 'ai_personalize';
  const setOuts = (o: OutCol[]) => onPatch({ outputs: o });
  const inbound = useMemo(() => new Set(inboundColumns.map((c) => c.toLowerCase())), [inboundColumns]);
  const threshold = Number(config.confidence_threshold ?? 0.7) || 0;
  const temperature = Number(config.temperature ?? 0.7);
  let n = 0;
  const step = () => ++n;
  const outName = (v: string) => onPatch({ output_field: v.trim() });
  const singleFallback = (placeholder: string) => (
    <input value={s(config.output_fallback)} onChange={(e) => onPatch({ output_fallback: e.target.value })} placeholder={placeholder} aria-label="Fallback if AI fails" className={INPUT} />
  );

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
            className={AREA} />
        </Card>
      )}

      {isGen && (
        <Card step={step()} title="Prompt" required>
          <PromptEditor value={s(config[promptKey])} onChange={(v) => onPatch({ [promptKey]: v })} columns={inboundColumns} sample={sample} />
        </Card>
      )}

      {stepType === 'ai_classify' && (
        <Card step={step()} title="What to classify" required>
          <div className="grid gap-x-5 gap-y-4 md:grid-cols-2">
            <Lbl text="Column to classify"><ColSel value={s(config.input_field)} options={inboundColumns} onChange={(v) => onPatch({ input_field: v })} /></Lbl>
            <Lbl text="Extra instructions" hint="optional">
              <input value={s(config.instructions)} onChange={(e) => onPatch({ instructions: e.target.value })} placeholder="e.g. Judge the customer's mood" className={INPUT} />
            </Lbl>
            <Lbl text="Categories" hint="one per line, at least two">
              <textarea value={s(config.categories)} onChange={(e) => onPatch({ categories: e.target.value })} rows={4} placeholder={'Positive\nNeutral\nNegative'} className={AREA} />
            </Lbl>
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-gray-700">Sure enough at</span>
                <span className="rounded-md bg-indigo-50 px-2 py-0.5 font-semibold tabular-nums text-indigo-700">{Math.round(threshold * 100)}%</span>
              </div>
              <input type="range" min={0} max={1} step={0.05} value={threshold} onChange={(e) => onPatch({ confidence_threshold: Number(e.target.value) })}
                aria-label="Sure enough at" className="w-full accent-indigo-600" />
              <div className="flex justify-between text-[10px] text-gray-400"><span>0%</span><span>100%</span></div>
              <p className="text-[11px] text-gray-500">Answers the AI is less sure about than this go to <b>Unsure</b>.</p>
            </div>
          </div>
        </Card>
      )}

      {stepType === 'ai_translate' && (
        <Card step={step()} title="What to translate" required>
          <div className="grid gap-x-5 gap-y-4 md:grid-cols-3">
            <Lbl text="Column to translate"><ColSel value={s(config.input_field)} options={inboundColumns} onChange={(v) => onPatch({ input_field: v })} /></Lbl>
            <Lbl text="From">
              <select value={s(config.source_lang) || 'auto'} onChange={(e) => onPatch({ source_lang: e.target.value })} className={INPUT}>
                <option value="auto">Detect</option>{LANGS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </Lbl>
            <Lbl text="To">
              <select value={s(config.target_lang) || 'en'} onChange={(e) => onPatch({ target_lang: e.target.value })} className={INPUT}>
                {LANGS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </Lbl>
          </div>
        </Card>
      )}

      {/* New columns */}
      <Card step={step()} title="New columns the AI fills"
        action={isGen ? (
          <button type="button" onClick={() => setOuts(outs.length ? [...outs, { name: '', type: 'text' }] : [{ name: s(config.output_field), type: 'text', fallback: s(config.output_fallback) }, { name: '', type: 'text' }])}
            disabled={outs.length >= 20}
            className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-gray-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-40">
            <Plus className="h-3 w-3" /> Add column
          </button>
        ) : undefined}>
        {isGen && outs.length ? (
          <ColTable describe>
            {outs.map((o, i) => {
              const bad = o.name !== '' && !NAME_RE.test(o.name);
              const clash = o.name !== '' && inbound.has(o.name.toLowerCase());
              const set = (patch: Partial<OutCol>) => setOuts(outs.map((x, j) => (j === i ? { ...x, ...patch } : x)));
              return (
                <ColRow key={i} describe
                  name={<>
                    <input value={o.name} onChange={(e) => set({ name: e.target.value.trim() })} placeholder="e.g. subject_line" spellCheck={false}
                      className={`${INPUT} font-mono ${bad ? 'border-red-300' : ''}`} />
                    {bad && <p className="mt-1 text-[10px] text-red-600">Letters, digits and _ only; start with a letter</p>}
                    {clash && !bad && <p className="mt-1 text-[10px] text-amber-600">Replaces the inbound column with this name</p>}
                  </>}
                  type={<select value={o.type} onChange={(e) => set({ type: e.target.value as OutCol['type'] })} aria-label="Data type" className={INPUT}>
                    {TYPES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
                  </select>}
                  description={<input value={o.description ?? ''} onChange={(e) => set({ description: e.target.value })} placeholder="e.g. under 50 characters" className={INPUT} />}
                  fallback={<FallbackInput type={o.type} value={o.fallback ?? ''} onChange={(v) => set({ fallback: v })} />}
                  remove={() => setOuts(outs.filter((_, j) => j !== i))}
                />
              );
            })}
          </ColTable>
        ) : (
          <ColTable>
            <ColRow
              name={<input value={s(config.output_field)} onChange={(e) => outName(e.target.value)} spellCheck={false} className={`${INPUT} font-mono`}
                placeholder={stepType === 'ai_classify' ? 'category' : stepType === 'ai_translate' ? `${s(config.input_field) || 'column'}_${s(config.target_lang) || 'en'}` : stepType === 'ai_personalize' ? 'personalized_content' : 'ai_text'} />}
              type={<TypeTag>Text</TypeTag>}
              fallback={singleFallback(stepType === 'ai_classify' ? 'e.g. Unknown' : stepType === 'ai_translate' ? 'Empty' : 'e.g. Hello there')}
            />
            {stepType === 'ai_classify' && (
              <ColRow
                name={<input value={s(config.confidence_field)} onChange={(e) => onPatch({ confidence_field: e.target.value.trim() })} spellCheck={false}
                  placeholder={`${s(config.output_field) || 'category'}_confidence`} className={`${INPUT} font-mono`} />}
                type={<TypeTag>Number</TypeTag>}
                fallback={<span className="flex h-9 items-center px-1 text-[11px] text-gray-400">0 (always)</span>}
              />
            )}
          </ColTable>
        )}
        <p className="mt-3 flex items-start gap-1.5 text-[11px] leading-relaxed text-gray-500">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gray-400" />
          <span>Answered rows go to <b>Done</b>. Rows the AI could not answer go to <b>Failed</b> with the same columns filled with the fallback, plus <span className="font-mono">_ai_error</span>{stepType === 'ai_classify' ? '. Unsure answers go to Unsure' : ''}.</span>
        </p>
      </Card>

      {/* Advanced */}
      <section className="rounded-xl border border-gray-200 bg-white shadow-sm">
        <button type="button" onClick={() => setAdvanced(!advanced)} aria-expanded={advanced}
          className="flex w-full items-center gap-2 px-4 py-3 text-left text-sm font-semibold text-gray-900">
          <ChevronDown className={`h-4 w-4 text-gray-400 transition ${advanced ? '' : '-rotate-90'}`} /> Advanced
          {!advanced && <span className="ml-auto text-[11px] font-normal text-gray-400">{s(config.model) || "Provider's default model"}{journey ? '' : ` · max ${Number(config.max_rows ?? 1000).toLocaleString('en-IN')} rows`}</span>}
        </button>
        {advanced && (
          <div className={`grid gap-x-5 gap-y-4 border-t border-gray-100 px-4 py-4 ${stepType === 'ai_classify' ? 'md:grid-cols-2' : 'md:grid-cols-3'}`}>
            <Lbl text="Model" hint="optional">
              <input value={s(config.model)} onChange={(e) => onPatch({ model: e.target.value.trim() })} placeholder="Provider's default" spellCheck={false} className={`${INPUT} font-mono`} />
            </Lbl>
            {stepType !== 'ai_classify' && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-gray-700">Creativity</span>
                  <span className="rounded-md bg-indigo-50 px-2 py-0.5 font-semibold tabular-nums text-indigo-700">{temperature}</span>
                </div>
                <input type="range" min={0} max={1.5} step={0.1} value={temperature} onChange={(e) => onPatch({ temperature: Number(e.target.value) })}
                  aria-label="Creativity" className="w-full accent-indigo-600" />
                <div className="flex justify-between text-[10px] text-gray-400"><span>Precise</span><span>Creative</span></div>
              </div>
            )}
            {!journey && <Lbl text="Max rows per run" hint="up to 10,000; extra rows go to Failed">
              <input type="number" min={1} max={10000} value={Number(config.max_rows ?? 1000)} onChange={(e) => onPatch({ max_rows: Math.min(10000, Math.max(1, Number(e.target.value) || 1000)) })}
                className={INPUT} />
            </Lbl>}
          </div>
        )}
      </section>
    </div>
  );
}

/** Table of the columns the step adds: name · data type · (what goes in it) · fallback. */
function ColTable({ describe, children }: { describe?: boolean; children: React.ReactNode }) {
  return (
    <div className="overflow-hidden rounded-lg border border-gray-200">
      <div className={`grid ${describe ? COLS_DESC : COLS} gap-3 bg-gray-50 px-3 py-2 text-[10px] font-semibold uppercase tracking-wider text-gray-500`}>
        <span>Column name</span><span>Data type</span>{describe && <span>What goes in it</span>}<span>Fallback if AI fails</span><span />
      </div>
      {children}
    </div>
  );
}
const COLS = 'grid-cols-[1.4fr_120px_1fr_32px]';
const COLS_DESC = 'grid-cols-[1fr_120px_1.3fr_1fr_32px]';
function ColRow({ describe, name, type, description, fallback, remove }: { describe?: boolean; name: React.ReactNode; type: React.ReactNode; description?: React.ReactNode; fallback: React.ReactNode; remove?: () => void }) {
  return (
    <div className={`grid ${describe ? COLS_DESC : COLS} items-start gap-3 border-t border-gray-100 bg-white px-3 py-2.5`}>
      <div>{name}</div>
      <div>{type}</div>
      {describe && <div>{description}</div>}
      <div>{fallback}</div>
      {remove ? (
        <button type="button" aria-label="Remove column" onClick={remove} className="flex h-9 items-center justify-center rounded-lg text-gray-400 hover:bg-red-50 hover:text-red-600"><Trash2 className="h-3.5 w-3.5" /></button>
      ) : <span />}
    </div>
  );
}
function TypeTag({ children }: { children: React.ReactNode }) {
  return <span className="inline-flex h-9 items-center rounded-lg bg-gray-100 px-3 text-xs text-gray-600">{children}</span>;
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
          className={`${AREA} font-mono`} />
        {unknown.length > 0 && <p className="text-[11px] text-amber-600">Not an inbound column: {unknown.map((u) => `{{${u}}}`).join(', ')} (sent as empty)</p>}
        <div className="rounded-lg border border-dashed border-gray-200 bg-white px-3 py-2">
          <p className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-gray-400">Preview with the first inbound row</p>
          <p className="whitespace-pre-wrap text-[11px] text-gray-700">{value ? (sample ? fillPrompt(value, sample) : 'Run the workflow once to preview with real values.') : '—'}</p>
        </div>
      </div>
      <div className="rounded-lg border border-gray-200 bg-white">
        <div className="border-b border-gray-100 p-2">
          <p className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-gray-400">Inbound columns · click to insert</p>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" className={`${INPUT} h-8`} />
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
  if (type === 'boolean') {
    return (
      <select value={value} onChange={(e) => onChange(e.target.value)} className={INPUT} aria-label="Fallback if AI fails">
        <option value="">Empty</option><option value="true">Yes</option><option value="false">No</option>
      </select>
    );
  }
  return <input type={type === 'number' ? 'number' : type === 'date' ? 'date' : 'text'} value={value} onChange={(e) => onChange(e.target.value)}
    placeholder={type === 'text' ? 'e.g. Hi there' : 'Empty'} aria-label="Fallback if AI fails" className={INPUT} />;
}

function Card({ step, title, required, action, children }: { step: number; title: string; required?: boolean; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
      <div className="mb-4 flex items-center gap-2">
        <span className="flex h-5 w-5 items-center justify-center rounded-full bg-indigo-600 text-[10px] font-bold text-white">{step}</span>
        <h3 className="text-sm font-semibold text-gray-900">{title}{required && <span className="ml-0.5 text-red-500">*</span>}</h3>
        {action && <div className="ml-auto">{action}</div>}
      </div>
      {children}
    </section>
  );
}
function Lbl({ text, hint, children }: { text: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-1.5">
      <span className="block text-xs font-medium text-gray-700">{text}{hint && <span className="ml-1 font-normal text-gray-400">· {hint}</span>}</span>
      {children}
    </label>
  );
}
function ColSel({ value, options, onChange }: { value: string; options: string[]; onChange: (v: string) => void }) {
  if (!options.length) {
    return <input value={value} onChange={(e) => onChange(e.target.value.trim())} placeholder="column name" spellCheck={false} className={`${INPUT} font-mono`} />;
  }
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} className={`${INPUT} font-mono`}>
      <option value="">Pick a column…</option>
      {value && !options.includes(value) && <option value={value}>{value} (not found)</option>}
      {options.map((o) => <option key={o} value={o}>{o}</option>)}
    </select>
  );
}
