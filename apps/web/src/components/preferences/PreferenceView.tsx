import { useId, useState, type ReactNode } from 'react';
import { CheckCircle2, Loader2, Lock } from 'lucide-react';
import { PROFILE_FIELDS, channelName, pagesOf, toggleService, type Choices, type PublicPage, type PublicReply } from '@/lib/preference-pages';

type Send = (action: 'unsubscribe' | 'undo' | 'save', more?: Record<string, unknown>) => Promise<PublicReply>;
/** centreHref: where "Choose what you receive instead" leads; empty hides it. */
type ViewProps = { page: PublicPage; send: Send; centreHref?: string };

/** The frame of both pages: logo, company, one card, small print. Also used by the live preview in the settings. */
export function PreferenceFrame({ page, children }: { page: PublicPage; children: ReactNode }) {
  const { brand } = pagesOf(page);
  const company = brand.company || page.company;
  return (
    <div className="flex min-h-full flex-col items-center bg-slate-50 px-4 py-10 text-slate-800" style={{ borderTop: `4px solid ${brand.color}` }}>
      {page.test && <p role="status" className="mb-6 rounded-lg bg-amber-100 px-4 py-2 text-center text-sm text-amber-900">Test link: you can click everything, nothing is saved.</p>}
      {brand.logo_url ? <img src={brand.logo_url} alt={company} className="mb-6 max-h-14 max-w-[220px] object-contain" /> : <p className="mb-6 text-center text-xl font-bold text-slate-900">{company}</p>}
      <main className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">{children}</main>
      <footer className="mt-6 max-w-lg whitespace-pre-line text-center text-xs text-slate-500">
        {brand.footer || company}
        {brand.privacy_url && <> · <a href={brand.privacy_url} target="_blank" rel="noopener noreferrer" className="underline">Privacy policy</a></>}
      </footer>
    </div>
  );
}

function MainButton({ color, busy, children, ...rest }: { color: string; busy: boolean } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button {...rest} disabled={busy || rest.disabled} style={{ backgroundColor: color }} className="flex min-h-11 w-full items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-base font-semibold text-white hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-50">
      {busy && <Loader2 className="h-4 w-4 animate-spin" />}{children}
    </button>
  );
}
const Problem = ({ text }: { text: string }) => (text ? <p role="alert" className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{text}</p> : null);

