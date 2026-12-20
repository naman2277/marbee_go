// Engagement step (decision_engagement): side-panel summary + Configure popup.
// Received or Clicked · date (last N … or between dates) · campaigns (search + pick, or typed name text) · channels.
// Engaged people go to the first output; everyone else to Not engaged (the complement). Checked on the server.
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CalendarRange, CheckCircle2, Inbox, Megaphone, MousePointerClick, Search, Settings2, X, XCircle } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { ENGAGEMENT_CHANNELS, ENGAGEMENT_UNITS, describeEngagement, engagementSettings, listSetting } from '@/lib/row-steps';

const s = (v: unknown) => (v === null || v === undefined ? '' : String(v));
const INPUT = 'h-9 rounded-lg border border-gray-200 bg-white px-3 text-xs text-gray-800 focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20';
const CHANNEL_LABEL: Record<string, string> = { email: 'Email', sms: 'SMS', whatsapp: 'WhatsApp', web_push: 'Web push', push: 'App push', rcs: 'RCS', in_app: 'In-app' };
const QUICK: Array<[number, string, string]> = [[60, 'minutes', '60 min'], [24, 'hours', '24 hours'], [7, 'days', '7 days'], [30, 'days', '30 days'], [90, 'days', '90 days'], [1, 'years', '1 year']];

type Props = {
  config: Record<string, unknown>;
  columns: string[];
  tenantId: string;
  environment: string;
  onPatch: (patch: Record<string, unknown>) => void;
};
type Campaign = { id: string; name: string; status: string };

/** Campaigns of this workspace (journeys with journey_type campaign). */
function useCampaigns(tenantId: string, environment: string) {
  const [list, setList] = useState<Campaign[] | null>(null);
  useEffect(() => {
    if (!tenantId) return;
    let live = true;
    void (async () => {
      const { data } = await supabase.from('journeys').select('id, name, status, settings')
        .eq('tenant_id', tenantId).eq('environment', environment).order('updated_at', { ascending: false }).limit(1000);
      const out = ((data ?? []) as Array<{ id: string; name: string | null; status: string | null; settings: Record<string, unknown> | null }>)
        .filter((j) => s(j.settings?.journey_type) === 'campaign')
        .map((j) => ({ id: j.id, name: j.name || 'Untitled campaign', status: s(j.status) }));
      if (live) setList(out);
    })().catch(() => { if (live) setList([]); });
    return () => { live = false; };
  }, [tenantId, environment]);
  return list;
}

