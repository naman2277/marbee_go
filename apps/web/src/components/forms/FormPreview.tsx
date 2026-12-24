import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Link2, Loader2 } from 'lucide-react';
import { FormBanner } from '@/components/forms/FormBanner';
import { HtmlFormIframe } from '@/components/forms/HtmlFormIframe';
import { HumanCheck, type HumanCheckHandle } from '@/components/forms/HumanCheck';
import { FormInput, type PickedFile } from '@/components/forms/FormInput';
import { ConsentBoxInput } from '@/components/forms/ConsentBoxInput';
import { useFormBrand } from '@/lib/form-consent';
import type { FormField, FormSchemaMapping, MarbeeForm } from '@/lib/forms';
import { DEFAULT_FORM_THEME, FORM_THEME_PRESETS, radiusClass } from '@/lib/form-design';
import { getFieldMappingLabel, isFieldMapped } from '@/lib/form-mapping';
import { buildHtmlFormDocument, countDetectedHtmlFields } from '@/lib/form-html-fields';
import { formOf, newChallenge, sendForm, uploadFormFile, type Challenge, type FormSession } from '@/lib/form-public';
import { applicableFields, captchaSetup, checkAnswer, checkForm, CONSENT_BOX, fileType, isLayoutType, privacyNotice, safeLink, safeRedirect, withConsentBox, MAX_FILE_MB } from '../../../../../supabase/functions/_shared/form-rules';

type Props = {
  form: MarbeeForm;
  tenantId?: string;
  environment?: string;
  /** Checks everything, saves nothing. */
  preview?: boolean;
  /** Opened by the public page: real answers are sent. */
  session?: FormSession;
  embedded?: boolean;
  mappingMode?: boolean;
  mapping?: FormSchemaMapping;
  onMapField?: (field: FormField, anchor: DOMRect) => void;
};
type Values = Record<string, unknown>;

const TRAP = 'mb_contact_pref';
const DRAFT_DAYS = 7;
const draftKey = (id: string) => `marbee-form-draft:${id}`;
const SAMPLE: Record<string, Challenge> = { smart_math: { provider: 'smart_math', question: 'What is 7 plus 4?' }, proof_of_work: { provider: 'proof_of_work' }, turnstile: { provider: 'turnstile' }, hcaptcha: { provider: 'hcaptcha' }, recaptcha_v3: { provider: 'recaptcha_v3' } };

/** Steps are split by "New page" fields. */
export function splitSteps(fields: FormField[]): Array<{ title: string; fields: FormField[] }> {
  const steps: Array<{ title: string; fields: FormField[] }> = [{ title: '', fields: [] }];
  for (const f of fields) if (f.field_type === 'page_break') steps.push({ title: f.label, fields: [] }); else steps[steps.length - 1].fields.push(f);
  return steps.filter((s, i) => i === 0 ? s.fields.length > 0 || steps.length === 1 : s.fields.length > 0);
}

function startValues(fields: FormField[]): Values {
  const out: Values = {}, q = new URLSearchParams(window.location.search);
  for (const f of fields) {
    if (isLayoutType(f.field_type) || f.field_type === 'consent' || f.field_type === 'file') continue; // a consent is never ticked beforehand
    const d = f.default_value || (f.field_type === 'hidden' ? q.get(f.name) ?? '' : '');
    if (!d) continue;
    out[f.name] = f.field_type === 'multiselect' ? d.split(',').map((x) => x.trim()).filter((x) => f.options?.includes(x)) : f.field_type === 'checkbox' ? ['true', 'yes', '1', 'on'].includes(d.toLowerCase()) : d;
  }
  return out;
}

