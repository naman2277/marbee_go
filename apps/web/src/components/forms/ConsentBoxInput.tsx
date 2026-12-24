import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Dialog } from '@/components/loyalty/kit';
import { safeLink } from '../../../../../supabase/functions/_shared/form-rules';

type Props = { id: string; text: string; /** the full statement */ details: string; checked: boolean; onChange: (v: boolean) => void; brand: string; policy: string; policyUrl: string | null; asked: string[] };

/** The permission for messages, above the button. Never ticked beforehand, never needed to send the form. */
export function ConsentBoxInput({ id, text, details: full, checked, onChange, brand, policy, policyUrl, asked }: Props) {
  const [open, setOpen] = useState(false), framed = window.self !== window.top, link = safeLink(policyUrl);
  const details = (
    <div className="space-y-5 text-sm leading-relaxed text-slate-700">
      <section><h3 className="font-semibold text-slate-900">What you agree to</h3><p className="mt-1 break-words">{full || text}</p><p className="mt-1">The box is your choice: you can send this form without ticking it.</p></section>
      <section>
        <h3 className="font-semibold text-slate-900">Privacy policy</h3>
        {policy ? <p className="mt-1 whitespace-pre-line break-words">{policy}</p>
          : <p className="mt-1 break-words">{brand} uses the details you give here{asked.length ? ` (${asked.slice(0, 12).join(', ')})` : ''} to answer your request. Messages are sent only with the permission above. You can withdraw it at any time with the unsubscribe option in a message, or by contacting {brand}.</p>}
        {link && <p className="mt-2"><a href={link} target="_blank" rel="noreferrer" className="font-medium underline">Open the full policy of {brand}</a></p>}
      </section>
    </div>
  );
  return (
    <div>
      <div className="flex items-start gap-2.5 py-1.5 text-sm text-slate-800">
        <input id={id} type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 h-5 w-5 shrink-0 cursor-pointer accent-brand-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-500" />
        <p className="min-w-0 break-words"><label htmlFor={id} className="cursor-pointer">{text}</label>{' '}
          <button type="button" aria-expanded={framed ? open : undefined} aria-haspopup={framed ? undefined : 'dialog'} onClick={() => setOpen(!open)} className="font-medium underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-500">{framed && open ? 'Read less' : 'Read more'}</button></p>
      </div>
      {/* On the page itself, because the form's own box may cut it off. Inside another website a window could open outside of what the visitor sees, so the text opens in place. */}
      {open && (framed ? <div tabIndex={0} role="region" aria-label={`Privacy at ${brand}`} className="mt-2 max-h-80 overflow-y-auto rounded-lg border border-slate-200 bg-slate-50 p-4">{details}</div>
        : createPortal(<Dialog title={`Privacy at ${brand}`} wide onClose={() => setOpen(false)}>{details}</Dialog>, document.body))}
    </div>
  );
}
