// RTM console → template studio (full screen, same layout as the content Template Studio): top bar with the
// approval pipeline and actions, editor on the left (Content · Settings · Versions), live preview on the right
// rendered by the SAME engine the server runs (@rtm-engine). Every text field has an "Insert field" picker fed by
// the chosen event's payload fields, so personalisation is pick-and-click. Only an approved version is ever sent.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowLeft, Braces, Check, CheckCircle2, ChevronRight, Clock, Monitor, Plus, Power, Send, ShieldCheck, Smartphone, Trash2, XCircle } from 'lucide-react';
import { renderForChannel } from '@rtm-engine/mapping.ts';
import { extractVariables } from '@rtm-engine/personalize.ts';
import { CHANNEL_SPECS } from '@rtm-engine/channels.ts';
import { ConfirmDialog } from '@/components/audiences/ConfirmDialog';
import { WebPushPreview } from '@/components/content-templates/channel-studio/WebPushPreview';
import { StudioSection } from '@/components/content-templates/channel-studio/studio-ui';
import { CHANNEL_LABEL, LIVE_CHANNELS, fmtTime, type Channel, type EventType, type TemplateDetail, type TemplateVersion } from '@/lib/rtm-console';
import { cn } from '@/lib/utils';
import { CHANNEL_ICON } from './RtmEvents';
import { sampleFromSchema } from './RtmEventEditor';
import { JsonView, Loading, Notice, errMsg, type ScreenProps } from './RtmUi';

const APPROVAL_TONE: Record<TemplateVersion['approval_status'], string> = {
  draft: 'bg-slate-100 text-slate-700', pending: 'bg-amber-50 text-amber-800', approved: 'bg-emerald-50 text-emerald-700',
  rejected: 'bg-red-50 text-red-700', superseded: 'bg-slate-100 text-slate-500',
};
const APPROVAL_LABEL: Record<TemplateVersion['approval_status'], string> = {
  draft: 'Draft', pending: 'Waiting for approval', approved: 'Approved', rejected: 'Rejected', superseded: 'Superseded',
};
const PROFILE_VARS = ['profile.first_name', 'profile.last_name', 'profile.full_name', 'profile.email'];
const EVENT_VARS = ['event.name', 'event.id', 'event.timestamp'];
const input = 'w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 outline-hidden transition focus:border-brand-500 focus:ring-2 focus:ring-brand-100 disabled:bg-slate-50';

type Form = { name: string; description: string; channel: Channel; category: 'transactional' | 'marketing'; content: Record<string, unknown>;
  settings: { timezone: string; locale: string; recipient_limit?: { max: number; window_seconds: number } | null }; change_note: string };

export function TemplateStudio({ api, qk, can, id, initialEvent, onClose, onChanged }: ScreenProps & { id: string | null; initialEvent?: string; onClose: () => void; onChanged: (id?: string) => void }) {
  const detail = useQuery({ queryKey: [...qk, 'template', id], queryFn: () => api.template(id!), enabled: Boolean(id) });
  const events = useQuery({ queryKey: [...qk, 'event-types'], queryFn: () => api.eventTypes() });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-slate-50" role="dialog" aria-modal="true" aria-label="Template studio">
      {id && detail.isLoading ? <Loading /> : id && detail.error ? <div className="p-6"><Notice tone="error">{errMsg(detail.error)}</Notice></div>
        : <StudioBody key={detail.data?.versions[0]?.id ?? 'new'} api={api} qk={qk} can={can} detail={detail.data ?? null} events={events.data ?? []} initialEvent={initialEvent} onClose={onClose} onChanged={onChanged} />}
    </div>
  );
}

