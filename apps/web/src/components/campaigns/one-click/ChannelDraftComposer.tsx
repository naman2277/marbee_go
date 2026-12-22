// Email, WhatsApp, SMS and RCS composer for 1-Click Campaign. Same layout as the Web Push composer
// (WebPushBroadcasts). These channels have no bulk sending on the server yet, so it saves drafts
// and never offers a Send button.
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, Save, Send, Users, X } from 'lucide-react';
import { Button, Card } from '@/components/ui';
import { RcsComposer } from '@/components/content-templates/channel-studio/RcsComposer';
import { RcsPreview } from '@/components/content-templates/channel-studio/RcsPreview';
import { SmsComposer } from '@/components/content-templates/channel-studio/SmsComposer';
import { SmsPreview } from '@/components/content-templates/channel-studio/SmsPreview';
import { WhatsAppComposer } from '@/components/content-templates/channel-studio/WhatsAppComposer';
import { WhatsAppPreview } from '@/components/content-templates/channel-studio/WhatsAppPreview';
import { fetchAudiences } from '@/lib/audiences';
import {
  channelLabel, emptyContentForChannel, fetchContentTemplates,
  type EmailContent, type RcsContent, type SmsContent, type TemplateContent, type WhatsAppContent,
} from '@/lib/content-templates';
import {
  applyEmailEdits, draftProblems, emailTexts, plainEmailHtml, saveDraft,
  type DraftAudience, type DraftChannel, type DraftRow,
} from '@/lib/one-click-campaigns';

const inputClass = 'mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm';
const pill = (on: boolean) => `rounded-lg border px-3 py-1.5 text-xs font-semibold ${on ? 'border-brand-600 bg-brand-50 text-brand-700' : 'border-slate-200 text-slate-600'}`;

/** ISO time → the value a datetime-local input expects, in the marketer's own time zone. */
const toLocalInput = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};

