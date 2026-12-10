// RTM console → template studio (full screen, same layout as the content Template Studio): top bar with the
// approval pipeline and actions, editor on the left (Content · Settings · Versions), live preview on the right
// rendered by the SAME engine the server runs (@rtm-engine). Every text field has an "Insert field" picker fed by
// the chosen event's payload fields, so personalisation is pick-and-click. Only an approved version is ever sent.
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowLeft, Check, CheckCircle2, ChevronDown, Clock, FileJson, Monitor, Power, Send, ShieldCheck, Smartphone, Trash2, XCircle } from 'lucide-react';
import { renderForChannel } from '@rtm-engine/mapping.ts';
import { extractVariables } from '@rtm-engine/personalize.ts';
import { CHANNEL_SPECS, withoutVisibility } from '@rtm-engine/channels.ts';
import { ConfirmDialog } from '@/components/audiences/ConfirmDialog';
import { StudioSection } from '@/components/content-templates/channel-studio/studio-ui';
import { CHANNEL_LABEL, LIVE_CHANNELS, fmtTime, type Channel, type EventType, type TemplateDetail, type TemplateVersion } from '@/lib/rtm-console';
import { cn } from '@/lib/utils';
import { CHANNEL_ICON } from './RtmEvents';
import { sampleFromSchema } from './RtmEventEditor';
import { ChannelPreview, ContentEditor } from './RtmChannelEditors';
import { flattenSample, input } from './RtmTemplateFields';
import { asRequest, canonicalPath, exampleRequest, previewContext, requestFields } from '@/lib/rtm-request';
import { Loading, Notice, errMsg, type ScreenProps } from './RtmUi';

const APPROVAL_TONE: Record<TemplateVersion['approval_status'], string> = {
  draft: 'bg-slate-100 text-slate-700', pending: 'bg-amber-50 text-amber-800', approved: 'bg-emerald-50 text-emerald-700',
  rejected: 'bg-red-50 text-red-700', superseded: 'bg-slate-100 text-slate-500',
};
const APPROVAL_LABEL: Record<TemplateVersion['approval_status'], string> = {
  draft: 'Draft', pending: 'Waiting for approval', approved: 'Approved', rejected: 'Rejected', superseded: 'Superseded',
};
const MAX_SAMPLE = 16 * 1024;

type Form = { name: string; description: string; channel: Channel; category: 'transactional' | 'marketing'; content: Record<string, unknown>;
  settings: { timezone: string; locale: string; recipient_limit?: { max: number; window_seconds: number } | null;
    /** The sample request (envelope + payload) the author designed against: its fields are the ones offered for personalisation. Preview only. */
    sample_payload?: Record<string, unknown>; sample_event?: string; wa_body?: string }; change_note: string };

export function TemplateStudio({ api, qk, can, id, initialEvent, onClose, onChanged }: ScreenProps & { id: string | null; initialEvent?: string; onClose: () => void; onChanged: (id?: string) => void }) {
  const detail = useQuery({ queryKey: [...qk, 'template', id], queryFn: () => api.template(id!), enabled: Boolean(id) });
  const events = useQuery({ queryKey: [...qk, 'event-types'], queryFn: () => api.eventTypes() });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-slate-50" role="dialog" aria-modal="true" aria-label="Template studio">
      {id && detail.isLoading ? <Loading /> : id && detail.error ? <div className="space-y-3 p-6"><Notice tone="error">{errMsg(detail.error)}</Notice><StudioBtn onClick={onClose} icon={<ArrowLeft className="h-3.5 w-3.5" />}>Back to templates</StudioBtn></div>
        : <StudioBody key={detail.data?.versions[0]?.id ?? 'new'} api={api} qk={qk} can={can} detail={detail.data ?? null} events={events.data ?? []} initialEvent={initialEvent} onClose={onClose} onChanged={onChanged} />}
    </div>
  );
}

