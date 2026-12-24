import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, ExternalLink, Link2, Plus, X } from 'lucide-react';
import { Badge, Button, Card, EmptyState } from '@/components/ui';
import { ImagePicker } from '@/components/landing-pages/ImagePicker';
import { CentreView, PreferenceFrame, UnsubscribeView } from '@/components/preferences/PreferenceView';
import { ConditionsEditor } from '@/components/subscriptions/SuppressionRulesTab';
import { useAuth } from '@/contexts/AuthContext';
import { useLeaveGuard } from '@/hooks/useLeaveGuard';
import { copyText } from '@/lib/schema-export';
import { cleanCondition, fetchRuleFields, operatorsFor, validateCondition, type ProfileCondition } from '@/lib/preferences';
import { fetchInformationServices } from '@/lib/subscriptions';
import { fetchPreferenceActivity, fetchPreferencePages, makePersonLink, savePreferencePages, type PreferenceEvent } from '@/lib/preference-pages-api';
import { MESSAGE_CHANNELS, PROFILE_FIELDS, channelName, pageProblem, ruleFor, type CentreSettings, type PageKind, type PreferencePages, type PublicPage, type ServiceRule, type UnsubscribeSettings } from '@/lib/preference-pages';

const box = 'mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none disabled:bg-slate-50';
const TITLES: Record<PageKind, { name: string; what: string }> = {
  unsubscribe: { name: 'Unsubscribe page', what: 'Opens from the Unsubscribe link in your emails. Each link is signed for one customer.' },
  centre: { name: 'Preference centre', what: 'Customers choose channels and subscriptions, and correct their details. Each link is signed for one customer.' },
};

function Text({ label, value, onChange, area, max = 200, hint }: { label: string; value: string; onChange: (v: string) => void; area?: boolean; max?: number; hint?: string }) {
  return (
    <label className="block text-sm font-medium text-slate-700">{label}
      {area ? <textarea rows={3} maxLength={max} value={value} onChange={(e) => onChange(e.target.value)} className={`${box} font-normal`} /> : <input maxLength={max} value={value} onChange={(e) => onChange(e.target.value)} className={`${box} font-normal`} />}
      {hint && <span className="mt-1 block text-xs font-normal text-slate-500">{hint}</span>}
    </label>
  );
}
const Check = ({ label, on, onChange }: { label: string; on: boolean; onChange: (v: boolean) => void }) => (
  <label className="flex cursor-pointer items-start gap-2 text-sm text-slate-700"><input type="checkbox" className="mt-0.5" checked={on} onChange={(e) => onChange(e.target.checked)} />{label}</label>
);
const Part = ({ title, children }: { title: string; children: React.ReactNode }) => <Card className="space-y-4 p-5"><h2 className="font-semibold text-slate-900">{title}</h2>{children}</Card>;

/** Settings of one of Marbee's two ready-made pages, with a live preview, personal links and who used it. */
export function DefaultPageEditor() {
  const { kind: raw } = useParams();
  const kind: PageKind = raw === 'preferences' ? 'centre' : 'unsubscribe';
  const { tenantId, environment } = useAuth();
  const query = useQuery({ queryKey: ['preference-pages', tenantId, environment], queryFn: () => fetchPreferencePages(tenantId, environment), enabled: Boolean(tenantId) });
  if (query.isLoading) return <div className="py-16 text-center text-sm text-slate-500">Loading…</div>;
  if (!query.data) return <EmptyState title="This page could not be opened" description={(query.error as Error | null)?.message ?? 'Please try again.'} action={<Button onClick={() => void query.refetch()}>Try again</Button>} />;
  return <Editor key={`${tenantId}${environment}`} kind={kind} initial={query.data.pages} />;
}