export function ChannelDraftComposer({ tenantId, environment, channel, draft, folderPath, onDone }: {
  tenantId: string; environment: string; channel: DraftChannel; draft: DraftRow | null; folderPath: string; onDone: () => void;
}) {
  const qc = useQueryClient();
  const label = channelLabel(channel);
  const [name, setName] = useState(draft?.name ?? '');
  const [content, setContent] = useState<TemplateContent>(draft?.content ?? emptyContentForChannel(channel));
  // Remounts the email editor when a template replaces its text.
  const [templateKey, setTemplateKey] = useState(0);
  const [kind, setKind] = useState<DraftAudience['kind']>(draft?.audience.kind ?? 'all');
  const [audienceId, setAudienceId] = useState(draft?.audience.kind === 'audience' ? draft.audience.audienceId : '');
  const [when, setWhen] = useState<'now' | 'later'>(draft?.planned_at ? 'later' : 'now');
  const [at, setAt] = useState(toLocalInput(draft?.planned_at ?? null));

  const templates = useQuery({ queryKey: ['content-templates', tenantId, environment], queryFn: () => fetchContentTemplates(tenantId, environment) });
  const mine = (templates.data ?? []).filter((t) => t.channel === channel);
  const audiences = useQuery({ queryKey: ['audiences', tenantId, environment], queryFn: () => fetchAudiences(tenantId, environment), enabled: kind === 'audience' });
  const savedAudience = draft?.audience.kind === 'audience' ? draft.audience : null;
  const audienceName = (audiences.data ?? []).find((a) => a.id === audienceId)?.name
    ?? (savedAudience?.audienceId === audienceId ? savedAudience.audienceName : '');
  const savedAudienceGone = Boolean(savedAudience && savedAudience.audienceId === audienceId && audiences.data && !audiences.data.some((a) => a.id === audienceId));

  const blockers = [
    !name.trim() && 'Give the campaign a name',
    kind === 'audience' && !audienceId && 'Pick an audience',
    when === 'later' && !at && 'Pick a date and time',
  ].filter(Boolean) as string[];
  const later = draftProblems(channel, content);

  const save = useMutation({
    mutationFn: () => saveDraft({
      id: draft?.id ?? null, tenantId, environment, channel, name: name.trim(), content,
      audience: kind === 'audience' ? { kind, audienceId, audienceName } : { kind: 'all' },
      plannedAt: when === 'later' && at ? new Date(at).toISOString() : null,
      folderPath,
    }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['one-click-drafts', tenantId, environment] }); onDone(); },
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-bold text-slate-900">{draft ? 'Edit' : 'New'} {label} campaign</h3>
          <p className="text-[11px] text-slate-500">Saved in folder: {folderPath === '/' ? 'All (top level)' : folderPath.slice(1)}</p>
        </div>
        <Button variant="ghost" size="sm" onClick={onDone}><X className="mr-1 h-3.5 w-3.5" /> Close</Button>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_356px]">
        <div className="min-w-0 space-y-4">
          <Card className="space-y-3 p-4">
            <label className="block text-xs font-semibold text-slate-700">
              Name (internal)
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder="e.g. Diwali flash sale" className={inputClass} />
            </label>
            {mine.length > 0 && (
              <label className="block text-xs font-semibold text-slate-700">
                Start from a template
                <select className={inputClass} defaultValue="" onChange={(e) => {
                  const t = mine.find((x) => x.id === e.target.value);
                  if (!t) return;
                  setContent(channel === 'email' ? emailOnly(t.content as EmailContent) : t.content);
                  setTemplateKey((k) => k + 1);
                }}>
                  <option value="">— write it here —</option>
                  {mine.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              </label>
            )}
            {templates.data && mine.length === 0 && <p className="text-[11px] text-slate-500">No {label} templates yet. Write the message here, or create one in Content › Templates.</p>}
            {channel === 'email' && <EmailQuickEdit key={templateKey} content={content as EmailContent} onChange={setContent} />}
            {channel === 'sms' && <SmsComposer content={content as SmsContent} onChange={setContent} />}
            {channel === 'whatsapp' && <WhatsAppComposer content={content as WhatsAppContent} onChange={setContent} />}
            {channel === 'rcs' && <RcsComposer content={content as RcsContent} onChange={setContent} />}
          </Card>

          <Card className="space-y-3 p-4">
            <p className="flex items-center gap-1.5 text-xs font-bold text-slate-900"><Users className="h-3.5 w-3.5" /> Who</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" aria-pressed={kind === 'all'} onClick={() => setKind('all')} className={pill(kind === 'all')}>Everyone opted in</button>
              <button type="button" aria-pressed={kind === 'audience'} onClick={() => setKind('audience')} className={pill(kind === 'audience')}>Marbee audience</button>
            </div>
            {kind === 'audience' && (
              <div className="rounded-lg bg-slate-50 p-3">
                <select value={audienceId} onChange={(e) => setAudienceId(e.target.value)} aria-label="Audience" className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm">
                  <option value="">Pick an audience…</option>
                  {savedAudienceGone && savedAudience && <option value={savedAudience.audienceId}>{savedAudience.audienceName} (deleted)</option>}
                  {(audiences.data ?? []).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
                {audiences.error && <p className="mt-1 text-[11px] text-red-700">{(audiences.error as Error).message}</p>}
              </div>
            )}
            <p className="rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-500">The number of people reached will show here once {label} sending is available.</p>
          </Card>

          <Card className="space-y-3 p-4">
            <p className="flex items-center gap-1.5 text-xs font-bold text-slate-900"><CalendarClock className="h-3.5 w-3.5" /> When</p>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" aria-pressed={when === 'now'} onClick={() => setWhen('now')} className={pill(when === 'now')}>Send now</button>
              <button type="button" aria-pressed={when === 'later'} onClick={() => setWhen('later')} className={pill(when === 'later')}>Schedule</button>
              {when === 'later' && (
                <input type="datetime-local" aria-label="Planned date and time" value={at} onChange={(e) => setAt(e.target.value)} className="rounded-lg border border-slate-200 px-2 py-1.5 text-sm" />
              )}
            </div>
            <p className="text-[11px] text-slate-500">Saved with the draft. Nothing is sent automatically.</p>
          </Card>
        </div>

        <div className="min-w-0 space-y-3">
          <Card className="p-4">
            <p className="mb-2 text-xs font-bold text-slate-900">Preview</p>
            {channel === 'email' && <EmailPreview content={content as EmailContent} />}
            {channel === 'sms' && <SmsPreview content={content as SmsContent} />}
            {channel === 'whatsapp' && <WhatsAppPreview content={content as WhatsAppContent} />}
            {channel === 'rcs' && <RcsPreview content={content as RcsContent} />}
          </Card>
          <Card className="space-y-2 p-4">
            <p className="text-xs font-bold text-slate-900">Send a test</p>
            <Button variant="secondary" size="sm" className="w-full" disabled><Send className="mr-1.5 h-3.5 w-3.5" /> Send test</Button>
          </Card>
          <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
            {label} campaigns can’t be sent from Marbee yet. Save this as a draft and send it when {label} is available.
          </p>
          {save.error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{(save.error as Error).message}</p>}
          {[...blockers, ...later].length > 0 && (
            <ul className="list-disc pl-5 text-[11px] text-slate-500">
              {blockers.map((p) => <li key={p}>{p}</li>)}
              {later.map((p) => <li key={p}>{p} (before sending)</li>)}
            </ul>
          )}
          <Button className="w-full" disabled={blockers.length > 0 || save.isPending} onClick={() => save.mutate()}>
            <Save className="mr-1.5 h-4 w-4" /> {save.isPending ? 'Saving…' : 'Save draft'}
          </Button>
        </div>
      </div>
    </div>
  );
}

