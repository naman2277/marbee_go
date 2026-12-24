import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, Code2, Layers, LayoutGrid, Palette, SlidersHorizontal, Sparkles, X } from 'lucide-react';
import { useHistoryState } from '@/hooks/useHistoryState';
import { createFormField, normalizeFieldName, type FormField, type FormFieldType, type FormSettings, type MarbeeForm, type SaveFormResult } from '@/lib/forms';
import { DEFAULT_FORM_THEME } from '@/lib/form-design';
import { normalizeMapping } from '@/lib/form-mapping';
import { formProblems } from '@/lib/form-checks';
import { dependsOn, draftContent as content, type FormDraft as Draft } from '@/lib/form-draft';
import { useLeaveGuard } from '@/hooks/useLeaveGuard';
import { useFormBrand } from '@/lib/form-consent';
import type { AiFormDraft } from '@/lib/form-ai';
import { syncFieldsFromHtml } from '@/lib/form-html-fields';
import { formToHtml, lostInHtml } from '@/lib/form-to-html';
import { Confirm, Dialog } from '@/components/loyalty/kit';
import { Button } from '@/components/ui';
import { StudioTopBar, type Device, type StudioView } from './StudioTopBar';
import { StudioCanvas } from './StudioCanvas';
import { StudioFieldLibrary } from './StudioFieldLibrary';
import { StudioLayersPanel } from './StudioLayersPanel';
import { StudioInspector } from './StudioInspector';
import { StudioThemePanel } from './StudioThemePanel';
import { StudioAiPanel } from './StudioAiPanel';
import { StudioCodePanel } from './StudioCodePanel';
import { FormSettingsPage, type SectionId } from './FormSettingsPage';
import { FIELD_META } from './field-meta';

type LeftTab = 'fields' | 'code' | 'layers' | 'theme' | 'ai';
const TABS: Array<{ key: LeftTab; icon: typeof LayoutGrid; label: string }> = [
  { key: 'fields', icon: LayoutGrid, label: 'Fields' }, { key: 'code', icon: Code2, label: 'Code' }, { key: 'layers', icon: Layers, label: 'Order' }, { key: 'theme', icon: Palette, label: 'Design' }, { key: 'ai', icon: Sparkles, label: 'AI' },
];

type Props = {
  form: MarbeeForm;
  tenantId: string;
  environment: string;
  /** Saves everything on the screen at once. `status` publishes or takes offline in the same step. */
  onSave?: (draft: Draft, status: 'published' | 'draft' | undefined, seen: string) => Promise<SaveFormResult>;
  /** Returns what went wrong, if anything. */
  onRename?: (name: string) => Promise<string | undefined> | void;
  onReload?: () => void;
  canEdit?: boolean;
  fullScreen?: boolean;
  mappingContent?: (form: MarbeeForm) => ReactNode;
  embedContent?: ReactNode;
  responsesContent?: ReactNode;
  view?: StudioView;
  onViewChange?: (v: StudioView) => void;
  backTo?: string;
};

const sorted = (f: FormField[]) => [...f].sort((a, b) => a.sort_order - b.sort_order);
const numbered = (f: FormField[]) => f.map((x, i) => ({ ...x, sort_order: i }));
const freeName = (name: string, fields: FormField[]) => { let n = name, i = 2; while (fields.some((f) => f.name === n)) n = `${name}_${i++}`; return n; };

