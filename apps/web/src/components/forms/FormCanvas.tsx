import { useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Copy,
  GripVertical,
  Split,
  SeparatorHorizontal,
  Star,
  Upload,
  X,
} from 'lucide-react';
import type { FormField, FormSchemaMapping, FormSettings, MarbeeForm } from '@/lib/forms';
import { DEFAULT_FORM_THEME, FORM_THEME_PRESETS, radiusClass } from '@/lib/form-design';
import { FormBanner } from '@/components/forms/FormBanner';
import { HtmlFormIframe } from '@/components/forms/HtmlFormIframe';
import { HumanCheck } from '@/components/forms/HumanCheck';
import type { Challenge } from '@/lib/form-public';
import { captchaSetup, CONSENT_BOX, withConsentBox } from '../../../../../supabase/functions/_shared/form-rules';
import { useFormBrand } from '@/lib/form-consent';
import { getFieldMappingLabel, isFieldMapped } from '@/lib/form-mapping';
import {
  buildHtmlFormDocument,
} from '@/lib/form-html-fields';

export type FormCanvasMode = 'edit' | 'mapping' | 'preview';

type Props = {
  form: MarbeeForm;
  mode: FormCanvasMode;
  selectedFieldId: string | null;
  onSelectField: (fieldId: string | null) => void;
  onRemoveField?: (fieldId: string) => void;
  onMoveField?: (fieldId: string, direction: -1 | 1) => void;
  onDuplicateField?: (fieldId: string) => void;
  onOpenMapping?: (fieldId: string) => void;
  onReorderField?: (sourceId: string, targetId: string) => void;
  mapping?: FormSchemaMapping;
  htmlOverride?: string;
};

function fieldInputPreview(field: FormField) {
  const base =
    'w-full rounded border border-slate-200 bg-white px-3 py-2 text-sm text-slate-500 pointer-events-none';

  switch (field.field_type) {
    case 'textarea':
      return <textarea disabled rows={3} placeholder={field.placeholder ?? ''} className={base} />;
    case 'select':
      return (
        <select disabled className={base}>
          <option>Please choose</option>
          {(field.options ?? []).map((o) => (
            <option key={o}>{o}</option>
          ))}
        </select>
      );
    case 'radio':
      return (
        <div className="space-y-1 pointer-events-none">
          {(field.options ?? []).map((o) => (
            <label key={o} className="flex items-center gap-2 text-sm text-slate-500">
              <input type="radio" disabled />
              {o}
            </label>
          ))}
        </div>
      );
    case 'multiselect':
      return (
        <div className="space-y-1 pointer-events-none">
          {(field.options ?? []).map((o) => (
            <label key={o} className="flex items-center gap-2 text-sm text-slate-500">
              <input type="checkbox" disabled />
              {o}
            </label>
          ))}
        </div>
      );
    case 'checkbox':
      return (
        <label className="flex items-center gap-2 text-sm text-slate-600">
          <input type="checkbox" disabled className="pointer-events-none" />
          {field.placeholder || field.label}
        </label>
      );
    case 'consent':
      return (
        <label className="flex items-start gap-2 text-sm text-slate-600">
          <input type="checkbox" disabled className="pointer-events-none mt-0.5" />
          <span>{field.placeholder || field.label}</span>
        </label>
      );
    case 'rating':
      return (
        <div className="flex items-center gap-1 pointer-events-none">
          {Array.from({ length: field.max_value ?? 5 }).map((_, i) => (
            <Star key={i} className="h-5 w-5 text-slate-300" />
          ))}
        </div>
      );
    case 'hidden':
      return (
        <div className="rounded border border-dashed border-slate-200 bg-slate-50 px-3 py-2 text-[11px] font-mono text-slate-400">
          Hidden — not shown to visitors{field.default_value ? ` · default "${field.default_value}"` : ''}
        </div>
      );
    case 'heading':
      return (
        <div className="pointer-events-none">
          <p className="text-base font-bold text-slate-800">{field.label}</p>
          {field.content && <p className="mt-0.5 text-xs text-slate-400">{field.content}</p>}
        </div>
      );
    case 'divider':
      return <hr className="border-slate-200" />;
    case 'page_break':
      return <p className="flex items-center gap-2 rounded-lg border border-dashed border-slate-300 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-600"><SeparatorHorizontal className="h-4 w-4" aria-hidden /> New page: {field.label}</p>;
    case 'file':
      return <p className="flex items-center justify-center gap-2 rounded-lg border border-dashed border-slate-300 px-3 py-4 text-sm text-slate-500"><Upload className="h-4 w-4" aria-hidden /> Choose a file</p>;
    default:
      return (
        <input
          type={
            field.field_type === 'email'
              ? 'email'
              : field.field_type === 'phone'
                ? 'tel'
                : field.field_type === 'url'
                  ? 'url'
                  : field.field_type === 'number'
                    ? 'number'
                    : field.field_type === 'date'
                      ? 'date'
                      : 'text'
          }
          disabled
          placeholder={field.placeholder ?? ''}
          className={base}
        />
      );
  }
}

