// RTM console → Templates: list or tile view with filters (channel, status, type, event) and the full-screen
// template studio (RtmTemplateStudio). Only an approved version is ever sent.
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { LayoutGrid, List, Plus, Search, X } from 'lucide-react';
import { Button } from '@/components/ui';
import { CHANNEL_LABEL, LIVE_CHANNELS, fmtTime, type Channel, type TemplateSummary } from '@/lib/rtm-console';
import { cn } from '@/lib/utils';
import { CHANNEL_ICON } from './RtmEvents';
import { TemplateStudio } from './RtmTemplateStudio';
import { Empty, Loading, Notice, errMsg, fieldCls, type ScreenProps } from './RtmUi';

type StatusKey = 'live' | 'pending' | 'approved_off' | 'rejected' | 'draft';
const STATUS_LABEL: Record<StatusKey, string> = { live: 'Live', pending: 'Waiting for approval', approved_off: 'Approved · off', rejected: 'Changes requested', draft: 'Draft' };
const STATUS_TONE: Record<StatusKey, string> = {
  live: 'bg-emerald-50 text-emerald-700 border-emerald-200', pending: 'bg-amber-50 text-amber-800 border-amber-200', approved_off: 'bg-slate-100 text-slate-700 border-slate-200',
  rejected: 'bg-red-50 text-red-700 border-red-200', draft: 'bg-slate-50 text-slate-600 border-slate-200',
};

/** One plain-language status per template, instead of separate version/approval/active columns. */
function templateStatus(t: TemplateSummary): { key: StatusKey; note?: string } {
  const pending = t.latest?.approval_status === 'pending';
  const newer = t.latest && t.approved_version && t.latest.version > t.approved_version.version;
  if (t.status === 'active' && t.approved_version) return { key: 'live', note: pending ? `v${t.latest!.version} waiting for approval` : newer ? `draft v${t.latest!.version} not submitted` : undefined };
  if (pending) return { key: 'pending' };
  if (t.approved_version) return { key: 'approved_off', note: 'Switch it on to start sending' };
  if (t.latest?.approval_status === 'rejected') return { key: 'rejected' };
  return { key: 'draft' };
}

const StatusBadge = ({ k }: { k: StatusKey }) => <span className={cn('inline-flex whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-semibold', STATUS_TONE[k])}>{STATUS_LABEL[k]}</span>;