function Editor({ kind, initial }: { kind: PageKind; initial: PreferencePages }) {
  const { tenantId, environment, tenantName, hasPermission } = useAuth();
  const queryClient = useQueryClient();
  const canEdit = hasPermission('content.manage');
  const [saved, setSaved] = useState(initial);
  const [p, setP] = useState(initial);
  const [tab, setTab] = useState<'settings' | 'activity'>('settings');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [linking, setLinking] = useState(false);
  const dirty = JSON.stringify(p) !== JSON.stringify(saved);
  useLeaveGuard(dirty);
  const services = useQuery({ queryKey: ['information-services', tenantId, environment], queryFn: () => fetchInformationServices(tenantId, environment) });
  const marketing = (services.data ?? []).filter((s) => s.status === 'active' && (s as { purpose?: string }).purpose !== 'transactional');
  const fields = useQuery({ queryKey: ['suppression-rule-fields'], queryFn: fetchRuleFields, staleTime: 300_000, enabled: kind === 'centre' });

  const set = (next: PreferencePages) => { setP(next); setNote(null); };
  const brand = (v: Partial<PreferencePages['brand']>) => set({ ...p, brand: { ...p.brand, ...v } });
  const unsub = (v: Partial<UnsubscribeSettings>) => set({ ...p, unsubscribe: { ...p.unsubscribe, ...v } });
  const centre = (v: Partial<CentreSettings>) => set({ ...p, centre: { ...p.centre, ...v } });
  const rule = (r: ServiceRule) => centre({ services: [...p.centre.services.filter((x) => x.id !== r.id), r] });

  const save = async () => {
    const list = fields.data ?? [];
    // A subscription that was deleted since is dropped from the list.
    const known = services.data ? p.centre.services.filter((r) => services.data.some((s) => s.id === r.id)) : p.centre.services;
    const next = { ...p, centre: { ...p.centre, services: known.map((r) => (r.show === 'conditions' && list.length ? { ...r, conditions: (r.conditions ?? []).map((c) => cleanCondition(c, list)) } : r)) } };
    const wrong = pageProblem(next) ?? (list.length ? next.centre.services.flatMap((r) => (r.show === 'conditions' ? (r.conditions ?? []).map((c) => validateCondition(c, list)) : [])).find(Boolean) : null);
    if (wrong) { setNote({ ok: false, text: wrong }); return; }
    setBusy(true); setNote(null);
    try { await savePreferencePages(tenantId, environment, next); setP(next); setSaved(next); setNote({ ok: true, text: 'Saved. The page is live with these settings.' }); void queryClient.invalidateQueries({ queryKey: ['preference-pages'] }); }
    catch (e) { setNote({ ok: false, text: e instanceof Error ? e.message : 'Not saved. Please try again.' }); }
    setBusy(false);
  };

  // Made-up visitor for the preview.
  const example = useMemo<PublicPage>(() => ({
    ok: true, found: true, test: false, company: tenantName ?? 'Your company', brand: p.brand, unsubscribe: p.unsubscribe, centre: p.centre, channel: 'email', address: 'a***@example.com', same_address: true, subscribed: true,
    service: kind === 'unsubscribe' && marketing[0] ? { id: marketing[0].id, name: marketing[0].name } : null,
    fields: p.centre.fields.map((field) => ({ field, value: ({ first_name: 'Asha', last_name: 'Rao', city: 'Pune' } as Record<string, string>)[field] ?? '' })),
    channels: MESSAGE_CHANNELS.filter((c) => p.centre.channels.includes(c.id)).map((c) => ({ channel: c.id, on: c.id !== 'sms', locked: false, address: c.id === 'email' ? 'a***@example.com' : c.id === 'web_push' ? null : '******3210' })),
    services: marketing.filter((s) => ruleFor(p.centre, s.id).show !== 'hidden').map((s, i) => ({ id: s.id, name: s.name, description: s.description ?? null, channel: s.channel, on: i === 0 })),
  }), [p, marketing, kind, tenantName]);
  const Preview = kind === 'centre' ? CentreView : UnsubscribeView;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <Link to="/content/landing-pages?folder=default" className="mb-1 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800"><ArrowLeft className="h-4 w-4" />Landing Pages</Link>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-slate-900">{TITLES[kind].name}<Badge variant="success">Live</Badge></h1>
          <p className="mt-1 text-slate-500">{TITLES[kind].what}</p>
        </div>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => setLinking(true)}><Link2 className="mr-1.5 h-4 w-4" />Get a link</Button>
          {canEdit && <Button onClick={() => void save()} disabled={busy || !dirty}>{busy ? 'Saving…' : dirty ? 'Save and go live' : 'Saved'}</Button>}
        </div>
      </div>
      {note && <p role="status" className={`rounded-lg px-4 py-2 text-sm ${note.ok ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-700'}`}>{note.text}</p>}
      <div role="tablist" className="flex gap-1 border-b border-slate-200">
        {([['settings', 'Settings'], ['activity', 'Who used it']] as const).map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className={`-mb-px border-b-2 px-4 py-2 text-sm font-medium ${tab === id ? 'border-brand-600 text-brand-700' : 'border-transparent text-slate-500 hover:text-slate-800'}`}>{label}</button>)}
      </div>

      {tab === 'activity' ? <Activity /> : (
        <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <fieldset disabled={!canEdit} className="min-w-0 space-y-5">
            {kind === 'unsubscribe' ? (
              <>
                <Part title="Texts">
                  <Text label="Heading" value={p.unsubscribe.heading} max={80} onChange={(heading) => unsub({ heading })} />
                  <Text label="Text" area max={600} value={p.unsubscribe.text} onChange={(text) => unsub({ text })} />
                  <Text label="Button" value={p.unsubscribe.button} max={40} onChange={(button) => unsub({ button })} />
                  <Text label="Heading afterwards" value={p.unsubscribe.done_heading} max={80} onChange={(done_heading) => unsub({ done_heading })} />
                  <Text label="Text afterwards" area max={600} value={p.unsubscribe.done_text} onChange={(done_text) => unsub({ done_text })} />
                </Part>
                <Part title="Steps">
                  <Check label="Ask the customer to type their email address to confirm" on={p.unsubscribe.ask_email} onChange={(ask_email) => unsub({ ask_email })} />
                  <p className="-mt-2 pl-6 text-xs text-slate-500">Off, the page shows the address and one click is enough. That is easier, and what Gmail and Yahoo expect.</p>
                  <Check label="Let them stop only the newsletter the email belongs to" on={p.unsubscribe.offer_service} onChange={(offer_service) => unsub({ offer_service })} />
                  <Check label="Offer the preference centre instead" on={p.unsubscribe.offer_centre} onChange={(offer_centre) => unsub({ offer_centre })} />
                  <Check label="Ask why (optional for the customer)" on={p.unsubscribe.ask_reason} onChange={(ask_reason) => unsub({ ask_reason })} />
                  {p.unsubscribe.ask_reason && <div className="space-y-2 pl-6">{p.unsubscribe.reasons.map((r, i) => (
                    <div key={i} className="flex gap-2"><input aria-label={`Reason ${i + 1}`} maxLength={80} value={r} onChange={(e) => unsub({ reasons: p.unsubscribe.reasons.map((x, j) => (j === i ? e.target.value : x)) })} className={`${box} mt-0`} /><button type="button" aria-label="Remove this reason" onClick={() => unsub({ reasons: p.unsubscribe.reasons.filter((_, j) => j !== i) })} className="rounded p-2 text-slate-400 hover:text-red-600"><X className="h-4 w-4" /></button></div>))}
                    {p.unsubscribe.reasons.length < 10 && <button type="button" onClick={() => unsub({ reasons: [...p.unsubscribe.reasons, ''] })} className="flex items-center gap-1 text-sm font-medium text-brand-700"><Plus className="h-4 w-4" />Add a reason</button>}</div>}
                </Part>
              </>
            ) : (
              <>
                <Part title="Texts">
                  <Text label="Heading" value={p.centre.heading} max={80} onChange={(heading) => centre({ heading })} />
                  <Text label="Text" area max={600} value={p.centre.text} onChange={(text) => centre({ text })} />
                  <Text label="Button" value={p.centre.button} max={40} onChange={(button) => centre({ button })} />
                </Part>
                <Part title="Subscriptions on the page">
                  <p className="text-sm text-slate-500">Choose who sees each one. A customer who already has a subscription always sees it, so they can stop it.</p>
                  {services.error ? <p className="text-sm text-red-700">The subscriptions could not be loaded.</p> : !marketing.length ? <p className="rounded-lg bg-slate-50 p-3 text-sm text-slate-600">No marketing subscriptions yet. <Link to="/subscriptions" className="font-medium text-brand-700 underline">Create one</Link></p> : marketing.map((s) => { const r = ruleFor(p.centre, s.id); return (
                    <div key={s.id} className="rounded-lg border border-slate-200 p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2"><span className="min-w-0"><span className="block truncate text-sm font-medium text-slate-900">{s.name}</span><span className="text-xs text-slate-500">{channelName(s.channel)}</span></span>
                        <select aria-label={`Who sees ${s.name}`} value={r.show} onChange={(e) => { const show = e.target.value as ServiceRule['show']; const f = fields.data?.find((x) => x.field === 'city') ?? fields.data?.[0]; rule({ ...r, show, ...(show === 'conditions' && !r.conditions?.length ? { match: 'all', conditions: [{ field: f?.field ?? 'city', op: operatorsFor(f?.kind)[0].value, value: '' }] } : {}) }); }} className="rounded-lg border border-slate-200 px-2 py-1.5 text-sm">
                          <option value="all">Everyone</option><option value="conditions">Only some customers</option><option value="hidden">Nobody (hidden)</option></select></div>
                      {r.show === 'conditions' && <div className="mt-3 border-t border-slate-100 pt-3 text-sm">{fields.data ? <ConditionsEditor label="Show to customers who match" fields={fields.data} match={r.match ?? 'all'} conditions={(r.conditions ?? []) as ProfileCondition[]} onChange={(match, conditions) => rule({ ...r, match, conditions })} /> : 'Loading the profile fields…'}</div>}
                    </div>); })}
                  <Check label="Show new subscriptions to everyone automatically" on={p.centre.new_services === 'all'} onChange={(v) => centre({ new_services: v ? 'all' : 'hidden' })} />
                </Part>
                <Part title="Channels">{MESSAGE_CHANNELS.map((c) => <Check key={c.id} label={c.label} on={p.centre.channels.includes(c.id)} onChange={(v) => centre({ channels: MESSAGE_CHANNELS.map((x) => x.id as string).filter((x) => (x === c.id ? v : p.centre.channels.includes(x))) })} />)}<p className="text-xs text-slate-500">A customer sees a channel only when you have an address or number for it.</p><Check label="Show “Unsubscribe from everything”" on={p.centre.offer_all_off} onChange={(offer_all_off) => centre({ offer_all_off })} /></Part>
                <Part title="Details the customer can change"><div className="grid grid-cols-2 gap-3">{PROFILE_FIELDS.map((f) => <Check key={f.id} label={f.label} on={p.centre.fields.includes(f.id)} onChange={(v) => centre({ fields: PROFILE_FIELDS.map((x) => x.id as string).filter((x) => (x === f.id ? v : p.centre.fields.includes(x))) })} />)}</div><p className="text-xs text-slate-500">Email and phone number cannot be changed here, because they decide who the customer is.</p></Part>
              </>
            )}
            <Part title="Look (both pages)">
              <Text label="Company name" value={p.brand.company} max={120} onChange={(company) => brand({ company })} hint="Empty: the name of this workspace." />
              <ImagePicker label="Logo" value={p.brand.logo_url} onChange={(logo_url) => brand({ logo_url })} />
              <label className="flex items-center gap-3 text-sm font-medium text-slate-700">Colour<input type="color" value={p.brand.color} onChange={(e) => brand({ color: e.target.value })} className="h-9 w-14 rounded border border-slate-200" /></label>
              <Text label="Privacy policy address" value={p.brand.privacy_url} max={500} onChange={(privacy_url) => brand({ privacy_url: privacy_url.trim() })} hint="For example https://yourshop.com/privacy" />
              <Text label="Small print" area max={600} value={p.brand.footer} onChange={(footer) => brand({ footer })} hint="For example your company's postal address." />
            </Part>
          </fieldset>
          <Card className="sticky top-4 min-w-0 overflow-hidden"><p className="border-b border-slate-100 px-4 py-2 text-xs font-medium text-slate-500">Preview with a made-up customer</p>
            <div className="max-h-[75vh] overflow-y-auto"><PreferenceFrame page={example}><Preview key={JSON.stringify([p.centre.fields, p.centre.channels, p.centre.services, marketing.length])} page={example} send={async () => ({ ok: true })} centreHref={kind === 'unsubscribe' ? '/content/default-pages/preferences' : undefined} /></PreferenceFrame></div></Card>
        </div>
      )}
      {linking && <LinkDialog kind={kind} dirty={dirty} onClose={() => setLinking(false)} />}
    </div>
  );
}