export function EngagementStepConfig(props: Props) {
  const { config } = props;
  const [open, setOpen] = useState(false);
  const campaigns = useCampaigns(props.tenantId, props.environment);
  const names = useMemo(() => Object.fromEntries((campaigns ?? []).map((c) => [c.id, c.name])), [campaigns]);
  let problem = '';
  try { engagementSettings(config); } catch (e) { problem = e instanceof Error ? e.message : String(e); }
  const summary = describeEngagement(config, names);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  return (
    <div className="rounded-xl border border-gray-200 bg-white">
      <div className="space-y-1.5 px-3 py-2.5 text-xs">
        <p className="text-gray-700">{summary}</p>
        <p className="text-[11px] text-gray-400">Engaged → first output · everyone else → Not engaged</p>
        {problem && <p className="flex items-start gap-1.5 text-[11px] text-red-700"><XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />{problem}</p>}
      </div>
      <div className="border-t border-gray-100 p-3">
        <button type="button" onClick={() => setOpen(true)}
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white shadow-sm hover:bg-indigo-700">
          <Settings2 className="h-3.5 w-3.5" /> Configure
        </button>
      </div>
      {open && createPortal(
        <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-slate-900/40 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div role="dialog" aria-modal="true" aria-label="Configure Engagement" className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
            <div className="flex items-center gap-3 border-b border-gray-200 px-6 py-4">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600"><MousePointerClick className="h-4 w-4" /></span>
              <div>
                <h2 className="text-sm font-semibold text-gray-900">Engagement</h2>
                <p className="text-[11px] text-gray-500">Find people who received or clicked your messages</p>
              </div>
              <button type="button" onClick={() => setOpen(false)} aria-label="Close" className="ml-auto rounded-md p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700"><X className="h-4 w-4" /></button>
            </div>
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto bg-gray-50/60 px-6 py-5">
              <ActionCard {...props} />
              <DateCard {...props} />
              <CampaignCard {...props} campaigns={campaigns} names={names} />
              <ChannelCard {...props} />
              <PersonCard {...props} />
              {problem ? (
                <p className="flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-800"><XCircle className="mt-0.5 h-4 w-4 shrink-0" />{problem}</p>
              ) : (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-900">
                  <p className="flex items-center gap-1.5 font-semibold"><CheckCircle2 className="h-4 w-4" /> {summary}</p>
                  <p className="mt-1 text-emerald-800">People who match go to <b>Engaged</b>. Everyone else, including rows not linked to a customer, goes to <b>Not engaged</b>.</p>
                </div>
              )}
            </div>
            <div className="flex items-center justify-between border-t border-gray-200 px-6 py-3">
              <p className="text-[11px] text-gray-400">Message history is checked on the server when the workflow runs. Save the workflow to keep changes.</p>
              <button type="button" onClick={() => setOpen(false)} className="rounded-lg bg-indigo-600 px-5 py-2 text-xs font-semibold text-white hover:bg-indigo-700">Done</button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}

function ActionCard({ config, onPatch }: Props) {
  const action = s(config.action) === 'clicked' ? 'clicked' : 'received';
  const opts = [
    { id: 'received', icon: Inbox, title: 'Received', text: 'Was sent a message (sent, delivered, opened or clicked)' },
    { id: 'clicked', icon: MousePointerClick, title: 'Clicked', text: 'Clicked a message' },
  ] as const;
  return (
    <Card n={1} title="What did the person do?">
      <div className="grid gap-3 sm:grid-cols-2">
        {opts.map((o) => (
          <button key={o.id} type="button" onClick={() => onPatch({ action: o.id })} aria-pressed={action === o.id}
            className={`flex items-start gap-3 rounded-xl border p-3 text-left transition ${action === o.id ? 'border-indigo-400 bg-indigo-50 ring-2 ring-indigo-500/20' : 'border-gray-200 bg-white hover:border-gray-300'}`}>
            <o.icon className={`mt-0.5 h-5 w-5 ${action === o.id ? 'text-indigo-600' : 'text-gray-400'}`} />
            <span><span className="block text-sm font-semibold text-gray-900">{o.title}</span><span className="text-[11px] text-gray-500">{o.text}</span></span>
          </button>
        ))}
      </div>
      <label className="mt-3 flex items-center gap-2 text-xs text-gray-700">At least
        <input type="number" min={1} max={10000} value={s(config.min_count) || '1'} onChange={(e) => onPatch({ min_count: Math.max(1, Math.floor(Number(e.target.value) || 1)) })} className={`${INPUT} w-20`} aria-label="At least how many times" />
        time(s)
      </label>
    </Card>
  );
}

function DateCard({ config, onPatch }: Props) {
  const mode = s(config.date_mode) === 'between' ? 'between' : s(config.date_mode) === 'relative' ? 'relative' : 'last';
  const relUnit = s(config.rel_unit) || 'days';
  const within = Number(config.within ?? 7);
  const unit = s(config.unit) || 'days';
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  return (
    <Card n={2} title="When" icon={<CalendarRange className="h-3.5 w-3.5" />}>
      <div className="inline-flex rounded-lg border border-gray-200 bg-white p-0.5 text-[11px]">
        {([['last', 'In the last'], ['relative', 'Between … ago'], ['between', 'Between dates']] as const).map(([id, l]) => (
          <button key={id} type="button" onClick={() => onPatch({ date_mode: id })} className={`rounded-md px-3 py-1 font-semibold ${mode === id ? 'bg-indigo-600 text-white' : 'text-gray-600 hover:bg-gray-50'}`}>{l}</button>
        ))}
      </div>
      {mode === 'last' ? (
        <div className="mt-3">
          <div className="flex flex-wrap items-center gap-2">
            <input type="number" min={1} value={within} onChange={(e) => onPatch({ within: Math.max(1, Math.floor(Number(e.target.value) || 1)) })} className={`${INPUT} w-20`} aria-label="Time window" />
            <select value={unit} onChange={(e) => onPatch({ unit: e.target.value })} className={INPUT} aria-label="Time unit">
              {ENGAGEMENT_UNITS.map((u) => <option key={u} value={u}>{u[0].toUpperCase() + u.slice(1)}</option>)}
            </select>
          </div>
          <div className="mt-2 flex flex-wrap gap-1">
            {QUICK.map(([n, u, l]) => (
              <button key={l} type="button" onClick={() => onPatch({ within: n, unit: u })}
                className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${within === n && unit === u ? 'border-indigo-300 bg-indigo-50 text-indigo-700' : 'border-gray-200 bg-white text-gray-500 hover:border-gray-300'}`}>{l}</button>
            ))}
          </div>
        </div>
      ) : mode === 'relative' ? (
        <div className="mt-3">
          <div className="flex flex-wrap items-center gap-2 text-xs text-gray-600">
            From
            <input type="number" min={1} value={s(config.rel_from) || '30'} onChange={(e) => onPatch({ rel_from: Math.max(1, Math.floor(Number(e.target.value) || 1)) })} className={`${INPUT} w-20`} aria-label="Start, how long ago" />
            <select value={relUnit} onChange={(e) => onPatch({ rel_unit: e.target.value })} className={INPUT} aria-label="Unit">
              {ENGAGEMENT_UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
            </select>
            ago to
            <input type="number" min={0} value={s(config.rel_to) || '0'} onChange={(e) => onPatch({ rel_to: Math.max(0, Math.floor(Number(e.target.value) || 0)) })} className={`${INPUT} w-20`} aria-label="End, how long ago" />
            {relUnit} ago
          </div>
          <div className="mt-2 flex flex-wrap gap-1">
            {([[14, 7, '7-14 days ago'], [60, 30, '30-60 days ago'], [90, 30, '30-90 days ago'], [180, 90, '3-6 months ago']] as const).map(([x, y, l]) => (
              <button key={l} type="button" onClick={() => onPatch({ rel_from: x, rel_to: y, rel_unit: 'days' })}
                className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${Number(config.rel_from) === x && Number(config.rel_to) === y && relUnit === 'days' ? 'border-indigo-300 bg-indigo-50 text-indigo-700' : 'border-gray-200 bg-white text-gray-500 hover:border-gray-300'}`}>{l}</button>
            ))}
          </div>
          <p className="mt-1.5 text-[11px] text-gray-400">Counted back from the moment the workflow runs. 0 = up to now.</p>
        </div>
      ) : (
        <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-gray-600">
          From <input type="date" value={s(config.date_from)} max={s(config.date_to) || today} onChange={(e) => onPatch({ date_from: e.target.value })} className={INPUT} aria-label="Start date" />
          to <input type="date" value={s(config.date_to)} min={s(config.date_from) || undefined} max={today} onChange={(e) => onPatch({ date_to: e.target.value })} className={INPUT} aria-label="End date" />
          <span className="text-[11px] text-gray-400">India time, whole days</span>
        </div>
      )}
    </Card>
  );
}

/** Search box over campaigns: pick any number, or use the typed text as "campaign name contains". */
function CampaignCard({ config, onPatch, campaigns, names }: Props & { campaigns: Campaign[] | null; names: Record<string, string> }) {
  const ids = listSetting(config.campaign_ids);
  const typed = s(config.campaign_text);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const close = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);
  const shown = (campaigns ?? []).filter((c) => c.name.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 50);
  const add = (id: string) => { if (!ids.includes(id)) onPatch({ campaign_ids: [...ids, id] }); setQ(''); field.current?.focus(); setOpen(false); };
  const applyText = () => { if (q.trim()) { onPatch({ campaign_text: q.trim().slice(0, 100) }); setQ(''); setOpen(false); } };
  const textMatches = typed ? (campaigns ?? []).filter((c) => c.name.toLowerCase().includes(typed.toLowerCase())).length : 0;

  return (
    <Card n={3} title="Campaign" icon={<Megaphone className="h-3.5 w-3.5" />} hint="Leave empty for any campaign or message">
      <div ref={box} className="relative">
        <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-gray-400" />
        <input ref={field} value={q} onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (shown.length === 1 && shown[0].name.toLowerCase() === q.trim().toLowerCase()) add(shown[0].id); else applyText(); } }}
          placeholder="Search campaigns, or type part of a name and press Enter" className={`${INPUT} w-full pl-8`} aria-label="Search campaigns" role="combobox" aria-expanded={open} />
        {open && (
          <div className="absolute z-10 mt-1 max-h-64 w-full overflow-y-auto rounded-lg border border-gray-200 bg-white py-1 shadow-lg" role="listbox">
            {q.trim() && (
              <button type="button" onClick={applyText} className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-indigo-700 hover:bg-indigo-50">
                <Search className="h-3.5 w-3.5" /> Any campaign whose name contains “{q.trim()}”
              </button>
            )}
            {campaigns === null ? <p className="px-3 py-2 text-xs text-gray-400">Loading campaigns…</p>
              : !shown.length ? <p className="px-3 py-2 text-xs text-gray-400">No campaign matches</p>
              : shown.map((c) => (
                <button key={c.id} type="button" role="option" aria-selected={ids.includes(c.id)} onClick={() => add(c.id)} disabled={ids.includes(c.id)}
                  className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs text-gray-700 hover:bg-gray-50 disabled:opacity-40">
                  <span className="truncate">{c.name}</span><span className="shrink-0 text-[10px] uppercase text-gray-400">{c.status}</span>
                </button>
              ))}
          </div>
        )}
      </div>
      {(ids.length > 0 || typed) && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {ids.map((id) => (
            <span key={id} className="inline-flex items-center gap-1 rounded-full bg-indigo-600 py-1 pl-2.5 pr-1 text-[11px] font-semibold text-white">
              {names[id] ?? 'Campaign'}
              <button type="button" onClick={() => onPatch({ campaign_ids: ids.filter((x) => x !== id) })} aria-label={`Remove ${names[id] ?? 'campaign'}`} className="rounded-full p-0.5 hover:bg-white/20"><X className="h-3 w-3" /></button>
            </span>
          ))}
          {typed && (
            <span className="inline-flex items-center gap-1 rounded-full border border-indigo-300 bg-indigo-50 py-1 pl-2.5 pr-1 text-[11px] font-semibold text-indigo-700">
              Name contains “{typed}” <span className="font-normal text-indigo-500">· {textMatches} now</span>
              <button type="button" onClick={() => onPatch({ campaign_text: '' })} aria-label="Remove name text" className="rounded-full p-0.5 hover:bg-indigo-100"><X className="h-3 w-3" /></button>
            </span>
          )}
        </div>
      )}
      {ids.length > 0 && <DeliveryPicker campaignIds={ids} names={names} picked={listSetting(config.delivery_ids)} onChange={(d) => onPatch({ delivery_ids: d })} />}
      <p className="mt-2 text-[11px] text-gray-500">A typed name is matched when the workflow runs, so new campaigns with that name are included.</p>
    </Card>
  );
}

