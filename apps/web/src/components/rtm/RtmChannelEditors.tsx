// RTM template studio → content editor + device preview for every channel (D-045). Web Push is live; Email, SMS,
// WhatsApp, RCS and App Push are designed and approved here now and send once their adapters ship. Field names
// match the engine's channel specs (@rtm-engine/channels.ts) exactly: the server renders what is edited here.
import { Bell, Plus, Trash2 } from 'lucide-react';
import { WebPushPreview } from '@/components/content-templates/channel-studio/WebPushPreview';
import { SmsPreview } from '@/components/content-templates/channel-studio/SmsPreview';
import { WhatsAppPreview } from '@/components/content-templates/channel-studio/WhatsAppPreview';
import { RcsPreview } from '@/components/content-templates/channel-studio/RcsPreview';
import { PhoneFrame } from '@/components/content-templates/channel-studio/device-frames';
import { StudioSection } from '@/components/content-templates/channel-studio/studio-ui';
import type { RenderContext } from '@rtm-engine/personalize.ts';
import type { Channel } from '@/lib/rtm-console';
import { cn } from '@/lib/utils';
import { EmailBodyEditor } from './RtmEmailBodyEditor';
import { ShowIfEditor, VarField, input, type Cond, type SampleField } from './RtmTemplateFields';

type Content = Record<string, unknown>;
type EditorProps = {
  channel: Channel; content: Content; onChange: (k: string, v: unknown) => void;
  fields: SampleField[]; ctx: RenderContext;
  /** WhatsApp: Meta-approved body text with {{1}}… placeholders, kept in settings for the preview only. */
  waBody: string; onWaBody: (v: string) => void;
};

const str = (c: Content, k: string) => (typeof c[k] === 'string' ? (c[k] as string) : '');
const arr = <T,>(v: unknown) => (Array.isArray(v) ? v : []) as T[];
const showIfOf = (c: Content) => ((c.show_if && typeof c.show_if === 'object' ? c.show_if : {}) as Record<string, Cond>);