function LinkDialog({ kind, dirty, onClose }: { kind: PageKind; dirty: boolean; onClose: () => void }) {
  const { tenantId, environment, hasPermission } = useAuth();
  const [email, setEmail] = useState('');
  const [test, setTest] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [link, setLink] = useState('');
  const [copied, setCopied] = useState(false);
  const make = async () => {
    setBusy(true); setError(''); setLink(''); setCopied(false);
    const r = await makePersonLink(tenantId, environment, kind, email.trim(), test);
    setBusy(false);
    if (r.ok && r.path) setLink(`${window.location.origin}${r.path}`); else setError(r.ok ? 'The link could not be made.' : r.error);
  };
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Get a link" onKeyDown={(e) => e.key === 'Escape' && onClose()}>
      <button type="button" aria-label="Close" className="absolute inset-0 bg-slate-900/50" onClick={onClose} />
      <form onSubmit={(e) => { e.preventDefault(); void make(); }} className="relative w-full max-w-lg space-y-4 rounded-2xl bg-white p-6 shadow-2xl">
        <h2 className="text-lg font-bold text-slate-900">Get a link for one customer</h2>
        <p className="text-sm text-slate-500">In emails Marbee fills in the link for each customer by itself. Use this to try the page, or to help one customer.{dirty && ' You have changes that are not saved: the link shows the saved page.'}</p>
        <label className="block text-sm font-medium text-slate-700">The customer's email address<input autoFocus type="email" required value={email} onChange={(e) => { setEmail(e.target.value); setLink(''); }} className={`${box} font-normal`} /></label>
        <label className="flex items-start gap-2 text-sm text-slate-700"><input type="radio" name="linkkind" className="mt-1" checked={test} onChange={() => { setTest(true); setLink(''); }} /><span><strong>Test link.</strong> Shows the page; nothing is saved.</span></label>
        <label className={`flex items-start gap-2 text-sm text-slate-700 ${hasPermission('customers.write') ? '' : 'opacity-50'}`}><input type="radio" name="linkkind" className="mt-1" disabled={!hasPermission('customers.write')} checked={!test} onChange={() => { setTest(false); setLink(''); }} /><span><strong>Real link.</strong> Changes this customer's consent. Give it only to this customer.</span></label>
        {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
        {link && <div className="rounded-lg bg-slate-50 p-3"><p className="break-all font-mono text-xs text-slate-600">{link}</p><div className="mt-2 flex gap-4 text-sm font-medium text-brand-700"><button type="button" onClick={() => { void copyText(link); setCopied(true); }}>{copied ? 'Copied' : 'Copy'}</button><a href={link} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1">Open<ExternalLink className="h-3.5 w-3.5" /></a></div></div>}
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>Close</Button><Button type="submit" disabled={busy}>{busy ? 'Making…' : 'Make the link'}</Button></div>
      </form>
    </div>
  );
}

const DID: Record<PreferenceEvent['action'], { label: string; variant: 'default' | 'error' | 'success' | 'info' }> = { opened: { label: 'Opened the page', variant: 'default' }, unsubscribed: { label: 'Unsubscribed', variant: 'error' }, undone: { label: 'Came back', variant: 'success' }, saved: { label: 'Changed choices', variant: 'info' } };
function detail(e: PreferenceEvent): string {
  const c = e.changes, names = (x?: string[]) => (x ?? []).map(channelName).join(', ');
  if (e.action === 'unsubscribed') return [c.scope === 'service' ? `Only ${e.service ?? 'one newsletter'}` : `All ${channelName(e.channel ?? 'email')} marketing`, c.reason && `Reason: ${c.reason}`, e.page === 'one_click' && 'With the button of the mail app'].filter(Boolean).join(' · ');
  if (e.action === 'saved') return [c.on?.length && `On: ${names(c.on)}`, c.off?.length && `Off: ${names(c.off)}`, c.fields?.length && `Changed: ${c.fields.map((f) => PROFILE_FIELDS.find((x) => x.id === f)?.label ?? f).join(', ')}`].filter(Boolean).join(' · ');
  return e.page === 'centre' ? 'Preference centre' : 'Unsubscribe page';
}

/** Who opened a link, who confirmed, and what they changed. Both pages together. */
function Activity() {
  const { tenantId, environment } = useAuth();
  const [action, setAction] = useState('');
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const { data, error, isLoading } = useQuery({ queryKey: ['preference-activity', tenantId, environment, action, search, offset], queryFn: () => fetchPreferenceActivity(tenantId, environment, action || null, search, offset), placeholderData: (x) => x, staleTime: 5_000 });
  return (
    <Card>
      <div className="grid grid-cols-2 gap-px border-b border-slate-100 bg-slate-100 sm:grid-cols-4">{(['opened', 'unsubscribed', 'undone', 'saved'] as const).map((a) => <div key={a} className="bg-white p-4"><p className="text-xs text-slate-500">{DID[a].label}, 30 days</p><p className="text-2xl font-bold tabular-nums text-slate-900">{data?.counts[a] ?? 0}</p></div>)}</div>
      <div className="flex flex-wrap gap-3 p-4"><input type="search" aria-label="Search customers" placeholder="Search by name or email" value={search} onChange={(e) => { setSearch(e.target.value); setOffset(0); }} className="min-w-[200px] flex-1 rounded-lg border border-slate-200 px-3 py-2 text-sm" />
        <select aria-label="What they did" value={action} onChange={(e) => { setAction(e.target.value); setOffset(0); }} className="rounded-lg border border-slate-200 px-3 py-2 text-sm"><option value="">Everything</option>{Object.entries(DID).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select></div>
      {error ? <p className="p-6 text-sm text-red-700">{(error as Error).message}</p> : isLoading ? <p className="p-6 text-sm text-slate-500">Loading…</p> : !data?.rows.length ? <EmptyState title="Nobody yet" description="Customers who open their link, unsubscribe or change their choices appear here." /> : (
        <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead className="border-y border-slate-100 bg-slate-50 text-xs text-slate-500"><tr>{['Customer', 'What', 'Details', 'From', 'When'].map((h) => <th key={h} className="px-4 py-2 font-medium">{h}</th>)}</tr></thead>
          <tbody className="divide-y divide-slate-100">{data.rows.map((e) => <tr key={e.id}><td className="px-4 py-3">{e.customer_id ? <Link to={`/customers/${e.customer_id}`} className="font-medium text-brand-700 hover:underline">{e.name}</Link> : e.name}<span className="block text-xs text-slate-500">{e.email}</span></td><td className="whitespace-nowrap px-4 py-3"><Badge variant={DID[e.action].variant}>{DID[e.action].label}</Badge></td><td className="px-4 py-3 text-slate-600">{detail(e)}</td><td className="px-4 py-3 text-slate-500">{e.source_type ? `${e.source_type}${e.source_id ? ` ${e.source_id}` : ''}` : '—'}</td><td className="whitespace-nowrap px-4 py-3 text-slate-500">{new Date(e.created_at).toLocaleString()}</td></tr>)}</tbody></table></div>)}
      {(offset > 0 || data?.rows.length === 50) && <div className="flex justify-between border-t border-slate-100 p-3"><Button variant="secondary" size="sm" disabled={!offset} onClick={() => setOffset(offset - 50)}>Newer</Button><Button variant="secondary" size="sm" disabled={data?.rows.length !== 50} onClick={() => setOffset(offset + 50)}>Older</Button></div>}
    </Card>
  );
}