export function FormStudio({ form, tenantId, environment, onSave, onRename, onReload, canEdit = true, fullScreen, mappingContent, embedContent, responsesContent, view: outerView, onViewChange, backTo }: Props) {
  const history = useHistoryState<Draft>({ fields: sorted(form.fields), settings: form.settings });
  const [base, setBase] = useState(() => content({ fields: sorted(form.fields), settings: form.settings }));
  const seen = useRef(form.updated_at);
  const { fields, settings } = history.state, isHtml = settings.build_mode === 'html';
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [device, setDevice] = useState<Device>('desktop'), [zoom, setZoom] = useState(100), [previewing, setPreviewing] = useState(false);
  const [innerView, setInnerView] = useState<StudioView>('build'), view = outerView ?? innerView, [section, setSection] = useState<SectionId>('general');
  const setView = (v: StudioView, at: SectionId = 'general') => { setSection(at); (onViewChange ?? setInnerView)(v); };
  const [tab, setTab] = useState<LeftTab>(isHtml ? 'code' : 'fields');
  const [busy, setBusy] = useState<'save' | 'publish' | 'offline' | null>(null), [message, setMessage] = useState<{ text: string; bad?: boolean; conflict?: boolean; /** Offers Undo while the questions are still these. */ undo?: FormField[] } | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [ask, setAsk] = useState<'offline' | 'problems' | 'to-html' | 'to-visual' | null>(null), [side, setSide] = useState<'left' | 'right' | null>(null);
  // HTML view: of a visual form it only shows the code, until somebody chooses to edit it.
  const [showCode, setShowCode] = useState(false), coding = isHtml || showCode, lost = lostInHtml(fields);
  const code = useMemo(() => (isHtml ? settings.html_content ?? '' : showCode ? formToHtml(fields, settings) : ''), [isHtml, showCode, fields, settings]);
  // Keys of fields that are saved already stay the same when the question is reworded: answers, rules and mapping hang on them.
  const savedIds = useRef(new Set(form.fields.map((f) => f.id)));

  const now = useMemo(() => content({ fields, settings }), [fields, settings]), dirty = now !== base;
  const selected = fields.find((f) => f.id === selectedId) ?? null;
  const { data: brand } = useFormBrand(tenantId, environment), hasPolicy = Boolean(brand?.policy_text || brand?.policy_url);
  const problems = useMemo(() => formProblems(fields, settings, hasPolicy), [fields, settings, hasPolicy]);

  // The saved form changed (own save, mapping, a colleague): follow it, unless there are edits here.
  const dirtyRef = useRef(dirty), baseRef = useRef(base); useEffect(() => { dirtyRef.current = dirty; baseRef.current = base; });
  const { reset } = history;
  useEffect(() => {
    const next = { fields: sorted(form.fields), settings: form.settings }, n = content(next);
    if (form.updated_at === seen.current) return; // our own save: what is on the screen, and its undo steps, stay
    if (n === baseRef.current) { seen.current = form.updated_at; return; } // only the name or the mapping changed
    if (dirtyRef.current) return; // the save will say that somebody else was here
    savedIds.current = new Set(form.fields.map((f) => f.id)); seen.current = form.updated_at;
    reset(next); setBase(n);
  }, [form.id, form.updated_at, form.fields, form.settings, reset]);
  useLeaveGuard(dirty);

  const setFields = useCallback((next: FormField[]) => history.set((d) => ({ ...d, fields: next.every((x, i) => x.sort_order === i) ? next : numbered(next) }), { commit: true }), [history]);
  const setSettings = useCallback((patch: Partial<FormSettings>) => history.set((d) => ({ ...d, settings: { ...d.settings, ...patch } })), [history]);

  const addField = (type: FormFieldType) => {
    const f = createFormField(FIELD_META[type].newLabel, fields.length, type);
    const made: FormField = { ...f, name: freeName(f.name, fields), width: 'full' };
    // After the chosen field, or at the end.
    const at = fields.findIndex((x) => x.id === selectedId), next = [...fields]; next.splice(at >= 0 ? at + 1 : next.length, 0, made);
    setFields(next); setSelectedId(made.id);
  };
  const remove = (id: string) => {
    const gone = fields.find((f) => f.id === id); if (!gone) return;
    const at = fields.indexOf(gone), next = numbered(fields.filter((f) => f.id !== id).map((f) => (f.condition?.field === gone.name ? { ...f, condition: null } : f)));
    setFields(next); if (selectedId === id) setSelectedId(next[Math.min(at, next.length - 1)]?.id ?? null);
    setRemoving(null); say(`Deleted “${gone.label || FIELD_META[gone.field_type].label}”.`, { undo: next });
  };
  /** Other questions hang on this one: ask first. Otherwise delete, and offer Undo. */
  const removeField = (id: string) => { if (dependsOn(fields, id).length) setRemoving(id); else remove(id); };
  const moveField = (id: string, dir: -1 | 1) => {
    const i = fields.findIndex((f) => f.id === id), j = i + dir; if (i < 0 || j < 0 || j >= fields.length) return;
    const next = [...fields]; [next[i], next[j]] = [next[j], next[i]]; setFields(next);
  };
  const duplicateField = useCallback((id: string) => {
    const i = fields.findIndex((f) => f.id === id); if (i < 0) return;
    const copy = { ...fields[i], id: crypto.randomUUID(), name: freeName(`${fields[i].name}_copy`, fields), label: `${fields[i].label} (copy)` };
    const next = [...fields]; next.splice(i + 1, 0, copy); setFields(next); setSelectedId(copy.id);
  }, [fields, setFields]);
  const reorderField = (from: string, to: string) => {
    const i = fields.findIndex((f) => f.id === from), j = fields.findIndex((f) => f.id === to); if (i < 0 || j < 0) return;
    const next = [...fields], [m] = next.splice(i, 1); next.splice(j, 0, m); setFields(next);
  };
  const updateField = (id: string, patch: Partial<FormField>) => {
    const old = fields.find((f) => f.id === id); if (!old) return;
    const p = { ...patch };
    if (p.label !== undefined && p.name === undefined && !savedIds.current.has(id)) p.name = freeName(normalizeFieldName(p.label) || old.name, fields.filter((f) => f.id !== id));
    if (p.placeholder !== undefined && old.field_type === 'consent' && p.placeholder !== old.placeholder && savedIds.current.has(id)) {
      const before = (JSON.parse(base) as Draft).fields.find((f) => f.id === id); p.consent_version = (before?.consent_version ?? 1) + (before?.placeholder === p.placeholder ? 0 : 1);
    }
    const renamed = p.name !== undefined && p.name !== old.name ? p.name : null;
    history.set((d) => ({
      fields: d.fields.map((f) => (f.id === id ? { ...f, ...p } : renamed && f.condition?.field === old.name ? { ...f, condition: { ...f.condition, field: renamed } } : f)),
      settings: renamed && d.settings.encryption?.fields?.includes(old.name) ? { ...d.settings, encryption: { ...d.settings.encryption, fields: d.settings.encryption.fields.map((x) => (x === old.name ? renamed : x)) } } : d.settings,
    }));
  };

  const startCode = () => {
    setAsk(null); setShowCode(true); setTab('code'); setSelectedId(null);
    history.set((d) => { const html = formToHtml(d.fields, d.settings); return { fields: syncFieldsFromHtml(html, d.fields), settings: { ...d.settings, build_mode: 'html', html_content: html } }; }, { commit: true });
  };
  const backToVisual = () => {
    setAsk(null); setShowCode(false); setTab('fields'); setSelectedId(null);
    history.set((d) => ({ fields: d.fields, settings: { ...d.settings, build_mode: 'builder', html_content: undefined } }), { commit: true });
  };
  const setCoding = (on: boolean) => { if (!on && isHtml) { setAsk('to-visual'); return; } setShowCode(on); setTab(on ? 'code' : 'fields'); setSelectedId(null); };

  const say = (text: string, more: { bad?: boolean; conflict?: boolean; undo?: FormField[] } = {}) => { const m = { text, ...more }; setMessage(m); if (!more.bad) setTimeout(() => setMessage((now) => (now === m ? null : now)), more.undo ? 10_000 : 4000); };
  const save = async (status?: 'published' | 'draft') => {
    if (!onSave || busy) return;
    setBusy(status === 'published' ? 'publish' : status === 'draft' ? 'offline' : 'save'); setMessage(null);
    const r = await onSave({ fields, settings }, status, seen.current).catch((e: unknown): SaveFormResult => ({ error: e instanceof Error ? e.message : 'Could not save.' }));
    setBusy(null); setAsk(null);
    if (r.error) { say(r.error, { bad: true, conflict: r.conflict }); return; }
    if (r.form) seen.current = r.form.updated_at;
    setBase(now); baseRef.current = now; savedIds.current = new Set(fields.map((f) => f.id));
    say(status === 'published' ? 'Published. Visitors see this version now.' : status === 'draft' ? 'Offline. Nobody can answer this form now; all answers are kept.' : 'Saved.');
  };
  const publish = () => { if (problems.length) setAsk('problems'); else void save('published'); };

  const useAi = (draft: AiFormDraft) => {
    const next = (draft.fields ?? []).map((f, i) => ({ ...createFormField(f.label ?? f.name, i, f.field_type ?? 'text'), ...f, sort_order: i }));
    history.set((d) => ({ fields: next, settings: { ...d.settings, ...(draft.theme ? { theme: draft.theme } : {}), ...(draft.banner ? { banner: draft.banner } : {}) } }), { commit: true });
    setSelectedId(next[0]?.id ?? null);
  };

  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    keys.current = (e) => {
      const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
      if (mod && k === 's') { e.preventDefault(); if (dirty && canEdit) { if (form.status === 'published') publish(); else void save(); } return; }
      if (view !== 'build' || previewing || (e.target instanceof HTMLElement && e.target.closest('input, textarea, select, [contenteditable], [role="dialog"]'))) return;
      if (mod && k === 'z') { e.preventDefault(); if (e.shiftKey) history.redo(); else history.undo(); }
      if (mod && k === 'y') { e.preventDefault(); history.redo(); }
      if (mod && k === 'd' && selectedId) { e.preventDefault(); duplicateField(selectedId); }
      if (e.key === 'Delete' && selectedId && !isHtml) { e.preventDefault(); removeField(selectedId); }
    };
  });
  useEffect(() => { const on = (e: KeyboardEvent) => keys.current(e); window.addEventListener('keydown', on); return () => window.removeEventListener('keydown', on); }, []);

  const draftForm: MarbeeForm = useMemo(() => ({ ...form, fields: numbered(fields), settings: { ...settings, theme: { ...DEFAULT_FORM_THEME, ...settings.theme } } }), [form, fields, settings]);
  const shownForm = useMemo(() => (showCode && !isHtml ? { ...draftForm, settings: { ...draftForm.settings, build_mode: 'html' as const, html_content: code } } : draftForm), [draftForm, showCode, isHtml, code]);
  const tabs = TABS.filter((t) => (coding ? t.key !== 'fields' && t.key !== 'layers' && t.key !== 'ai' : t.key !== 'code'));

  const open = tabs.some((t) => t.key === tab) ? tab : tabs[0].key; // undo can change the view under a tab

  return (
    <div className={`flex min-w-0 flex-col bg-white ${fullScreen ? 'h-full' : 'h-[85vh] rounded-2xl border border-slate-200 shadow-sm'}`}>
      <StudioTopBar name={form.name} status={form.status === 'published' ? 'published' : 'draft'} liveVersion={form.settings.live_version} view={view} onViewChange={setView} device={device} onDeviceChange={setDevice} zoom={zoom} onZoomChange={setZoom}
        previewing={previewing} onPreviewToggle={() => setPreviewing((p) => !p)} canUndo={history.canUndo} canRedo={history.canRedo} onUndo={history.undo} onRedo={history.redo} onPublish={publish} onOffline={() => setAsk('offline')} onSave={() => void save()}
        code={coding} onCodeChange={setCoding} onRename={(n) => void Promise.resolve(onRename?.(n)).catch((e: Error) => e.message).then((problem) => { if (problem) say(problem, { bad: true }); })} busy={busy} dirty={dirty} canEdit={canEdit && Boolean(onSave)} backTo={backTo} problems={problems.length} />
      {message && (!message.undo || message.undo === fields) && (
        <div role={message.bad ? 'alert' : 'status'} className={`flex items-center gap-3 border-b px-4 py-2 text-sm ${message.bad ? 'border-red-200 bg-red-50 text-red-800' : 'border-emerald-200 bg-emerald-50 text-emerald-900'}`}>
          <span className="flex-1">{message.text}{message.conflict && ' Load the newest version (your edits here are lost), or copy what you need first.'}</span>
          {message.conflict && <Button size="sm" variant="secondary" onClick={() => { const next = { fields: sorted(form.fields), settings: form.settings }; reset(next); setBase(content(next)); seen.current = form.updated_at; dirtyRef.current = false; setMessage(null); onReload?.(); }}>Load the newest version</Button>}
          {message.undo && <Button size="sm" variant="secondary" onClick={() => { history.undo(); setMessage(null); }}>Undo</Button>}
          <button type="button" aria-label="Close" onClick={() => setMessage(null)} className="rounded p-1 hover:bg-black/5"><X className="h-4 w-4" /></button>
        </div>
      )}
      {!canEdit && <p className="border-b border-slate-200 bg-slate-50 px-4 py-2 text-sm text-slate-600">You can look at this form. To change it you need the permission “Manage content”.</p>}

      {view === 'build' && (
        <div className="relative flex min-h-0 flex-1 overflow-hidden">
          {!previewing && (
            <>
              <div role="tablist" aria-label="Tools" aria-orientation="vertical" className="flex w-14 shrink-0 flex-col items-center gap-1 border-r border-slate-200 bg-slate-50 py-2">
                {tabs.map(({ key, icon: Icon, label }) => (
                  <button key={key} type="button" role="tab" aria-selected={open === key} onClick={() => { setSide(side === 'left' && open === key ? null : 'left'); setTab(key); }} className={`flex w-12 flex-col items-center gap-0.5 rounded-lg py-1.5 text-[11px] font-medium ${open === key ? 'bg-white text-brand-700 shadow-xs' : 'text-slate-500 hover:text-slate-800'}`}>
                    <Icon className="h-4 w-4" aria-hidden />{label}
                  </button>
                ))}
                <button type="button" onClick={() => setSide(side === 'right' ? null : 'right')} aria-pressed={side === 'right'} className="mt-auto flex w-12 flex-col items-center gap-0.5 rounded-lg py-1.5 text-[11px] font-medium text-slate-500 lg:hidden"><SlidersHorizontal className="h-4 w-4" aria-hidden />Details</button>
              </div>
              <div role="tabpanel" className={`w-64 shrink-0 overflow-y-auto border-r border-slate-200 bg-slate-50 p-3 max-md:absolute max-md:inset-y-0 max-md:left-14 max-md:z-20 max-md:shadow-lg ${side === 'left' ? '' : 'max-md:hidden'} ${open === 'code' ? 'max-md:w-[calc(100%-3.5rem)] md:w-1/2' : ''}`}>
                <fieldset disabled={!canEdit} className="h-full min-w-0">
                  {open === 'fields' && <StudioFieldLibrary onAdd={addField} />}
                  {open === 'code' && <StudioCodePanel html={code} fields={fields} savedFields={form.fields} readOnly={!isHtml} onEdit={() => (lost.length ? setAsk('to-html') : startCode())} onChange={(html, next) => history.set((d) => ({ fields: next, settings: { ...d.settings, html_content: html } }))} />}
                  {open === 'layers' && <StudioLayersPanel fields={fields} selectedId={selectedId} onSelect={setSelectedId} onReorder={reorderField} onMove={moveField} onDuplicate={duplicateField} onRemove={removeField} />}
                  {open === 'theme' && <StudioThemePanel settings={settings} onChange={setSettings} html={isHtml} onOpenSecurity={() => setView('settings', 'security')} formName={form.name} tenantId={tenantId} environment={environment} />}
                  {open === 'ai' && <StudioAiPanel onGenerated={useAi} tenantId={tenantId} environment={environment} />}
                </fieldset>
              </div>
            </>
          )}
          <StudioCanvas form={shownForm} selectedFieldId={selectedId} onSelectField={setSelectedId} onRemoveField={canEdit ? removeField : undefined} onMoveField={canEdit ? moveField : undefined} onDuplicateField={canEdit ? duplicateField : undefined} onReorderField={canEdit ? reorderField : undefined}
            mapping={normalizeMapping(form.schema_mapping)} device={device} zoom={zoom} previewing={previewing} />
          {!previewing && (!coding || selected) && (
            <div className={`w-80 shrink-0 overflow-y-auto border-l border-slate-200 bg-white max-lg:absolute max-lg:inset-y-0 max-lg:right-0 max-lg:z-20 max-lg:shadow-lg ${side === 'right' ? '' : 'max-lg:hidden'}`}>
              <fieldset disabled={!canEdit} className="min-w-0"><StudioInspector field={selected} allFields={fields} onUpdate={updateField} html={coding} tenantId={tenantId} environment={environment} /></fieldset>
            </div>
          )}
        </div>
      )}
      {view === 'settings' && <FormSettingsPage form={draftForm} settings={settings} onChange={setSettings} canEdit={canEdit} tenantId={tenantId} environment={environment} mappingContent={mappingContent?.(draftForm)} mappingStale={dirty} start={section} />}
      {view === 'share' && <div className="min-h-0 flex-1 overflow-y-auto bg-slate-50"><div className="mx-auto max-w-4xl p-4 sm:p-8">{embedContent}</div></div>}
      {view === 'responses' && <div className="min-h-0 flex-1 overflow-y-auto bg-slate-50"><div className="mx-auto max-w-7xl p-4 sm:p-8">{responsesContent}</div></div>}

      {removing && <Confirm title={`Delete “${fields.find((f) => f.id === removing)?.label ?? 'this question'}”?`} text={`${dependsOn(fields, removing).map((f) => `“${f.label || f.name}”`).join(', ')} ${dependsOn(fields, removing).length === 1 ? 'is' : 'are'} shown only for certain answers to it. That rule is removed too, so every visitor will see ${dependsOn(fields, removing).length === 1 ? 'this question' : 'these questions'}.`} action="Delete" onConfirm={() => remove(removing)} onClose={() => setRemoving(null)} />}
      {ask === 'to-html' && <Confirm title="Edit this form in HTML?" text={`File upload works only in the visual editor. This is left out: ${lost.join(', ')}.`} action="Leave it out and edit" onConfirm={startCode} onClose={() => setAsk(null)} />}
      {ask === 'to-visual' && <Confirm title="Go back to the visual editor?" text="Questions, choices and rules are kept. Your own layout, styles, texts between the questions and scripts in the code are removed. You can undo this until you leave the page, also after saving." action="Go back to visual" onConfirm={backToVisual} onClose={() => setAsk(null)} />}
      {ask === 'offline' && <Confirm title="Take this form offline?" text="Visitors will see that the form is not available. All answers are kept, and you can publish it again at any time." action="Take offline" onConfirm={() => void save('draft')} onClose={() => setAsk(null)} busy={busy === 'offline'} />}
      {ask === 'problems' && (
        <Dialog title={problems.some((p) => p.stop) ? 'Please fix this first' : 'Before you publish'} onClose={() => setAsk(null)}
          footer={<><Button variant="secondary" onClick={() => setAsk(null)}>Back</Button>{!problems.some((p) => p.stop) && <Button onClick={() => void save('published')} disabled={busy !== null}>{busy ? 'Publishing…' : 'Publish anyway'}</Button>}</>}>
            <ul className="space-y-2">
              {problems.map((p, i) => <li key={i} className={`flex gap-2 rounded-lg px-3 py-2 text-sm ${p.stop ? 'bg-red-50 text-red-800' : 'bg-amber-50 text-amber-900'}`}><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /><span className="flex-1">{p.text}</span>
                {p.fieldId && <button type="button" className="font-semibold underline" onClick={() => { setAsk(null); setView('build'); setPreviewing(false); setSelectedId(p.fieldId!); setSide('right'); }}>Show</button>}</li>)}
            </ul>
        </Dialog>
      )}
    </div>
  );
}