const LAYOUT_ONLY_TYPES: FormField['field_type'][] = ['heading', 'divider', 'page_break'];
const NO_LABEL_TYPES: FormField['field_type'][] = ['checkbox', 'consent', 'heading', 'divider', 'hidden', 'page_break'];

function CanvasField({
  field,
  selected,
  mode,
  mapping,
  draggable,
  isDropTarget,
  onSelect,
  onRemove,
  onMove,
  onDuplicate,
  onDragStart,
  onDragOver,
  onDragEnd,
  onDrop,
}: {
  field: FormField;
  selected: boolean;
  mode: FormCanvasMode;
  mapping?: FormSchemaMapping;
  draggable?: boolean;
  isDropTarget?: boolean;
  onSelect: () => void;
  onRemove?: () => void;
  onMove?: (dir: -1 | 1) => void;
  onDuplicate?: () => void;
  onOpenMapping?: () => void;
  onDragStart?: () => void;
  onDragOver?: () => void;
  onDragEnd?: () => void;
  onDrop?: () => void;
}) {
  const mapped = mapping ? isFieldMapped(mapping, field.name) : false;
  const mappingLabel = mapping ? getFieldMappingLabel(mapping, field.name) : null;
  const interactive = mode !== 'preview';
  const isLayoutOnly = LAYOUT_ONLY_TYPES.includes(field.field_type);

  return (
    <div
      draggable={draggable}
      onDragStart={(e) => {
        if (!draggable) return;
        e.dataTransfer.effectAllowed = 'move';
        onDragStart?.();
      }}
      onDragOver={(e) => {
        if (!draggable) return;
        e.preventDefault();
        onDragOver?.();
      }}
      onDragEnd={() => onDragEnd?.()}
      onDrop={(e) => {
        if (!draggable) return;
        e.preventDefault();
        onDrop?.();
      }}
      className={`relative ${isLayoutOnly ? '@lg:col-span-2' : field.width === 'half' ? '@lg:col-span-1' : '@lg:col-span-2'} ${
        isDropTarget ? 'rounded-lg outline-2 outline-dashed outline-brand-400 outline-offset-2' : ''
      }`}
      onClick={(e) => {
        if (!interactive) return;
        e.stopPropagation();
        onSelect();
      }}
      {...(interactive ? { role: 'button', tabIndex: 0, 'aria-pressed': selected, 'aria-label': `Edit ${field.label || field.name}`, onKeyDown: (e: React.KeyboardEvent) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onSelect(); } } } : {})}
    >
      {selected && interactive && (
        <div className="absolute -top-9 right-0 z-20 flex items-center gap-0.5 rounded-lg border border-slate-200 bg-slate-700 px-1 py-1 shadow-lg">
          {draggable && (
            <span
              title="Drag to reorder"
              className="flex cursor-grab items-center rounded p-1.5 text-white/60 active:cursor-grabbing"
            >
              <GripVertical className="h-3.5 w-3.5" />
            </span>
          )}
          {onRemove && (
            <button
              type="button"
              title="Delete" aria-label="Delete"
              onClick={(e) => {
                e.stopPropagation();
                onRemove();
              }}
              className="rounded p-1.5 text-white/80 hover:bg-white/10 hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
          {onMove && (
            <>
              <button
                type="button"
                title="Move up" aria-label="Move up"
                onClick={(e) => {
                  e.stopPropagation();
                  onMove(-1);
                }}
                className="rounded p-1.5 text-white/80 hover:bg-white/10 hover:text-white"
              >
                <ChevronUp className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                title="Move down" aria-label="Move down"
                onClick={(e) => {
                  e.stopPropagation();
                  onMove(1);
                }}
                className="rounded p-1.5 text-white/80 hover:bg-white/10 hover:text-white"
              >
                <ChevronDown className="h-3.5 w-3.5" />
              </button>
            </>
          )}
          {onDuplicate && mode === 'edit' && (
            <button
              type="button"
              title="Copy" aria-label="Copy"
              onClick={(e) => {
                e.stopPropagation();
                onDuplicate();
              }}
              className="rounded p-1.5 text-white/80 hover:bg-white/10 hover:text-white"
            >
              <Copy className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )}

      <div
        className={`rounded-lg p-3 transition-all ${
          selected && interactive
            ? 'border border-brand-500 bg-brand-50/40 ring-1 ring-brand-500'
            : interactive
              ? 'border border-transparent hover:border-slate-200 hover:bg-slate-50/50'
              : 'border border-transparent'
        } ${mapped && mode === 'mapping' ? 'ring-1 ring-emerald-200' : ''} ${
          field.field_type === 'hidden' ? 'opacity-70' : ''
        }`}
      >
        {!NO_LABEL_TYPES.includes(field.field_type) && (
          <label className="mb-1.5 block text-sm font-medium text-slate-700">
            {field.label}
            {field.required && <span className="text-red-500"> *</span>}
          </label>
        )}
        {fieldInputPreview(field)}
        {field.condition?.field && (
          <p className="mt-1.5 flex items-center gap-1 text-[10px] font-medium text-slate-600">
            <Split className="h-3 w-3" />
            Shown when <span className="font-mono">{field.condition.field}</span> {field.condition.operator.replace(/_/g, ' ')}
            {field.condition.value ? ` "${field.condition.value}"` : ''}
          </p>
        )}
        {mappingLabel && (mode === 'mapping' || mapped) && (
          <p className="mt-1.5 flex items-center gap-1 text-[10px] font-medium text-emerald-600">
            <span className="inline-block h-1.5 w-1.5 rounded-full bg-emerald-500" />
            {mappingLabel}
          </p>
        )}
        {field.help_text && <p className="mt-1 text-xs text-slate-400">{field.help_text}</p>}
      </div>
    </div>
  );
}

export function FormCanvas({
  form,
  mode,
  selectedFieldId,
  onSelectField,
  onRemoveField,
  onMoveField,
  onDuplicateField,
  onOpenMapping,
  onReorderField,
  mapping,
  htmlOverride,
}: Props) {
  const settings = form.settings as FormSettings;
  const fields = [...form.fields].sort((a, b) => a.sort_order - b.sort_order);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const theme = settings.theme ?? DEFAULT_FORM_THEME;
  const radius = radiusClass(theme.radius);
  const captcha = captchaSetup(settings as Record<string, unknown>);
  const check = captcha.provider !== 'none' && captcha.trigger !== 'suspicious' && <HumanCheck sample label={captcha.label} align={captcha.align} challenge={{ provider: captcha.provider as Challenge['provider'], question: 'What is 7 plus 4?' }} />;
  const { data: brand } = useFormBrand(form.tenant_id, form.environment);
  const permission = withConsentBox(fields, settings as Record<string, unknown>, form.schema_mapping ?? {}, brand).find((f) => f.name === CONSENT_BOX);
  const isHtmlMode = (settings.build_mode === 'html' || Boolean(htmlOverride)) && (htmlOverride ?? settings.html_content);

  const htmlContent = htmlOverride ?? settings.html_content ?? '';

  if (isHtmlMode) {
    const iframeDoc = buildHtmlFormDocument(htmlContent, {
      formTitle: form.name,
      formDescription: settings.description ?? '',
      canvasMode: mode !== 'preview',
      selectedFieldName: fields.find((f) => f.id === selectedFieldId)?.name,
      mapping,
      texts: { consentText: permission?.placeholder, consentDetails: permission?.help_text, policy: brand?.policy_text ?? '', privacyText: settings.privacy?.notice_text, privacyUrl: settings.privacy?.notice_url || brand?.policy_url },
    });

    return (
      <div
        className="flex min-h-[420px] items-start justify-center pt-8"
        onClick={() => mode !== 'preview' && onSelectField(null)}
      >
        <div className="w-full max-w-2xl overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
          {fields.length === 0 && mode !== 'preview' && (
            <div className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-800">
              No fields detected. Add <code className="rounded bg-amber-100 px-1">name</code> attributes to your HTML inputs, then save.
            </div>
          )}
          <HtmlFormIframe title="Form canvas" srcDoc={iframeDoc} seamless slot={check && <div className="pointer-events-none pb-4">{check}</div>} onSelectField={(name) => onSelectField(fields.find((f) => f.name === name)?.id ?? null)} />
        </div>
      </div>
    );
  }

  return (
    <div
      className="flex min-h-[420px] items-start justify-center pt-8"
      onClick={() => mode !== 'preview' && onSelectField(null)}
    >
      <div
        className={`w-full max-w-2xl border border-slate-200 bg-white shadow-sm ${radius}`}
        onClick={(e) => e.stopPropagation()}
      >
        <FormBanner banner={settings.banner} formName={form.name} preset={theme.preset} />
        <div className="p-6">
          {!settings.banner?.enabled && (
            <>
              <h2 className="text-xl font-semibold text-slate-900">{form.name}</h2>
              {settings.description && (
                <p className="mt-1 text-sm text-slate-500">{settings.description}</p>
              )}
            </>
          )}

          {fields.length === 0 ? (
            <div className="flex h-48 flex-col items-center justify-center rounded-xl border-2 border-dashed border-slate-200 text-center text-sm text-slate-500">
              No questions yet. Add one from the left.
            </div>
          ) : (
            <div className={`@container ${!settings.banner?.enabled ? 'mt-6' : ''}`}><div className="grid gap-3 @lg:grid-cols-2">
              {fields.map((field) => (
                <CanvasField
                  key={field.id}
                  field={field}
                  selected={selectedFieldId === field.id}
                  mode={mode}
                  mapping={mapping}
                  onSelect={() => onSelectField(field.id)}
                  onRemove={mode === 'edit' && onRemoveField ? () => onRemoveField(field.id) : undefined}
                  onMove={
                    mode === 'edit' && onMoveField
                      ? (dir) => onMoveField(field.id, dir)
                      : undefined
                  }
                  onDuplicate={
                    mode === 'edit' && onDuplicateField
                      ? () => onDuplicateField(field.id)
                      : undefined
                  }
                  onOpenMapping={
                    onOpenMapping ? () => onOpenMapping(field.id) : undefined
                  }
                  draggable={mode === 'edit' && Boolean(onReorderField)}
                  isDropTarget={overId === field.id && draggingId !== field.id}
                  onDragStart={() => setDraggingId(field.id)}
                  onDragOver={() => draggingId && draggingId !== field.id && setOverId(field.id)}
                  onDragEnd={() => {
                    setDraggingId(null);
                    setOverId(null);
                  }}
                  onDrop={() => {
                    if (draggingId && draggingId !== field.id) onReorderField?.(draggingId, field.id);
                    setDraggingId(null);
                    setOverId(null);
                  }}
                />
              ))}
            </div></div>
          )}

          {captcha.provider !== 'none' && fields.length > 0 && (
            <div className="mt-4 px-3">
              {captcha.trigger === 'suspicious' ? <p className="text-xs text-slate-500">The human check appears here only when a visitor behaves like a robot.</p>
                : check}
            </div>
          )}
          {settings.privacy?.notice_url && <p className="mt-3 px-3 text-xs text-slate-600">{settings.privacy.notice_text} <span className="font-medium underline">Privacy notice</span></p>}

          {permission && (
            <p className="mt-4 flex items-start gap-2.5 px-3 text-sm text-slate-700" title="Change it under Settings, Consent and lists">
              <span aria-hidden className="mt-0.5 h-4 w-4 shrink-0 rounded border border-slate-400 bg-white" />
              <span className="min-w-0 break-words">{permission.placeholder} <span className="font-medium underline">Read more</span></span>
            </p>
          )}

          {fields.length > 0 && (
            <button
              type="button"
              disabled
              className={`mt-4 w-full rounded-lg px-4 py-2.5 text-sm font-medium text-white ${FORM_THEME_PRESETS[theme.preset].button}`}
            >
              {settings.submit_label ?? 'Submit'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
