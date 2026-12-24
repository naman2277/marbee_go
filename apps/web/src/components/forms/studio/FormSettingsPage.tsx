import { useEffect, useId, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { AlarmClock, Bell, Check, Database, Info, KeyRound, Lock, MessageSquareText, Settings2, ShieldCheck, Table2, Users } from 'lucide-react';
import { fetchGlobalVariables, listEncryptionKeys } from '@/lib/global-variables';
import { CAPTCHA_PROVIDERS, DIFFICULTY_LABEL, type BotProtectionConfig, type CaptchaDifficulty, type CaptchaTrigger, type InjectionAction, type InputHardeningConfig } from '@/lib/form-security';
import { fetchSecurityReport, NON_INPUT_FIELD_TYPES, type FormSettings, type MarbeeForm } from '@/lib/forms';
import { PersonDataTool } from '@/components/forms/PersonDataTool';
import { limitChoice } from '@/lib/form-draft';
import { captchaSetup, safeRedirect, visitorLimit } from '../../../../../../supabase/functions/_shared/form-rules';
import { withCaptcha } from './StudioThemePanel';
import { FormConsentSettings } from './FormConsentSettings';

export type SectionId = 'general' | 'submission' | 'availability' | 'notifications' | 'consent' | 'leads' | 'mapping' | 'security' | 'encryption' | 'data';
const SECTIONS: Array<{ id: SectionId; label: string; icon: typeof Settings2; group: string }> = [
  { id: 'general', label: 'General', icon: Settings2, group: 'Form' },
  { id: 'submission', label: 'Sending', icon: Check, group: 'Form' },
  { id: 'availability', label: 'Open and close', icon: AlarmClock, group: 'Form' },
  { id: 'notifications', label: 'Notices', icon: Bell, group: 'Form' },
  { id: 'mapping', label: 'Where answers go', icon: Table2, group: 'Data' },
  { id: 'consent', label: 'Consent and lists', icon: MessageSquareText, group: 'Data' },
  { id: 'leads', label: 'Leads', icon: Users, group: 'Data' },
  { id: 'security', label: 'Protection', icon: ShieldCheck, group: 'Safety' },
  { id: 'data', label: 'Data and privacy', icon: Database, group: 'Safety' },
  { id: 'encryption', label: 'Encryption', icon: Lock, group: 'Safety' },
];
const input = 'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20 disabled:bg-slate-50';

function Field({ label, hint, error, children }: { label: string; hint?: ReactNode; error?: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return <div><label htmlFor={id} className="mb-1.5 block text-sm font-medium text-slate-800">{label}</label>{children(id)}{error ? <p role="alert" className="mt-1.5 text-xs text-red-700">{error}</p> : hint && <p className="mt-1.5 text-xs text-slate-600">{hint}</p>}</div>;
}
function Toggle({ checked, onChange, label, hint, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: ReactNode; disabled?: boolean }) {
  return (
    <label className={`flex items-start justify-between gap-4 rounded-xl border border-slate-200 bg-white p-4 has-focus-visible:ring-2 has-focus-visible:ring-brand-500 ${disabled ? 'opacity-70' : 'cursor-pointer hover:border-slate-300'}`}>
      <span className="min-w-0"><span className="block text-sm font-medium text-slate-900">{label}</span>{hint && <span className="mt-0.5 block text-xs leading-relaxed text-slate-600">{hint}</span>}</span>
      <span className="relative mt-0.5 inline-flex shrink-0"><input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} className="peer sr-only" /><span aria-hidden className="h-5 w-9 rounded-full bg-slate-300 transition-colors after:absolute after:left-0.5 after:top-0.5 after:h-4 after:w-4 after:rounded-full after:bg-white after:transition-transform peer-checked:bg-brand-600 peer-checked:after:translate-x-4" /></span>
    </label>
  );
}
const Head = ({ title, text }: { title: string; text: string }) => <div className="mb-5"><h2 className="text-lg font-semibold text-slate-900">{title}</h2><p className="mt-1 text-sm text-slate-600">{text}</p></div>;
const Sub = ({ children }: { children: ReactNode }) => <h3 className="mb-3 mt-8 text-sm font-semibold text-slate-900 first:mt-0">{children}</h3>;
const Note = ({ children, tone = 'info' }: { children: ReactNode; tone?: 'info' | 'warn' }) => <p className={`flex gap-2 rounded-lg border px-3 py-2.5 text-sm ${tone === 'warn' ? 'border-amber-200 bg-amber-50 text-amber-900' : 'border-sky-200 bg-sky-50 text-sky-900'}`}><Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /><span>{children}</span></p>;

/** Commas or lines in, a list out. The text stays as typed until the field is left. */
function ListField({ value, onChange, ...rest }: { value?: string[]; onChange: (v: string[]) => void; id: string; placeholder?: string }) {
  const joined = (value ?? []).join(', '), [text, setText] = useState(joined);
  useEffect(() => setText(joined), [joined]);
  return <input {...rest} value={text} onChange={(e) => setText(e.target.value)} onBlur={() => { const next = [...new Set(text.split(/[\s,;]+/).filter(Boolean))]; if (next.join() !== (value ?? []).join()) onChange(next); }} className={input} />;
}
/** The time of this computer, not of London. */
const localTime = (iso?: string) => { if (!iso) return ''; const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); };
const numberOr = (v: string) => (v === '' ? undefined : Number(v));

