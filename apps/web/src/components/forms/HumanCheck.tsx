import { useEffect, useId, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { RotateCw, ShieldCheck } from 'lucide-react';
import { solvePuzzle, type Challenge } from '@/lib/form-public';

export type CheckAnswer = { captcha_token?: string; captcha_answer?: string };
export type HumanCheckHandle = {
  /** The answer to send along, or a sentence that says what is still missing. */
  answer: () => Promise<CheckAnswer | { missing: string }>;
  focus: () => void;
};

type Hosted = { render: (el: HTMLElement, o: Record<string, unknown>) => string | number; reset: (id?: string | number) => void; remove?: (id: string | number) => void; ready?: (f: () => void) => void; execute?: (key: string, o: { action: string }) => Promise<string> };
const SCRIPT: Record<string, (key: string) => string> = {
  turnstile: () => 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit',
  hcaptcha: () => 'https://js.hcaptcha.com/1/api.js?render=explicit',
  recaptcha_v3: (k) => `https://www.google.com/recaptcha/api.js?render=${encodeURIComponent(k)}`,
};
const GLOBAL: Record<string, string> = { turnstile: 'turnstile', hcaptcha: 'hcaptcha', recaptcha_v3: 'grecaptcha' };
const service = (p: string) => (window as unknown as Record<string, Hosted | undefined>)[GLOBAL[p]];

function loadService(p: string, key: string): Promise<Hosted> {
  const src = SCRIPT[p](key);
  return new Promise((yes, no) => {
    const ready = () => { const s = service(p); if (!s) { no(new Error('blocked')); return; } if (p === 'recaptcha_v3' && s.ready) s.ready(() => yes(s)); else yes(s); };
    if (service(p)?.render) { ready(); return; }
    let el = document.querySelector<HTMLScriptElement>(`script[src="${src}"]`);
    if (!el) { el = document.createElement('script'); el.src = src; el.async = true; document.head.appendChild(el); }
    el.addEventListener('load', () => { const t = Date.now(); const wait = () => (service(p)?.render || Date.now() - t > 5000 ? ready() : setTimeout(wait, 50)); wait(); });
    el.addEventListener('error', () => { el!.remove(); no(new Error('blocked')); });
  });
}

const BLOCKED = 'The human check could not load. Please switch off your ad blocker for this page, or try another browser or network.';

/** One place for every kind of check. The server gave the question and will judge the answer. */
export function HumanCheck({ challenge, label, align, onNew, busy, sample, ref }: {
  challenge: Challenge; label?: string; align?: string; onNew?: () => void; busy?: boolean;
  /** In the builder: show it, do nothing. */
  sample?: boolean; ref?: Ref<HumanCheckHandle>;
}) {
  const id = useId(), [text, setText] = useState(''), [problem, setProblem] = useState('');
  const input = useRef<HTMLInputElement>(null), box = useRef<HTMLDivElement>(null), widget = useRef<string | number | undefined>(undefined), token = useRef('');
  const puzzle = useRef<Promise<string | null> | null>(null);
  const { provider } = challenge;

  useEffect(() => {
    setText(''); setProblem(''); token.current = '';
    let gone = false;
    if (sample) return;
    if (provider === 'proof_of_work') { puzzle.current = solvePuzzle(challenge.challenge!, challenge.bits!, () => gone); return () => { gone = true; }; }
    if (provider === 'smart_math') return;
    loadService(provider, challenge.site_key!).then((s) => {
      if (gone || provider === 'recaptcha_v3' || !box.current) return;
      box.current.replaceChildren();
      const holder = document.createElement('div'); box.current.append(holder);
      const failed = () => { token.current = ''; if (!gone) setProblem('The human check did not work. Please reload it, or try another browser.'); return true; };
      widget.current = s.render(holder, {
        sitekey: challenge.site_key, callback: (t: string) => { token.current = t; setProblem(''); }, 'expired-callback': () => { token.current = ''; s.reset(widget.current); }, 'error-callback': failed,
        // Turnstile only: fit narrow phones.
        ...(provider === 'turnstile' ? { size: 'flexible' } : {}),
      });
    }).catch(() => { if (!gone) setProblem(BLOCKED); });
    return () => { gone = true; try { if (widget.current !== undefined) service(provider)?.remove?.(widget.current); } catch { /* already gone */ } widget.current = undefined; };
  }, [challenge, provider, sample]);

  useImperativeHandle(ref, () => ({
    focus: () => { (input.current ?? box.current)?.scrollIntoView({ block: 'center', behavior: 'smooth' }); input.current?.focus({ preventScroll: true }); },
    answer: async () => {
      if (provider === 'smart_math') return /^-?\d+$/.test(text.trim()) ? { captcha_token: challenge.token, captcha_answer: text.trim() } : { missing: 'Please answer the short question first.' };
      if (provider === 'proof_of_work') { const a = await puzzle.current; return a === null ? { missing: 'One moment, please try again.' } : { captcha_token: challenge.token, captcha_answer: a }; }
      if (provider === 'recaptcha_v3') {
        try { const s = await loadService(provider, challenge.site_key!); return { captcha_token: await s.execute!(challenge.site_key!, { action: 'form' }) }; } catch { setProblem(BLOCKED); return { missing: BLOCKED }; }
      }
      return token.current ? { captcha_token: token.current } : { missing: problem || 'Please wait for the human check, then send again.' };
    },
  }), [challenge, provider, text, problem]);

  if (provider === 'proof_of_work' || provider === 'recaptcha_v3') {
    return problem ? <p role="alert" className="text-sm text-red-700">{problem}</p> : (
      <p className="flex items-center gap-1.5 text-xs text-slate-500"><ShieldCheck className="h-3.5 w-3.5 text-emerald-600" aria-hidden /> Protected against robots.
        {provider === 'recaptcha_v3' && <span>Google <a className="underline" href="https://policies.google.com/privacy" target="_blank" rel="noreferrer">privacy</a> and <a className="underline" href="https://policies.google.com/terms" target="_blank" rel="noreferrer">terms</a> apply.</span>}
      </p>
    );
  }
  const place = align === 'left' ? 'sm:max-w-sm mr-auto' : align === 'center' ? 'sm:max-w-sm mx-auto' : align === 'right' ? 'sm:max-w-sm ml-auto' : '';
  return (
    <div className={`w-full rounded-xl border border-slate-200 bg-slate-50 p-3.5 ${place}`}>
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-sm font-semibold text-slate-700"><ShieldCheck className="h-4 w-4 text-emerald-600" aria-hidden /> {label || 'Are you a person?'}</span>
        {onNew && <button type="button" onClick={onNew} disabled={busy} aria-label="New check" title="New check" className="rounded-md p-2 text-slate-500 hover:bg-white hover:text-slate-800"><RotateCw className="h-4 w-4" /></button>}
      </div>
      {provider === 'smart_math' ? (
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor={id} className="min-w-0 flex-1 text-sm font-medium text-slate-800">{challenge.question}</label>
          <input ref={input} id={id} value={text} onChange={(e) => setText(e.target.value.replace(/[^\d-]/g, '').slice(0, 6))} inputMode="numeric" autoComplete="off" placeholder="Answer" disabled={sample}
            className="w-28 rounded-lg border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30 sm:text-sm" />
        </div>
      ) : sample ? <p className="text-sm text-slate-500">{provider === 'turnstile' ? 'Cloudflare Turnstile' : 'hCaptcha'} appears here on the live form.</p> : <div ref={box} className="min-h-[66px]" />}
      {problem && <p role="alert" className="mt-2 text-sm text-red-700">{problem}</p>}
    </div>
  );
}