export function FormPreview({ form: opened, preview, session, embedded, mappingMode, mapping, onMapField }: Props) {
  // The author changed the permission text while this page was open: the new form, with the answers kept.
  const [newer, setNewer] = useState<{ form: MarbeeForm; ask: string[]; keep: Values } | null>(null), form = newer?.form ?? opened;
  const settings = form.settings, uid = useId(), live = Boolean(session) && !preview;
  // A visitor gets the box from the server; the test view builds the same one here.
  const { data: brand } = useFormBrand(form.tenant_id, form.environment, !live && !mappingMode);
  const fields = useMemo(() => {
    const own = [...form.fields].sort((a, b) => a.sort_order - b.sort_order);
    return live || mappingMode ? own : withConsentBox(own, settings as Record<string, unknown>, form.schema_mapping ?? {}, brand) as FormField[];
  }, [form.fields, form.schema_mapping, settings, brand, live, mappingMode]);
  const permission = fields.find((f) => f.name === CONSENT_BOX);
  const html = settings.build_mode === 'html' && settings.html_content ? settings.html_content : '';
  const [values, setValues] = useState<Values>(() => startValues(fields));
  const [files, setFiles] = useState<Record<string, PickedFile[]>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'done'>('idle');
  const [thanks, setThanks] = useState('');
  const [step, setStep] = useState(0);
  const [touched, setTouched] = useState(false);
  const [resumed, setResumed] = useState(false);
  const [challenge, setChallenge] = useState<Challenge | null>(session?.challenge ?? null);
  const [held, setHeld] = useState<Values | null>(null); // answers of a pasted form that wait for the human check
  const token = useRef(session?.token ?? ''), check = useRef<HumanCheckHandle>(null), top = useRef<HTMLDivElement>(null), trap = useRef<HTMLInputElement>(null), sending = useRef(false);

  const theme = { ...DEFAULT_FORM_THEME, ...settings.theme }, colours = FORM_THEME_PRESETS[theme.preset] ?? FORM_THEME_PRESETS.indigo;
  const captcha = useMemo(() => captchaSetup(settings as Record<string, unknown>), [settings]);
  const own = privacyNotice(settings as Record<string, unknown>), notice = { ...own, url: own.url ?? safeLink(brand?.policy_url) };
  const sample = !live && captcha.provider !== 'none' && captcha.trigger === 'always' ? SAMPLE[captcha.provider] : null;

  // New questions in the builder: keep what was typed, add new default values.
  useEffect(() => { if (!live) setValues((v) => ({ ...startValues(fields), ...v })); }, [fields, live]);

  // ---- resume: answers stay in this browser only, for a week, never files or ticks of consent
  const canResume = live && !html && settings.save_and_resume === true;
  useEffect(() => {
    if (!canResume) return;
    try {
      const d = JSON.parse(localStorage.getItem(draftKey(form.id)) ?? 'null') as { at: number; values: Values; step: number } | null;
      if (d && Date.now() - d.at < DRAFT_DAYS * 86_400_000) { setValues((v) => ({ ...v, ...d.values })); setStep(d.step || 0); setResumed(true); } else localStorage.removeItem(draftKey(form.id));
    } catch { /* storage not allowed */ }
  }, [canResume, form.id]);
  useEffect(() => {
    if (!canResume || !touched || state === 'done') return;
    const t = setTimeout(() => {
      const keep = Object.fromEntries(Object.entries(values).filter(([k]) => { const f = fields.find((x) => x.name === k); return f && f.field_type !== 'file' && f.field_type !== 'consent'; }));
      try { localStorage.setItem(draftKey(form.id), JSON.stringify({ at: Date.now(), values: keep, step })); } catch { /* full or not allowed */ }
    }, 400);
    return () => clearTimeout(t);
  }, [canResume, touched, values, step, state, fields, form.id]);
  useEffect(() => {
    if (!live || settings.confirm_before_leaving !== true || !touched || state === 'done') return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [live, settings.confirm_before_leaving, touched, state]);

  const shown = useMemo(() => new Set(mappingMode ? fields.map((f) => f.name) : applicableFields(fields, values).map((f) => f.name)), [fields, values, mappingMode]);
  const steps = useMemo(() => (mappingMode ? [{ title: '', fields }] : splitSteps(fields).filter((s) => s.fields.some((f) => shown.has(f.name) && f.field_type !== 'hidden') || !fields.length)), [fields, shown, mappingMode]);
  const at = Math.min(step, Math.max(steps.length - 1, 0)), last = at >= steps.length - 1;
  const asked = fields.filter((f) => shown.has(f.name) && !isLayoutType(f.field_type) && f.field_type !== 'hidden' && f.name !== CONSENT_BOX);
  const answered = asked.filter((f) => { const v = values[f.name]; return v !== undefined && v !== '' && v !== false && !(Array.isArray(v) && !v.length); }).length;
  const progress = steps.length > 1 ? Math.round((at / steps.length) * 100) : asked.length ? Math.round((answered / asked.length) * 100) : 0;

  const change = (name: string, v: unknown) => {
    setTouched(true); setValues((x) => ({ ...x, [name]: v })); setProblem('');
    if (errors[name]) setErrors(({ [name]: _gone, ...rest }) => rest);
  };
  const focusField = (name: string) => requestAnimationFrame(() => { const el = document.getElementById(`${uid}-${name}`); el?.scrollIntoView({ block: 'center', behavior: 'smooth' }); el?.focus({ preventScroll: true }); });
  const showProblems = (list: Array<{ field: string; message: string }>) => {
    setErrors(Object.fromEntries(list.map((p) => [p.field, p.message])));
    setProblem(settings.error_message || (list.length === 1 ? 'One answer needs a look.' : `${list.length} answers need a look.`));
    const i = steps.findIndex((s) => s.fields.some((f) => f.name === list[0].field)); if (i >= 0) setStep(i);
    focusField(list[0].field);
  };
  // Show the changed permission: on its page, in view.
  useEffect(() => {
    if (!newer) return;
    const i = steps.findIndex((s) => s.fields.some((f) => newer.ask.includes(f.name)));
    if (i >= 0) { setStep(i); focusField(steps[i].fields.find((f) => newer.ask.includes(f.name))!.name); }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per change of the form, not of every answer
  }, [newer]);
  const goTo = (i: number) => { setStep(i); setProblem(''); requestAnimationFrame(() => { top.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }); top.current?.focus({ preventScroll: true }); }); };

  const finish = useCallback((message: string | null | undefined, redirect: string | null | undefined) => {
    setState('done'); setHeld(null); setThanks(message || settings.success_message || 'Thank you! We have received your answers.');
    try { localStorage.removeItem(draftKey(form.id)); } catch { /* not allowed */ }
    const to = safeRedirect(redirect);
    if (to && live) setTimeout(() => {
      // In an embedded form the page around it should move, not the small frame.
      try { if (window.top && window.top !== window.self) { window.top.location.href = new URL(to, window.location.href).href; return; } } catch { /* not allowed there */ }
      window.location.assign(to);
    }, 900);
    requestAnimationFrame(() => top.current?.scrollIntoView({ block: 'center' }));
  }, [form.id, live, settings.success_message]);

  /** Sends, and answers what the server asks for by itself where it can (a new token, a little patience, the invisible check). */
  const send = async (data: Values) => {
    if (sending.current) return;
    setProblem(''); setErrors({});
    if (!live) {
      if (html) { finish(null, null); return; }
      finish(null, null); return;
    }
    sending.current = true; setState('sending');
    let now = challenge;
    try {
      for (let round = 0; round < 5; round += 1) {
        const answer = now ? await check.current?.answer() : undefined;
        if (answer && 'missing' in answer) { setProblem(answer.missing); setHeld(html ? data : null); check.current?.focus(); break; }
        const r = await sendForm(form.id, token.current, data, { ...answer, [TRAP]: trap.current?.value ?? '' });
        if (r.status === 200) { finish(r.message, r.redirect); return; }
        if (r.code === 'session' && r.token) { token.current = r.token; await new Promise((ok) => setTimeout(ok, 1200)); continue; }
        if (r.code === 'too_fast' && r.wait) { await new Promise((ok) => setTimeout(ok, Math.min(r.wait! + 100, 20_000))); continue; }
        if (r.code === 'consent_changed' && r.form && r.token) {
          const ask = r.ask ?? [], keep = Object.fromEntries(Object.entries(data).filter(([x]) => !ask.includes(x)));
          token.current = r.token; setHeld(null); setValues(keep); setNewer({ form: formOf(r.form), ask, keep }); setProblem(r.error ?? ''); break;
        }
        if (r.challenge) {
          const first = !now; now = r.challenge; setChallenge(r.challenge);
          await new Promise((ok) => setTimeout(ok, 60)); // the check appears on the page
          if (now.provider === 'proof_of_work' && round < 4) continue;
          setHeld(html ? data : null); setProblem(first ? 'One last step: please confirm that you are a person.' : r.error ?? ''); check.current?.focus(); break;
        }
        if (r.problems?.length && !html) { showProblems(r.problems); break; }
        if (r.code === 'files') setFiles({});
        setProblem(r.error ?? settings.error_message ?? 'Something went wrong. Please try again.');
        break;
      }
    } finally { sending.current = false; setState((s) => (s === 'done' ? s : 'idle')); }
  };

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const here = steps[at]?.fields ?? [], names = new Set(here.map((f) => f.name)), all = checkForm(fields, values).problems, mine = last ? all : all.filter((p) => names.has(p.field));
    if (mine.length) { showProblems(mine); return; }
    if (!last) { goTo(at + 1); return; }
    void send(values);
  };

  const refresh = async () => { const r = await newChallenge(form.id); if (r.challenge) setChallenge(r.challenge); else setProblem(r.error ?? 'Please try again.'); };
  const pickFiles = (f: FormField) => async (list: File[]) => {
    const most = f.max_files ?? 1;
    if ((files[f.name]?.length ?? 0) + list.length > most) { const text = `At most ${most} file${most === 1 ? '' : 's'}. Please choose again.`; setErrors((x) => ({ ...x, [f.name]: text })); return text; }
    for (const file of list) {
      const max = Math.min(f.max_size_mb ?? 5, MAX_FILE_MB), wrong = file.size > max * 1048576 ? `This file is too big. At most ${max} MB.` : !fileType(file.name, new Uint8Array(await file.slice(0, 4096).arrayBuffer()), f.accept) ? 'This type of file is not allowed here.' : '';
      if (wrong) { setErrors((x) => ({ ...x, [f.name]: wrong })); return wrong; }
      let got: PickedFile = { id: crypto.randomUUID(), name: file.name, size: file.size };
      if (live) {
        let r = await uploadFormFile(form.id, token.current, f.name, file);
        if (r.code === 'session' && r.token) { token.current = r.token; r = await uploadFormFile(form.id, token.current, f.name, file); }
        if (!r.file) { setErrors((x) => ({ ...x, [f.name]: r.error ?? 'The file could not be sent. Please try again.' })); return 'failed'; }
        got = r.file;
      }
      setTouched(true); setErrors(({ [f.name]: _gone, ...rest }) => rest);
      setFiles((x) => ({ ...x, [f.name]: [...(x[f.name] ?? []), got] })); setValues((x) => ({ ...x, [f.name]: [...((x[f.name] as string[]) ?? []), got.id] }));
    }
    return null;
  };
  const dropFile = (f: FormField) => (id: string) => { setFiles((x) => ({ ...x, [f.name]: (x[f.name] ?? []).filter((y) => y.id !== id) })); setValues((x) => ({ ...x, [f.name]: ((x[f.name] as string[]) ?? []).filter((y) => y !== id) })); };

  const doc = useMemo(() => (html ? buildHtmlFormDocument(html, { formTitle: form.name, formDescription: settings.description ?? '', submitMode: true, values: newer?.keep, texts: { consentText: permission?.placeholder, consentDetails: permission?.help_text, policy: (live ? settings.privacy?.policy : brand?.policy_text) ?? '', privacyText: notice.text, privacyUrl: notice.url } }) : ''),
    [html, newer, form.name, settings.description, permission?.placeholder, permission?.help_text, live, settings.privacy?.policy, brand?.policy_text, notice.text, notice.url]);

  const alert = problem && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-800">{problem}</p>;
  const done = (
    <div role="status" className="px-4 py-10 text-center">
      <CheckCircle2 className="mx-auto h-10 w-10 text-emerald-600" aria-hidden />
      <p className="mt-3 whitespace-pre-line break-words text-base font-medium text-slate-900">{thanks}</p>
      {!live && <p className="mt-2 text-sm text-slate-500">This was a test. Nothing was saved or sent.</p>}
      {!live && <button type="button" onClick={() => { setState('idle'); setValues(startValues(fields)); setFiles({}); setStep(0); }} className="mt-4 rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">Try again</button>}
    </div>
  );
  const human = (challenge ?? sample) && <HumanCheck ref={check} challenge={(challenge ?? sample)!} sample={!challenge} label={captcha.label} align={captcha.align} busy={state === 'sending'} onNew={challenge?.provider === 'smart_math' ? () => void refresh() : undefined} />;
  const trapField = (
    // People and screen readers never meet this field. Whoever fills it is a robot.
    <div aria-hidden className="absolute -left-[9999px] h-0 w-0 overflow-hidden"><label>Leave this empty<input ref={trap} name={TRAP} tabIndex={-1} autoComplete="off" /></label></div>
  );
  const button = `inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-5 text-base font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-slate-500 disabled:opacity-60 sm:text-sm ${colours.button}`;

  if (html) {
    return (
      <div ref={top} tabIndex={-1} className={`relative outline-none ${embedded ? 'w-full' : 'mx-auto w-full max-w-2xl p-4'}`}>
        {state === 'done' ? <div className="rounded-xl border border-slate-200 bg-white">{done}</div> : (
          <>
            {!live && countDetectedHtmlFields(html) === 0 && <p className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">No questions found. Every input in the HTML needs a <code>name</code>.</p>}
            <HtmlFormIframe title={form.name} srcDoc={doc} seamless={embedded} onSend={(sent) => {
              // Hidden questions without a value take it from the link, which the code itself cannot see.
              const start = startValues(fields.filter((f) => f.field_type === 'hidden')), data = { ...start, ...sent };
              const missing = checkForm(fields, data, { loose: true }).problems;
              if (missing.length) { setProblem(missing[0].message); return; }
              void send(data);
            }} />
            {trapField}
            <div className="mt-4 space-y-3 px-4 pb-4 empty:hidden">
              {alert}
              {(held || (challenge && challenge.provider !== 'smart_math') || sample) && human}
              {held && <button type="button" onClick={() => void send(held)} disabled={state === 'sending'} className={`w-full ${button}`}>{state === 'sending' && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />} Send my answers</button>}
              {!held && state === 'sending' && <p role="status" className="flex items-center gap-2 text-sm text-slate-600"><Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Sending…</p>}
              {/* Waits, ready and unseen, until the pasted form is sent. */}
              {!held && challenge?.provider === 'smart_math' && <div className="hidden">{human}</div>}
            </div>
          </>
        )}
      </div>
    );
  }

  return (
    <div className={embedded ? '' : 'mx-auto max-w-2xl p-4 sm:p-6'}>
      <div ref={top} tabIndex={-1} className={`relative overflow-hidden outline-none ${radiusClass(theme.radius)} ${theme.style === 'minimal' ? '' : theme.style === 'glass' ? 'border border-white/60 bg-white/80 shadow-sm backdrop-blur' : 'border border-slate-200 bg-white shadow-sm'}`}>
        <FormBanner banner={settings.banner} formName={form.name} preset={theme.preset} />
        <div className="p-5 sm:p-8">
          {!settings.banner?.enabled && <h1 className="break-words text-xl font-semibold text-slate-900 sm:text-2xl">{form.name}</h1>}
          {settings.description && <p className="mt-1.5 whitespace-pre-line break-words text-sm text-slate-600">{settings.description}</p>}
          {state === 'done' ? done : (
            <form onSubmit={onSubmit} noValidate className="mt-6 space-y-5" aria-busy={state === 'sending'}>
              {trapField}
              {resumed && <p className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-900">We kept your answers from last time.
                <button type="button" className="font-semibold underline" onClick={() => { localStorage.removeItem(draftKey(form.id)); setValues(startValues(fields)); setStep(0); setResumed(false); setTouched(false); }}>Start again</button></p>}
              {(settings.show_progress_bar || steps.length > 1) && (
                <div>
                  <div className="mb-1.5 flex justify-between gap-3 text-xs font-medium text-slate-600"><span className="truncate">{steps.length > 1 ? `Step ${at + 1} of ${steps.length}${steps[at]?.title ? `: ${steps[at].title}` : ''}` : `${answered} of ${asked.length} answered`}</span>{settings.show_progress_bar && <span>{progress}%</span>}</div>
                  <div role="progressbar" aria-label="Progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress} className="h-1.5 overflow-hidden rounded-full bg-slate-200"><div className="h-full rounded-full transition-all" style={{ width: `${progress}%`, backgroundColor: colours.accent }} /></div>
                </div>
              )}
              <div className="@container"><div className="grid gap-5 @lg:grid-cols-2">
                {(steps[at]?.fields ?? []).filter((f) => f.name !== CONSENT_BOX && (shown.has(f.name) || isLayoutType(f.field_type))).map((f) => {
                  if (f.field_type === 'hidden' && !mappingMode) return null;
                  if (f.field_type === 'page_break') return null;
                  if (f.field_type === 'heading') return shown.has(f.name) && <div key={f.id} className="@lg:col-span-2"><h2 className="break-words text-lg font-semibold text-slate-900">{f.label}</h2>{f.content && <p className="mt-0.5 text-sm text-slate-600">{f.content}</p>}</div>;
                  if (f.field_type === 'divider') return shown.has(f.name) && <hr key={f.id} className="border-slate-200 @lg:col-span-2" />;
                  const id = `${uid}-${f.name}`, error = errors[f.name], help = f.help_text, own = f.field_type === 'checkbox' || f.field_type === 'consent', group = ['radio', 'multiselect', 'rating'].includes(f.field_type);
                  const mapped = mappingMode && mapping ? getFieldMappingLabel(mapping, f.name) : null, Label = group ? 'p' : 'label';
                  return (
                    <div key={f.id} className={`relative min-w-0 ${f.width === 'half' ? '@lg:col-span-1' : '@lg:col-span-2'}`}>
                      {mappingMode && onMapField && (
                        <button type="button" aria-label={`Choose where ${f.label} is stored`} title={mapped ?? 'Choose where this answer is stored'} onClick={(e) => onMapField(f, e.currentTarget.getBoundingClientRect())}
                          className={`absolute -right-1 -top-1 z-10 flex h-7 w-7 items-center justify-center rounded-full border shadow-sm ${mapping && isFieldMapped(mapping, f.name) ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-slate-200 bg-white text-slate-500 hover:text-brand-600'}`}><Link2 className="h-3.5 w-3.5" /></button>
                      )}
                      {!own && <Label id={`${id}-label`} {...(group ? {} : { htmlFor: id })} className="mb-1.5 block break-words text-sm font-medium text-slate-800">{f.label}{f.required && <span className="text-red-600" aria-hidden> *</span>}{f.required && group && <span className="sr-only"> (required)</span>}</Label>}
                      <FormInput field={f} id={id} value={values[f.name]} onChange={(v) => change(f.name, v)} error={error} describedBy={[help && `${id}-help`, error && `${id}-error`].filter(Boolean).join(' ') || undefined} accent={colours.accent} noticeUrl={notice.url}
                        files={files[f.name]} onPick={pickFiles(f)} onDropFile={dropFile(f)} />
                      {help && <p id={`${id}-help`} className="mt-1.5 break-words text-xs text-slate-600">{help}</p>}
                      {error && <p id={`${id}-error`} className="mt-1.5 text-sm text-red-700">{error}</p>}
                      {mapped && <p className="mt-1 text-xs font-medium text-emerald-700">{mapped}</p>}
                    </div>
                  );
                })}
              </div></div>
              {fields.length === 0 && <p className="rounded-lg border border-dashed border-slate-300 p-6 text-center text-sm text-slate-600">This form has no questions yet.</p>}
              {last && fields.length > 0 && human}
              {last && (notice.text || notice.url) && <p className="break-words text-xs text-slate-600">{notice.text} {notice.url && <a href={notice.url} target="_blank" rel="noreferrer" className="font-medium underline">Privacy notice</a>}</p>}
              {last && permission && <ConsentBoxInput id={`${uid}-${CONSENT_BOX}`} text={permission.placeholder ?? ''} details={permission.help_text ?? ''} checked={values[CONSENT_BOX] === true} onChange={(v) => change(CONSENT_BOX, v)}
                brand={(live ? settings.privacy?.brand : brand?.name) ?? form.name} policy={(live ? settings.privacy?.policy : brand?.policy_text) ?? ''} policyUrl={notice.url} asked={asked.map((f) => f.label)} />}
              {alert}
              {fields.length > 0 && !mappingMode && (
                <div className="flex gap-3">
                  {at > 0 && <button type="button" onClick={() => goTo(at - 1)} className="min-h-11 rounded-lg border border-slate-300 bg-white px-5 text-base font-medium text-slate-700 hover:bg-slate-50 sm:text-sm">Back</button>}
                  <button type="submit" disabled={state === 'sending'} className={`flex-1 ${button}`}>{state === 'sending' && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}{state === 'sending' ? 'Sending…' : last ? settings.submit_label || 'Submit' : 'Continue'}</button>
                </div>
              )}
            </form>
          )}
        </div>
      </div>
    </div>
  );
}

/** Kept for callers that check one answer while typing. */
export const answerProblem = (field: FormField, value: unknown): string | null => checkAnswer(field, value).error ?? null;
