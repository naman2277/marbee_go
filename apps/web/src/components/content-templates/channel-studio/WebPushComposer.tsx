import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import type { WebPushContent } from '@/lib/content-templates';
import { PUSH_LIMITS, pushTtlHours } from '@/lib/template-checks';
import {
  AddButton,
  CharMeter,
  Field,
  StudioSection,
  TextInput,
  Toggle,
  VariableTextArea,
} from './studio-ui';

type Props = {
  content: WebPushContent;
  onChange: (next: WebPushContent) => void;
};

const TITLE_MAX = PUSH_LIMITS.title;
const BODY_MAX = PUSH_LIMITS.body;

export function WebPushComposer({ content, onChange }: Props) {
  const patch = (p: Partial<WebPushContent>) => onChange({ ...content, ...p });
  const actions = content.actions ?? [];
  // Typed freely, corrected when the field is left.
  const [ttl, setTtl] = useState<string | null>(null);

  return (
    <div className="space-y-4">
      <StudioSection title="Content" description="Titles over ~50 chars get truncated on most desktops.">
        <Field label="Title" hint={`${(content.title ?? '').length}/${TITLE_MAX}`}>
          <TextInput
            value={content.title ?? ''}
            maxLength={TITLE_MAX}
            onChange={(e) => patch({ title: e.target.value })}
            placeholder="Flash sale — 3 hours left"
          />
        </Field>
        <Field label="Body">
          <VariableTextArea value={content.body ?? ''} onChange={(v) => patch({ body: v })} placeholder="Hi {{first_name}}, your cart is waiting…" rows={3} maxLength={BODY_MAX} />
          <CharMeter value={(content.body ?? '').length} max={BODY_MAX} warnAt={120} />
        </Field>
        <Field label="Landing URL">
          <TextInput value={content.action_url ?? ''} onChange={(e) => patch({ action_url: e.target.value })} placeholder="https://…" />
        </Field>
      </StudioSection>

      <StudioSection title="Imagery" description="Icon shows everywhere; hero image only on Chrome desktop & Android.">
        <Field label="Icon URL" hint="192×192">
          <TextInput value={content.icon_url ?? ''} onChange={(e) => patch({ icon_url: e.target.value })} placeholder="https://…/icon.png" />
        </Field>
        <Field label="Hero image URL" hint="optional, 360×180">
          <TextInput value={content.image_url ?? ''} onChange={(e) => patch({ image_url: e.target.value })} placeholder="https://…/hero.jpg" />
        </Field>
        <Field label="Badge URL" hint="monochrome, Android">
          <TextInput value={content.badge_url ?? ''} onChange={(e) => patch({ badge_url: e.target.value })} placeholder="https://…/badge.png" />
        </Field>
      </StudioSection>

      <StudioSection
        title="Action buttons"
        description="Up to 2. Rendered on Chrome desktop and Android."
        right={<span className="text-[11px] font-semibold text-slate-500">{actions.length}/2</span>}
      >
        {actions.map((a, i) => (
          <div key={i} className="rounded-lg border border-slate-200 bg-slate-50/60 p-2.5">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-600">Button {i + 1}</span>
              <button
                type="button"
                onClick={() => patch({ actions: actions.filter((_, x) => x !== i) })}
                aria-label={`Remove button ${i + 1}`}
                className="rounded-lg p-1 text-red-500 transition hover:bg-red-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <TextInput
                value={a.title ?? ''}
                maxLength={20}
                onChange={(e) => patch({ actions: actions.map((x, y) => (y === i ? { ...x, title: e.target.value } : x)) })}
                placeholder="Label"
              />
              <TextInput
                value={a.url ?? ''}
                onChange={(e) => patch({ actions: actions.map((x, y) => (y === i ? { ...x, url: e.target.value } : x)) })}
                placeholder="https://…"
              />
            </div>
          </div>
        ))}
        {actions.length < 2 && (
          <AddButton
            onClick={() => patch({ actions: [...actions, { action: ['a1', 'a2'].find((x) => !actions.some((a) => a.action === x)) ?? 'a1', title: '', url: '' }] })}
            label="Add button"
          />
        )}
      </StudioSection>

      <StudioSection title="Delivery behaviour">
        <Toggle
          checked={Boolean(content.require_interaction)}
          onChange={(v) => patch({ require_interaction: v })}
          label="Require interaction"
          description="Notification stays on screen until the user dismisses it."
        />
        <Field label="Time to live (hours)" hint="drop if undelivered after">
          <TextInput
            type="number"
            min={PUSH_LIMITS.ttlMin}
            max={PUSH_LIMITS.ttlMax}
            value={ttl ?? String(content.ttl_hours ?? 24)}
            onChange={(e) => {
              setTtl(e.target.value);
              if (e.target.value) patch({ ttl_hours: pushTtlHours(e.target.value) });
            }}
            onBlur={() => setTtl(null)}
          />
        </Field>
      </StudioSection>
    </div>
  );
}
