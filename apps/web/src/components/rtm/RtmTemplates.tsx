// RTM console → Templates: list, editor with a live preview rendered by the SAME engine the server runs
// (@rtm-engine), version history and maker–checker approval. Only an approved version is ever sent.
import { useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Clock, Plus, Power, Search, Send, ShieldCheck, Trash2, XCircle } from 'lucide-react';
import { renderForChannel } from '@rtm-engine/mapping.ts';
import { extractVariables } from '@rtm-engine/personalize.ts';
import { CHANNEL_SPECS } from '@rtm-engine/channels.ts';
import { Button } from '@/components/ui';
import { ConfirmDialog } from '@/components/audiences/ConfirmDialog';
import { WebPushPreview } from '@/components/content-templates/channel-studio/WebPushPreview';
import { CHANNEL_LABEL, LIVE_CHANNELS, fmtTime, type Channel, type EventType, type TemplateDetail, type TemplateSummary, type TemplateVersion } from '@/lib/rtm-console';
import { Drawer, Empty, Field, JsonView, Loading, Notice, errMsg, fieldCls, inputCls, selectCls, type ScreenProps } from './RtmUi';

const APPROVAL_TONE: Record<TemplateVersion['approval_status'], string> = {
  draft: 'bg-slate-100 text-slate-700', pending: 'bg-amber-50 text-amber-800', approved: 'bg-emerald-50 text-emerald-700',
  rejected: 'bg-red-50 text-red-700', superseded: 'bg-slate-100 text-slate-500',
};
const APPROVAL_LABEL: Record<TemplateVersion['approval_status'], string> = {
  draft: 'Draft', pending: 'Waiting for approval', approved: 'Approved', rejected: 'Rejected', superseded: 'Superseded',
};

export function RtmTemplates({ api, qk, can }: ScreenProps) {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: [...qk, 'templates'], queryFn: () => api.templates() });
  const [search, setSearch] = useState('');
  const [channel, setChannel] = useState<'' | Channel>('');
  const [open, setOpen] = useState<string | 'new' | null>(null);
  const rows = (list.data ?? []).filter((t) => (!channel || t.channel === channel) && (!search || t.name.toLowerCase().includes(search.toLowerCase())));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" />
            <input className={`${fieldCls} w-64 pl-8`} placeholder="Search templates" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search templates" />
          </div>
          <select className={`${fieldCls} w-40`} value={channel} onChange={(e) => setChannel(e.target.value as Channel | '')} aria-label="Channel">
            <option value="">All channels</option>
            {(Object.keys(CHANNEL_LABEL) as Channel[]).map((c) => <option key={c} value={c}>{CHANNEL_LABEL[c]}</option>)}
          </select>
        </div>
        {can('journeys.write') && <Button onClick={() => setOpen('new')}><Plus className="mr-1 h-4 w-4" />New template</Button>}
      </div>
      {list.isLoading ? <Loading /> : list.error ? <Notice tone="error">{errMsg(list.error)}</Notice> : rows.length === 0 ? (
        <Empty title="No templates yet">Write a message, have a teammate approve it, then pick which event sends it (in Events).</Empty>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs text-slate-500"><tr>
              <th className="px-4 py-2.5 font-medium">Message</th><th className="px-4 py-2.5 font-medium">Status</th><th className="px-4 py-2.5 font-medium">Sent for</th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((t) => <TemplateRow key={t.id} t={t} onOpen={() => setOpen(t.id)} />)}
            </tbody>
          </table>
        </div>
      )}
      {open && <TemplateEditor api={api} qk={qk} can={can} id={open === 'new' ? null : open} initialEvent={list.data?.find((t) => t.id === open)?.events[0]?.event_name} onClose={() => setOpen(null)}
        onChanged={(id) => { void qc.invalidateQueries({ queryKey: qk }); if (id) setOpen(id); }} />}
    </div>
  );
}