/** Keeps what a send needs; the studio's block tree would no longer match text edited here. */
function emailOnly(c: EmailContent): EmailContent {
  const html = c.html_body ?? '';
  // A blank template (no text, no pictures) opens the plain message box instead of an empty design.
  const blank = !/<img\b/i.test(html) && emailTexts(html).length === 0;
  return { subject: c.subject ?? '', preheader: c.preheader ?? '', html_body: blank ? '' : html, from_name: c.from_name, from_email: c.from_email, reply_to: c.reply_to };
}

function EmailQuickEdit({ content, onChange }: { content: EmailContent; onChange: (c: EmailContent) => void }) {
  // Edits apply to the email as it was opened, so clearing one text never shifts the others.
  const [base] = useState(content.html_body ?? '');
  const [edits, setEdits] = useState<Record<number, string>>({});
  const [plain, setPlain] = useState('');
  const texts = useMemo(() => (base ? emailTexts(base) : []), [base]);

  return (
    <div className="space-y-3">
      <label className="block text-xs font-semibold text-slate-700">
        Subject
        <input value={content.subject ?? ''} maxLength={200} onChange={(e) => onChange({ ...content, subject: e.target.value })} placeholder="Your 40% off is waiting" className={inputClass} />
      </label>
      <label className="block text-xs font-semibold text-slate-700">
        Preview text
        <input value={content.preheader ?? ''} maxLength={200} onChange={(e) => onChange({ ...content, preheader: e.target.value })} placeholder="Two days only" className={inputClass} />
      </label>
      {base ? (
        <fieldset className="space-y-2">
          <legend className="text-xs font-semibold text-slate-700">Text in this email</legend>
          <p className="text-[11px] text-slate-500">Change the wording here. For the design, images or links, edit the template.</p>
          {texts.map((t, i) => {
            const value = edits[i] ?? t;
            return (
              <textarea key={i} aria-label={`Text ${i + 1}`} value={value} rows={value.length > 90 ? 3 : 1}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                onChange={(e) => {
                  const next = { ...edits, [i]: e.target.value };
                  setEdits(next);
                  onChange({ ...content, html_body: applyEmailEdits(base, next) });
                }} />
            );
          })}
        </fieldset>
      ) : (
        <label className="block text-xs font-semibold text-slate-700">
          Message
          <textarea value={plain} rows={8} placeholder="Write your email…" className={inputClass}
            onChange={(e) => { setPlain(e.target.value); onChange({ ...content, html_body: plainEmailHtml(e.target.value) }); }} />
        </label>
      )}
    </div>
  );
}

function EmailPreview({ content }: { content: EmailContent }) {
  return (
    <div className="overflow-hidden rounded-xl border border-slate-200">
      <div className="border-b border-slate-100 px-3 py-2">
        <p className="truncate text-sm font-semibold text-slate-900">{content.subject || 'Subject'}</p>
        <p className="truncate text-xs text-slate-500">{content.preheader || 'Preview text'}</p>
      </div>
      {content.html_body
        ? <iframe title="Email preview" sandbox="" srcDoc={content.html_body} className="h-[460px] w-full bg-white" />
        : <p className="px-3 py-10 text-center text-xs text-slate-400">Your email will show here.</p>}
    </div>
  );
}
