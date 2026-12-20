// Refine Records (step type transform_select, was "Select Fields"): side-panel summary + Configure popup.
// 1. Contact history: keep people by the messages they received (customer_delivery_log, checked on the server):
//    received at least / at most / no messages, in the last N minutes..years, by channel, campaign, delivery, status.
// 2. Columns: keep or remove columns.
import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { CheckCircle2, Columns3, History, Info, Megaphone, Plus, Search, Settings2, Trash2, X, XCircle } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import {
  CONTACT_CHANNELS, CONTACT_UNITS, MAX_CONTACT_RULES, contactRules, describeContactRule, listSetting,
  type ContactRule, type ContactUnit,
} from '@/lib/row-steps';

const s = (v: unknown) => (v === null || v === undefined ? '' : String(v));
const INPUT = 'h-9 rounded-lg border border-gray-200 bg-white px-3 text-xs text-gray-800 focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20';

type Props = {
  config: Record<string, unknown>;
  columns: string[];
  rows: Record<string, unknown>[];
  tenantId: string;
  environment: string;
  onPatch: (patch: Record<string, unknown>) => void;
};

const CHANNEL_LABEL: Record<string, string> = { email: 'Email', sms: 'SMS', whatsapp: 'WhatsApp', web_push: 'Web push', push: 'App push', rcs: 'RCS', in_app: 'In-app' };
const STATUS_OPTIONS: Array<[string, string, string]> = [
  ['sent', 'Sent', 'Queued, sent, delivered, opened or clicked'],
  ['delivered', 'Delivered', 'Delivered, opened or clicked'],
  ['engaged', 'Opened or clicked', 'The person engaged'],
  ['clicked', 'Clicked', 'Only clicks'],
  ['failed', 'Failed', 'Failed or bounced'],
  ['any', 'Any attempt', 'Every logged message'],
];
const QUICK: Array<[number, ContactUnit, string]> = [[60, 'minutes', '60 min'], [24, 'hours', '24 hours'], [7, 'days', '7 days'], [30, 'days', '30 days'], [90, 'days', '90 days'], [1, 'years', '1 year']];
const NEW_RULE: ContactRule = { condition: 'none', count: 1, within: 7, unit: 'days', channels: [], campaign_ids: [], delivery_ids: [], status: 'sent', save_as: '' };

type Campaign = { id: string; name: string; status: string };
type Delivery = { id: string; name: string; channel: string; status: string; created_at: string };

function rawRules(config: Record<string, unknown>): ContactRule[] {
  const raw = Array.isArray(config.contact_rules) ? config.contact_rules : [];
  return raw.map((r) => ({ ...NEW_RULE, ...(r as Partial<ContactRule>) }));
}

/** Campaigns of this workspace (journeys with journey_type campaign), loaded when the popup opens. */
function useCampaigns(tenantId: string, environment: string, load: boolean) {
  const [list, setList] = useState<Campaign[] | null>(null);
  useEffect(() => {
    if (!load || list || !tenantId) return;
    let live = true;
    void (async () => {
      const { data } = await supabase.from('journeys').select('id, name, status, settings')
        .eq('tenant_id', tenantId).eq('environment', environment).order('updated_at', { ascending: false }).limit(500);
      const out = ((data ?? []) as Array<{ id: string; name: string | null; status: string | null; settings: Record<string, unknown> | null }>)
        .filter((j) => s(j.settings?.journey_type) === 'campaign')
        .map((j) => ({ id: j.id, name: j.name || 'Untitled campaign', status: s(j.status) }));
      if (live) setList(out);
    })().catch(() => { if (live) setList([]); });
    return () => { live = false; };
  }, [load, list, tenantId, environment]);
  return list;
}

function useDeliveries(campaignId: string) {
  const [state, setState] = useState<{ id: string; list: Delivery[] } | null>(null);
  useEffect(() => {
    if (!campaignId || state?.id === campaignId) return;
    let live = true;
    void (async () => {
      const { data } = await supabase.from('deliveries').select('id, name, channel, status, created_at')
        .eq('campaign_id', campaignId).order('created_at', { ascending: false }).limit(50);
      if (live) setState({ id: campaignId, list: ((data ?? []) as Delivery[]) });
    })().catch(() => { if (live) setState({ id: campaignId, list: [] }); });
    return () => { live = false; };
  }, [campaignId, state?.id]);
  return state?.id === campaignId ? state.list : null;
}