export function RtmTemplates({ api, qk, can }: ScreenProps) {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: [...qk, 'templates'], queryFn: () => api.templates() });
  const [search, setSearch] = useState('');
  const [channel, setChannel] = useState<'' | Channel>('');
  const [status, setStatus] = useState<'' | StatusKey>('');
  const [type, setType] = useState<'' | 'transactional' | 'marketing'>('');
  const [eventName, setEventName] = useState('');
  const [view, setView] = useState<'list' | 'tiles'>(() => (localStorage.getItem('rtm.templates.view') === 'tiles' ? 'tiles' : 'list'));
  const [open, setOpen] = useState<string | 'new' | null>(null);
  const setViewSaved = (v: 'list' | 'tiles') => { setView(v); localStorage.setItem('rtm.templates.view', v); };

  const all = list.data ?? [];
  const eventNames = [...new Set(all.flatMap((t) => t.events.map((e) => e.event_name)))].sort();
  const q = search.trim().toLowerCase();
  const rows = all.filter((t) => (!channel || t.channel === channel) && (!type || t.category === type) && (!status || templateStatus(t).key === status)
    && (!eventName || t.events.some((e) => e.event_name === eventName)) && (!q || t.name.toLowerCase().includes(q) || (t.description ?? '').toLowerCase().includes(q)));
  const filtered = Boolean(channel || status || type || eventName || q);
  const counts = all.reduce<Record<string, number>>((m, t) => { const k = templateStatus(t).key; m[k] = (m[k] ?? 0) + 1; return m; }, {});
  const sel = `${fieldCls} h-9 py-1.5`;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" />
            <input className={`${fieldCls} h-9 w-60 pl-8`} placeholder="Search templates" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search templates" />
          </div>
          <select className={`${sel} w-36`} value={channel} onChange={(e) => setChannel(e.target.value as Channel | '')} aria-label="Channel">
            <option value="">All channels</option>
            {(Object.keys(CHANNEL_LABEL) as Channel[]).map((c) => <option key={c} value={c}>{CHANNEL_LABEL[c]}</option>)}
          </select>
          <select className={`${sel} w-44`} value={status} onChange={(e) => setStatus(e.target.value as StatusKey | '')} aria-label="Status">
            <option value="">Any status</option>
            {(Object.keys(STATUS_LABEL) as StatusKey[]).map((k) => <option key={k} value={k}>{STATUS_LABEL[k]}{counts[k] ? ` (${counts[k]})` : ''}</option>)}
          </select>
          <select className={`${sel} w-36`} value={type} onChange={(e) => setType(e.target.value as typeof type)} aria-label="Type">
            <option value="">Any type</option><option value="transactional">Transactional</option><option value="marketing">Marketing</option>
          </select>
          <select className={`${sel} w-52`} value={eventName} onChange={(e) => setEventName(e.target.value)} aria-label="Used by event">
            <option value="">Any event</option>{eventNames.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
          {filtered && <button type="button" onClick={() => { setSearch(''); setChannel(''); setStatus(''); setType(''); setEventName(''); }}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-slate-500 hover:bg-slate-100"><X className="h-3 w-3" />Clear</button>}
        </div>
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5" role="group" aria-label="View">
            <button type="button" onClick={() => setViewSaved('list')} aria-pressed={view === 'list'} aria-label="List view" className={cn('rounded-md p-1.5', view === 'list' ? 'bg-slate-900 text-white' : 'text-slate-500 hover:bg-slate-50')}><List className="h-4 w-4" /></button>
            <button type="button" onClick={() => setViewSaved('tiles')} aria-pressed={view === 'tiles'} aria-label="Tile view" className={cn('rounded-md p-1.5', view === 'tiles' ? 'bg-slate-900 text-white' : 'text-slate-500 hover:bg-slate-50')}><LayoutGrid className="h-4 w-4" /></button>
          </div>
          {can('journeys.write') && <Button onClick={() => setOpen('new')}><Plus className="mr-1 h-4 w-4" />New template</Button>}
        </div>
      </div>

      {list.isLoading ? <Loading /> : list.error ? <Notice tone="error">{errMsg(list.error)}</Notice> : rows.length === 0 ? (
        <Empty title={filtered ? 'No templates match' : 'No templates yet'}>{filtered ? 'Try clearing a filter.' : 'Write a message, have a teammate approve it, then pick which event sends it (in Events).'}</Empty>
      ) : view === 'list' ? (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-[11px] uppercase tracking-wide text-slate-500"><tr>
              <th className="px-4 py-2 font-medium">Template</th><th className="px-3 py-2 font-medium">Channel</th><th className="px-3 py-2 font-medium">Type</th>
              <th className="px-3 py-2 font-medium">Status</th><th className="px-3 py-2 font-medium">Live version</th><th className="px-3 py-2 font-medium">Sent for</th><th className="px-3 py-2 font-medium">Updated</th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((t) => {
                const st = templateStatus(t); const Icon = CHANNEL_ICON[t.channel];
                return (
                  <tr key={t.id} className="cursor-pointer hover:bg-slate-50" onClick={() => setOpen(t.id)}>
                    <td className="px-4 py-2"><p className="font-medium text-slate-900">{t.name}</p>{t.description && <p className="max-w-xs truncate text-xs text-slate-500">{t.description}</p>}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-xs text-slate-700"><span className="inline-flex items-center gap-1.5"><Icon className="h-3.5 w-3.5 text-slate-400" />{CHANNEL_LABEL[t.channel]}</span>
                      {!LIVE_CHANNELS.includes(t.channel) && <span className="ml-1 text-[10px] text-slate-400">soon</span>}</td>
                    <td className="px-3 py-2 text-xs text-slate-600">{t.category === 'marketing' ? 'Marketing' : 'Transactional'}</td>
                    <td className="px-3 py-2"><StatusBadge k={st.key} />{st.note && <p className="mt-0.5 text-[11px] text-slate-500">{st.note}</p>}</td>
                    <td className="px-3 py-2 text-xs text-slate-600">{t.approved_version ? `v${t.approved_version.version}` : '—'}</td>
                    <td className="max-w-[220px] truncate px-3 py-2 font-mono text-[11px] text-slate-600">{t.events.length ? t.events.map((e) => e.event_name).join(', ') : <span className="font-sans text-slate-400">Not used yet</span>}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-xs text-slate-500">{fmtTime(t.updated_at)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {rows.map((t) => <Tile key={t.id} t={t} onOpen={() => setOpen(t.id)} />)}
        </div>
      )}

      {open && <TemplateStudio api={api} qk={qk} can={can} id={open === 'new' ? null : open} initialEvent={all.find((t) => t.id === open)?.events[0]?.event_name}
        onClose={() => setOpen(null)} onChanged={(id) => { void qc.invalidateQueries({ queryKey: qk }); if (id) setOpen(id); }} />}
    </div>
  );
}

/** Card with a small look at the message itself (raw, with {{fields}} highlighted). */
function Tile({ t, onOpen }: { t: TemplateSummary; onOpen: () => void }) {
  const st = templateStatus(t); const Icon = CHANNEL_ICON[t.channel];
  const c = (t.latest ?? t.approved_version)?.content ?? {};
  const title = String(c.title ?? c.subject ?? c.template_name ?? '');
  const body = String(c.body ?? c.preheader ?? c.text ?? '');
  return (
    <button type="button" onClick={onOpen} className="group flex flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white text-left shadow-sm transition hover:border-brand-300 hover:shadow-md">
      <div className="flex h-32 items-center justify-center bg-gradient-to-br from-slate-100 to-slate-200/70 p-4">
        <div className="w-full max-w-[240px] rounded-xl border border-slate-200 bg-white p-2.5 shadow-lg">
          <div className="flex gap-2">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-slate-100"><Icon className="h-3.5 w-3.5 text-slate-500" /></span>
            <div className="min-w-0">
              <p className="truncate text-[11px] font-bold text-slate-900"><Highlight text={title || 'No title yet'} /></p>
              <p className="line-clamp-2 text-[10px] leading-snug text-slate-600"><Highlight text={body || '—'} /></p>
            </div>
          </div>
        </div>
      </div>
      <div className="flex flex-1 flex-col gap-1.5 p-4">
        <div className="flex items-start justify-between gap-2">
          <p className="min-w-0 truncate font-semibold text-slate-900 group-hover:text-brand-700">{t.name}</p>
          <StatusBadge k={st.key} />
        </div>
        <p className="text-xs text-slate-500">{CHANNEL_LABEL[t.channel]} · {t.category === 'marketing' ? 'Marketing' : 'Transactional'}{t.approved_version ? ` · live v${t.approved_version.version}` : ''}</p>
        <p className="mt-auto truncate pt-1 font-mono text-[11px] text-slate-500">{t.events.length ? t.events.map((e) => e.event_name).join(', ') : <span className="font-sans text-slate-400">Not used by any event yet</span>}</p>
      </div>
    </button>
  );
}

function Highlight({ text }: { text: string }) {
  const parts = text.split(/(\{\{[^}]*\}\})/g);
  return <>{parts.map((p, i) => (p.startsWith('{{') ? <span key={i} className="rounded bg-brand-50 px-0.5 font-mono text-brand-700">{p}</span> : p))}</>;
}
