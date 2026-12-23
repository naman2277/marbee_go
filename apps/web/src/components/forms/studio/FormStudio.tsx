import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, Code2, Layers, LayoutGrid, Palette, SlidersHorizontal, Sparkles, X } from 'lucide-react';
import { useHistoryState } from '@/hooks/useHistoryState';
import { createFormField, normalizeFieldName, type FormField, type FormFieldType, type FormSettings, type MarbeeForm, type SaveFormResult } from '@/lib/forms';
import { DEFAULT_FORM_THEME } from '@/lib/form-design';
import { normalizeMapping } from '@/lib/form-mapping';
import { formProblems } from '@/lib/form-checks';
import type { AiFormDraft } from '@/lib/form-ai';
import { Confirm } from '@/components/loyalty/kit';
import { Button } from '@/components/ui';
import { StudioTopBar, type Device, type StudioView } from './StudioTopBar';
import { StudioCanvas } from './StudioCanvas';
import { StudioFieldLibrary } from './StudioFieldLibrary';
import { StudioLayersPanel } from './StudioLayersPanel';
import { StudioInspector } from './StudioInspector';
import { StudioThemePanel } from './StudioThemePanel';
import { StudioAiPanel } from './StudioAiPanel';
import { StudioCodePanel } from './StudioCodePanel';
import { FormSettingsPage } from './FormSettingsPage';
import { FIELD_META } from './field-meta';

type LeftTab = 'fields' | 'code' | 'layers' | 'theme' | 'ai';
const TABS: Array<{ key: LeftTab; icon: typeof LayoutGrid; label: string }> = [
  { key: 'fields', icon: LayoutGrid, label: 'Fields' }, { key: 'code', icon: Code2, label: 'Code' }, { key: 'layers', icon: Layers, label: 'Order' }, { key: 'theme', icon: Palette, label: 'Design' }, { key: 'ai', icon: Sparkles, label: 'AI' },
];