export function RefineRecordsConfig(props: Props) {
  const { config } = props;
  const [open, setOpen] = useState(false);
  const campaigns = useCampaigns(props.tenantId, props.environment, open || (config.contact_check === true));
  const names = useMemo(() => Object.fromEntries((campaigns ?? []).map((c) => [c.id, c.name])), [campaigns]);
  const on = config.contact_check === true;
  const rules = rawRules(config);
  let problem = '';
  try { if (on) { if (!rules.length) problem = 'Add a contact rule or switch the check off.'; else contactRules(config); } } catch (e) { problem = e instanceof Error ? e.message : String(e); }
  const fields = listSetting(config.fields);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  return (
    <div className="rounded-xl border border-gray-200 bg-white">
      <div className="space-y-1.5 px-3 py-2.5 text-xs">
        <Row label="Contact" value={on && rules.length ? `${rules.length} rule${rules.length === 1 ? '' : 's'} · ${s(config.contact_combine) === 'any' ? 'any' : 'all'} must match` : 'Off'} />
        {on && rules.slice(0, 2).map((r, i) => <p key={i} className="truncate pl-[88px] text-[11px] text-gray-500" title={describeContactRule(r, names)}>{describeContactRule(r, names)}</p>)}
        <Row label="Columns" value={fields.length ? `${config.exclude === true ? 'Remove' : 'Keep'} ${fields.length}` : 'All columns'} />
        {on && <Row label="Outputs" value={config.emit_not_matched === true ? 'Matched + Not matched' : 'Matched only'} />}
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
          <div role="dialog" aria-modal="true" aria-label="Configure Refine Records" className="flex h-[88vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
            <div className="flex items-center gap-3 border-b border-gray-200 px-6 py-4">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600"><History className="h-4 w-4" /></span>
              <div>
                <h2 className="text-sm font-semibold text-gray-900">Refine Records</h2>
                <p className="text-[11px] text-gray-500">Keep people by the messages they received, and keep only the columns you need</p>
              </div>
              <button type="button" onClick={() => setOpen(false)} aria-label="Close" className="ml-auto rounded-md p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700"><X className="h-4 w-4" /></button>
            </div>
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto bg-gray-50/60 px-6 py-5">
              <ContactCard {...props} rules={rules} campaigns={campaigns} names={names} problem={problem} />
              <ColumnsCard {...props} />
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

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex gap-2">
      <span className="w-20 shrink-0 text-gray-400">{label}</span>
      <span className="min-w-0 flex-1 truncate text-gray-700" title={value}>{value}</span>
    </div>
  );
}