/** One plain-language status per template, instead of separate version/approval/active columns. */
function templateStatus(t: TemplateSummary): { label: string; tone: string; note?: string } {
  const pending = t.latest?.approval_status === 'pending';
  const newer = t.latest && t.approved_version && t.latest.version > t.approved_version.version;
  if (t.status === 'active' && t.approved_version) {
    return { label: 'Live', tone: 'bg-emerald-50 text-emerald-700', note: pending ? `v${t.latest!.version} waiting for approval` : newer ? `draft v${t.latest!.version} not submitted` : undefined };
  }
  if (pending) return { label: 'Waiting for approval', tone: 'bg-amber-50 text-amber-800' };
  if (t.approved_version) return { label: 'Approved · off', tone: 'bg-slate-100 text-slate-700', note: 'Switch it on to start sending' };
  if (t.latest?.approval_status === 'rejected') return { label: 'Changes requested', tone: 'bg-red-50 text-red-700' };
  return { label: 'Draft', tone: 'bg-slate-100 text-slate-600' };
}

function TemplateRow({ t, onOpen }: { t: TemplateSummary; onOpen: () => void }) {
  const st = templateStatus(t);
  return (
    <tr className="cursor-pointer hover:bg-slate-50" onClick={onOpen}>
      <td className="px-4 py-3"><p className="font-medium text-slate-900">{t.name}</p>
        <p className="text-xs text-slate-500">{CHANNEL_LABEL[t.channel]}{!LIVE_CHANNELS.includes(t.channel) && ' (coming soon)'} · {t.category === 'marketing' ? 'Marketing' : 'Transactional'}</p></td>
      <td className="px-4 py-3"><span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${st.tone}`}>{st.label}</span>
        {st.note && <p className="mt-1 text-[11px] text-slate-500">{st.note}</p>}</td>
      <td className="px-4 py-3 text-xs text-slate-600">{t.events.length ? t.events.map((e) => e.event_name).join(', ') : <span className="text-slate-400">Not used yet</span>}</td>
    </tr>
  );
}

type Form = { name: string; description: string; channel: Channel; category: 'transactional' | 'marketing'; content: Record<string, unknown>;
  settings: { timezone: string; locale: string; recipient_limit?: { max: number; window_seconds: number } | null }; change_note: string };

function sampleFrom(et: EventType | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of et?.payload_schema ?? []) {
    const parts = f.path.split('.'); let cur = out;
    parts.slice(0, -1).forEach((p) => { cur[p] = (cur[p] as Record<string, unknown>) ?? {}; cur = cur[p] as Record<string, unknown>; });
    const ex = f.example ?? (f.type === 'number' || f.type === 'integer' ? 1 : f.type === 'boolean' ? true : f.type === 'date' ? '2026-12-15' : f.type === 'time' ? '08:30' : f.type === 'url' ? 'https://example.com' : `sample ${parts.at(-1)}`);
    cur[parts.at(-1)!] = (f.type === 'number' || f.type === 'integer') && typeof ex === 'string' && ex.trim() !== '' && !isNaN(Number(ex)) ? Number(ex) : ex;
  }
  return out;
}

function TemplateEditor({ api, qk, can, id, initialEvent, onClose, onChanged }: ScreenProps & { id: string | null; initialEvent?: string; onClose: () => void; onChanged: (id?: string) => void }) {
  const detail = useQuery({ queryKey: [...qk, 'template', id], queryFn: () => api.template(id!), enabled: Boolean(id) });
  const events = useQuery({ queryKey: [...qk, 'event-types'], queryFn: () => api.eventTypes() });
  if (id && detail.isLoading) return <Drawer open wide title="Template" onClose={onClose}><Loading /></Drawer>;
  if (id && detail.error) return <Drawer open wide title="Template" onClose={onClose}><Notice tone="error">{errMsg(detail.error)}</Notice></Drawer>;
  return <EditorBody key={detail.data?.versions[0]?.id ?? 'new'} api={api} qk={qk} can={can} detail={detail.data ?? null} events={events.data ?? []} initialEvent={initialEvent} onClose={onClose} onChanged={onChanged} />;
}

function EditorBody({ api, can, detail, events, initialEvent, onClose, onChanged }: ScreenProps & { detail: TemplateDetail | null; events: EventType[]; initialEvent?: string; onClose: () => void; onChanged: (id?: string) => void }) {
  const latest = detail?.versions[0] ?? null;
  const editable = latest?.approval_status !== 'pending';
  const [f, setF] = useState<Form>(() => ({
    name: detail?.name ?? '', description: detail?.description ?? '', channel: detail?.channel ?? 'web_push', category: detail?.category ?? 'transactional',
    content: latest?.content ?? { ...CHANNEL_SPECS.web_push.example, title: '', body: '' },
    settings: { timezone: 'Asia/Kolkata', locale: 'en-IN', ...(latest?.settings ?? {}) } as Form['settings'], change_note: '',
  }));
  const [dirty, setDirty] = useState(!detail);
  const [msg, setMsg] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [eventPick, setEventName] = useState<string>(initialEvent ?? '');
  const eventName = eventPick || events[0]?.event_name || '';
  const et = events.find((e) => e.event_name === eventName);
  const [sampleText, setSampleText] = useState<string | null>(null);
  const sample = useMemo(() => {
    if (sampleText === null) return { ok: true as const, value: sampleFrom(et) };
    try { const v = JSON.parse(sampleText); return v && typeof v === 'object' && !Array.isArray(v) ? { ok: true as const, value: v as Record<string, unknown> } : { ok: false as const }; }
    catch { return { ok: false as const }; }
  }, [sampleText, et]);
  const lastField = useRef<string>('title');

  const setContent = (k: string, v: unknown) => { setF({ ...f, content: { ...f.content, [k]: v } }); setDirty(true); };
  const insertVar = (path: string) => {
    const k = lastField.current;
    const cur = f.content[k];
    if (typeof cur === 'string') setContent(k, `${cur}{{${path}}}`);
  };

  const rendered = useMemo(() => renderForChannel(f.channel, { id: 'preview', version: 0, content: f.content, settings: f.settings },
    { payload: sample.ok ? sample.value : {}, event: { name: eventName, id: 'EVT_PREVIEW', timestamp: new Date().toISOString() },
      profile: { first_name: 'Rahul', last_name: 'Verma', full_name: 'Rahul Verma', email: 'rahul@example.com' } }), [f.channel, f.content, f.settings, sample, eventName]);
  const vars = useMemo(() => extractVariables(CHANNEL_SPECS[f.channel].shape(f.content)), [f.channel, f.content]);
  const schemaPaths = new Set((et?.payload_schema ?? []).map((x) => x.path));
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
    onSuccess: (_, a) => { setMsg({ tone: 'success', text: { submit: 'Sent for approval.', approve: 'Approved — this version is now the live one.', reject: 'Rejected.', activate: 'Template activated.', deactivate: 'Template deactivated.', delete: 'Deleted.' }[a.kind] }); if (a.kind === 'delete') onClose(); onChanged(); },
    onError: (e) => setMsg({ tone: 'error', text: errMsg(e) }),
  });
  const [note, setNote] = useState('');

  const canWrite = can('journeys.write');
  const canPublish = can('journeys.publish');
  const isPending = latest?.approval_status === 'pending';
  const canSave = canWrite && f.name.trim() && rendered && !vars.errors.length && (dirty || !detail);
  const live = LIVE_CHANNELS.includes(f.channel);
  // Type decides consent rules, so the server locks it once a version is approved (sql/133).
  const typeLocked = Boolean(detail && (detail.approved_version_id || detail.versions.some((v) => v.approval_status === 'approved' || v.approval_status === 'superseded')));

  const footer = (
    <>
      {detail && canWrite && <Button variant="ghost" className="mr-auto text-red-600" onClick={() => setConfirmDelete(true)}><Trash2 className="mr-1 h-4 w-4" />Delete</Button>}
      {detail && canPublish && detail.approved_version_id && (detail.status === 'active'
        ? <Button variant="secondary" onClick={() => act.mutate({ kind: 'deactivate' })}><Power className="mr-1 h-4 w-4" />Deactivate</Button>
        : <Button variant="secondary" onClick={() => act.mutate({ kind: 'activate' })} disabled={!live} title={live ? '' : 'This channel cannot send yet'}><Power className="mr-1 h-4 w-4" />Activate</Button>)}
      {latest && (latest.approval_status === 'draft' || latest.approval_status === 'rejected') && canWrite && !dirty &&
        <Button variant="secondary" onClick={() => act.mutate({ kind: 'submit' })} disabled={act.isPending}><Send className="mr-1 h-4 w-4" />Submit v{latest.version} for approval</Button>}
      {canWrite && editable && <Button onClick={() => save.mutate()} disabled={!canSave || save.isPending}>{save.isPending ? 'Saving…' : latest && latest.approval_status !== 'draft' ? 'Save as new draft' : 'Save draft'}</Button>}
    </>
  );

  return (
    <Drawer open wide title={detail ? detail.name : 'New template'} onClose={onClose} footer={footer}
      subtitle={detail ? <>{CHANNEL_LABEL[detail.channel]} · {detail.status === 'active' ? 'Active' : 'Inactive'} · live version {detail.approved_version_id ? `v${detail.versions.find((v) => v.id === detail.approved_version_id)?.version}` : 'none'}</> : 'Draft → submit → a second member approves → activate → map to an event.'}>
      <div className="space-y-4">
        {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
        {!live && <Notice tone="warn">{CHANNEL_LABEL[f.channel]} cannot send from the RTM engine yet — only Web Push is live. You can design and approve this template now; mappings to it stay inactive until the channel goes live.</Notice>}
        {isPending && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3">
            <p className="flex items-center gap-1.5 text-sm font-semibold text-amber-900"><Clock className="h-4 w-4" />v{latest!.version} is waiting for approval</p>
            <p className="mt-0.5 text-xs text-amber-900">Submitted by {latest!.submitted_by_email ?? 'a member'} {fmtTime(latest!.submitted_at)}. {detail?.self_approval ? 'Self-approval is allowed in this workspace.' : 'Another member must approve it (maker–checker).'}</p>
            {canPublish ? (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <input className={`${inputCls} max-w-sm`} placeholder="Review note (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
                <Button size="sm" onClick={() => act.mutate({ kind: 'approve', note })} disabled={act.isPending}><ShieldCheck className="mr-1 h-4 w-4" />Approve</Button>
                <Button size="sm" variant="secondary" onClick={() => act.mutate({ kind: 'reject', note })} disabled={act.isPending}><XCircle className="mr-1 h-4 w-4" />Reject</Button>
              </div>
            ) : <p className="mt-1 text-xs text-amber-900">You need the “Publish journeys” permission to review.</p>}
          </div>
        )}

        <div className="grid gap-5 lg:grid-cols-2">
          <fieldset disabled={!canWrite || isPending} className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Name"><input className={inputCls} value={f.name} onChange={(e) => { setF({ ...f, name: e.target.value }); setDirty(true); }} placeholder="Flight Booking Confirmation" /></Field>
              <Field label="Channel" hint={detail ? 'Fixed once created' : undefined}>
                <select className={selectCls} value={f.channel} disabled={Boolean(detail)}
                  onChange={(e) => { const c = e.target.value as Channel; setF({ ...f, channel: c, content: { ...CHANNEL_SPECS[c].example } }); setDirty(true); }}>
                  {(Object.keys(CHANNEL_LABEL) as Channel[]).map((c) => <option key={c} value={c}>{CHANNEL_LABEL[c]}{LIVE_CHANNELS.includes(c) ? '' : ' (not live yet)'}</option>)}
                </select>
              </Field>
              <Field label="Type" hint={typeLocked ? 'Fixed once approved — it decides who may receive it. Create a new template to change it.'
                : f.category === 'marketing' ? 'Sent only to customers who opted in to this channel' : 'Service message (booking, payment) — sent unless the customer unsubscribed'}>
                <select className={selectCls} value={f.category} disabled={typeLocked} onChange={(e) => { setF({ ...f, category: e.target.value as Form['category'] }); setDirty(true); }}>
                  <option value="transactional">Transactional</option><option value="marketing">Marketing</option>
                </select>
              </Field>
              <Field label="Description"><input className={inputCls} value={f.description} onChange={(e) => { setF({ ...f, description: e.target.value }); setDirty(true); }} /></Field>
            </div>
            <ContentFields channel={f.channel} content={f.content} onChange={setContent} onFocusField={(k) => { lastField.current = k; }} />
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Time zone for dates"><input className={inputCls} value={f.settings.timezone} onChange={(e) => { setF({ ...f, settings: { ...f.settings, timezone: e.target.value } }); setDirty(true); }} /></Field>
              <Field label="Number format"><input className={inputCls} value={f.settings.locale} onChange={(e) => { setF({ ...f, settings: { ...f.settings, locale: e.target.value } }); setDirty(true); }} /></Field>
              <Field label="Max per customer per hour" hint="Blank = no limit">
                <input className={inputCls} inputMode="numeric" value={f.settings.recipient_limit?.max ?? ''}
                  onChange={(e) => { const n = parseInt(e.target.value, 10); setF({ ...f, settings: { ...f.settings, recipient_limit: n > 0 ? { max: n, window_seconds: 3600 } : null } }); setDirty(true); }} />
              </Field>
            </div>
            {detail && <Field label="Change note (for the approver)"><input className={inputCls} value={f.change_note} onChange={(e) => { setF({ ...f, change_note: e.target.value }); setDirty(true); }} /></Field>}
          </fieldset>

          <div className="space-y-3">
            <div className="rounded-xl border border-slate-200 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-semibold text-slate-900">Live preview</p>
                <select className={`${fieldCls} w-60 text-xs`} value={eventName} onChange={(e) => { setEventName(e.target.value); setSampleText(null); }} aria-label="Preview with event">
                  {events.map((e) => <option key={e.id} value={e.event_name}>{e.event_name}</option>)}
                </select>
              </div>
              <p className="mt-1 text-xs text-slate-500">Rendered by the same engine the server uses. Variables: click to insert into the field you last edited.</p>
              <div className="mt-2 flex flex-wrap gap-1">
                {(et?.payload_schema ?? []).map((x) => (
                  <button key={x.path} type="button" onClick={() => insertVar(x.path)} disabled={!canWrite || isPending}
                    className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[11px] text-slate-700 hover:bg-brand-50">{`{{${x.path}}}`}</button>
                ))}
                {['event.name', 'profile.first_name'].map((p) => <button key={p} type="button" onClick={() => insertVar(p)} disabled={!canWrite || isPending}
                  className="rounded border border-dashed border-slate-300 px-1.5 py-0.5 font-mono text-[11px] text-slate-500 hover:bg-brand-50">{`{{${p}}}`}</button>)}
              </div>
              <div className="mt-3">
                {vars.errors.length > 0 ? <Notice tone="error">Template syntax: {vars.errors.map((e) => `${e.field}: ${e.message}`).join(' · ')}</Notice>
                  : rendered.ok ? (f.channel === 'web_push'
                    ? <WebPushPreview content={{ title: String(rendered.rendered.title ?? ''), body: String(rendered.rendered.body ?? ''), icon_url: String(rendered.rendered.icon_url ?? '') || undefined,
                        image_url: String(rendered.rendered.image_url ?? '') || undefined, action_url: String(rendered.rendered.click_url ?? ''),
                        actions: (rendered.rendered.actions as { title?: string; url?: string }[]) ?? [] }} siteName="your website" />
                    : <JsonView value={rendered.rendered} maxHeight={260} />)
                  : <Notice tone="warn"><b>{rendered.code}</b> — {rendered.detail}. With this payload the message would <b>not</b> be sent.</Notice>}
              </div>
              {unknownVars.length > 0 && et && <p className="mt-2 text-xs text-amber-800">Not in {et.event_name}’s schema: {unknownVars.map((v) => v.path).join(', ')} — events without these fields will fail with MISSING_VARIABLE unless the variable has a default.</p>}
            </div>
            <Field label="Sample payload" hint="Edit to try other values — e.g. remove a field to see what happens.">
              <textarea className={`${inputCls} h-40 font-mono text-xs`} value={sampleText ?? JSON.stringify(sample.ok ? sample.value : {}, null, 2)} onChange={(e) => setSampleText(e.target.value)} />
            </Field>
            {!sample.ok && <p className="text-xs text-red-600">Sample is not valid JSON.</p>}
            {detail && <VersionList versions={detail.versions} liveId={detail.approved_version_id} />}
          </div>
        </div>
      </div>
      <ConfirmDialog open={confirmDelete} title={`Delete “${detail?.name ?? ''}”?`} confirmLabel="Delete template"
        message="All versions and its event mappings are deleted. Messages already sent stay in the Activity Log."
        onConfirm={() => act.mutate({ kind: 'delete' })} onCancel={() => setConfirmDelete(false)} loading={act.isPending} />
    </Drawer>
  );
}

function ContentFields({ channel, content, onChange, onFocusField }: { channel: Channel; content: Record<string, unknown>; onChange: (k: string, v: unknown) => void; onFocusField: (k: string) => void }) {
  const str = (k: string) => (typeof content[k] === 'string' ? (content[k] as string) : '');
  const text = (k: string, label: string, opts: { area?: boolean; hint?: string; mono?: boolean; max?: number } = {}) => (
    <Field label={label} hint={opts.hint ?? (opts.max ? `${[...str(k)].length}/${opts.max} characters (before personalisation)` : undefined)}>
      {opts.area
        ? <textarea className={`${inputCls} h-24 ${opts.mono ? 'font-mono text-xs' : ''}`} value={str(k)} onFocus={() => onFocusField(k)} onChange={(e) => onChange(k, e.target.value)} />
        : <input className={`${inputCls} ${opts.mono ? 'font-mono text-xs' : ''}`} value={str(k)} onFocus={() => onFocusField(k)} onChange={(e) => onChange(k, e.target.value)} />}
    </Field>
  );
  if (channel === 'web_push') {
    const actions = (Array.isArray(content.actions) ? content.actions : []) as { title?: string; url?: string }[];
    const setAction = (i: number, patch: { title?: string; url?: string }) => onChange('actions', actions.map((a, j) => (j === i ? { ...a, ...patch } : a)));
    return (
      <div className="space-y-3">
        {text('title', 'Title', { max: 120 })}
        {text('body', 'Message', { area: true, max: 400 })}
        {text('click_url', 'Link when clicked', { hint: 'https only. Variables inside a link are URL-encoded automatically.' })}
        <div className="grid gap-3 sm:grid-cols-2">{text('icon_url', 'Icon URL')}{text('image_url', 'Image URL')}</div>
        <div>
          <p className="text-xs font-semibold text-slate-700">Buttons (up to 2)</p>
          <div className="mt-1 space-y-2">
            {actions.map((a, i) => (
              <div key={i} className="flex gap-2">
                <input className={`${fieldCls} w-40`} value={a.title ?? ''} placeholder="Button text" onChange={(e) => setAction(i, { title: e.target.value })} aria-label={`Button ${i + 1} text`} />
                <input className={inputCls} value={a.url ?? ''} placeholder="https://…" onChange={(e) => setAction(i, { url: e.target.value })} aria-label={`Button ${i + 1} link`} />
                <button type="button" aria-label="Remove button" className="rounded p-1 text-slate-400 hover:text-red-600" onClick={() => onChange('actions', actions.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></button>
              </div>
            ))}
            {actions.length < 2 && <Button size="sm" variant="secondary" onClick={() => onChange('actions', [...actions, { title: '', url: '' }])}><Plus className="mr-1 h-3.5 w-3.5" />Button</Button>}
          </div>
        </div>
      </div>
    );
  }
  if (channel === 'email') return <div className="space-y-3">{text('subject', 'Subject', { max: 200 })}{text('preheader', 'Preheader')}{text('html', 'HTML body', { area: true, mono: true, hint: 'Variable values are HTML-escaped.' })}{text('text', 'Plain-text body', { area: true })}</div>;
  if (channel === 'sms') return <div className="space-y-3">{text('body', 'Message', { area: true, max: 1000 })}{text('dlt_template_id', 'DLT template id (India)')}</div>;
  if (channel === 'whatsapp') {
    const vars = (Array.isArray(content.variables) ? content.variables : []) as string[];
    return (
      <div className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">{text('template_name', 'Approved WhatsApp template name', { mono: true })}{text('language', 'Language')}</div>
        <p className="text-xs font-semibold text-slate-700">Template variables, in order</p>
        {vars.map((v, i) => (
          <div key={i} className="flex gap-2">
            <span className="w-10 pt-2 text-xs text-slate-500">{`{{${i + 1}}}`}</span>
            <input className={`${inputCls} font-mono text-xs`} value={v} onChange={(e) => onChange('variables', vars.map((x, j) => (j === i ? e.target.value : x)))} aria-label={`Variable ${i + 1}`} />
            <button type="button" aria-label="Remove variable" className="rounded p-1 text-slate-400 hover:text-red-600" onClick={() => onChange('variables', vars.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></button>
          </div>
        ))}
        <Button size="sm" variant="secondary" onClick={() => onChange('variables', [...vars, ''])}><Plus className="mr-1 h-3.5 w-3.5" />Variable</Button>
      </div>
    );
  }
  return <div className="space-y-3">{text('title', 'Title', { max: 120 })}{text('body', 'Message', { area: true, max: 1000 })}</div>;
}

function VersionList({ versions, liveId }: { versions: TemplateVersion[]; liveId: string | null }) {
  return (
    <div className="rounded-xl border border-slate-200">
      <p className="border-b border-slate-100 px-3 py-2 text-sm font-semibold text-slate-900">Versions</p>
      <ul className="divide-y divide-slate-100">
        {versions.map((v) => (
          <li key={v.id} className="flex items-start justify-between gap-2 px-3 py-2 text-xs">
            <div>
              <p className="font-semibold text-slate-800">v{v.version} {v.id === liveId && <span className="ml-1 inline-flex items-center gap-0.5 text-emerald-700"><CheckCircle2 className="h-3 w-3" />live</span>}</p>
              <p className="text-slate-500">Created {fmtTime(v.created_at)}{v.created_by_email ? ` by ${v.created_by_email}` : ''}{v.change_note ? ` — “${v.change_note}”` : ''}</p>
              {v.reviewed_at && <p className="text-slate-500">{v.approval_status === 'rejected' ? 'Rejected' : 'Approved'} by {v.reviewed_by_email ?? 'a member'} {fmtTime(v.reviewed_at)}{v.review_note ? ` — “${v.review_note}”` : ''}</p>}
            </div>
            <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ${APPROVAL_TONE[v.approval_status]}`}>{APPROVAL_LABEL[v.approval_status]}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