const REASONS: Record<string, string> = { saved: 'Saved', answers: 'Answers not complete', limit: 'Too many from one network', robot: 'Trap field filled (robot)', too_fast: 'Too fast', captcha_needed: 'Human check not done yet', captcha_wrong: 'Human check wrong', captcha_expired: 'Human check too old', captcha_used: 'Human check used twice', captcha_setup: 'Captcha keys missing or wrong', captcha_down: 'Captcha service not reachable', session: 'Page open too long', blocked: 'Blocked address', origin: 'Website not allowed', attack: 'Suspicious text', duplicate: 'Same answers again', already_answered: 'Already answered', full: 'Form full', throwaway: 'Throwaway email', files: 'Files missing', consent_changed: 'Permission text had changed, asked again', sign_in: 'Not signed in', server: 'Error on our side', unknown: 'Not finished' };

/** One choice instead of empty boxes that mean different things. */
function VisitorLimit({ bot, usual, onChange }: { bot: BotProtectionConfig; usual: number; onChange: (p: Partial<BotProtectionConfig>) => void }) {
  const saved = limitChoice(bot), [own, setOwn] = useState(saved === 'own'), choice = own ? 'own' : saved, clear = { rate_limit_per_hour: undefined, rate_limit_per_day: undefined };
  const number = (key: 'rate_limit_per_minute' | 'rate_limit_per_hour' | 'rate_limit_per_day', empty: string) => (id: string) => <input id={id} type="number" min={1} value={bot[key] || ''} onChange={(e) => onChange({ [key]: Number(e.target.value) > 0 ? Number(e.target.value) : key === 'rate_limit_per_minute' && e.target.value !== '' ? 1 : undefined })} className={input} placeholder={empty} />;
  return (
    <div className="space-y-4">
      <Field label="Responses from one address" hint="People in one office, college or event hall, or on one mobile network, often share one internet address. For them choose “No limit” or a high number. Always on: the form as a whole takes at most 600 a minute.">{(id) => (
        <select id={id} value={choice} onChange={(e) => { const v = e.target.value; setOwn(v === 'own'); onChange(v === 'own' ? { rate_limit_per_minute: bot.rate_limit_per_minute || usual } : { ...clear, rate_limit_per_minute: v === 'none' ? 0 : undefined }); }} className={input}>
          <option value="usual">Usual limit: {usual} a minute</option><option value="own">My own numbers</option><option value="none">No limit</option>
        </select>)}</Field>
      {choice === 'own' && <div className="grid gap-4 sm:grid-cols-3"><Field label="A minute">{number('rate_limit_per_minute', bot.rate_limit_per_minute === 0 ? 'No limit' : String(usual))}</Field><Field label="An hour">{number('rate_limit_per_hour', 'No limit')}</Field><Field label="A day">{number('rate_limit_per_day', 'No limit')}</Field></div>}
    </div>
  );
}

