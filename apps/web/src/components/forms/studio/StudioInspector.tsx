import { MousePointer2, Plus, Split, Trash2 } from 'lucide-react';
import { useId } from 'react';
import { useQuery } from '@tanstack/react-query';
import { PanelSection } from '@/components/landing-pages/studio/StudioFields';
import { fetchInformationServices } from '@/lib/subscriptions';
import { NON_INPUT_FIELD_TYPES, normalizeFieldName, type FormConditionOperator, type FormField, type FormFieldType, type FormFieldWidth } from '@/lib/forms';
import { FILE_KINDS } from '../../../../../../supabase/functions/_shared/form-rules';
import { FIELD_META, FIELD_TYPES } from './field-meta';

const CHANNELS = [['email', 'Email'], ['sms', 'SMS'], ['whatsapp', 'WhatsApp'], ['web_push', 'Web Push']];

const CONDITION_OPERATORS: Array<{ value: FormConditionOperator; label: string }> = [
  { value: 'equals', label: 'is equal to' },
  { value: 'not_equals', label: 'is not equal to' },
  { value: 'contains', label: 'contains' },
  { value: 'is_empty', label: 'is empty' },
  { value: 'is_not_empty', label: 'is not empty' },
];

function OptionsEditor({ options, onChange }: { options: string[]; onChange: (next: string[]) => void }) {
  return (
    <div className="space-y-1.5">
      {options.map((opt, i) => (
        <div key={i} className="flex items-center gap-1">
          <input
            value={opt}
            onChange={(e) => {
              const next = [...options];
              next[i] = e.target.value;
              onChange(next);
            }}
            onBlur={() => { if (opt !== opt.trim()) onChange(options.map((o, x) => (x === i ? o.trim() : o))); }}
            aria-label={`Choice ${i + 1}`}
            className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500/20"
          />
          <button
            type="button"
            onClick={() => onChange(options.filter((_, x) => x !== i))}
            disabled={options.length <= 1}
            aria-label={`Remove ${opt || 'choice'}`}
            className="rounded p-1.5 text-slate-500 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-30"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
      <button
        type="button"
        onClick={() => onChange([...options, `Option ${options.length + 1}`])}
        className="flex w-full items-center justify-center gap-1 rounded-lg border border-dashed border-slate-300 py-1.5 text-[11px] font-bold text-slate-500 hover:border-brand-400 hover:text-brand-700 transition"
      >
        <Plus className="h-3 w-3" /> Add option
      </button>
    </div>
  );
}

const inputCls =
  'w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500/20 transition';

type Props = {
  field: FormField | null;
  allFields: FormField[];
  onUpdate: (id: string, patch: Partial<FormField>) => void;
  /** Pasted HTML: the code decides about texts and choices. */
  html?: boolean;
  tenantId: string;
  environment: string;
};

/** A label that belongs to its input. */
function Row({ label, hint, children }: { label: string; hint?: string; children: (id: string) => React.ReactNode }) {
  const id = useId();
  return <div><label htmlFor={id} className="mb-1.5 block text-xs font-medium text-slate-700">{label}</label>{children(id)}{hint && <p className="mt-1 text-xs text-slate-500">{hint}</p>}</div>;
}

const keepFor: Partial<Record<FormFieldType, FormFieldType[]>> = { select: ['radio', 'multiselect'], radio: ['select', 'multiselect'], multiselect: ['select', 'radio'] };
const numberOr = (v: string) => (v === '' ? undefined : Number(v));

export function StudioInspector({ field, allFields, onUpdate, html, tenantId, environment }: Props) {
  const consent = field?.field_type === 'consent';
  const { data: services = [] } = useQuery({ queryKey: ['information-services', tenantId, environment], queryFn: () => fetchInformationServices(tenantId, environment), enabled: Boolean(consent && tenantId && tenantId !== 'demo') });
  if (!field) {
    return (
      <div className="flex flex-col items-center gap-3 p-8 pt-24 text-center">
        <MousePointer2 className="h-8 w-8 text-slate-300" aria-hidden />
        <p className="text-sm font-semibold text-slate-700">Nothing selected</p><p className="text-xs text-slate-500">Click a question on the form to change it.</p>
      </div>
    );
  }
  const t = field.field_type, { icon: Icon, label: typeName } = FIELD_META[t] ?? FIELD_META.text, layout = NON_INPUT_FIELD_TYPES.includes(t), choices = ['select', 'radio', 'multiselect'].includes(t);
  const texty = t === 'text' || t === 'textarea' || t === 'url', update = (patch: Partial<FormField>) => onUpdate(field.id, patch);
  const others = allFields.filter((f) => f.id !== field.id && !NON_INPUT_FIELD_TYPES.includes(f.field_type) && f.field_type !== 'file'), watched = others.find((f) => f.name === field.condition?.field), clash = !layout && allFields.some((f) => f.id !== field.id && f.name === field.name);
  const changeType = (next: FormFieldType) => update({ field_type: next, ...(['select', 'radio', 'multiselect'].includes(next) && !keepFor[next]?.includes(t) ? { options: ['Option 1', 'Option 2'] } : {}), ...(next === 'consent' ? { consent_version: 1, default_value: undefined } : {}), ...(next === 'rating' ? { max_value: 5, min_value: undefined } : {}) });
  const area = `${inputCls} min-h-16`;

  return (
    <div>
      <div className="flex items-center gap-2.5 border-b border-slate-200 px-4 py-3">
        <Icon className="h-5 w-5 shrink-0 text-brand-600" aria-hidden />
        <div className="min-w-0"><p className="truncate text-sm font-semibold text-slate-900">{field.label || 'Untitled'}</p><p className="text-xs text-slate-500">{typeName}</p></div>
      </div>
      {html && <p className="m-3 rounded-lg bg-slate-100 p-2.5 text-xs text-slate-700">Texts, choices and “required” come from your HTML. Change them under “Code”.</p>}

      {!html && (
        <PanelSection title="Content">
          <Row label={t === 'heading' ? 'Heading' : t === 'page_break' ? 'Name of the next step' : consent ? 'Name (for your team)' : t === 'divider' ? 'Name (not shown)' : 'Question'}>{(id) => <input id={id} value={field.label} onChange={(e) => update({ label: e.target.value })} className={inputCls} />}</Row>
          {t === 'heading' && <Row label="Text below">{(id) => <textarea id={id} rows={2} value={field.content ?? ''} onChange={(e) => update({ content: e.target.value })} className={area} />}</Row>}
          {consent && <Row label="Text next to the box" hint="Say clearly what people agree to. This exact text is kept with every answer.">{(id) => <textarea id={id} rows={3} value={field.placeholder ?? ''} onChange={(e) => update({ placeholder: e.target.value })} className={area} placeholder="Yes, send me offers by email. I can stop at any time." />}</Row>}
          {t === 'checkbox' && <Row label="Text next to the box">{(id) => <input id={id} value={field.placeholder ?? ''} onChange={(e) => update({ placeholder: e.target.value })} className={inputCls} placeholder={field.label} />}</Row>}
          {!layout && !['consent', 'checkbox', 'hidden', 'radio', 'multiselect', 'rating', 'file', 'date'].includes(t) && <Row label="Example inside the field">{(id) => <input id={id} value={field.placeholder ?? ''} onChange={(e) => update({ placeholder: e.target.value })} className={inputCls} />}</Row>}
          {!layout && t !== 'hidden' && <Row label="Help text">{(id) => <input id={id} value={field.help_text ?? ''} onChange={(e) => update({ help_text: e.target.value })} className={inputCls} placeholder="Shown below the question" />}</Row>}
          {!layout && !consent && t !== 'file' && <Row label="Starting value" hint={t === 'hidden' ? 'Leave empty to take it from the link, for example ?utm_source=google.' : undefined}>{(id) => choices && t !== 'multiselect'
            ? <select id={id} value={field.default_value ?? ''} onChange={(e) => update({ default_value: e.target.value || undefined })} className={inputCls}><option value="">None</option>{(field.options ?? []).map((o, i) => <option key={i}>{o}</option>)}</select>
            : t === 'checkbox' ? <select id={id} value={field.default_value ?? ''} onChange={(e) => update({ default_value: e.target.value || undefined })} className={inputCls}><option value="">Not ticked</option><option value="true">Ticked</option></select>
            : <input id={id} type={t === 'date' ? 'date' : 'text'} value={field.default_value ?? ''} onChange={(e) => update({ default_value: e.target.value || undefined })} className={inputCls} placeholder={t === 'multiselect' ? 'Choices, separated by commas' : undefined} />}</Row>}
          {t === 'rating' && <Row label="Number of stars">{(id) => <select id={id} value={field.max_value ?? 5} onChange={(e) => update({ max_value: Number(e.target.value) })} className={inputCls}>{[3, 5, 7, 10].map((n) => <option key={n}>{n}</option>)}</select>}</Row>}
          <div className="grid grid-cols-2 gap-3">
            <Row label="Type">{(id) => <select id={id} value={t} onChange={(e) => changeType(e.target.value as FormFieldType)} className={inputCls}>{FIELD_TYPES.map((x) => <option key={x} value={x}>{FIELD_META[x].label}</option>)}</select>}</Row>
            {!layout && t !== 'hidden' && <Row label="Width">{(id) => <select id={id} value={field.width ?? 'full'} onChange={(e) => update({ width: e.target.value as FormFieldWidth })} className={inputCls}><option value="full">Full</option><option value="half">Half</option></select>}</Row>}
          </div>
          {!layout && <Row label="Key" hint="The name of this answer in exports, mapping and journeys.">{(id) => <input id={id} value={field.name} onChange={(e) => update({ name: normalizeFieldName(e.target.value + (e.target.value.endsWith(' ') ? '_' : '')) || e.target.value.replace(/[^a-z0-9_]/gi, '').toLowerCase() })} className={`${inputCls} font-mono ${clash ? 'border-red-400' : ''}`} />}</Row>}
          {clash && <p role="alert" className="text-xs text-red-700">Another question has the same key. Please choose a different one.</p>}
        </PanelSection>
      )}

      {!html && choices && <PanelSection title="Choices"><OptionsEditor options={field.options ?? []} onChange={(options) => update({ options })} /></PanelSection>}

      {!html && t === 'file' && (
        <PanelSection title="Files">
          <fieldset><legend className="mb-1.5 text-xs font-medium text-slate-700">Allowed files</legend>
            {Object.entries(FILE_KINDS).map(([k, v]) => { const on = (field.accept ?? ['image', 'pdf']).includes(k); return <label key={k} className="flex items-center gap-2 py-1 text-xs text-slate-700"><input type="checkbox" checked={on} onChange={() => { const next = on ? (field.accept ?? ['image', 'pdf']).filter((x) => x !== k) : [...(field.accept ?? ['image', 'pdf']), k]; if (next.length) update({ accept: next }); }} className="h-4 w-4 accent-brand-600" />{v.label}</label>; })}</fieldset>
          <div className="grid grid-cols-2 gap-3">
            <Row label="Up to (files)">{(id) => <select id={id} value={field.max_files ?? 1} onChange={(e) => update({ max_files: Number(e.target.value) })} className={inputCls}>{[1, 2, 3, 5].map((n) => <option key={n}>{n}</option>)}</select>}</Row>
            <Row label="Size each">{(id) => <select id={id} value={field.max_size_mb ?? 5} onChange={(e) => update({ max_size_mb: Number(e.target.value) })} className={inputCls}>{[1, 2, 5, 10].map((n) => <option key={n} value={n}>{n} MB</option>)}</select>}</Row>
          </div>
          <p className="text-xs text-slate-500">Files are private. Your team opens them from the responses. They are not checked for viruses.</p>
        </PanelSection>
      )}

      {consent && (
        <PanelSection title="What the tick means">
          <Row label="Purpose">{(id) => <select id={id} value={field.consent_purpose ?? ''} onChange={(e) => update({ consent_purpose: (e.target.value || undefined) as FormField['consent_purpose'], ...(e.target.value === 'marketing' ? { required: false } : e.target.value ? {} : { consent_channels: undefined, consent_service_id: undefined }) })} className={inputCls}><option value="">Agreement only (terms, privacy)</option><option value="marketing">Permission for marketing</option><option value="transactional">Permission for service messages</option></select>}</Row>
          {field.consent_purpose && (
            <>
              <fieldset><legend className="mb-1.5 text-xs font-medium text-slate-700">For which channels</legend><div className="grid grid-cols-2">{CHANNELS.map(([k, l]) => { const on = field.consent_channels?.includes(k) ?? false; return <label key={k} className="flex items-center gap-2 py-1 text-xs text-slate-700"><input type="checkbox" checked={on} onChange={() => update({ consent_channels: on ? field.consent_channels!.filter((x) => x !== k) : [...(field.consent_channels ?? []), k] })} className="h-4 w-4 accent-brand-600" />{l}</label>; })}</div></fieldset>
              {services.length > 0 && <Row label="Subscription (optional)" hint="Also adds the person to this subscription.">{(id) => <select id={id} value={field.consent_service_id ?? ''} onChange={(e) => update({ consent_service_id: e.target.value || undefined })} className={inputCls}><option value="">None</option>{services.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>}</Row>}
            </>
          )}
          <p className="text-xs text-slate-500">The box is never ticked beforehand. Use one box for each purpose. Somebody who has unsubscribed stays unsubscribed.</p>
        </PanelSection>
      )}

      {!html && !layout && t !== 'hidden' && (
        <PanelSection title="Rules" defaultOpen={Boolean(field.required || field.pattern || field.min_length || field.max_length)}>
          <label className="flex cursor-pointer items-center gap-2.5 text-xs font-medium text-slate-700"><input type="checkbox" checked={field.required ?? false} onChange={(e) => update({ required: e.target.checked })} className="h-4 w-4 accent-brand-600" /> Must be answered</label>
          {texty && <div className="grid grid-cols-2 gap-3">
            <Row label="At least (characters)">{(id) => <input id={id} type="number" min={0} value={field.min_length ?? ''} onChange={(e) => update({ min_length: numberOr(e.target.value) })} className={inputCls} />}</Row>
            <Row label="At most">{(id) => <input id={id} type="number" min={0} value={field.max_length ?? ''} onChange={(e) => update({ max_length: numberOr(e.target.value) })} className={inputCls} />}</Row></div>}
          {t === 'number' && <div className="grid grid-cols-2 gap-3">
            <Row label="Smallest">{(id) => <input id={id} type="number" value={field.min_value ?? ''} onChange={(e) => update({ min_value: numberOr(e.target.value) })} className={inputCls} />}</Row>
            <Row label="Largest">{(id) => <input id={id} type="number" value={field.max_value ?? ''} onChange={(e) => update({ max_value: numberOr(e.target.value) })} className={inputCls} />}</Row></div>}
          {(texty || t === 'phone' || t === 'email') && <>
            <Row label="Format (expert)" hint="A regular expression, for example ^[A-Z]{5}[0-9]{4}[A-Z]$ for a PAN.">{(id) => <input id={id} value={field.pattern ?? ''} onChange={(e) => update({ pattern: e.target.value || undefined })} className={`${inputCls} font-mono`} />}</Row>
            {field.pattern && <Row label="Text when it does not fit">{(id) => <input id={id} value={field.pattern_error ?? ''} onChange={(e) => update({ pattern_error: e.target.value })} className={inputCls} />}</Row>}</>}
        </PanelSection>
      )}

      {!html && t !== 'page_break' && (
        <PanelSection title="Show only when" defaultOpen={Boolean(field.condition?.field)}>
          <Row label="Question">{(id) => <select id={id} value={field.condition?.field ?? ''} onChange={(e) => update({ condition: e.target.value ? { field: e.target.value, operator: field.condition?.operator ?? 'equals', value: '' } : null })} className={inputCls}><option value="">Always show</option>{others.map((f) => <option key={f.id} value={f.name}>{f.label || f.name}</option>)}</select>}</Row>
          {field.condition?.field && (
            <>
              <Row label="Answer">{(id) => <select id={id} value={field.condition!.operator} onChange={(e) => update({ condition: { ...field.condition!, operator: e.target.value as FormConditionOperator } })} className={inputCls}>{CONDITION_OPERATORS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>}</Row>
              {!field.condition.operator.startsWith('is_') && <Row label="Value">{(id) => watched?.options?.length || watched?.field_type === 'checkbox' || watched?.field_type === 'consent'
                ? <select id={id} value={field.condition!.value ?? ''} onChange={(e) => update({ condition: { ...field.condition!, value: e.target.value } })} className={inputCls}><option value="">Please choose</option>{(watched.options?.length ? watched.options : ['true']).map((o, i) => <option key={i} value={o}>{o === 'true' ? 'ticked' : o}</option>)}</select>
                : <input id={id} value={field.condition!.value ?? ''} onChange={(e) => update({ condition: { ...field.condition!, value: e.target.value } })} className={inputCls} />}</Row>}
              <p className="flex gap-1.5 text-xs text-slate-500"><Split className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden /> While it is hidden it is not required and its answer is not stored.</p>
            </>
          )}
        </PanelSection>
      )}
    </div>
  );
}