export function UnsubscribeView({ page, send, centreHref }: ViewProps) {
  const { brand, unsubscribe: t } = pagesOf(page);
  const [scope, setScope] = useState<'all' | 'service'>('all');
  const [email, setEmail] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [state, setState] = useState<'ask' | 'done' | 'back'>('ask');
  const id = useId();
  const what = page.channel === 'email' ? 'emails' : `${channelName(page.channel)} messages`;
  const askEmail = t.ask_email && page.channel === 'email';

  const run = async (action: 'unsubscribe' | 'undo', next: 'done' | 'back') => {
    setBusy(true); setError('');
    const r = await send(action, action === 'unsubscribe' ? { scope, reason, email } : {});
    setBusy(false);
    if (r.ok) setState(next); else setError(r.error);
  };
  const instead = centreHref && t.offer_centre && <p className="mt-5 text-center text-sm"><a href={centreHref} className="font-medium underline" style={{ color: brand.color }}>Choose what you receive instead</a></p>;

  if (!page.found) return <><h1 className="text-2xl font-bold text-slate-900">{t.done_heading}</h1><p className="mt-3">We have no contact details for you any more, so you will not receive messages from us.</p></>;
  if (state === 'back') return <><h1 className="text-2xl font-bold text-slate-900">Welcome back</h1><p className="mt-3">You will receive our {what} again.</p></>;
  // Never agreed, or stopped earlier: say so, and do not claim that this visit did it. A test link always shows the real page.
  if (state === 'ask' && !page.subscribed && !page.service && !page.test) {
    return (
      <div className="text-center">
        <CheckCircle2 className="mx-auto h-12 w-12 text-emerald-500" aria-hidden />
        <h1 className="mt-3 text-2xl font-bold text-slate-900">You are not subscribed</h1>
        {page.address && <p className="mt-2 font-medium">{page.address}</p>}
        <p className="mt-3 text-slate-600">We do not send offers and news to you here. You do not have to do anything.</p>
        {instead}
      </div>
    );
  }
  if (state === 'done') {
    return (
      <div className="text-center">
        <CheckCircle2 className="mx-auto h-12 w-12 text-emerald-500" aria-hidden />
        <h1 className="mt-3 text-2xl font-bold text-slate-900">{scope === 'service' ? `You no longer receive ${page.service?.name}` : t.done_heading}</h1>
        {page.address && <p className="mt-2 font-medium">{page.address}</p>}
        <p className="mt-3 text-slate-600">{t.done_text}</p>
        <button type="button" disabled={busy} onClick={() => void run('undo', 'back')} className="mt-5 min-h-11 text-sm font-medium text-slate-600 underline">That was a mistake, keep me subscribed</button>
        <Problem text={error} />{instead}
      </div>
    );
  }
  return (
    <form onSubmit={(e) => { e.preventDefault(); void run('unsubscribe', 'done'); }}>
      <h1 className="text-2xl font-bold text-slate-900">{t.heading}</h1>
      <p className="mt-3 whitespace-pre-line text-slate-600">{t.text}</p>
      {page.address && <p className="mt-4 rounded-lg bg-slate-50 px-4 py-3">You unsubscribe <strong className="text-slate-900">{page.address}</strong></p>}
      {page.service && t.offer_service && (
        <fieldset className="mt-4 space-y-1"><legend className="mb-1 text-sm font-medium">What should stop?</legend>
          {([['all', `All offers and news (${what})`], ['service', `Only “${page.service.name}”`]] as const).map(([v, label]) => (
            <label key={v} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border border-slate-200 px-3"><input type="radio" name={`${id}s`} checked={scope === v} onChange={() => setScope(v)} />{label}</label>
          ))}
        </fieldset>
      )}
      {askEmail && (
        <label className="mt-4 block text-sm font-medium">Type your email address to confirm
          <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 px-3 text-base font-normal" />
        </label>
      )}
      {t.ask_reason && t.reasons.some((r) => r.trim()) && (
        <label className="mt-4 block text-sm font-medium">Why? (optional)
          <select value={reason} onChange={(e) => setReason(e.target.value)} className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-base font-normal"><option value="">Choose a reason</option>{t.reasons.filter((r) => r.trim()).map((r) => <option key={r}>{r}</option>)}</select>
        </label>
      )}
      <Problem text={error} />
      <div className="mt-6"><MainButton type="submit" color={brand.color} busy={busy}>{t.button}</MainButton></div>
      {instead}
    </form>
  );
}