type Props = { form: MarbeeForm; settings: FormSettings; onChange: (patch: Partial<FormSettings>) => void; canEdit: boolean; tenantId: string; environment: string; mappingContent?: ReactNode; mappingStale?: boolean; /** The section to open first. */ start?: SectionId };

export function FormSettingsPage({ form, settings: s, onChange, canEdit, tenantId, environment, mappingContent, mappingStale, start = 'general' }: Props) {
  const [section, setSection] = useState<SectionId>(start);
  const real = Boolean(tenantId) && tenantId !== 'demo';
  const { data: keys = [] } = useQuery({ queryKey: ['encryption-keys', tenantId, environment], queryFn: () => listEncryptionKeys(tenantId, environment), enabled: real && section === 'encryption' });
  const { data: variables = [] } = useQuery({ queryKey: ['global-variables', tenantId, environment], queryFn: () => fetchGlobalVariables(tenantId, environment), enabled: real && section === 'security' });
  const { data: report } = useQuery({ queryKey: ['form-security-report', form.id], queryFn: () => fetchSecurityReport(form.id), enabled: real && section === 'security', retry: false });
  const secrets = variables.filter((v) => v.kind === 'secret');
  const asks = form.fields.filter((f) => !NON_INPUT_FIELD_TYPES.includes(f.field_type)), emails = asks.filter((f) => f.field_type === 'email');
  const captcha = captchaSetup(s as Record<string, unknown>), raw = s.security?.captcha ?? {}, bot = s.security?.bot ?? {}, clean = s.security?.input ?? {}, enc = s.encryption ?? {};
  const hosted = ['turnstile', 'hcaptcha', 'recaptcha_v3'].includes(captcha.provider);
  const set = <K extends keyof FormSettings>(k: K, v: FormSettings[K]) => onChange({ [k]: v } as Partial<FormSettings>);
  const setCaptcha = (p: Parameters<typeof withCaptcha>[1]) => onChange(withCaptcha(s, { ...raw, provider: captcha.provider as typeof raw.provider, ...p }));
  const setBot = (p: Partial<BotProtectionConfig>) => set('security', { ...s.security, bot: { ...bot, ...p } }), setClean = (p: Partial<InputHardeningConfig>) => set('security', { ...s.security, input: { ...clean, ...p } }), setEnc = (p: Partial<NonNullable<FormSettings['encryption']>>) => set('encryption', { ...enc, ...p });
  const badRedirect = s.redirect_url && !safeRedirect(s.redirect_url) ? 'The address must start with https://' : undefined;
  const text = (k: 'submit_label' | 'success_message' | 'error_message' | 'closed_message' | 'autoresponder_subject', placeholder: string) => (id: string) => <input id={id} value={s[k] ?? ''} onChange={(e) => set(k, e.target.value)} className={input} placeholder={placeholder} />;
  const count = (value: number | undefined, on: (n?: number) => void, placeholder: string, min = 0) => (id: string) => <input id={id} type="number" min={min} value={value ?? ''} onChange={(e) => on(numberOr(e.target.value))} className={input} placeholder={placeholder} />;

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-slate-50 md:flex-row">
      <nav aria-label="Settings" className="flex shrink-0 gap-1 overflow-x-auto border-b border-slate-200 bg-white p-2 md:w-56 md:flex-col md:overflow-y-auto md:border-b-0 md:border-r md:p-4">
        {SECTIONS.map(({ id, label, icon: Icon, group }, i) => (
          <div key={id} className="shrink-0">
            {group !== SECTIONS[i - 1]?.group && <p className={`hidden px-3 pb-1 text-xs font-semibold text-slate-500 md:block ${i ? 'pt-4' : ''}`}>{group}</p>}
            <button type="button" aria-current={section === id ? 'page' : undefined} onClick={() => setSection(id)} className={`flex w-full items-center gap-2.5 whitespace-nowrap rounded-lg px-3 py-2 text-left text-sm font-medium ${section === id ? 'bg-brand-50 text-brand-700' : 'text-slate-700 hover:bg-slate-100'}`}><Icon className="h-4 w-4 shrink-0" aria-hidden />{label}</button>
          </div>
        ))}
      </nav>
      <div className="min-w-0 flex-1 overflow-y-auto">
        <fieldset disabled={!canEdit} className={`mx-auto min-w-0 p-4 sm:p-8 ${section === 'mapping' ? 'max-w-7xl' : 'max-w-3xl'}`}>
          {section === 'general' && (
            <div className="space-y-5">
              <Head title="General" text="What visitors see at the top of the form." />
              <Field label="Address" hint="The full link is under “Share”.">{(id) => <input id={id} readOnly value={`/forms/${form.id}`} className={`${input} bg-slate-50 font-mono`} />}</Field>
              <Field label="Description">{(id) => <textarea id={id} rows={3} value={s.description ?? ''} onChange={(e) => set('description', e.target.value)} className={input} placeholder="What is this form for?" />}</Field>
              {s.ai_generated && <p className="text-xs text-slate-500">The first version of this form was made with AI. Visitors do not see this.</p>}
            </div>
          )}

          {section === 'submission' && (
            <div className="space-y-5">
              <Head title="Sending" text="The button, and what happens after the answers are saved." />
              {s.build_mode !== 'html' && <Field label="Text on the button">{text('submit_label', 'Submit')}</Field>}
              <Field label="After sending">{(id) => <select id={id} value={s.submit_action ?? (s.redirect_url ? 'redirect' : 'thank_you')} onChange={(e) => set('submit_action', e.target.value as FormSettings['submit_action'])} className={input}><option value="thank_you">Show a thank-you message</option><option value="redirect">Show the message, then open another page</option></select>}</Field>
              <Field label="Thank-you message">{(id) => <textarea id={id} rows={2} value={s.success_message ?? ''} onChange={(e) => set('success_message', e.target.value)} className={input} placeholder="Thank you! We have received your answers." />}</Field>
              {(s.submit_action ?? (s.redirect_url ? 'redirect' : 'thank_you')) === 'redirect' && <Field label="Page to open" error={badRedirect}>{(id) => <input id={id} type="url" value={s.redirect_url ?? ''} onChange={(e) => set('redirect_url', e.target.value.trim())} className={input} placeholder="https://example.com/thank-you" />}</Field>}
              <Field label="Message when answers are not right" hint="The exact problem is always shown next to each question.">{text('error_message', 'Please check your answers.')}</Field>
              {s.build_mode === 'html' ? <Note>Progress bar, resume and the warning before leaving are for forms made in the builder, not for pasted HTML.</Note> : (
                <div className="space-y-2.5">
                  <Toggle checked={s.show_progress_bar ?? false} onChange={(v) => set('show_progress_bar', v)} label="Progress bar" hint="Add a field “New page” to split a long form into steps." />
                  <Toggle checked={s.save_and_resume ?? false} onChange={(v) => set('save_and_resume', v)} label="Continue later" hint="Keeps unsent answers in the visitor's own browser for 7 days, without files and consents. Leave it off for shared computers." />
                  <Toggle checked={s.confirm_before_leaving ?? false} onChange={(v) => set('confirm_before_leaving', v)} label="Warn before leaving" hint="Asks before a visitor closes the page with unsent answers." />
                </div>
              )}
            </div>
          )}

          {section === 'availability' && (
            <div className="space-y-5">
              <Head title="Open and close" text="When this form takes answers, and how many." />
              <Toggle checked={s.accepting_responses ?? true} onChange={(v) => set('accepting_responses', v)} label="Accepting responses" hint="Off closes the form but keeps the page and your closing message." />
              <div className="grid gap-5 sm:grid-cols-2">
                <Field label="Opens" hint="Empty: at once.">{(id) => <input id={id} type="datetime-local" value={localTime(s.opens_at)} onChange={(e) => set('opens_at', e.target.value ? new Date(e.target.value).toISOString() : undefined)} className={input} />}</Field>
                <Field label="Closes" hint="Empty: stays open." error={s.opens_at && s.closes_at && s.closes_at <= s.opens_at ? 'This is before the opening time.' : undefined}>{(id) => <input id={id} type="datetime-local" value={localTime(s.closes_at)} onChange={(e) => set('closes_at', e.target.value ? new Date(e.target.value).toISOString() : undefined)} className={input} />}</Field>
              </div>
              <p className="text-xs text-slate-600">Times are in your time zone ({Intl.DateTimeFormat().resolvedOptions().timeZone}).</p>
              <Field label="Most responses" hint="The form closes by itself after this many. Empty: no limit.">{count(s.max_submissions, (n) => set('max_submissions', n), 'No limit', 1)}</Field>
              <Field label="Message when closed">{text('closed_message', 'This form no longer accepts responses.')}</Field>
              <Toggle checked={s.allow_multiple_submissions ?? true} onChange={(v) => set('allow_multiple_submissions', v)} label="A person may answer more than once" hint="Off: a second response with the same email (or phone) is not kept. Visitors always see the same thank-you, so nobody can find out who answered. Needs one of these questions." />
            </div>
          )}

          {section === 'notifications' && (
            <div className="space-y-5">
              <Head title="Notices" text="Who hears about a new response." />
              <Toggle checked={s.notify_on_submission ?? true} onChange={(v) => set('notify_on_submission', v)} label="Tell the team" hint="Shows a notice in Marbee (the bell) when responses arrive, at most one in ten minutes for each form." />
              <Note tone="warn">Emails are <b>not sent yet</b>: sending email is not connected in Marbee. You can fill in the texts below; they start to work once email is connected.</Note>
              <Field label="Email the team at">{(id) => <ListField id={id} value={s.notify_emails} onChange={(v) => set('notify_emails', v)} placeholder="sales@example.com, ops@example.com" />}</Field>
              <Toggle checked={s.autoresponder_enabled ?? false} onChange={(v) => set('autoresponder_enabled', v)} label="Email the visitor a confirmation" hint="Not sending yet: email is not connected." />
              {s.autoresponder_enabled && (
                <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-4">
                  <Field label="Send to the answer of" hint={emails.length ? undefined : 'This form has no email question yet.'}>{(id) => <select id={id} value={s.autoresponder_to_field ?? ''} onChange={(e) => set('autoresponder_to_field', e.target.value || undefined)} className={input}><option value="">Please choose</option>{emails.map((f) => <option key={f.id} value={f.name}>{f.label}</option>)}</select>}</Field>
                  <Field label="Subject">{text('autoresponder_subject', 'We received your response')}</Field>
                  <Field label="Message">{(id) => <textarea id={id} rows={4} value={s.autoresponder_body ?? ''} onChange={(e) => set('autoresponder_body', e.target.value)} className={input} />}</Field>
                </div>
              )}
            </div>
          )}

          {section === 'leads' && (
            <div className="space-y-5">
              <Head title="Leads" text="A lead is a person your team wants to follow up." />
              <Toggle checked={s.lead?.enabled ?? asks.some((f) => ['email', 'phone'].includes(f.field_type))} onChange={(v) => set('lead', { ...s.lead, enabled: v })} label="Make a lead from each response" hint={s.lead?.enabled === undefined ? 'Automatic now: a response with an email or phone number becomes a lead.' : 'A second response of the same person is added to the open lead.'} />
              <Note>A form never changes what you already know about a customer. Different details are shown on the lead, and your team decides. <Link to="/leads" className="font-semibold underline">Open leads</Link></Note>
            </div>
          )}

          {section === 'mapping' && (
            <>
              <Head title="Where answers go" text="Choose which answer fills which detail of the customer, or of your own table." />
              {mappingStale && <div className="mb-4"><Note tone="warn">You have unsaved changes to the form. Save them first, so that new questions are stored.</Note></div>}
              {mappingContent ?? <p className="text-sm text-slate-500">Not available here.</p>}
            </>
          )}

          {section === 'security' && (
            <>
              <Head title="Protection" text="Every rule here is checked on the server, so a robot cannot skip it." />
              <Sub>Human check (captcha)</Sub>
              <div role="radiogroup" aria-label="Human check" className="grid gap-2 sm:grid-cols-2">
                {CAPTCHA_PROVIDERS.map((p) => (
                  <label key={p.value} className={`cursor-pointer rounded-xl border bg-white p-3 has-focus-visible:ring-2 has-focus-visible:ring-brand-500 ${captcha.provider === p.value ? 'border-brand-600 ring-1 ring-brand-600' : 'border-slate-200 hover:border-slate-300'}`}>
                    <input type="radio" name="captcha" className="sr-only" checked={captcha.provider === p.value} onChange={() => setCaptcha({ provider: p.value })} />
                    <span className="text-sm font-medium text-slate-900">{p.label}</span>{p.hosted && <span className="ml-1.5 rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-600">needs keys</span>}
                    <span className="mt-1 block text-xs text-slate-600">{p.hint}</span>
                  </label>
                ))}
              </div>
              {captcha.provider !== 'none' && (
                <div className="mt-4 space-y-4 rounded-xl border border-slate-200 bg-white p-4">
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="Ask">{(id) => <select id={id} value={captcha.trigger} onChange={(e) => setCaptcha({ trigger: e.target.value as CaptchaTrigger })} className={input}><option value="always">Always</option><option value="suspicious">Only when suspicious</option></select>}</Field>
                    <Field label="Valid for">{(id) => <select id={id} value={captcha.ttl} onChange={(e) => setCaptcha({ ttl_seconds: Number(e.target.value) })} className={input}>{[[300, '5 minutes'], [600, '10 minutes'], [1800, '30 minutes'], [3600, '1 hour']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>}</Field>
                  </div>
                  {captcha.trigger === 'suspicious' && <p className="text-xs text-slate-600">Suspicious means: more than three tries from one network within an hour, or text that looks like an attack.</p>}
                  {!hosted && <Field label="Difficulty" hint={DIFFICULTY_LABEL[captcha.difficulty]}>{(id) => <select id={id} value={captcha.difficulty} onChange={(e) => setCaptcha({ difficulty: e.target.value as CaptchaDifficulty })} className={input}><option value="easy">Easy</option><option value="medium">Medium</option><option value="hard">Hard</option></select>}</Field>}
                  {captcha.provider !== 'proof_of_work' && captcha.provider !== 'recaptcha_v3' && (
                    <div className="grid gap-4 sm:grid-cols-2">
                      <Field label="Title of the box">{(id) => <input id={id} value={raw.label ?? s.captcha_label ?? ''} onChange={(e) => setCaptcha({ label: e.target.value })} className={input} placeholder="Are you a person?" />}</Field>
                      <Field label="Position">{(id) => <select id={id} value={raw.align ?? s.captcha_align ?? 'full'} onChange={(e) => setCaptcha({ align: e.target.value as typeof raw.align })} className={input}><option value="full">Full width</option><option value="left">Left</option><option value="center">Middle</option><option value="right">Right</option></select>}</Field>
                    </div>
                  )}
                  {hosted && (
                    <>
                      <Field label="Site key" hint="Public. Copy it from the service.">{(id) => <input id={id} value={raw.site_key ?? ''} onChange={(e) => setCaptcha({ site_key: e.target.value.trim() })} className={`${input} font-mono`} placeholder="0x4AAA…" />}</Field>
                      <Field label="Secret key" hint={<>Never typed here. Save it as a “secret” under <Link className="underline" to="/settings/api">Settings, API, Encryption and variables</Link>, then choose it.</>}>{(id) => (
                        <select id={id} value={raw.secret_variable ?? ''} onChange={(e) => setCaptcha({ secret_variable: e.target.value || undefined })} className={input}><option value="">{secrets.length ? 'Please choose' : 'No secret saved yet'}</option>{secrets.map((v) => <option key={v.id} value={v.name}>{v.name}{v.description ? ` (${v.description})` : ''}</option>)}</select>)}</Field>
                      {captcha.provider === 'recaptcha_v3' && <Field label={`Lowest score: ${captcha.score.toFixed(2)}`} hint="Higher is stricter. 0.5 is a good start.">{(id) => <input id={id} type="range" min={0} max={1} step={0.05} value={captcha.score} onChange={(e) => setCaptcha({ score_threshold: Number(e.target.value) })} className="w-full accent-brand-600" />}</Field>}
                      {(!captcha.site_key || !captcha.secret_variable) && <Note tone="warn">Without both keys the free invisible check is used. The form works and stays protected.</Note>}
                    </>
                  )}
                </div>
              )}

              <Sub>Robots and limits</Sub>
              <div className="space-y-2.5">
                <Toggle checked={bot.honeypot_enabled ?? true} onChange={(v) => setBot({ honeypot_enabled: v })} label="Trap field" hint="An invisible field only robots fill in. They hear “thank you”, and nothing is saved." />
                <Toggle checked={bot.block_disposable_email ?? false} onChange={(v) => setBot({ block_disposable_email: v })} label="Refuse throwaway email addresses" hint="Such as mailinator.com." />
                <Toggle checked={s.require_auth ?? false} onChange={(v) => set('require_auth', v)} label="Only for your team" hint="Visitors must be signed in to Marbee as members of this workspace. Good for internal forms." />
                <Toggle checked={bot.enforce_origin ?? false} onChange={(v) => setBot({ enforce_origin: v })} label="Only on my websites" hint="The form can be embedded only on the websites below. Its own link keeps working." />
              </div>
              {bot.enforce_origin && <div className="mt-4"><Field label="My websites" hint="*.example.com includes all subdomains." error={s.allowed_domains?.length ? undefined : 'Add at least one website, or the rule does nothing.'}>{(id) => <ListField id={id} value={s.allowed_domains} onChange={(v) => set('allowed_domains', v)} placeholder="example.com, *.example.com" />}</Field></div>}
              <div className="mt-5"><VisitorLimit bot={bot} usual={visitorLimit(captcha.provider)} onChange={setBot} /></div>
              <div className="mt-5 grid gap-4 sm:grid-cols-2">
                <Field label="Fastest time (seconds)" hint="Faster than this is a robot.">{count(bot.min_fill_seconds, (n) => setBot({ min_fill_seconds: n }), '1')}</Field>
                <Field label="Page may stay open (seconds)" hint="Later the page renews itself; answers are kept.">{count(bot.max_fill_seconds, (n) => setBot({ max_fill_seconds: n }), '86400', 60)}</Field>
                <Field label="Same answers again (minutes)" hint="Refuses an identical response in this time. A double click never counts twice, also without this.">{count(bot.duplicate_window_minutes, (n) => setBot({ duplicate_window_minutes: n }), 'Off')}</Field>
              </div>
              <div className="mt-4"><Field label="Blocked addresses (IP)">{(id) => <ListField id={id} value={bot.blocked_ips} onChange={(v) => setBot({ blocked_ips: v })} placeholder="203.0.113.7" />}</Field></div>

              <Sub>Cleaning of answers</Sub>
              <div className="space-y-2.5">
                <Toggle checked={clean.sanitize_html ?? true} onChange={(v) => setClean({ sanitize_html: v })} label="Remove HTML from answers" hint="Keeps harmful code out of your lists, exports and messages." />
                <Toggle checked={clean.strict_field_whitelist ?? true} onChange={(v) => setClean({ strict_field_whitelist: v })} label="Keep only answers to questions of this form" hint="Anything extra that a robot adds is dropped." />
              </div>
              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                <Field label="Longest answer (characters)">{count(clean.max_field_length, (n) => setClean({ max_field_length: n }), '5000', 1)}</Field>
                <Field label="Text that looks like an attack">{(id) => <select id={id} value={clean.injection_scan ?? 'flag'} onChange={(e) => setClean({ injection_scan: e.target.value as InjectionAction })} className={input}><option value="off">Ignore</option><option value="flag">Accept and note it</option><option value="block">Refuse</option></select>}</Field>
              </div>
              <p className="mt-3 text-xs text-slate-600">Always on: one-time token for each opened form, no control characters, at most 300 KB per response (files are counted separately).{(clean.max_payload_kb ?? 300) !== 300 && ` The older setting of ${clean.max_payload_kb} KB for this form is no longer used.`}</p>

              <Sub>Last 7 days</Sub>
              {report && Object.keys(report).length ? <dl className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">{Object.entries(report).sort((a, b) => b[1] - a[1]).map(([k, n]) => <div key={k} className="flex justify-between px-4 py-2 text-sm"><dt className="text-slate-700">{REASONS[k] ?? k}</dt><dd className="font-medium tabular-nums text-slate-900">{n.toLocaleString()}</dd></div>)}</dl> : <p className="text-sm text-slate-600">No tries yet.</p>}
            </>
          )}

          {section === 'encryption' && (
            <div className="space-y-5">
              <Head title="Encryption" text="Stores chosen answers in coded form. Only people with “View customer data” can open them." />
              <Toggle checked={enc.enabled ?? false} onChange={(v) => setEnc({ enabled: v })} label="Encrypt answers" hint="AES-256, done on the server before saving. Email, phone, first name and every answer you match under “Where answers go” are also saved in the customer profile or your own table, where they are not coded." />
              {enc.enabled && (
                <>
                  <Field label="Key" hint={<>Made under <Link className="underline" to="/settings/api">Settings, API, Encryption and variables</Link>.</>} error={enc.key_variable ? undefined : 'Choose a key, or the form cannot be published.'}>{(id) => <select id={id} value={enc.key_variable ?? ''} onChange={(e) => setEnc({ key_variable: e.target.value || undefined })} className={input}><option value="">{keys.length ? 'Please choose' : 'No key yet'}</option>{keys.map((k) => <option key={k.id} value={k.name}>{k.name}{k.description ? ` (${k.description})` : ''}</option>)}</select>}</Field>
                  <Toggle checked={enc.encrypt_all ?? false} onChange={(v) => setEnc({ encrypt_all: v })} label="Encrypt every answer" />
                  {!enc.encrypt_all && <fieldset className="rounded-xl border border-slate-200 bg-white p-4"><legend className="px-1 text-sm font-medium text-slate-800">Encrypt these answers</legend>{asks.filter((f) => f.field_type !== 'file').map((f) => { const on = enc.fields?.includes(f.name) ?? false; return <label key={f.id} className="flex cursor-pointer items-center gap-2.5 py-1.5 text-sm text-slate-700"><input type="checkbox" checked={on} onChange={() => setEnc({ fields: on ? enc.fields!.filter((x) => x !== f.name) : [...(enc.fields ?? []), f.name] })} className="h-4 w-4 accent-brand-600" />{f.label || f.name}</label>; })}</fieldset>}
                  <Note><KeyRound className="mr-1 inline h-3.5 w-3.5" aria-hidden />Coded answers cannot be searched and are not shown on leads. If the key is deleted, the answers cannot be opened again. Answers saved before stay as they are.</Note>
                </>
              )}
            </div>
          )}

          {section === 'consent' && <FormConsentSettings form={form} settings={s} onChange={onChange} tenantId={tenantId} environment={environment} canEdit={canEdit} />}

          {section === 'data' && (
            <div className="space-y-5">
              <Head title="Data and privacy" text="What you tell visitors, and how long you keep their answers." />
              <Field label="Link to your privacy notice" hint="Only for this form. Empty: the policy of your brand is used (Consent and lists). Law in India (DPDP) and the EU (GDPR) asks for one." error={s.privacy?.notice_url && !/^https?:\/\//i.test(s.privacy.notice_url) ? 'The address must start with https://' : undefined}>{(id) => <input id={id} type="url" value={s.privacy?.notice_url ?? ''} onChange={(e) => set('privacy', { ...s.privacy, notice_url: e.target.value.trim() })} className={input} placeholder="https://example.com/privacy" />}</Field>
              <Field label="Short text above the button">{(id) => <textarea id={id} rows={2} value={s.privacy?.notice_text ?? ''} onChange={(e) => set('privacy', { ...s.privacy, notice_text: e.target.value })} className={input} placeholder="We use your details only to answer your request." />}</Field>
              <Field label="Delete responses after (days)" hint="Every night, with their files and their “form submitted” events, so audiences built on those events change too. Leads, customers and rows in your own table stay. Empty: keep.">{count(s.retention_days, (n) => set('retention_days', n), 'Keep', 1)}</Field>
              <Note>The visitor's IP address and browser are never stored with a response. For the limits, a code of the address is kept for a short time; it cannot be turned back into the address.</Note>
              {real && <PersonDataTool tenantId={tenantId} environment={environment} />}
            </div>
          )}
        </fieldset>
      </div>
    </div>
  );
}