function ContactCard({ config, columns, onPatch, rules, campaigns, names, problem }: Props & { rules: ContactRule[]; campaigns: Campaign[] | null; names: Record<string, string>; problem: string }) {
  const on = config.contact_check === true;
  const setRules = (next: ContactRule[]) => onPatch({ contact_rules: next });
  const update = (i: number, patch: Partial<ContactRule>) => setRules(rules.map((r, k) => (k === i ? { ...r, ...patch } : r)));
  const idCols = columns.filter((c) => /(^|_)(id|email|mobile|phone)$/i.test(c) || c === 'id');
  return (
    <Card n={1} title="Contact history" hint="Keep people by the messages they received">
      <label className="flex cursor-pointer items-center gap-2.5">
        <input type="checkbox" checked={on} onChange={(e) => onPatch({ contact_check: e.target.checked, ...(e.target.checked && !rules.length ? { contact_rules: [NEW_RULE] } : {}) })} className="h-4 w-4 accent-indigo-600" />
        <span className="text-xs font-semibold text-gray-800">Check the messages each person received</span>
      </label>
      {!on ? (
        <p className="mt-2 text-[11px] text-gray-500">Off: every row goes ahead. Turn it on to keep, for example, people who got no message in the last 24 hours, or who clicked a campaign last week.</p>
      ) : (
        <div className="mt-4 space-y-4">
          <div className="grid gap-3 md:grid-cols-2">
            <label className="block text-[11px] font-semibold text-gray-700">Find each person by
              <select value={s(config.contact_match)} onChange={(e) => onPatch({ contact_match: e.target.value })} className={`${INPUT} mt-1 w-full font-mono`}>
                <option value="">Automatic (customer_id, id, then email)</option>
                {(idCols.length ? idCols : columns).map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
              <span className="mt-1 block font-normal text-gray-500">A customer id, an email or a mobile number; emails and mobiles are looked up in your customers.</span>
            </label>
            <label className="block text-[11px] font-semibold text-gray-700">Rows not linked to a customer
              <select value={s(config.contact_unknown) || 'not_matched'} onChange={(e) => onPatch({ contact_unknown: e.target.value })} className={`${INPUT} mt-1 w-full`}>
                <option value="not_matched">Treat as not matched</option>
                <option value="match">Treat as matched (never contacted)</option>
              </select>
            </label>
          </div>

          {rules.map((r, i) => (
            <RuleEditor key={i} index={i} rule={r} campaigns={campaigns} names={names} onChange={(p) => update(i, p)}
              onRemove={rules.length > 1 ? () => setRules(rules.filter((_, k) => k !== i)) : undefined} />
          ))}

          <div className="flex flex-wrap items-center gap-3">
            {rules.length < MAX_CONTACT_RULES && (
              <button type="button" onClick={() => setRules([...rules, NEW_RULE])} className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold text-indigo-600 hover:bg-indigo-50">
                <Plus className="h-3.5 w-3.5" /> Add a rule
              </button>
            )}
            {rules.length > 1 && (
              <div className="inline-flex rounded-lg border border-gray-200 bg-white p-0.5 text-[11px]">
                {(['all', 'any'] as const).map((c) => (
                  <button key={c} type="button" onClick={() => onPatch({ contact_combine: c })}
                    className={`rounded-md px-2.5 py-1 font-semibold ${(s(config.contact_combine) || 'all') === c ? 'bg-indigo-600 text-white' : 'text-gray-600 hover:bg-gray-50'}`}>
                    {c === 'all' ? 'All rules must match' : 'Any rule can match'}
                  </button>
                ))}
              </div>
            )}
          </div>

          <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-gray-200 bg-white px-3 py-2.5">
            <input type="checkbox" checked={config.emit_not_matched === true} onChange={(e) => onPatch({ emit_not_matched: e.target.checked })} className="mt-0.5 h-4 w-4 accent-indigo-600" />
            <span className="text-xs text-gray-700">Send people who do not match to a second output
              <span className="block text-[11px] text-gray-500">Adds <b>Matched</b> and <b>Not matched</b> outputs on the step. Off: people who do not match stop here.</span></span>
          </label>

          {problem ? (
            <p className="flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-[11px] text-red-800"><XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />{problem}</p>
          ) : (
            <div className="rounded-lg bg-emerald-50 px-3 py-2 text-[11px] text-emerald-900">
              <p className="flex items-center gap-1.5 font-semibold"><CheckCircle2 className="h-3.5 w-3.5" /> Goes ahead when {rules.length > 1 ? ((s(config.contact_combine) || 'all') === 'all' ? 'all of these are true' : 'any of these is true') : 'this is true'}:</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-5">{rules.map((r, i) => <li key={i}>{describeContactRule(r, names)}</li>)}</ul>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

function RuleEditor({ index, rule, campaigns, names, onChange, onRemove }: { index: number; rule: ContactRule; campaigns: Campaign[] | null; names: Record<string, string>; onChange: (p: Partial<ContactRule>) => void; onRemove?: () => void }) {
  const campaignId = rule.campaign_ids[0] ?? '';
  const deliveries = useDeliveries(campaignId);
  const deliveryNames = useMemo(() => Object.fromEntries((deliveries ?? []).map((d) => [d.id, d.name || `${CHANNEL_LABEL[d.channel] ?? d.channel} delivery`])), [deliveries]);
  const campaignChannels = new Set((deliveries ?? []).map((d) => d.channel));
  const toggleChannel = (c: string) => onChange({ channels: rule.channels.includes(c) ? rule.channels.filter((x) => x !== c) : [...rule.channels, c] });
  const toggleDelivery = (d: string) => onChange({ delivery_ids: rule.delivery_ids.includes(d) ? rule.delivery_ids.filter((x) => x !== d) : [...rule.delivery_ids, d] });

  return (
    <section className="rounded-xl border border-gray-200 bg-white p-4">
      <div className="mb-3 flex items-center gap-2">
        <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-indigo-700">Rule {index + 1}</span>
        <span className="min-w-0 flex-1 truncate text-[11px] text-gray-500">{describeContactRule(rule, { ...names, ...deliveryNames })}</span>
        {onRemove && <button type="button" onClick={onRemove} aria-label={`Remove rule ${index + 1}`} className="rounded-md p-1.5 text-gray-400 hover:bg-red-50 hover:text-red-600"><Trash2 className="h-3.5 w-3.5" /></button>}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Field label="Condition">
          <div className="flex flex-wrap items-center gap-2">
            <select value={rule.condition} onChange={(e) => onChange({ condition: e.target.value as ContactRule['condition'], count: e.target.value === 'at_most' ? Math.max(0, rule.count) : Math.max(1, rule.count) })} className={INPUT} aria-label="Condition">
              <option value="none">Received no messages</option>
              <option value="at_least">Received at least</option>
              <option value="at_most">Received at most</option>
            </select>
            {rule.condition !== 'none' && (
              <>
                <input type="number" min={rule.condition === 'at_least' ? 1 : 0} max={10000} value={rule.count} onChange={(e) => onChange({ count: Math.max(0, Math.floor(Number(e.target.value) || 0)) })} className={`${INPUT} w-20`} aria-label="Number of messages" />
                <span className="text-xs text-gray-600">message{rule.count === 1 ? '' : 's'}</span>
              </>
            )}
          </div>
        </Field>
        <Field label="In the last">
          <div className="flex flex-wrap items-center gap-2">
            <input type="number" min={1} value={rule.within} onChange={(e) => onChange({ within: Math.max(1, Math.floor(Number(e.target.value) || 1)) })} className={`${INPUT} w-20`} aria-label="Time window" />
            <select value={rule.unit} onChange={(e) => onChange({ unit: e.target.value as ContactUnit })} className={INPUT} aria-label="Time unit">
              {CONTACT_UNITS.map((u) => <option key={u} value={u}>{u[0].toUpperCase() + u.slice(1)}</option>)}
            </select>
          </div>
          <div className="mt-1.5 flex flex-wrap gap-1">
            {QUICK.map(([n, u, l]) => (
              <button key={l} type="button" onClick={() => onChange({ within: n, unit: u })}
                className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${rule.within === n && rule.unit === u ? 'border-indigo-300 bg-indigo-50 text-indigo-700' : 'border-gray-200 text-gray-500 hover:border-gray-300'}`}>{l}</button>
            ))}
          </div>
        </Field>

        <Field label="Campaign" icon={<Megaphone className="h-3 w-3" />}>
          <select value={campaignId} onChange={(e) => onChange({ campaign_ids: e.target.value ? [e.target.value] : [], delivery_ids: [] })} className={`${INPUT} w-full`} aria-label="Campaign">
            <option value="">Any campaign or message</option>
            {campaignId && !campaigns?.some((c) => c.id === campaignId) && <option value={campaignId}>{names[campaignId] ?? 'Selected campaign'}</option>}
            {(campaigns ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}{c.status ? ` · ${c.status}` : ''}</option>)}
          </select>
          {!campaigns && <span className="mt-1 block text-[11px] text-gray-400">Loading campaigns…</span>}
          {campaignId && (
            <div className="mt-2">
              <span className="text-[11px] font-semibold text-gray-600">Deliveries of this campaign</span>
              {deliveries === null ? <p className="text-[11px] text-gray-400">Loading…</p>
                : !deliveries.length ? <p className="text-[11px] text-gray-400">No deliveries yet: every message of the campaign counts.</p>
                : (
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    <Chip on={!rule.delivery_ids.length} onClick={() => onChange({ delivery_ids: [] })}>All deliveries</Chip>
                    {deliveries.map((d) => (
                      <Chip key={d.id} on={rule.delivery_ids.includes(d.id)} onClick={() => toggleDelivery(d.id)} title={`${d.status} · ${new Date(d.created_at).toLocaleDateString('en-IN')}`}>
                        {deliveryNames[d.id]} <span className="opacity-60">· {CHANNEL_LABEL[d.channel] ?? d.channel}</span>
                      </Chip>
                    ))}
                  </div>
                )}
            </div>
          )}
        </Field>
        <Field label="Channel">
          <div className="flex flex-wrap gap-1.5">
            <Chip on={!rule.channels.length} onClick={() => onChange({ channels: [] })}>Any channel</Chip>
            {CONTACT_CHANNELS.map((c) => (
              <Chip key={c} on={rule.channels.includes(c)} onClick={() => toggleChannel(c)} dim={campaignChannels.size > 0 && !campaignChannels.has(c)}>{CHANNEL_LABEL[c]}</Chip>
            ))}
          </div>
          {campaignChannels.size > 0 && <span className="mt-1 block text-[11px] text-gray-400">This campaign sends {[...campaignChannels].map((c) => CHANNEL_LABEL[c] ?? c).join(', ')}.</span>}
        </Field>

        <Field label="Message status">
          <select value={rule.status} onChange={(e) => onChange({ status: e.target.value })} className={`${INPUT} w-full`} aria-label="Message status">
            {STATUS_OPTIONS.map(([id, l, h]) => <option key={id} value={id}>{l} — {h}</option>)}
          </select>
        </Field>
        <Field label="Save the count as a column (optional)">
          <input value={rule.save_as} onChange={(e) => onChange({ save_as: e.target.value.replace(/[^A-Za-z0-9_]/g, '').slice(0, 63) })} placeholder={`e.g. messages_last_${rule.within}_${rule.unit}`} className={`${INPUT} w-full font-mono`} aria-label="Column for the count" />
        </Field>
      </div>
    </section>
  );
}

function ColumnsCard({ config, columns, onPatch }: Props) {
  const [q, setQ] = useState('');
  const fields = listSetting(config.fields);
  const exclude = config.exclude === true;
  const all = [...new Set([...columns, ...fields])];
  const shown = all.filter((c) => c.toLowerCase().includes(q.toLowerCase()));
  const toggle = (c: string) => onPatch({ fields: (fields.includes(c) ? fields.filter((x) => x !== c) : [...fields, c]).join(', ') });
  return (
    <Card n={2} title="Columns" hint={fields.length ? `${exclude ? 'Removing' : 'Keeping'} ${fields.length} of ${all.length}` : 'All columns go ahead'}>
      <div className="flex flex-wrap items-center gap-3">
        <div className="inline-flex rounded-lg border border-gray-200 bg-white p-0.5 text-[11px]">
          {([[false, 'Keep the picked columns'], [true, 'Remove the picked columns']] as const).map(([v, l]) => (
            <button key={l} type="button" onClick={() => onPatch({ exclude: v })} className={`rounded-md px-2.5 py-1 font-semibold ${exclude === v ? 'bg-indigo-600 text-white' : 'text-gray-600 hover:bg-gray-50'}`}>{l}</button>
          ))}
        </div>
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-gray-400" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search columns" className={`${INPUT} w-56 pl-8`} aria-label="Search columns" />
        </div>
        <button type="button" onClick={() => onPatch({ fields: [...new Set([...fields, ...shown])].join(', ') })} className="text-[11px] font-semibold text-indigo-600 hover:underline">Pick {q ? 'shown' : 'all'}</button>
        <button type="button" onClick={() => onPatch({ fields: '' })} className="text-[11px] font-semibold text-gray-500 hover:underline">Clear</button>
      </div>
      {all.length ? (
        <div className="mt-3 flex max-h-64 flex-wrap gap-1.5 overflow-y-auto">
          {shown.map((c) => <Chip key={c} mono on={fields.includes(c)} onClick={() => toggle(c)} danger={exclude}>{c}{!columns.includes(c) ? ' (not seen)' : ''}</Chip>)}
        </div>
      ) : (
        <p className="mt-3 flex items-center gap-1.5 text-[11px] text-gray-500"><Info className="h-3.5 w-3.5" /> Run the workflow once to list the columns, or type them:
          <input value={fields.join(', ')} onChange={(e) => onPatch({ fields: e.target.value })} placeholder="email, first_name" className={`${INPUT} ml-1 w-72 font-mono`} aria-label="Columns" />
        </p>
      )}
      <p className="mt-2 flex items-center gap-1.5 text-[11px] text-gray-500"><Columns3 className="h-3.5 w-3.5" />
        {fields.length ? (exclude ? `${fields.length} column(s) removed; the rest go ahead.` : `Only ${fields.length} column(s) go ahead${(Array.isArray(config.contact_rules) && config.contact_check === true) ? ', plus any saved counts' : ''}.`) : 'Nothing picked: every column goes ahead.'}
      </p>
    </Card>
  );
}

function Chip({ on, onClick, children, mono, dim, danger, title }: { on: boolean; onClick: () => void; children: React.ReactNode; mono?: boolean; dim?: boolean; danger?: boolean; title?: string }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={on} title={title}
      className={`rounded-full border px-2.5 py-1 text-[11px] transition ${mono ? 'font-mono' : 'font-semibold'} ${on ? (danger ? 'border-red-300 bg-red-600 text-white line-through' : 'border-indigo-300 bg-indigo-600 text-white') : `border-gray-200 bg-white text-gray-600 hover:border-indigo-300 ${dim ? 'opacity-50' : ''}`}`}>
      {children}
    </button>
  );
}

function Field({ label, icon, children }: { label: string; icon?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div>
      <span className="mb-1 flex items-center gap-1 text-[11px] font-semibold text-gray-700">{icon}{label}</span>
      {children}
    </div>
  );
}

function Card({ n, title, hint, children }: { n: number; title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
      <div className="mb-3 flex items-center gap-2">
        <span className="flex h-5 w-5 items-center justify-center rounded-full bg-indigo-600 text-[10px] font-bold text-white">{n}</span>
        <h3 className="text-sm font-semibold text-gray-900">{title}</h3>
        {hint && <span className="text-[11px] text-gray-400">· {hint}</span>}
      </div>
      {children}
    </section>
  );
}
