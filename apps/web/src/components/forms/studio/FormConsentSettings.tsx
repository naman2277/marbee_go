import { useEffect, useId, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui';
import { CreateServiceModal } from '@/components/subscriptions/CreateServiceModal';
import { usePermission } from '@/hooks/usePermission';
import { createEmptyList } from '@/lib/audience-list';
import { brandKey, fetchFixedLists, saveBrand, starterPolicy, useFormBrand, type BrandInfo } from '@/lib/form-consent';
import { createInformationService } from '@/lib/subscriptions';
import { addConsentBlock } from '@/lib/form-to-html';
import type { FormSettings, MarbeeForm } from '@/lib/forms';
import { BOX_CHANNELS, consentBox, consentBoxDetails, consentBoxText, CONSENT_TEXT, htmlHasBox } from '../../../../../../supabase/functions/_shared/form-rules';

const input = 'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20 disabled:bg-slate-50';
const card = 'rounded-xl border border-slate-200 bg-white p-4 sm:p-5';
const LABEL: Record<string, string> = { email: 'Email', sms: 'SMS', whatsapp: 'WhatsApp', rcs: 'RCS', web_push: 'App and browser notifications' };
const why = (e: unknown) => (e instanceof Error ? e.message : 'That did not work. Please try again.');

function Pick({ items, chosen, onChange, empty }: { items: Array<{ id: string; name: string; note?: string }>; chosen: string[]; onChange: (ids: string[]) => void; empty: string }) {
  const gone = chosen.filter((id) => !items.some((x) => x.id === id));
  return (
    <div className="max-h-60 overflow-y-auto rounded-lg border border-slate-200 p-1">
      {!items.length && !gone.length && <p className="px-3 py-2.5 text-sm text-slate-600">{empty}</p>}
      {items.map((x) => (
        <label key={x.id} className="flex cursor-pointer items-center gap-2.5 rounded-md px-3 py-2 text-sm text-slate-800 hover:bg-slate-50">
          <input type="checkbox" checked={chosen.includes(x.id)} onChange={(e) => onChange(e.target.checked ? [...chosen, x.id] : chosen.filter((y) => y !== x.id))} className="h-4 w-4 shrink-0 accent-brand-600" />
          <span className="min-w-0 flex-1 break-words">{x.name}</span>{x.note && <span className="shrink-0 text-xs text-slate-500">{x.note}</span>}
        </label>
      ))}
      {gone.map((id) => <p key={id} className="flex items-center gap-2 px-3 py-2 text-sm text-amber-800"><span className="flex-1">Not available any more (deleted or archived)</span><button type="button" className="font-medium underline" onClick={() => onChange(chosen.filter((y) => y !== id))}>Remove</button></p>)}
    </div>
  );
}
const Card = ({ title, text, children }: { title: string; text: ReactNode; children: ReactNode }) => <section className={card}><h3 className="text-sm font-semibold text-slate-900">{title}</h3><p className="mb-4 mt-1 text-sm text-slate-600">{text}</p><div className="space-y-4">{children}</div></section>;

type Props = { form: MarbeeForm; settings: FormSettings; onChange: (patch: Partial<FormSettings>) => void; tenantId: string; environment: string; canEdit: boolean };

export function FormConsentSettings({ form, settings: s, onChange, tenantId, environment, canEdit }: Props) {
  const client = useQueryClient(), uid = useId(), real = Boolean(tenantId) && tenantId !== 'demo', mayAdd = usePermission('customers.write');
  const { data: brand, error, isLoading } = useFormBrand(tenantId, environment);
  const { data: lists = [], error: listError } = useQuery({ queryKey: ['fixed-lists', tenantId, environment], queryFn: () => fetchFixedLists(tenantId, environment), enabled: real });
  const [making, setMaking] = useState(false), [busy, setBusy] = useState(false), [problem, setProblem] = useState(''), [listName, setListName] = useState<string | null>(null);

  const box = s.consent_box ?? {}, state = consentBox(form.fields, s as Record<string, unknown>, form.schema_mapping ?? {}), html = s.build_mode === 'html' && !htmlHasBox(s as Record<string, unknown>); // html: code without the box
  const set = (p: Partial<NonNullable<FormSettings['consent_box']>>) => onChange({ consent_box: { ...box, ...p } });
  const audiences = s.audiences ?? {}, setAudiences = (p: Partial<NonNullable<FormSettings['audiences']>>) => onChange({ audiences: { ...audiences, ...p } });
  const all = ['email', 'sms', 'whatsapp', 'web_push'].every((c) => state.channels.includes(c));
  const run = async (work: () => Promise<void>) => { setBusy(true); setProblem(''); try { await work(); } catch (e) { setProblem(why(e)); } finally { setBusy(false); } };

  return (
    <div className="space-y-5">
      <div className="mb-5"><h2 className="text-lg font-semibold text-slate-900">Consent and lists</h2><p className="mt-1 text-sm text-slate-600">Ask for permission to send messages, and choose where people of this form are added.</p></div>
      {error && <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-900">Brand and privacy policy could not be loaded, so the consent box is not shown yet. If this stays, the database step 213 is missing.</p>}
      {problem && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-800">{problem}</p>}

      <Card title="Consent box above the button" text="Never ticked beforehand and never needed to send the form: only a free choice counts as consent under Indian (DPDP) and EU (GDPR) law.">
        {html ? <div className="space-y-3"><p className="text-sm text-slate-700">The HTML of this form has no consent box yet. Marbee can add it above the button; you can move and style it in the code.</p>{canEdit && <Button size="sm" variant="secondary" onClick={() => onChange({ html_content: addConsentBlock(s.html_content ?? '') })}><Plus className="mr-1.5 h-4 w-4" />Add the box to the code</Button>}</div>
          : !state.possible.length ? <p className="text-sm text-slate-700">This form asks for no email address or phone number, so there is nobody to send messages to. Add one of them and the box appears.</p> : (
            <>
              <label className="flex cursor-pointer items-center justify-between gap-4 text-sm font-medium text-slate-900"><span>Show the consent box</span><input type="checkbox" role="switch" checked={box.enabled ?? !state.own} onChange={(e) => set({ enabled: e.target.checked })} className="h-5 w-5 accent-brand-600" /></label>
              {state.own && <p className="text-xs text-slate-600">This form already has its own question for marketing permission. Showing both would ask twice.</p>}
              {(box.enabled ?? !state.own) && (
                <>
                  <fieldset><legend className="mb-1.5 text-sm font-medium text-slate-800">Channels</legend><div className="grid gap-x-4 sm:grid-cols-2">
                    {BOX_CHANNELS.filter(([c]) => state.possible.includes(c)).map(([c]) => <label key={c} className="flex cursor-pointer items-center gap-2.5 py-1.5 text-sm text-slate-700"><input type="checkbox" checked={state.channels.includes(c)} onChange={(e) => set({ channels: e.target.checked ? [...state.channels, c] : state.channels.filter((x) => x !== c) })} className="h-4 w-4 accent-brand-600" />{LABEL[c]}</label>)}
                  </div>{!state.channels.length && <p role="alert" className="mt-1 text-xs text-red-700">Choose at least one channel, or the box is not shown.</p>}</fieldset>
                  <div><label htmlFor={`${uid}-text`} className="mb-1.5 block text-sm font-medium text-slate-800">Statement</label>
                    <textarea id={`${uid}-text`} rows={2} maxLength={1000} value={box.text ?? CONSENT_TEXT} onChange={(e) => set({ text: e.target.value === CONSENT_TEXT ? undefined : e.target.value })} className={input} />
                    <p className="mt-1.5 text-xs text-slate-600">{'{brand}'} and {'{channels}'} are filled in by themselves. Keep it to one line. Both texts are kept with every consent.{box.text !== undefined && <> <button type="button" className="font-medium underline" onClick={() => set({ text: undefined })}>Use the standard text</button></>}</p></div>
                  {brand && state.channels.length > 0 && <div className="rounded-lg bg-slate-50 p-3 text-sm text-slate-800"><p className="mb-1 text-xs font-medium text-slate-600">Visitors see</p>{consentBoxText(s as Record<string, unknown>, state.channels, brand)} <span className="font-medium underline">Read more</span><p className="mb-1 mt-3 text-xs font-medium text-slate-600">In the window “Read more”, above the privacy policy</p><p className="text-xs">{consentBoxDetails(s as Record<string, unknown>, state.channels, brand)}</p></div>}
                  <p className="text-xs text-slate-600">{all ? 'A tick switches on these channels on the customer, and “Global consent” when the person gave both an email address and a phone number.' : 'A tick switches on these channels on the customer. “Global consent” allows every channel, so it needs email, SMS, WhatsApp and notifications.'} Somebody who unsubscribed before stays unsubscribed.</p>
                </>
              )}
            </>
          )}
      </Card>

      {!html && (
        <Card title="Subscriptions" text="Whoever ticks the box is subscribed to these services. Their names are shown under “Read more”.">
          <Pick items={brand?.services ?? []} chosen={box.service_ids ?? []} onChange={(service_ids) => set({ service_ids })} empty={isLoading ? 'Loading…' : 'No active service yet.'} />
          {(box.service_ids?.length ?? 0) > 0 && !state.on && <p className="text-xs text-amber-800">The consent box is off, so nobody is subscribed.</p>}
          {canEdit && real && <Button size="sm" variant="secondary" onClick={() => setMaking(true)}><Plus className="mr-1.5 h-4 w-4" />New service</Button>}
        </Card>
      )}

      <Card title="Audiences" text="People of this form are added to these lists. Only fixed lists: an audience with rules chooses its people itself.">
        {listError ? <p role="alert" className="text-sm text-red-700">The audiences could not be loaded.</p> : <Pick items={lists.map((l) => ({ id: l.id, name: l.name, note: `${l.member_count.toLocaleString()} people` }))} chosen={audiences.ids ?? []} onChange={(ids) => setAudiences({ ids: ids.slice(0, 20) })} empty="No fixed list yet." />}
        {(audiences.ids?.length ?? 0) > 0 && !html && <label className="flex cursor-pointer items-start gap-2.5 text-sm text-slate-800"><input type="checkbox" checked={audiences.only_consented ?? false} onChange={(e) => setAudiences({ only_consented: e.target.checked })} className="mt-0.5 h-4 w-4 accent-brand-600" /><span>Only people who tick the consent box<span className="block text-xs text-slate-600">Otherwise everybody with an email address or phone number is added. Being on a list is not a permission to send messages.</span></span></label>}
        {canEdit && real && mayAdd && (listName === null ? <Button size="sm" variant="secondary" onClick={() => setListName('')}><Plus className="mr-1.5 h-4 w-4" />New audience</Button> : (
          <div className="flex flex-wrap items-end gap-2"><div className="min-w-0 flex-1"><label htmlFor={`${uid}-list`} className="mb-1.5 block text-sm font-medium text-slate-800">Name of the new audience</label><input id={`${uid}-list`} autoFocus maxLength={120} value={listName} onChange={(e) => setListName(e.target.value)} className={input} placeholder={`People of ${form.name}`} /></div>
            <Button size="sm" disabled={busy || !listName.trim()} onClick={() => void run(async () => { const id = await createEmptyList(tenantId, environment, listName, `People of the form “${form.name}”`); setListName(null); setAudiences({ ids: [...(audiences.ids ?? []), id] }); await client.invalidateQueries({ queryKey: ['fixed-lists', tenantId, environment] }); })}>{busy ? 'Creating…' : 'Create'}</Button><Button size="sm" variant="ghost" onClick={() => setListName(null)}>Cancel</Button></div>
        ))}
        <p className="text-xs text-slate-600">All audiences: <Link className="underline" to="/customers/audiences">Audience</Link></p>
      </Card>

      {brand && <BrandCard key={`${brand.ownName}|${brand.policy_url}|${brand.policy_text?.length}`} brand={brand} canEdit={canEdit} onSave={async (b) => { await saveBrand(tenantId, b); await client.invalidateQueries({ queryKey: brandKey(tenantId, environment) }); }} />}

      <CreateServiceModal open={making} loading={busy} onClose={() => setMaking(false)} onSubmit={(x) => void run(async () => {
        const made = await createInformationService({ ...x, tenantId, environment }).finally(() => setMaking(false));
        set({ service_ids: [...(box.service_ids ?? []), made.id] });
        await Promise.all([client.invalidateQueries({ queryKey: brandKey(tenantId, environment) }), client.invalidateQueries({ queryKey: ['information-services', tenantId, environment] })]);
      })} />
    </div>
  );
}

/** Saved for the whole workspace, apart from the form, so it has its own button. */
function BrandCard({ brand, canEdit, onSave }: { brand: BrandInfo; canEdit: boolean; onSave: (b: { name: string; policy_text: string; policy_url: string }) => Promise<void> }) {
  const first = { name: brand.ownName, policy_text: brand.policy_text ?? '', policy_url: brand.policy_url ?? '' }, id = useId();
  const [b, setB] = useState(first), [busy, setBusy] = useState(false), [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null);
  const dirty = JSON.stringify(b) !== JSON.stringify(first), badUrl = Boolean(b.policy_url.trim()) && !/^https?:\/\/\S+$/i.test(b.policy_url.trim()), open = /\[[^\]]+\]/.test(b.policy_text);
  useEffect(() => { if (!dirty) return; const stop = (e: BeforeUnloadEvent) => e.preventDefault(); window.addEventListener('beforeunload', stop); return () => window.removeEventListener('beforeunload', stop); }, [dirty]);
  const save = async () => { setBusy(true); setNote(null); try { await onSave(b); setNote({ text: 'Saved for all forms.' }); } catch (e) { setNote({ text: why(e), bad: true }); } finally { setBusy(false); } };
  return (
    <Card title="Brand and privacy policy" text="Used by all forms of this workspace. Visitors read it under “Read more”. A change shows at once on forms that are live.">
      <div><label htmlFor={`${id}-n`} className="mb-1.5 block text-sm font-medium text-slate-800">Brand name</label><input id={`${id}-n`} disabled={!canEdit} maxLength={120} value={b.name} onChange={(e) => setB({ ...b, name: e.target.value })} className={input} placeholder={brand.workspace} /></div>
      <div><div className="mb-1.5 flex flex-wrap items-center justify-between gap-2"><label htmlFor={`${id}-p`} className="text-sm font-medium text-slate-800">Privacy policy</label>{canEdit && !b.policy_text.trim() && <button type="button" className="text-sm font-medium text-brand-700 underline" onClick={() => setB({ ...b, policy_text: starterPolicy(b.name.trim() || brand.workspace) })}>Insert a text to start with</button>}</div>
        <textarea id={`${id}-p`} disabled={!canEdit} rows={10} maxLength={30000} value={b.policy_text} onChange={(e) => setB({ ...b, policy_text: e.target.value })} className={input} placeholder="Paste your privacy policy here." />
        {open && <p className="mt-1.5 text-xs text-amber-800">Please replace the parts in [brackets]. This text is a start, not legal advice: let somebody who knows the law check it.</p>}</div>
      <div><label htmlFor={`${id}-u`} className="mb-1.5 block text-sm font-medium text-slate-800">Link to the policy on your website</label><input id={`${id}-u`} disabled={!canEdit} type="url" maxLength={500} value={b.policy_url} onChange={(e) => setB({ ...b, policy_url: e.target.value })} className={input} placeholder="https://example.com/privacy" />{badUrl && <p role="alert" className="mt-1.5 text-xs text-red-700">The address must start with https://</p>}</div>
      <div className="flex flex-wrap items-center gap-3">{canEdit && <Button size="sm" disabled={!dirty || badUrl || busy} onClick={() => void save()}>{busy ? 'Saving…' : 'Save for all forms'}</Button>}{note && <p role={note.bad ? 'alert' : 'status'} className={`text-sm ${note.bad ? 'text-red-700' : 'text-emerald-700'}`}>{note.text}</p>}</div>
    </Card>
  );
}