function StudioBody({ api, can, detail, events, initialEvent, onClose, onChanged }: ScreenProps & { detail: TemplateDetail | null; events: EventType[]; initialEvent?: string; onClose: () => void; onChanged: (id?: string) => void }) {
  const latest = detail?.versions[0] ?? null;
  const [f, setF] = useState<Form>(() => ({
    name: detail?.name ?? '', description: detail?.description ?? '', channel: detail?.channel ?? 'web_push', category: detail?.category ?? 'transactional',
    content: latest?.content ?? CHANNEL_SPECS.web_push.shape({}),
    settings: { timezone: 'Asia/Kolkata', locale: 'en-IN', ...(latest?.settings ?? {}) } as Form['settings'], change_note: '',
  }));
  const [dirty, setDirty] = useState(!detail);
  const [tab, setTab] = useState<'content' | 'settings' | 'versions'>('content');
  const [sampleOpen, setSampleOpen] = useState(!detail);
  const [surface, setSurface] = useState<'desktop' | 'android'>('desktop');
  const [msg, setMsg] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [note, setNote] = useState('');
  // Sample payload: saved with the template (settings.sample_payload); a new template starts from its event's example.
  const savedSample = f.settings.sample_payload;
  const [eventPick, setEventPick] = useState<string>(f.settings.sample_event ?? initialEvent ?? '');
  const eventName = eventPick || events[0]?.event_name || '';
  const et = events.find((e) => e.event_name === eventName);
  // The sample is a whole request (eventName, email, mobile, token, payload …); older templates saved just a payload.
  const [sampleText, setSampleText] = useState<string>(() => (savedSample ? JSON.stringify(
    'payload' in savedSample ? savedSample : exampleRequest(f.settings.sample_event ?? initialEvent ?? '', savedSample), null, 2) : ''));
  const sample = useMemo(() => {
    if (!sampleText.trim()) return { ok: true as const, value: {} as Record<string, unknown>, empty: true };
    try { const v = JSON.parse(sampleText); return v && typeof v === 'object' && !Array.isArray(v) ? { ok: true as const, value: v as Record<string, unknown>, empty: false } : { ok: false as const }; }
    catch { return { ok: false as const }; }
  }, [sampleText]);
  const fillFromEvent = (name: string) => {
    const e = events.find((x) => x.event_name === name);
    setEventPick(name);
    const text = JSON.stringify(exampleRequest(name, sampleFromSchema(e?.payload_schema ?? [])), null, 2);
    setSampleText(text);
    setF((x) => ({ ...x, settings: { ...x.settings, sample_event: name, sample_payload: JSON.parse(text) } })); setDirty(true);
  };
  // A brand-new template: start from the chosen event's example payload once events have loaded.
  // (Templates saved before samples existed get one too, without counting as an unsaved change.)
  useEffect(() => {
    if (sampleText || !events.length) return;
    fillFromEvent(eventName);
    if (detail) setDirty(false);
  }, [events.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const onSample = (text: string) => {
    setSampleText(text); setDirty(true);
    try {
      const v = JSON.parse(text);
      if (v && typeof v === 'object' && !Array.isArray(v) && text.length <= MAX_SAMPLE) setF((x) => ({ ...x, settings: { ...x.settings, sample_payload: v } }));
    } catch { /* keep the last valid sample */ }
  };

  const patch = (p: Partial<Form>) => { setF((x) => ({ ...x, ...p })); setDirty(true); };
  const setContent = (k: string, v: unknown) => { setF((x) => ({ ...x, content: { ...x.content, [k]: v } })); setDirty(true); };
  const request = useMemo(() => asRequest(sample.ok ? sample.value : {}, eventName), [sample, eventName]);
  const ctx = useMemo(() => previewContext(request, f.settings.timezone, request.locale ?? f.settings.locale), [request, f.settings.timezone, f.settings.locale]);
  const rendered = useMemo(() => renderForChannel(f.channel, { id: 'preview', version: 0, content: f.content, settings: f.settings }, ctx),
    [f.channel, f.content, f.settings, ctx]);
  const vars = useMemo(() => extractVariables(withoutVisibility(CHANNEL_SPECS[f.channel].shape(f.content))), [f.channel, f.content]);
  const fields = useMemo(() => flattenSample(requestFields(request)), [request]);
  const known = new Set(fields.map((x) => x.path));
  const unknownVars = vars.variables.filter((v) => !v.path.startsWith('profile.') && !known.has(canonicalPath(v.path)));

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

  // Draft → In review → Approved → Live
  const steps = ['Draft', 'In review', 'Approved', 'Live'];
  const reached = detail?.status === 'active' && detail.approved_version_id ? 3 : detail?.approved_version_id ? 2 : isPending ? 1 : 0;
  const rejected = latest?.approval_status === 'rejected';

  return (
    <>
      <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 shadow-2xs">
        <div className="flex min-w-0 items-center gap-3">
          <button type="button" onClick={onClose} aria-label="Back to templates" className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"><ArrowLeft className="h-4 w-4" /></button>
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-brand-600 text-white"><ChannelIcon className="h-4 w-4" /></span>
          <div className="min-w-0">
            <input className="w-64 truncate rounded-md border border-transparent bg-transparent px-1 text-sm font-bold text-slate-900 hover:border-slate-200 focus:border-brand-400 focus:outline-none disabled:hover:border-transparent"
              value={f.name} placeholder="Untitled template" onChange={(e) => patch({ name: e.target.value })} disabled={!editable} aria-label="Template name" />
            <p className="px-1 text-[10px] font-medium text-slate-400">{CHANNEL_LABEL[f.channel]} · {f.category === 'marketing' ? 'Marketing' : 'Transactional'}{detail ? ` · v${latest?.version ?? 1}` : ' · new'}{dirty && detail ? ' · unsaved changes' : ''}
              {!live && <span className="ml-1.5 rounded-full bg-amber-50 px-1.5 py-px text-[9px] font-bold text-amber-700" title="Only Web Push sends today. You can design and approve it now.">Not sending yet</span>}</p>
          </div>
        </div>
        <ol className="hidden items-center lg:flex" aria-label="Approval progress">
          {steps.map((s, i) => {
            const done = i < reached || (i === 3 && reached === 3);
            const current = i === reached && !done;
            const bad = rejected && i === 1;
            return (
              <li key={s} className="flex items-center" aria-current={current ? 'step' : undefined}>
                <span className="flex items-center gap-1.5">
                  <span className={cn('flex h-5 w-5 items-center justify-center rounded-full text-[10px] font-bold',
                    bad ? 'bg-red-100 text-red-700 ring-1 ring-red-300'
                      : done ? (i === 3 ? 'bg-emerald-500 text-white' : 'bg-brand-600 text-white')
                        : current ? 'bg-white text-brand-700 ring-2 ring-brand-500' : 'bg-white text-slate-400 ring-1 ring-slate-300')}>
                    {bad ? <XCircle className="h-3 w-3" /> : done ? <Check className="h-3 w-3" /> : i + 1}
                  </span>
                  <span className={cn('text-[11px]', bad ? 'font-semibold text-red-700' : current ? 'font-semibold text-slate-900' : done ? 'font-medium text-slate-600' : 'text-slate-400')}>
                    {bad ? 'Rejected' : s}</span>
                </span>
                {i < steps.length - 1 && <span className={cn('mx-2.5 h-px w-8', i < reached ? 'bg-brand-400' : 'bg-slate-200')} />}
              </li>
            );
          })}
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
        <section className="flex min-w-0 flex-1 flex-col border-r border-slate-200 bg-white">
          <nav className="flex gap-1 border-b border-slate-200 px-3 pt-2" aria-label="Studio sections">
            {(['content', 'settings', 'versions'] as const).map((t) => (
              <button key={t} type="button" onClick={() => setTab(t)} aria-current={tab === t ? 'page' : undefined}
                className={cn('-mb-px border-b-2 px-3 pb-2 text-xs font-bold capitalize', tab === t ? 'border-brand-600 text-brand-700' : 'border-transparent text-slate-500 hover:text-slate-800')}>
                {t}{t === 'versions' && detail ? ` (${detail.versions.length})` : ''}</button>
            ))}
          </nav>
          <div className="min-h-0 flex-1 overflow-y-auto bg-slate-50/60 p-4 lg:p-6">
            <div className="mx-auto max-w-5xl space-y-4">
            {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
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
                {!detail && (
                  <StudioSection title="Channel" description="Fixed once the template is saved.">
                    <div className="grid grid-cols-3 gap-2">
                      {(Object.keys(CHANNEL_LABEL) as Channel[]).map((c) => {
                        const Icon = CHANNEL_ICON[c];
                        return (
                          <button key={c} type="button" onClick={() => patch({ channel: c, content: CHANNEL_SPECS[c].shape({}) })} aria-pressed={f.channel === c}
                            className={cn('flex items-center gap-1.5 rounded-xl border px-2 py-1.5 text-left text-[11px] font-bold', f.channel === c ? 'border-brand-400 bg-brand-50 text-brand-800' : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300')}>
                            <Icon className="h-3.5 w-3.5 shrink-0" /><span className="truncate">{CHANNEL_LABEL[c]}</span>
                            {!LIVE_CHANNELS.includes(c) && <span className="ml-auto text-[9px] font-semibold text-slate-400">soon</span>}
                          </button>
                        );
                      })}
                    </div>
                  </StudioSection>
                )}
                {/* Sample request: compact summary; opens to edit. Its fields are what Insert field and conditions offer. */}
                <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xs">
                  <button type="button" onClick={() => setSampleOpen(!sampleOpen)} aria-expanded={sampleOpen}
                    className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-slate-50/70">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-violet-50 text-violet-700"><FileJson className="h-4 w-4" /></span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-xs font-bold text-slate-900">Sample request{eventName ? <span className="ml-1.5 font-mono font-semibold text-slate-500">{eventName}</span> : null}</span>
                      <span className="block truncate text-[11px] text-slate-500">
                        {fields.filter((x) => !Array.isArray(x.value)).length} fields to personalise with · {fields.filter((x) => !Array.isArray(x.value)).slice(0, 5).map((x) => x.path.replace(/^event\./, '')).join(', ')}{fields.length > 5 ? '…' : ''}
                      </span>
                    </span>
                    {!sample.ok && <span className="rounded-full bg-red-50 px-2 py-0.5 text-[10px] font-bold text-red-700">Invalid JSON</span>}
                    <span className="text-[11px] font-semibold text-brand-700">{sampleOpen ? 'Hide' : 'Edit'}</span>
                    <ChevronDown className={cn('h-4 w-4 text-slate-400 transition', sampleOpen && 'rotate-180')} />
                  </button>
                  {sampleOpen && (
                    <div className="space-y-2 border-t border-slate-100 px-4 py-3">
                      <p className="text-[11px] text-slate-500">What your system sends. Use made-up values, never real customer data. Anything in it can be used as <code className="rounded bg-slate-100 px-1">{'{{event.email}}'}</code>, <code className="rounded bg-slate-100 px-1">{'{{event.payload.yourField}}'}</code> and in conditions. The <code>token</code> only delivers push and never appears in a message.</p>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[11px] font-semibold text-slate-600">Fill from event</span>
                        <select className={cn(input, 'w-auto font-mono')} value={eventName} onChange={(e) => fillFromEvent(e.target.value)} aria-label="Fill sample from event">
                          {events.length === 0 && <option value="">No events yet</option>}
                          {events.map((e) => <option key={e.id} value={e.event_name}>{e.event_name}</option>)}
                        </select>
                      </div>
                      <textarea className={cn(input, 'h-56 font-mono')} value={sampleText} onChange={(e) => onSample(e.target.value)} aria-label="Sample request"
                        placeholder={'{ "eventName": "ORDER_PAID", "email": "a@example.com", "payload": { "amount": 1250 } }'} spellCheck={false} />
                      {!sample.ok && <p className="text-xs text-red-600">Not valid JSON — the last valid sample is kept.</p>}
                      {sample.ok && sampleText.length > MAX_SAMPLE && <p className="text-xs text-amber-700">Larger than 16 KB: it is used for the preview but not saved. Trim it.</p>}
                    </div>
                  )}
                </section>
                <ContentEditor channel={f.channel} content={f.content} onChange={setContent} fields={fields} ctx={ctx}
                  waBody={f.settings.wa_body ?? ''} onWaBody={(v) => patch({ settings: { ...f.settings, wa_body: v } })} />
                {vars.errors.length > 0 && <Notice tone="error">Template syntax: {vars.errors.map((e) => `${e.field}: ${e.message}`).join(' · ')}</Notice>}
                {unknownVars.length > 0 && <Notice tone="warn">Not in the sample request: {unknownVars.map((v) => v.path).join(', ')} — events without them fail with “missing variable” unless you set “If missing, show”.</Notice>}
              </fieldset>
            )}

            {tab === 'settings' && (
              <fieldset disabled={!editable} className="space-y-4">
                <StudioSection title="About">
                  <SField label="Description"><input className={input} value={f.description} onChange={(e) => patch({ description: e.target.value })} placeholder="What is this message for?" /></SField>
                  <SField label="Channel" hint={detail ? 'Fixed once created' : undefined}>
                    <select className={input} value={f.channel} disabled={Boolean(detail)} onChange={(e) => { const c = e.target.value as Channel; patch({ channel: c, content: CHANNEL_SPECS[c].shape({}) }); }}>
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
                  <SField label="Max per recipient per hour" hint="Blank = no limit">
                    <input className={input} inputMode="numeric" value={f.settings.recipient_limit?.max ?? ''}
                      onChange={(e) => { const n = parseInt(e.target.value, 10); patch({ settings: { ...f.settings, recipient_limit: n > 0 ? { max: n, window_seconds: 3600 } : null } }); }} />
                  </SField>
                </StudioSection>
                {detail && <StudioSection title="Change note" description="Shown to the approver."><input className={input} value={f.change_note} onChange={(e) => patch({ change_note: e.target.value })} placeholder="What changed?" /></StudioSection>}
              </fieldset>
            )}

            {tab === 'versions' && (detail ? <VersionList versions={detail.versions} liveId={detail.approved_version_id} /> : <p className="text-xs text-slate-500">Save the template to start its version history.</p>)}
            </div>
          </div>
        </section>

        {/* ---------------------------------------- preview canvas */}
        <aside className="flex w-[380px] shrink-0 flex-col bg-slate-50 xl:w-[440px] 2xl:w-[520px]" aria-label="Preview">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 py-2">
            <p className="text-xs font-semibold text-slate-600">Preview <span className="font-normal text-slate-400">· sample request{et ? ` of ${et.event_name}` : ''}</span></p>
            {f.channel === 'web_push' && (
              <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5" role="group" aria-label="Device">
                {([['desktop', Monitor, 'Desktop'], ['android', Smartphone, 'Android']] as const).map(([k, Icon, l]) => (
                  <button key={k} type="button" onClick={() => setSurface(k)} aria-pressed={surface === k}
                    className={cn('flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold', surface === k ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-50')}><Icon className="h-3.5 w-3.5" />{l}</button>
                ))}
              </div>
            )}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-4">
            <div className="space-y-3">
              <div className="flex min-h-[280px] items-center justify-center rounded-2xl border border-slate-200 bg-gradient-to-br from-slate-100 to-slate-200/70 p-4">
                {vars.errors.length > 0 ? <Notice tone="error">Fix the template syntax to see the preview.</Notice>
                  : rendered.ok ? <div className="flex w-full min-w-0 justify-center"><ChannelPreview channel={f.channel} rendered={rendered.rendered} surface={surface} waBody={f.settings.wa_body ?? ''} /></div>
                  : (
                    <div className="flex w-full flex-col items-center gap-4">
                      <Notice tone="warn"><b>{rendered.code}</b> — {rendered.detail}. With this payload the message would <b>not</b> be sent.</Notice>
                      {rendered.partial && <div className="flex w-full min-w-0 justify-center opacity-70"><ChannelPreview channel={f.channel} rendered={rendered.partial} surface={surface} waBody={f.settings.wa_body ?? ''} /></div>}
                    </div>
                  )}
              </div>
              <p className="text-center text-[11px] text-slate-500">Rendered by the same engine the server uses. Change the sample request to try other values, e.g. remove a field to see a condition switch.</p>
            </div>
          </div>
        </aside>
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