function Toggle({ on, locked, title, hint, color, onChange }: { on: boolean; locked?: boolean; title: string; hint?: string | null; color: string; onChange: (on: boolean) => void }) {
  return (
    <label className={`flex min-h-14 items-center gap-3 py-2 ${locked ? 'opacity-60' : 'cursor-pointer'}`}>
      <span className="min-w-0 flex-1"><span className="block font-medium text-slate-900">{title}</span>{(locked || hint) && <span className="block text-sm text-slate-500">{locked ? <><Lock className="mr-1 inline h-3 w-3" />Switched off. Please contact us to change this.</> : hint}</span>}</span>
      <input type="checkbox" role="switch" className="peer sr-only" checked={on} disabled={locked} onChange={(e) => onChange(e.target.checked)} aria-label={title} />
      <span aria-hidden className="relative h-6 w-11 shrink-0 rounded-full transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-slate-900 peer-focus-visible:ring-offset-2" style={{ backgroundColor: on ? color : '#cbd5e1' }}><span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${on ? 'left-[22px]' : 'left-0.5'}`} /></span>
    </label>
  );
}

export function CentreView({ page, send }: ViewProps) {
  const { brand, centre: t } = pagesOf(page);
  const [c, setC] = useState<Required<Omit<Choices, 'all_off'>>>(() => ({
    channels: Object.fromEntries((page.channels ?? []).filter((x) => !x.locked).map((x) => [x.channel, x.on])),
    services: Object.fromEntries((page.services ?? []).map((x) => [x.id, x.on])),
    fields: Object.fromEntries((page.fields ?? []).map((x) => [x.field, x.value])),
  }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const change = (next: typeof c) => { setC(next); setSaved(''); setError(''); };
  const run = async (choices: Choices, done: string) => {
    setBusy(true); setError(''); setSaved('');
    const r = await send('save', { choices });
    setBusy(false);
    if (!r.ok) { setError(r.error); return; }
    if (choices.all_off) setC((x) => ({ ...x, channels: Object.fromEntries(Object.keys(x.channels).map((k) => [k, false])), services: Object.fromEntries(Object.keys(x.services).map((k) => [k, false])) }));
    setSaved(done);
  };

  if (!page.found) return <><h1 className="text-2xl font-bold text-slate-900">{t.heading}</h1><p className="mt-3">We have no contact details for you any more.</p></>;
  if (!page.channels) return <><h1 className="text-2xl font-bold text-slate-900">This link is too old</h1><p className="mt-3">To protect your details, this page opens only from a recent message. Please use the link in the newest message you received from us.</p></>;
  const head = 'mt-6 border-t border-slate-100 pt-5 text-sm font-semibold uppercase tracking-wide text-slate-500';
  return (
    <form onSubmit={(e) => { e.preventDefault(); void run(c, t.done_text); }}>
      <h1 className="text-2xl font-bold text-slate-900">{t.heading}</h1>
      <p className="mt-3 whitespace-pre-line text-slate-600">{t.text}</p>
      {page.address && <p className="mt-4 rounded-lg bg-slate-50 px-4 py-3">Your address: <strong className="text-slate-900">{page.address}</strong></p>}
      {!!page.fields?.length && <section><h2 className={head}>Your details</h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">{page.fields.map(({ field }) => { const f = PROFILE_FIELDS.find((x) => x.id === field); return (
          <label key={field} className="block text-sm font-medium">{f?.label ?? field}<input value={c.fields[field] ?? ''} maxLength={100} autoComplete={f?.auto} onChange={(e) => change({ ...c, fields: { ...c.fields, [field]: e.target.value } })} className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 px-3 text-base font-normal" /></label>); })}</div></section>}
      {!!page.channels.length && <section><h2 className={head}>Where we may write to you</h2><div className="divide-y divide-slate-100">{page.channels.map((x) => (
        <Toggle key={x.channel} title={channelName(x.channel)} hint={x.address} color={brand.color} locked={x.locked} on={c.channels[x.channel] ?? false} onChange={(on) => change({ ...c, channels: { ...c.channels, [x.channel]: on } })} />))}</div></section>}
      {!!page.services?.length && <section><h2 className={head}>What you want to receive</h2><div className="divide-y divide-slate-100">{page.services.map((s) => {
        const channelOff = c.services[s.id] && c.channels[s.channel] === false;
        return <Toggle key={s.id} title={s.name} hint={channelOff ? `Paused, because ${channelName(s.channel)} is off` : s.description || `By ${channelName(s.channel)}`} color={brand.color} on={c.services[s.id] ?? false} onChange={(on) => change(toggleService(c, page, s, on))} />; })}</div></section>}
      <Problem text={error} />
      {saved && <p role="status" className="mt-4 flex items-center gap-2 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800"><CheckCircle2 className="h-4 w-4 shrink-0" />{saved}</p>}
      <div className="mt-6"><MainButton type="submit" color={brand.color} busy={busy}>{t.button}</MainButton></div>
      {t.offer_all_off && <button type="button" disabled={busy} onClick={() => void run({ all_off: true }, 'You will not receive offers and news from us any more.')} className="mt-3 min-h-11 w-full text-sm font-medium text-slate-600 underline">Unsubscribe from everything</button>}
    </form>
  );
}