export function ContentEditor({ channel, content, onChange, fields, ctx, waBody, onWaBody }: EditorProps) {
  const vf = (k: string, label: string, o: { area?: boolean; max?: number; hint?: string; mono?: boolean; placeholder?: string } = {}) =>
    <VarField label={label} value={str(content, k)} onChange={(v) => onChange(k, v)} fields={fields} ctx={ctx} {...o} />;
  // Fixed identifiers (not personalised): a plain input.
  const plain = (k: string, label: string, o: { placeholder?: string; max?: number } = {}) => (
    <label className="block space-y-1">
      <span className="text-[11px] font-bold text-slate-700">{label}</span>
      <input className={cn(input, 'font-mono')} value={str(content, k)} maxLength={o.max} placeholder={o.placeholder} onChange={(e) => onChange(k, e.target.value)} aria-label={label} />
    </label>
  );
  const blockIf = (k: string, what: string) => {
    const map = showIfOf(content);
    return (
      <ShowIfEditor what={what} value={map[k]} fields={fields} ctx={ctx}
        onChange={(c) => { const next = { ...map }; if (c) next[k] = c; else delete next[k]; onChange('show_if', Object.keys(next).length ? next : undefined); }} />
    );
  };

  if (channel === 'web_push') {
    const actions = arr<{ title?: string; url?: string; show_if?: Cond }>(content.actions);
    const setAction = (i: number, p: Partial<{ title: string; url: string; show_if: Cond | undefined }>) => onChange('actions', actions.map((a, j) => (j === i ? { ...a, ...p } : a)));
    return (
      <>
        <StudioSection title="Message" description="What the notification says.">
          {vf('title', 'Title', { max: 120, placeholder: 'Booking confirmed: {{flightNumber}}' })}
          {vf('body', 'Message', { area: true, max: 400, placeholder: 'Hi {{customerName | default:"there"}}, your PNR is {{bookingReference}}.' })}
        </StudioSection>
        <StudioSection title="On click" description="https only. Fields inside a link are URL-encoded automatically.">
          {vf('click_url', 'Link when clicked', { mono: true, placeholder: 'https://www.example.com/booking/{{bookingReference}}' })}
        </StudioSection>
        <StudioSection title="Buttons" description="Up to 2. Each can be shown only for some events.">
          {actions.map((a, i) => (
            <div key={i} className="space-y-2 rounded-2xl border border-slate-200 bg-white p-3">
              <div className="flex items-center justify-between"><p className="text-[11px] font-bold text-slate-700">Button {i + 1}</p>
                <button type="button" aria-label={`Remove button ${i + 1}`} className="rounded p-1 text-slate-400 hover:text-red-600" onClick={() => onChange('actions', actions.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></button></div>
              <VarField label="Text" value={a.title ?? ''} onChange={(v) => setAction(i, { title: v })} fields={fields} ctx={ctx} max={40} />
              <VarField label="Link" value={a.url ?? ''} onChange={(v) => setAction(i, { url: v })} fields={fields} ctx={ctx} mono placeholder="https://…" />
              <ShowIfEditor what="this button" value={a.show_if} fields={fields} ctx={ctx} onChange={(c) => setAction(i, { show_if: c })} />
            </div>
          ))}
          {actions.length < 2 && <AddBtn onClick={() => onChange('actions', [...actions, { title: '', url: '' }])}>Add button</AddBtn>}
        </StudioSection>
        <StudioSection title="Media" description="Optional https images.">
          {vf('icon_url', 'Icon URL', { mono: true })}{blockIf('icon_url', 'the icon')}
          {vf('image_url', 'Large image URL', { mono: true })}{blockIf('image_url', 'the image')}
        </StudioSection>
      </>
    );
  }

  if (channel === 'email') {
    return (
      <>
        <StudioSection title="Inbox" description="What people see before they open it.">
          {vf('from_name', 'From name', { placeholder: 'IndiGo Bookings' })}
          {vf('subject', 'Subject', { max: 200 })}
          {vf('preheader', 'Preview text', { max: 200, hint: 'Shown after the subject in the inbox.' })}
        </StudioSection>
        <StudioSection title="Body" description="Design visually or in HTML. Fields and conditions work in both; inserted values are HTML-escaped.">
          <EmailBodyEditor html={str(content, 'html')} text={str(content, 'text')} onHtml={(v) => onChange('html', v)} onText={(v) => onChange('text', v)} fields={fields} ctx={ctx} />
        </StudioSection>
      </>
    );
  }

  if (channel === 'sms') {
    return (
      <StudioSection title="SMS" description="India: the text must match your DLT-registered template.">
        {vf('body', 'Message', { area: true, max: 1000 })}
        <div className="grid grid-cols-2 gap-3">
          {plain('sender_id', 'Sender ID', { max: 11, placeholder: 'INDIGO' })}
          {plain('dlt_template_id', 'DLT template ID')}
        </div>
      </StudioSection>
    );
  }

  if (channel === 'whatsapp') {
    const wv = arr<string>(content.variables);
    const bv = arr<string>(content.button_variables);
    const slots = Math.max(0, ...[...waBody.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1])));
    return (
      <>
        <StudioSection title="Meta template" description="WhatsApp only sends templates Meta has approved. Name them here and fill their variables from the payload.">
          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2">{plain('template_name', 'Approved template name', { placeholder: 'flight_cancelled' })}</div>
            {plain('language', 'Language', { placeholder: 'en', max: 15 })}
          </div>
          <label className="block space-y-1">
            <span className="text-[11px] font-bold text-slate-700">Template text as approved by Meta <span className="font-normal text-slate-400">(for the preview)</span></span>
            <textarea className={cn(input, 'min-h-[70px]')} value={waBody} onChange={(e) => onWaBody(e.target.value)} placeholder="Hi {{1}}, your flight {{2}} is cancelled." aria-label="Approved template text" />
          </label>
        </StudioSection>
        <StudioSection title="Variables" description={slots ? `The template has ${slots} variable${slots === 1 ? '' : 's'}.` : 'In the order Meta numbers them.'}>
          {wv.map((v, i) => (
            <div key={i} className="flex items-start gap-2">
              <span className="w-10 pt-6 font-mono text-[11px] text-slate-500">{`{{${i + 1}}}`}</span>
              <div className="min-w-0 flex-1"><VarField label={`Variable ${i + 1}`} value={v} onChange={(x) => onChange('variables', wv.map((y, j) => (j === i ? x : y)))} fields={fields} ctx={ctx} mono /></div>
              <button type="button" aria-label={`Remove variable ${i + 1}`} className="mt-6 rounded p-1 text-slate-400 hover:text-red-600" onClick={() => onChange('variables', wv.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></button>
            </div>
          ))}
          {wv.length < 20 && <AddBtn onClick={() => onChange('variables', [...wv, ''])}>Add variable</AddBtn>}
          {slots > wv.length && <p className="text-[11px] text-amber-700">The template text uses {slots} variables but only {wv.length} are filled.</p>}
        </StudioSection>
        <StudioSection title="Header image & button links" description="Optional: only if the Meta template has a media header or a dynamic URL button.">
          {vf('header_media_url', 'Header image URL', { mono: true })}{blockIf('header_media_url', 'the header image')}
          {bv.map((v, i) => (
            <div key={i} className="flex items-start gap-2">
              <div className="min-w-0 flex-1"><VarField label={`Button ${i + 1} URL suffix`} value={v} onChange={(x) => onChange('button_variables', bv.map((y, j) => (j === i ? x : y)))} fields={fields} ctx={ctx} mono /></div>
              <button type="button" aria-label={`Remove button ${i + 1}`} className="mt-6 rounded p-1 text-slate-400 hover:text-red-600" onClick={() => onChange('button_variables', bv.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></button>
            </div>
          ))}
          {bv.length < 2 && <AddBtn onClick={() => onChange('button_variables', [...bv, ''])}>Add button URL suffix</AddBtn>}
        </StudioSection>
      </>
    );
  }

  if (channel === 'rcs') {
    const chips = arr<{ type?: 'reply' | 'url'; text?: string; url?: string; show_if?: Cond }>(content.suggestions);
    const setChip = (i: number, p: Partial<{ type: 'reply' | 'url'; text: string; url: string; show_if: Cond | undefined }>) => onChange('suggestions', chips.map((c, j) => (j === i ? { ...c, ...p } : c)));
    const format = content.format === 'text' ? 'text' : 'rich_card';
    return (
      <>
        <StudioSection title="Format">
          <div className="grid grid-cols-2 gap-2">
            {([['rich_card', 'Rich card', 'Image, title, text and chips'], ['text', 'Text', 'A plain message with chips']] as const).map(([k, l, d]) => (
              <button key={k} type="button" onClick={() => onChange('format', k)} aria-pressed={format === k}
                className={cn('rounded-xl border p-2 text-left', format === k ? 'border-brand-400 bg-brand-50' : 'border-slate-200 bg-white hover:border-slate-300')}>
                <p className="text-xs font-bold text-slate-800">{l}</p><p className="text-[10px] text-slate-500">{d}</p></button>
            ))}
          </div>
        </StudioSection>
        <StudioSection title="Message">
          {format === 'rich_card' && vf('title', 'Title', { max: 200 })}
          {vf('description', format === 'rich_card' ? 'Description' : 'Message', { area: true, max: 2000 })}
          {format === 'rich_card' && <>{vf('media_url', 'Image URL', { mono: true })}{blockIf('media_url', 'the image')}</>}
        </StudioSection>
        <StudioSection title="Suggestion chips" description="Up to 4. Each can be shown only for some events.">
          {chips.map((c, i) => (
            <div key={i} className="space-y-2 rounded-2xl border border-slate-200 bg-white p-3">
              <div className="flex items-center justify-between gap-2">
                <select className={cn(input, 'w-auto')} value={c.type ?? 'reply'} onChange={(e) => setChip(i, { type: e.target.value as 'reply' | 'url' })} aria-label={`Chip ${i + 1} type`}>
                  <option value="reply">Quick reply</option><option value="url">Open link</option>
                </select>
                <button type="button" aria-label={`Remove chip ${i + 1}`} className="rounded p-1 text-slate-400 hover:text-red-600" onClick={() => onChange('suggestions', chips.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></button>
              </div>
              <VarField label="Text" value={c.text ?? ''} onChange={(v) => setChip(i, { text: v })} fields={fields} ctx={ctx} max={25} />
              {c.type === 'url' && <VarField label="Link" value={c.url ?? ''} onChange={(v) => setChip(i, { url: v })} fields={fields} ctx={ctx} mono placeholder="https://…" />}
              <ShowIfEditor what="this chip" value={c.show_if} fields={fields} ctx={ctx} onChange={(x) => setChip(i, { show_if: x })} />
            </div>
          ))}
          {chips.length < 4 && <AddBtn onClick={() => onChange('suggestions', [...chips, { type: 'reply', text: '' }])}>Add chip</AddBtn>}
        </StudioSection>
        <StudioSection title="Fallback" description="Sent as SMS when the phone cannot receive RCS.">
          {vf('fallback_text', 'Fallback SMS text', { area: true, max: 1000 })}
        </StudioSection>
      </>
    );
  }

  // app_push
  return (
    <>
      <StudioSection title="Notification">
        {vf('title', 'Title', { max: 65 })}
        {vf('body', 'Message', { area: true, max: 240 })}
      </StudioSection>
      <StudioSection title="On tap & media">
        {vf('deep_link', 'Deep link', { mono: true, placeholder: 'myapp://booking/{{bookingReference}}' })}
        {vf('image_url', 'Image URL', { mono: true })}{blockIf('image_url', 'the image')}
      </StudioSection>
    </>
  );
}

function AddBtn({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return <button type="button" onClick={onClick} className="inline-flex items-center gap-1 text-[11px] font-bold text-brand-700"><Plus className="h-3.5 w-3.5" />{children}</button>;
}

// ---------------------------------------------------------------------------------------------- previews

const s = (r: Content, k: string) => String(r[k] ?? '');

/** Device preview of RENDERED content (personalised by the engine, hidden blocks already removed). */
export function ChannelPreview({ channel, rendered, surface, waBody }: { channel: Channel; rendered: Content; surface: 'desktop' | 'android'; waBody: string }) {
  if (channel === 'web_push') {
    return <WebPushPreview surface={surface} siteName="your website" content={{ title: s(rendered, 'title'), body: s(rendered, 'body'),
      icon_url: s(rendered, 'icon_url') || undefined, image_url: s(rendered, 'image_url') || undefined,
      action_url: s(rendered, 'click_url'), actions: arr<{ title?: string; url?: string }>(rendered.actions) }} />;
  }
  if (channel === 'sms') return <SmsPreview content={{ message: s(rendered, 'body') }} senderId={s(rendered, 'sender_id') || 'MARBEE'} />;
  if (channel === 'whatsapp') {
    const vars = arr<string>(rendered.variables);
    const body = waBody
      ? waBody.replace(/\{\{(\d+)\}\}/g, (_m, n) => vars[Number(n) - 1] ?? `[variable ${n} not set]`)
      : vars.length ? vars.map((v, i) => `${i + 1}. ${v}`).join('\n') : 'Paste the approved template text to preview it.';
    return <WhatsAppPreview content={{ body, header: s(rendered, 'header_media_url') ? { format: 'IMAGE', media_url: s(rendered, 'header_media_url') } : undefined }} />;
  }
  if (channel === 'rcs') {
    const chips = arr<{ type?: string; text?: string; url?: string }>(rendered.suggestions)
      .map((c) => ({ type: c.type === 'url' ? 'open_url' : 'reply', text: c.text ?? '', url: c.url }));
    return <RcsPreview content={{ format: s(rendered, 'format') || 'rich_card', title: s(rendered, 'title'), description: s(rendered, 'description'),
      media: s(rendered, 'media_url') ? { url: s(rendered, 'media_url') } : undefined, suggestions: chips }} />;
  }
  if (channel === 'email') return <EmailPreview r={rendered} />;
  return <AppPushPreview r={rendered} />;
}

function EmailPreview({ r }: { r: Content }) {
  return (
    <div className="w-full max-w-xl overflow-hidden rounded-xl border border-slate-200 bg-white shadow-lg">
      <div className="space-y-0.5 border-b border-slate-100 bg-slate-50 px-4 py-3">
        <p className="text-[11px] text-slate-500"><b className="text-slate-700">{s(r, 'from_name') || 'Your brand'}</b> &lt;noreply@…&gt;</p>
        <p className="text-sm font-bold text-slate-900">{s(r, 'subject') || '(no subject)'}</p>
        {s(r, 'preheader') && <p className="truncate text-[11px] text-slate-500">{s(r, 'preheader')}</p>}
      </div>
      {/* sandbox="" = no scripts, no forms, no navigation: the HTML is only drawn. */}
      <iframe title="Email body preview" sandbox="" srcDoc={`<!doctype html><meta charset="utf-8"><style>body{font:14px/1.5 system-ui,sans-serif;color:#0f172a;margin:16px}img{max-width:100%}</style>${s(r, 'html')}`}
        className="h-[380px] w-full border-0" />
    </div>
  );
}

function AppPushPreview({ r }: { r: Content }) {
  return (
    <PhoneFrame variant="ios" statusColor="#1e293b">
      <div className="min-h-[470px] bg-gradient-to-b from-slate-700 to-slate-900 px-3 pt-10">
        <p className="text-center text-5xl font-light tabular-nums text-white">9:41</p>
        <p className="mb-6 text-center text-xs text-white/70">Tuesday, 15 December</p>
        <div className="rounded-2xl bg-white/85 p-3 shadow-lg backdrop-blur">
          <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-slate-500"><span className="flex h-4 w-4 items-center justify-center rounded bg-brand-600 text-white"><Bell className="h-2.5 w-2.5" /></span>Your app · now</div>
          <p className="mt-1 text-[13px] font-bold text-slate-900">{s(r, 'title')}</p>
          <p className="text-[12px] leading-snug text-slate-700">{s(r, 'body')}</p>
          {s(r, 'image_url') && <img src={s(r, 'image_url')} alt="" className="mt-2 max-h-32 w-full rounded-lg object-cover" referrerPolicy="no-referrer" />}
          {s(r, 'deep_link') && <p className="mt-1 truncate font-mono text-[9px] text-slate-400">→ {s(r, 'deep_link')}</p>}
        </div>
      </div>
    </PhoneFrame>
  );
}