function StudioBody({ api, can, detail, events, initialEvent, onClose, onChanged }: ScreenProps & { detail: TemplateDetail | null; events: EventType[]; initialEvent?: string; onClose: () => void; onChanged: (id?: string) => void }) {
  const latest = detail?.versions[0] ?? null;
  const [f, setF] = useState<Form>(() => ({
    name: detail?.name ?? '', description: detail?.description ?? '', channel: detail?.channel ?? 'web_push', category: detail?.category ?? 'transactional',
    content: latest?.content ?? { ...CHANNEL_SPECS.web_push.example, title: '', body: '' },
    settings: { timezone: 'Asia/Kolkata', locale: 'en-IN', ...(latest?.settings ?? {}) } as Form['settings'], change_note: '',
  }));
  const [dirty, setDirty] = useState(!detail);
  const [tab, setTab] = useState<'content' | 'settings' | 'versions'>('content');
  const [surface, setSurface] = useState<'desktop' | 'android'>('desktop');
  const [msg, setMsg] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [note, setNote] = useState('');
  const [eventPick, setEventPick] = useState<string>(initialEvent ?? '');
  const eventName = eventPick || events[0]?.event_name || '';
  const et = events.find((e) => e.event_name === eventName);
  const [sampleText, setSampleText] = useState<string | null>(null);
  const sample = useMemo(() => {
    if (sampleText === null) return { ok: true as const, value: sampleFromSchema(et?.payload_schema ?? []) };
    try { const v = JSON.parse(sampleText); return v && typeof v === 'object' && !Array.isArray(v) ? { ok: true as const, value: v as Record<string, unknown> } : { ok: false as const }; }
    catch { return { ok: false as const }; }
  }, [sampleText, et]);

  const patch = (p: Partial<Form>) => { setF((x) => ({ ...x, ...p })); setDirty(true); };
  const setContent = (k: string, v: unknown) => { setF((x) => ({ ...x, content: { ...x.content, [k]: v } })); setDirty(true); };
  const rendered = useMemo(() => renderForChannel(f.channel, { id: 'preview', version: 0, content: f.content, settings: f.settings },
    { payload: sample.ok ? sample.value : {}, event: { name: eventName, id: 'EVT_PREVIEW', timestamp: new Date().toISOString() },
      profile: { first_name: 'Rahul', last_name: 'Verma', full_name: 'Rahul Verma', email: 'rahul@example.com' } }), [f.channel, f.content, f.settings, sample, eventName]);
  const vars = useMemo(() => extractVariables(CHANNEL_SPECS[f.channel].shape(f.content)), [f.channel, f.content]);
  const fieldPaths = (et?.payload_schema ?? []).map((x) => x.path).filter(Boolean);
  const schemaPaths = new Set(fieldPaths);
  const unknownVars = vars.variables.filter((v) => !v.path.startsWith('event.') && !v.path.startsWith('profile.') && !schemaPaths.has(v.path.replace(/^payload\./, '')));

  const save = useMutation({
    mutationFn: () => api.saveTemplate({ id: detail?.id ?? null, name: f.name, description: f.description || null, channel: f.channel, category: f.category,
      content: CHANNEL_SPECS[f.channel].shape(f.content), settings: f.settings, change_note: f.change_note || null }),
    onSuccess: (r) => { setDirty(false); setMsg({ tone: 'success', text: `Saved as draft v${r.version}.` }); onChanged(r.template_id); },
    onError: (e) => setMsg({ tone: 'error', text: errMsg(e) }),
  });
  const act = useMutation({
    mutationFn: async (a: { kind: 'submit' | 'approve' | 'reject' | 'activate' | 'deactivate' | 'delete'; note?: string }) => {
      if (a.kind === 'submit') return api.submitVersion(latest!.id);
      if (a.kind === 'approve' || a.kind === 'reject') return api.reviewVersion(latest!.id, a.kind === 'approve', a.note);
      if (a.kind === 'delete') return api.deleteTemplate(detail!.id);
      return api.setTemplateStatus(detail!.id, a.kind === 'activate' ? 'active' : 'inactive');
    },
    onSuccess: (_, a) => { setMsg({ tone: 'success', text: { submit: 'Sent for approval.', approve: 'Approved — this version is now the live one.', reject: 'Rejected.', activate: 'Template is live.', deactivate: 'Template switched off.', delete: 'Deleted.' }[a.kind] }); if (a.kind === 'delete') onClose(); onChanged(); },
    onError: (e) => setMsg({ tone: 'error', text: errMsg(e) }),
  });

  const canWrite = can('journeys.write');
  const canPublish = can('journeys.publish');
  const isPending = latest?.approval_status === 'pending';
  const editable = canWrite && !isPending;
  const canSave = canWrite && !isPending && f.name.trim() && !vars.errors.length && (dirty || !detail);
  const live = LIVE_CHANNELS.includes(f.channel);
  const typeLocked = Boolean(detail && (detail.approved_version_id || detail.versions.some((v) => v.approval_status === 'approved' || v.approval_status === 'superseded')));
  const ChannelIcon = CHANNEL_ICON[f.channel];

  // Draft → Waiting for approval → Approved → Live
  const steps = ['Draft', 'Waiting for approval', 'Approved', 'Live'];
  const reached = detail?.status === 'active' && detail.approved_version_id ? 3 : detail?.approved_version_id ? 2 : isPending ? 1 : 0;

  return (
    <>
      <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 shadow-2xs">
        <div className="flex min-w-0 items-center gap-3">
          <button type="button" onClick={onClose} aria-label="Back to templates" className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"><ArrowLeft className="h-4 w-4" /></button>
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-brand-600 text-white"><ChannelIcon className="h-4 w-4" /></span>
          <div className="min-w-0">
            <input className="w-64 truncate rounded-md border border-transparent bg-transparent px-1 text-sm font-bold text-slate-900 hover:border-slate-200 focus:border-brand-400 focus:outline-none disabled:hover:border-transparent"
              value={f.name} placeholder="Untitled template" onChange={(e) => patch({ name: e.target.value })} disabled={!editable} aria-label="Template name" />
            <p className="px-1 text-[10px] font-medium text-slate-400">{CHANNEL_LABEL[f.channel]} · {f.category === 'marketing' ? 'Marketing' : 'Transactional'}{detail ? ` · v${latest?.version ?? 1}` : ' · new'}{dirty && detail ? ' · unsaved changes' : ''}</p>
          </div>
        </div>
        <ol className="hidden items-center gap-1 xl:flex" aria-label="Approval progress">
          {steps.map((s, i) => (
            <li key={s} className="flex items-center gap-1">
              <span className={cn('flex items-center gap-1 rounded-full px-2 py-1 text-[10px] font-bold', i <= reached ? 'bg-brand-600 text-white' : 'bg-slate-100 text-slate-400')}>
                {i <= reached ? <Check className="h-3 w-3" /> : <span className="h-1.5 w-1.5 rounded-full bg-current" />}{s}</span>
              {i < steps.length - 1 && <ChevronRight className="h-3 w-3 text-slate-300" />}
            </li>
          ))}
        </ol>
        <div className="flex shrink-0 items-center gap-2">
          {detail && canWrite && <button type="button" onClick={() => setConfirmDelete(true)} aria-label="Delete template" className="rounded-lg p-2 text-slate-400 hover:bg-red-50 hover:text-red-600"><Trash2 className="h-4 w-4" /></button>}
          {detail && canPublish && detail.approved_version_id && (detail.status === 'active'
            ? <StudioBtn onClick={() => act.mutate({ kind: 'deactivate' })} icon={<Power className="h-3.5 w-3.5" />}>Switch off</StudioBtn>
            : <StudioBtn onClick={() => act.mutate({ kind: 'activate' })} disabled={!live} title={live ? '' : 'This channel cannot send yet'} icon={<Power className="h-3.5 w-3.5" />}>Go live</StudioBtn>)}
          {latest && (latest.approval_status === 'draft' || latest.approval_status === 'rejected') && canWrite && !dirty &&
            <StudioBtn onClick={() => act.mutate({ kind: 'submit' })} disabled={act.isPending} icon={<Send className="h-3.5 w-3.5" />}>Submit for approval</StudioBtn>}
          {canWrite && !isPending && <StudioBtn primary onClick={() => save.mutate()} disabled={!canSave || save.isPending}>{save.isPending ? 'Saving…' : latest && latest.approval_status !== 'draft' ? 'Save as new draft' : 'Save draft'}</StudioBtn>}
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        {/* ---------------------------------------- editor */}
        <aside className="flex w-full max-w-[460px] shrink-0 flex-col border-r border-slate-200 bg-white">
          <nav className="flex gap-1 border-b border-slate-200 px-3 pt-2" aria-label="Studio sections">
            {(['content', 'settings', 'versions'] as const).map((t) => (
              <button key={t} type="button" onClick={() => setTab(t)} aria-current={tab === t ? 'page' : undefined}
                className={cn('-mb-px border-b-2 px-3 pb-2 text-xs font-bold capitalize', tab === t ? 'border-brand-600 text-brand-700' : 'border-transparent text-slate-500 hover:text-slate-800')}>
                {t}{t === 'versions' && detail ? ` (${detail.versions.length})` : ''}</button>
            ))}
          </nav>
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto bg-slate-50/60 p-4">
            {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
            {!live && <Notice tone="warn">{CHANNEL_LABEL[f.channel]} cannot send yet — only Web Push is live. You can design and approve it now.</Notice>}
            {isPending && (
              <div className="rounded-2xl border border-amber-200 bg-amber-50 p-3">
                <p className="flex items-center gap-1.5 text-xs font-bold text-amber-900"><Clock className="h-4 w-4" />v{latest!.version} is waiting for approval</p>
                <p className="mt-0.5 text-[11px] text-amber-900">Submitted by {latest!.submitted_by_email ?? 'a member'} {fmtTime(latest!.submitted_at)}. {detail?.self_approval ? 'Self-approval is allowed in this workspace.' : 'Another member must approve it.'}</p>
                {canPublish ? (
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <input className={`${input} max-w-[200px]`} placeholder="Review note (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
                    <StudioBtn primary onClick={() => act.mutate({ kind: 'approve', note })} disabled={act.isPending} icon={<ShieldCheck className="h-3.5 w-3.5" />}>Approve</StudioBtn>
                    <StudioBtn onClick={() => act.mutate({ kind: 'reject', note })} disabled={act.isPending} icon={<XCircle className="h-3.5 w-3.5" />}>Reject</StudioBtn>
                  </div>
                ) : <p className="mt-1 text-[11px] text-amber-900">You need the “Publish journeys” permission to review.</p>}
              </div>
            )}

            {tab === 'content' && (
              <fieldset disabled={!editable} className="space-y-4">
                <ContentEditor channel={f.channel} content={f.content} onChange={setContent} fields={fieldPaths} eventName={eventName} />
                {vars.errors.length > 0 && <Notice tone="error">Template syntax: {vars.errors.map((e) => `${e.field}: ${e.message}`).join(' · ')}</Notice>}
                {unknownVars.length > 0 && et && <Notice tone="warn">Not in {et.event_name}’s payload: {unknownVars.map((v) => v.path).join(', ')} — events without them fail with “missing variable” unless you add a default, e.g. {'{{name | default:"there"}}'}.</Notice>}
              </fieldset>
            )}

            {tab === 'settings' && (
              <fieldset disabled={!editable} className="space-y-4">
                <StudioSection title="About">
                  <SField label="Description"><input className={input} value={f.description} onChange={(e) => patch({ description: e.target.value })} placeholder="What is this message for?" /></SField>
                  <SField label="Channel" hint={detail ? 'Fixed once created' : undefined}>
                    <select className={input} value={f.channel} disabled={Boolean(detail)} onChange={(e) => { const c = e.target.value as Channel; patch({ channel: c, content: { ...CHANNEL_SPECS[c].example } }); }}>
                      {(Object.keys(CHANNEL_LABEL) as Channel[]).map((c) => <option key={c} value={c}>{CHANNEL_LABEL[c]}{LIVE_CHANNELS.includes(c) ? '' : ' (not live yet)'}</option>)}
                    </select>
                  </SField>
                  <SField label="Type" hint={typeLocked ? 'Fixed once approved' : undefined}>
                    <div className="grid grid-cols-2 gap-2">
                      {(['transactional', 'marketing'] as const).map((c) => (
                        <button key={c} type="button" disabled={typeLocked || !editable} onClick={() => patch({ category: c })} aria-pressed={f.category === c}
                          className={cn('rounded-xl border p-2 text-left disabled:cursor-not-allowed', f.category === c ? 'border-brand-400 bg-brand-50' : 'border-slate-200 bg-white hover:border-slate-300', typeLocked && f.category !== c && 'opacity-40')}>
                          <p className="text-xs font-bold capitalize text-slate-800">{c}</p>
                          <p className="text-[10px] text-slate-500">{c === 'marketing' ? 'Only to customers who opted in' : 'Service message — sent unless unsubscribed'}</p>
                        </button>
                      ))}
                    </div>
                    {typeLocked && <p className="mt-1 text-[10px] text-slate-500">It decides who may receive it. Create a new template to change it.</p>}
                  </SField>
                </StudioSection>
                <StudioSection title="Formatting & limits">
                  <div className="grid grid-cols-2 gap-3">
                    <SField label="Time zone for dates"><input className={input} value={f.settings.timezone} onChange={(e) => patch({ settings: { ...f.settings, timezone: e.target.value } })} /></SField>
                    <SField label="Number format"><input className={input} value={f.settings.locale} onChange={(e) => patch({ settings: { ...f.settings, locale: e.target.value } })} /></SField>
                  </div>
                  <SField label="Max per customer per hour" hint="Blank = no limit">
                    <input className={input} inputMode="numeric" value={f.settings.recipient_limit?.max ?? ''}
                      onChange={(e) => { const n = parseInt(e.target.value, 10); patch({ settings: { ...f.settings, recipient_limit: n > 0 ? { max: n, window_seconds: 3600 } : null } }); }} />
                  </SField>
                </StudioSection>
                {detail && <StudioSection title="Change note" description="Shown to the approver."><input className={input} value={f.change_note} onChange={(e) => patch({ change_note: e.target.value })} placeholder="What changed?" /></StudioSection>}
              </fieldset>
            )}

            {tab === 'versions' && (detail ? <VersionList versions={detail.versions} liveId={detail.approved_version_id} /> : <p className="text-xs text-slate-500">Save the template to start its version history.</p>)}
          </div>
        </aside>

        {/* ---------------------------------------- preview canvas */}
        <main className="flex min-w-0 flex-1 flex-col">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 py-2">
            <div className="flex items-center gap-2 text-xs text-slate-600">
              <span className="font-semibold">Preview with event</span>
              <select className="rounded-lg border border-slate-200 bg-white px-2 py-1 font-mono text-xs" value={eventName} onChange={(e) => { setEventPick(e.target.value); setSampleText(null); }} aria-label="Preview with event">
                {events.length === 0 && <option value="">No events yet</option>}
                {events.map((e) => <option key={e.id} value={e.event_name}>{e.event_name}</option>)}
              </select>
            </div>
            {f.channel === 'web_push' && (
              <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5" role="group" aria-label="Device">
                {([['desktop', Monitor, 'Desktop'], ['android', Smartphone, 'Android']] as const).map(([k, Icon, l]) => (
                  <button key={k} type="button" onClick={() => setSurface(k)} aria-pressed={surface === k}
                    className={cn('flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold', surface === k ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-50')}><Icon className="h-3.5 w-3.5" />{l}</button>
                ))}
              </div>
            )}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-6">
            <div className="mx-auto max-w-2xl space-y-4">
              <div className="flex min-h-[280px] items-center justify-center rounded-2xl border border-slate-200 bg-gradient-to-br from-slate-100 to-slate-200/70 p-6">
                {vars.errors.length > 0 ? <Notice tone="error">Fix the template syntax to see the preview.</Notice>
                  : rendered.ok ? (f.channel === 'web_push'
                    ? <WebPushPreview surface={surface} siteName="your website" content={{ title: String(rendered.rendered.title ?? ''), body: String(rendered.rendered.body ?? ''),
                        icon_url: String(rendered.rendered.icon_url ?? '') || undefined, image_url: String(rendered.rendered.image_url ?? '') || undefined,
                        action_url: String(rendered.rendered.click_url ?? ''), actions: (rendered.rendered.actions as { title?: string; url?: string }[]) ?? [] }} />
                    : <div className="w-full"><JsonView value={rendered.rendered} maxHeight={320} /></div>)
                  : <Notice tone="warn"><b>{rendered.code}</b> — {rendered.detail}. With this payload the message would <b>not</b> be sent.</Notice>}
              </div>
              <p className="text-center text-[11px] text-slate-500">Rendered by the same engine the server uses, with the sample payload below and a sample customer (Rahul Verma).</p>
              <details className="rounded-2xl border border-slate-200 bg-white p-4" open={sampleText !== null}>
                <summary className="cursor-pointer text-xs font-bold uppercase tracking-wider text-slate-700">Sample payload <span className="font-normal normal-case text-slate-400">— edit to try other values, e.g. remove a field</span></summary>
                <textarea className={`${input} mt-3 h-44 font-mono`} value={sampleText ?? JSON.stringify(sample.ok ? sample.value : {}, null, 2)} onChange={(e) => setSampleText(e.target.value)} aria-label="Sample payload" />
                {!sample.ok && <p className="mt-1 text-xs text-red-600">Not valid JSON.</p>}
                {sampleText !== null && <button type="button" className="mt-1 text-[11px] font-semibold text-brand-700" onClick={() => setSampleText(null)}>Reset to the event’s example</button>}
              </details>
            </div>
          </div>
        </main>
      </div>
      <ConfirmDialog open={confirmDelete} title={`Delete “${detail?.name ?? ''}”?`} confirmLabel="Delete template"
        message="All versions and its event mappings are deleted. Messages already sent stay in the Activity Log."
        onConfirm={() => act.mutate({ kind: 'delete' })} onCancel={() => setConfirmDelete(false)} loading={act.isPending} />
    </>
  );
}

function StudioBtn({ primary, children, icon, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { primary?: boolean; icon?: React.ReactNode }) {
  return (
    <button type="button" {...rest} className={cn('flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold transition disabled:opacity-50',
      primary ? 'bg-brand-600 text-white shadow-sm hover:bg-brand-700' : 'border border-slate-200 bg-white text-slate-700 hover:border-brand-300 hover:text-brand-700')}>
      {icon}{children}
    </button>
  );
}

function SField({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="flex items-center justify-between"><span className="text-[11px] font-bold text-slate-700">{label}</span>{hint && <span className="text-[10px] text-slate-400">{hint}</span>}</span>
      {children}
    </label>
  );
}

/** Text input/area with an "Insert field" menu that drops {{path}} at the cursor. */
function VarField({ label, value, onChange, fields, area, max, hint, mono, placeholder }: {
  label: string; value: string; onChange: (v: string) => void; fields: string[]; area?: boolean; max?: number; hint?: string; mono?: boolean; placeholder?: string;
}) {
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const [open, setOpen] = useState(false);
  const insert = (path: string) => {
    const el = ref.current; const token = `{{${path}}}`;
    const s = el?.selectionStart ?? value.length; const e = el?.selectionEnd ?? value.length;
    onChange(value.slice(0, s) + token + value.slice(e)); setOpen(false);
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(s + token.length, s + token.length); });
  };
  const count = [...value].length;
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-bold text-slate-700">{label}</span>
        <span className="flex items-center gap-2">
          {max && <span className={cn('text-[10px]', count > max ? 'text-red-600' : 'text-slate-400')}>{count}/{max}</span>}
          <span className="relative">
            <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] font-bold text-brand-700 hover:bg-brand-50">
              <Braces className="h-3 w-3" />Insert field</button>
            {open && (
              <div className="absolute right-0 top-full z-20 mt-1 max-h-72 w-60 overflow-y-auto rounded-xl border border-slate-200 bg-white p-1 shadow-xl" onMouseLeave={() => setOpen(false)}>
                <VarGroup title="Event payload" items={fields} onPick={insert} empty="Pick an event above the preview to see its fields." />
                <VarGroup title="Customer" items={PROFILE_VARS} onPick={insert} />
                <VarGroup title="Event" items={EVENT_VARS} onPick={insert} />
              </div>
            )}
          </span>
        </span>
      </div>
      {area
        ? <textarea ref={ref} className={cn(input, 'min-h-[90px] resize-y leading-relaxed', mono && 'font-mono')} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} aria-label={label} />
        : <input ref={ref} className={cn(input, mono && 'font-mono')} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} aria-label={label} />}
      {hint && <p className="text-[10px] text-slate-400">{hint}</p>}
    </div>
  );
}