type Draft = { fields: FormField[]; settings: FormSettings };
type Props = {
  form: MarbeeForm;
  tenantId: string;
  environment: string;
  /** Saves everything on the screen at once. `status` publishes or takes offline in the same step. */
  onSave?: (draft: Draft, status: 'published' | 'draft' | undefined, seen: string) => Promise<SaveFormResult>;
  onRename?: (name: string) => void;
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

/** Without what only the server changes, so that publishing does not look like an edit. */
const content = (d: Draft) => JSON.stringify({ fields: d.fields, settings: { ...d.settings, live_version: undefined, published_at: undefined } });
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
  const [innerView, setInnerView] = useState<StudioView>('build'), view = outerView ?? innerView, setView = onViewChange ?? setInnerView;
  const [tab, setTab] = useState<LeftTab>(isHtml ? 'code' : 'fields');
  const [busy, setBusy] = useState<'save' | 'publish' | 'offline' | null>(null), [message, setMessage] = useState<{ text: string; bad?: boolean; conflict?: boolean } | null>(null);
  const [ask, setAsk] = useState<'offline' | 'problems' | null>(null), [side, setSide] = useState<'left' | 'right' | null>(null);
  // Keys of fields that are saved already stay the same when the question is reworded: answers, rules and mapping hang on them.
  const savedIds = useRef(new Set(form.fields.map((f) => f.id)));

  const now = useMemo(() => content({ fields, settings }), [fields, settings]), dirty = now !== base;
  const selected = fields.find((f) => f.id === selectedId) ?? null;
  const problems = useMemo(() => formProblems(fields, settings), [fields, settings]);

  // The saved form changed (own save, mapping, a colleague): follow it, unless there are edits here.
  const dirtyRef = useRef(dirty), baseRef = useRef(base); useEffect(() => { dirtyRef.current = dirty; baseRef.current = base; });
  const { reset } = history;
  useEffect(() => {
    const next = { fields: sorted(form.fields), settings: form.settings }, n = content(next);
    if (n === baseRef.current) { seen.current = form.updated_at; return; } // only the name or the mapping changed
    if (dirtyRef.current) return; // the save will say that somebody else was here
    savedIds.current = new Set(form.fields.map((f) => f.id)); seen.current = form.updated_at;
    reset(next); setBase(n);
  }, [form.id, form.updated_at, form.fields, form.settings, reset]);
  useEffect(() => {
    if (!dirty) return;
    const stop = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', stop);
    return () => window.removeEventListener('beforeunload', stop);
  }, [dirty]);

  const setFields = useCallback((next: FormField[], commit = true) => history.set((d) => ({ ...d, fields: numbered(next) }), { commit }), [history]);
  const setSettings = useCallback((patch: Partial<FormSettings>) => history.set((d) => ({ ...d, settings: { ...d.settings, ...patch } })), [history]);

  const addField = (type: FormFieldType) => {
    const f = createFormField(FIELD_META[type].newLabel, fields.length, type);
    const made: FormField = { ...f, name: freeName(f.name, fields), width: 'full' };
    // After the chosen field, or at the end.
    const at = fields.findIndex((x) => x.id === selectedId), next = [...fields]; next.splice(at >= 0 ? at + 1 : next.length, 0, made);
    setFields(next); setSelectedId(made.id);
  };
  const removeField = useCallback((id: string) => {
    const gone = fields.find((f) => f.id === id); if (!gone) return;
    const at = fields.indexOf(gone), next = fields.filter((f) => f.id !== id).map((f) => (f.condition?.field === gone.name ? { ...f, condition: null } : f));
    setFields(next); if (selectedId === id) setSelectedId(next[Math.min(at, next.length - 1)]?.id ?? null);
  }, [fields, selectedId, setFields]);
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

  const say = (text: string, bad = false, conflict = false) => { setMessage({ text, bad, conflict }); if (!bad) setTimeout(() => setMessage((m) => (m?.text === text ? null : m)), 4000); };
  const save = async (status?: 'published' | 'draft') => {
    if (!onSave || busy) return;
    setBusy(status === 'published' ? 'publish' : status === 'draft' ? 'offline' : 'save'); setMessage(null);
    const r = await onSave({ fields, settings }, status, seen.current).catch((e: unknown): SaveFormResult => ({ error: e instanceof Error ? e.message : 'Could not save.' }));
    setBusy(null); setAsk(null);
    if (r.error) { say(r.error, true, r.conflict); return; }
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
  const tabs = TABS.filter((t) => (isHtml ? t.key !== 'fields' && t.key !== 'layers' && t.key !== 'ai' : t.key !== 'code'));

  return (
    <div className={`flex min-w-0 flex-col bg-white ${fullScreen ? 'h-full' : 'h-[85vh] rounded-2xl border border-slate-200 shadow-sm'}`}>
      <StudioTopBar name={form.name} status={form.status === 'published' ? 'published' : 'draft'} liveVersion={form.settings.live_version} view={view} onViewChange={setView} device={device} onDeviceChange={setDevice} zoom={zoom} onZoomChange={setZoom}
        previewing={previewing} onPreviewToggle={() => setPreviewing((p) => !p)} canUndo={history.canUndo} canRedo={history.canRedo} onUndo={history.undo} onRedo={history.redo} onPublish={publish} onOffline={() => setAsk('offline')} onSave={() => void save()}
        onRename={(n) => onRename?.(n)} busy={busy} dirty={dirty} canEdit={canEdit && Boolean(onSave)} backTo={backTo} problems={problems.length} />
      {message && (
        <div role={message.bad ? 'alert' : 'status'} className={`flex items-center gap-3 border-b px-4 py-2 text-sm ${message.bad ? 'border-red-200 bg-red-50 text-red-800' : 'border-emerald-200 bg-emerald-50 text-emerald-900'}`}>
          <span className="flex-1">{message.text}{message.conflict && ' Load the newest version (your edits here are lost), or copy what you need first.'}</span>
          {message.conflict && <Button size="sm" variant="secondary" onClick={() => { const next = { fields: sorted(form.fields), settings: form.settings }; reset(next); setBase(content(next)); seen.current = form.updated_at; dirtyRef.current = false; setMessage(null); onReload?.(); }}>Load the newest version</Button>}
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
                  <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => { setSide(side === 'left' && tab === key ? null : 'left'); setTab(key); }} className={`flex w-12 flex-col items-center gap-0.5 rounded-lg py-1.5 text-[11px] font-medium ${tab === key ? 'bg-white text-brand-700 shadow-xs' : 'text-slate-500 hover:text-slate-800'}`}>
                    <Icon className="h-4 w-4" aria-hidden />{label}
                  </button>
                ))}
                <button type="button" onClick={() => setSide(side === 'right' ? null : 'right')} aria-pressed={side === 'right'} className="mt-auto flex w-12 flex-col items-center gap-0.5 rounded-lg py-1.5 text-[11px] font-medium text-slate-500 lg:hidden"><SlidersHorizontal className="h-4 w-4" aria-hidden />Details</button>
              </div>
              <div role="tabpanel" className={`w-64 shrink-0 overflow-y-auto border-r border-slate-200 bg-slate-50 p-3 max-md:absolute max-md:inset-y-0 max-md:left-14 max-md:z-20 max-md:shadow-lg ${side === 'left' ? '' : 'max-md:hidden'} ${tab === 'code' ? 'lg:w-96' : ''}`}>
                <fieldset disabled={!canEdit} className="h-full min-w-0">
                  {tab === 'fields' && <StudioFieldLibrary onAdd={addField} />}
                  {tab === 'code' && <StudioCodePanel html={settings.html_content ?? ''} fields={fields} onChange={(html, next) => history.set((d) => ({ fields: next, settings: { ...d.settings, html_content: html } }))} />}
                  {tab === 'layers' && <StudioLayersPanel fields={fields} selectedId={selectedId} onSelect={setSelectedId} onReorder={reorderField} onMove={moveField} onDuplicate={duplicateField} onRemove={removeField} />}
                  {tab === 'theme' && <StudioThemePanel settings={settings} onChange={setSettings} onOpenSecurity={() => setView('settings')} formName={form.name} tenantId={tenantId} environment={environment} />}
                  {tab === 'ai' && <StudioAiPanel onGenerated={useAi} tenantId={tenantId} environment={environment} />}
                </fieldset>
              </div>
            </>
          )}
          <StudioCanvas form={draftForm} selectedFieldId={selectedId} onSelectField={setSelectedId} onRemoveField={canEdit ? removeField : undefined} onMoveField={canEdit ? moveField : undefined} onDuplicateField={canEdit ? duplicateField : undefined} onReorderField={canEdit ? reorderField : undefined}
            mapping={normalizeMapping(form.schema_mapping)} device={device} zoom={zoom} previewing={previewing} />
          {!previewing && (
            <div className={`w-80 shrink-0 overflow-y-auto border-l border-slate-200 bg-white max-lg:absolute max-lg:inset-y-0 max-lg:right-0 max-lg:z-20 max-lg:shadow-lg ${side === 'right' ? '' : 'max-lg:hidden'}`}>
              <fieldset disabled={!canEdit} className="min-w-0"><StudioInspector field={selected} allFields={fields} onUpdate={updateField} html={isHtml} tenantId={tenantId} environment={environment} /></fieldset>
            </div>
          )}
        </div>
      )}
      {view === 'settings' && <FormSettingsPage form={draftForm} settings={settings} onChange={setSettings} canEdit={canEdit} tenantId={tenantId} environment={environment} mappingContent={mappingContent?.(draftForm)} mappingStale={dirty} />}
      {view === 'share' && <div className="min-h-0 flex-1 overflow-y-auto bg-slate-50"><div className="mx-auto max-w-4xl p-4 sm:p-8">{embedContent}</div></div>}
      {view === 'responses' && <div className="min-h-0 flex-1 overflow-y-auto bg-slate-50"><div className="mx-auto max-w-7xl p-4 sm:p-8">{responsesContent}</div></div>}

      {ask === 'offline' && <Confirm title="Take this form offline?" text="Visitors will see that the form is not available. All answers are kept, and you can publish it again at any time." action="Take offline" onConfirm={() => void save('draft')} onClose={() => setAsk(null)} busy={busy === 'offline'} />}
      {ask === 'problems' && (
        <div role="dialog" aria-modal aria-label="Before you publish" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-xl">
            <h2 className="text-lg font-semibold text-slate-900">{problems.some((p) => p.stop) ? 'Please fix this first' : 'Before you publish'}</h2>
            <ul className="mt-4 max-h-80 space-y-2 overflow-y-auto">
              {problems.map((p, i) => <li key={i} className={`flex gap-2 rounded-lg px-3 py-2 text-sm ${p.stop ? 'bg-red-50 text-red-800' : 'bg-amber-50 text-amber-900'}`}><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /><span className="flex-1">{p.text}</span>
                {p.fieldId && <button type="button" className="font-semibold underline" onClick={() => { setAsk(null); setView('build'); setPreviewing(false); setSelectedId(p.fieldId!); setSide('right'); }}>Show</button>}</li>)}
            </ul>
            <div className="mt-6 flex justify-end gap-2"><Button variant="ghost" onClick={() => setAsk(null)}>Back</Button>{!problems.some((p) => p.stop) && <Button onClick={() => void save('published')} disabled={busy !== null}>{busy ? 'Publishing…' : 'Publish anyway'}</Button>}</div>
          </div>
        </div>
      )}
    </div>
  );
}