function ChannelCard({ config, onPatch }: Props) {
  const ch = listSetting(config.channels);
  const toggle = (c: string) => onPatch({ channels: ch.includes(c) ? ch.filter((x) => x !== c) : [...ch, c] });
  return (
    <Card n={4} title="Channel">
      <div className="flex flex-wrap gap-1.5">
        <Chip on={!ch.length} onClick={() => onPatch({ channels: [] })}>Any channel</Chip>
        {ENGAGEMENT_CHANNELS.map((c) => <Chip key={c} on={ch.includes(c)} onClick={() => toggle(c)}>{CHANNEL_LABEL[c]}</Chip>)}
      </div>
    </Card>
  );
}

function PersonCard({ config, columns, onPatch }: Props) {
  const idCols = columns.filter((c) => /(^|_)(id|email|mobile|phone)$/i.test(c));
  return (
    <Card n={5} title="More options">
      <div className="grid gap-3 md:grid-cols-2">
        <label className="block text-[11px] font-semibold text-gray-700">Find each person by
          <select value={s(config.match_column)} onChange={(e) => onPatch({ match_column: e.target.value })} className={`${INPUT} mt-1 w-full font-mono`}>
            <option value="">Automatic (customer_id, id, then email)</option>
            {(idCols.length ? idCols : columns).map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
          <span className="mt-1 block font-normal text-gray-500">A customer id, email or mobile; emails and mobiles are looked up in your customers.</span>
        </label>
        <label className="block text-[11px] font-semibold text-gray-700">Save the count as a column (optional)
          <input value={s(config.save_as)} onChange={(e) => onPatch({ save_as: e.target.value.replace(/[^A-Za-z0-9_]/g, '').slice(0, 63) })} placeholder={s(config.action) === 'clicked' ? 'e.g. clicks_last_7_days' : 'e.g. messages_last_7_days'} className={`${INPUT} mt-1 w-full font-mono`} />
        </label>
      </div>
    </Card>
  );
}

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={on}
      className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold transition ${on ? 'border-indigo-300 bg-indigo-600 text-white' : 'border-gray-200 bg-white text-gray-600 hover:border-indigo-300'}`}>
      {children}
    </button>
  );
}

function Card({ n, title, hint, icon, children }: { n: number; title: string; hint?: string; icon?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
      <div className="mb-3 flex items-center gap-2">
        <span className="flex h-5 w-5 items-center justify-center rounded-full bg-indigo-600 text-[10px] font-bold text-white">{n}</span>
        <h3 className="flex items-center gap-1 text-sm font-semibold text-gray-900">{icon}{title}</h3>
        {hint && <span className="text-[11px] text-gray-400">· {hint}</span>}
      </div>
      {children}
    </section>
  );
}

type Delivery = { id: string; name: string | null; channel: string; status: string; created_at: string; campaign_id: string };

/** Optional: narrow each picked campaign to some of its deliveries. A campaign with none picked counts whole. */
function DeliveryPicker({ campaignIds, names, picked, onChange }: { campaignIds: string[]; names: Record<string, string>; picked: string[]; onChange: (ids: string[]) => void }) {
  const [list, setList] = useState<Delivery[] | null>(null);
  const key = campaignIds.join(',');
  useEffect(() => {
    let live = true;
    setList(null);
    void (async () => {
      const { data } = await supabase.from('deliveries').select('id, name, channel, status, created_at, campaign_id')
        .in('campaign_id', key.split(',')).order('created_at', { ascending: false }).limit(300);
      if (live) setList((data ?? []) as Delivery[]);
    })().catch(() => { if (live) setList([]); });
    return () => { live = false; };
  }, [key]);
  // Drop picks that no longer belong to a picked campaign.
  useEffect(() => {
    if (!list) return;
    const keep = picked.filter((id) => list.some((d) => d.id === id));
    if (keep.length !== picked.length) onChange(keep);
  }, [list, picked, onChange]);
  if (list === null) return <p className="mt-3 text-[11px] text-gray-400">Loading deliveries…</p>;
  const label = (d: Delivery) => d.name || `${CHANNEL_LABEL[d.channel] ?? d.channel} delivery`;
  return (
    <div className="mt-3 rounded-lg border border-gray-200 bg-gray-50/70 p-3">
      <p className="text-[11px] font-semibold text-gray-700">Deliveries (optional) <span className="font-normal text-gray-500">· leave a campaign on "All deliveries" to count every message it sent</span></p>
      {campaignIds.map((cid) => {
        const own = list.filter((d) => d.campaign_id === cid);
        const mine = own.filter((d) => picked.includes(d.id)).map((d) => d.id);
        return (
          <div key={cid} className="mt-2">
            <p className="mb-1 text-[11px] font-medium text-gray-600">{names[cid] ?? 'Campaign'}</p>
            {!own.length ? <p className="text-[11px] text-gray-400">No deliveries yet: every message of this campaign counts.</p> : (
              <div className="flex flex-wrap gap-1.5">
                <Chip on={!mine.length} onClick={() => onChange(picked.filter((p) => !mine.includes(p)))}>All deliveries</Chip>
                {own.map((d) => (
                  <Chip key={d.id} on={picked.includes(d.id)} onClick={() => onChange(picked.includes(d.id) ? picked.filter((p) => p !== d.id) : [...picked, d.id])}>
                    {label(d)} <span className="font-normal opacity-70">· {CHANNEL_LABEL[d.channel] ?? d.channel} · {new Date(d.created_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })}</span>
                  </Chip>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