function VarGroup({ title, items, onPick, empty }: { title: string; items: string[]; onPick: (p: string) => void; empty?: string }) {
  return (
    <div className="py-1">
      <p className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">{title}</p>
      {items.length === 0 && empty && <p className="px-2 py-1 text-[11px] text-slate-400">{empty}</p>}
      {items.map((p) => <button key={p} type="button" onClick={() => onPick(p)} className="block w-full truncate rounded-md px-2 py-1 text-left font-mono text-[11px] text-slate-700 hover:bg-brand-50 hover:text-brand-800">{p}</button>)}
    </div>
  );
}

function ContentEditor({ channel, content, onChange, fields }: { channel: Channel; content: Record<string, unknown>; onChange: (k: string, v: unknown) => void; fields: string[]; eventName: string }) {
  const str = (k: string) => (typeof content[k] === 'string' ? (content[k] as string) : '');
  const vf = (k: string, label: string, o: { area?: boolean; max?: number; hint?: string; mono?: boolean; placeholder?: string } = {}) =>
    <VarField label={label} value={str(k)} onChange={(v) => onChange(k, v)} fields={fields} {...o} />;
  if (channel === 'web_push') {
    const actions = (Array.isArray(content.actions) ? content.actions : []) as { title?: string; url?: string }[];
    const setAction = (i: number, p: { title?: string; url?: string }) => onChange('actions', actions.map((a, j) => (j === i ? { ...a, ...p } : a)));
    return (
      <>
        <StudioSection title="Message" description="What the notification says. Insert fields to personalise it.">
          {vf('title', 'Title', { max: 120, placeholder: 'Booking confirmed: {{flightNumber}}' })}
          {vf('body', 'Message', { area: true, max: 400, placeholder: 'Hi {{customerName | default:"there"}}, your PNR is {{bookingReference}}.' })}
        </StudioSection>
        <StudioSection title="On click" description="https only. Fields inside a link are URL-encoded automatically.">
          {vf('click_url', 'Link when clicked', { mono: true, placeholder: 'https://www.example.com/booking/{{bookingReference}}' })}
          <div className="space-y-2">
            <p className="text-[11px] font-bold text-slate-700">Buttons <span className="font-normal text-slate-400">(up to 2)</span></p>
            {actions.map((a, i) => (
              <div key={i} className="flex gap-2">
                <input className={`${input} w-32`} value={a.title ?? ''} placeholder="Button text" onChange={(e) => setAction(i, { title: e.target.value })} aria-label={`Button ${i + 1} text`} />
                <input className={input} value={a.url ?? ''} placeholder="https://…" onChange={(e) => setAction(i, { url: e.target.value })} aria-label={`Button ${i + 1} link`} />
                <button type="button" aria-label="Remove button" className="rounded p-1 text-slate-400 hover:text-red-600" onClick={() => onChange('actions', actions.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></button>
              </div>
            ))}
            {actions.length < 2 && <button type="button" onClick={() => onChange('actions', [...actions, { title: '', url: '' }])} className="inline-flex items-center gap-1 text-[11px] font-bold text-brand-700"><Plus className="h-3.5 w-3.5" />Add button</button>}
          </div>
        </StudioSection>
        <StudioSection title="Media" description="Optional. Use https image links.">
          {vf('icon_url', 'Icon URL', { mono: true })}
          {vf('image_url', 'Large image URL', { mono: true })}
        </StudioSection>
      </>
    );
  }
  if (channel === 'email') return <StudioSection title="Email">{vf('subject', 'Subject', { max: 200 })}{vf('preheader', 'Preheader')}{vf('html', 'HTML body', { area: true, mono: true, hint: 'Field values are HTML-escaped.' })}{vf('text', 'Plain-text body', { area: true })}</StudioSection>;
  if (channel === 'sms') return <StudioSection title="SMS">{vf('body', 'Message', { area: true, max: 1000 })}{vf('dlt_template_id', 'DLT template id (India)', { mono: true })}</StudioSection>;
  if (channel === 'whatsapp') {
    const wv = (Array.isArray(content.variables) ? content.variables : []) as string[];
    return (
      <StudioSection title="WhatsApp template" description="Uses a template already approved by Meta.">
        {vf('template_name', 'Approved template name', { mono: true })}{vf('language', 'Language')}
        <p className="text-[11px] font-bold text-slate-700">Template variables, in order</p>
        {wv.map((v, i) => (
          <div key={i} className="flex items-start gap-2">
            <span className="w-10 pt-6 text-[11px] text-slate-500">{`{{${i + 1}}}`}</span>
            <div className="flex-1"><VarField label={`Variable ${i + 1}`} value={v} onChange={(x) => onChange('variables', wv.map((y, j) => (j === i ? x : y)))} fields={fields} mono /></div>
            <button type="button" aria-label="Remove variable" className="mt-6 rounded p-1 text-slate-400 hover:text-red-600" onClick={() => onChange('variables', wv.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></button>
          </div>
        ))}
        <button type="button" onClick={() => onChange('variables', [...wv, ''])} className="inline-flex items-center gap-1 text-[11px] font-bold text-brand-700"><Plus className="h-3.5 w-3.5" />Add variable</button>
      </StudioSection>
    );
  }
  return <StudioSection title="Message">{vf('title', 'Title', { max: 120 })}{vf('body', 'Message', { area: true, max: 1000 })}</StudioSection>;
}

function VersionList({ versions, liveId }: { versions: TemplateVersion[]; liveId: string | null }) {
  return (
    <ol className="space-y-2">
      {versions.map((v) => (
        <li key={v.id} className="rounded-2xl border border-slate-200 bg-white p-3 text-xs">
          <div className="flex items-center justify-between gap-2">
            <p className="font-bold text-slate-800">v{v.version} {v.id === liveId && <span className="ml-1 inline-flex items-center gap-0.5 text-emerald-700"><CheckCircle2 className="h-3 w-3" />live</span>}</p>
            <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${APPROVAL_TONE[v.approval_status]}`}>{APPROVAL_LABEL[v.approval_status]}</span>
          </div>
          <p className="mt-1 text-slate-500">Created {fmtTime(v.created_at)}{v.created_by_email ? ` by ${v.created_by_email}` : ''}</p>
          {v.change_note && <p className="mt-0.5 text-slate-600">“{v.change_note}”</p>}
          {v.reviewed_at && <p className="mt-0.5 text-slate-500">{v.approval_status === 'rejected' ? 'Rejected' : 'Approved'} by {v.reviewed_by_email ?? 'a member'} {fmtTime(v.reviewed_at)}{v.review_note ? ` — “${v.review_note}”` : ''}</p>}
        </li>
      ))}
    </ol>
  );
}
