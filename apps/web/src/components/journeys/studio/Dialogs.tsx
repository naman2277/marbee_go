import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui';
import type { JourneyStats, StateAction } from '@/lib/journey-engine';

/** A question inside the app. The browser's own confirm box can be switched off or answered "Cancel" by the browser, and then nothing happens. */
export function AskDialog({ title, children, confirm, danger, busy, error, onConfirm, onClose }: { title: string; children: ReactNode; confirm: string; danger?: boolean; busy?: boolean; error?: string; onConfirm: () => void; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose); close.current = busy ? () => undefined : onClose;
  useEffect(() => {
    const before = document.activeElement;
    box.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); close.current(); }
      if (e.key !== 'Tab' || !box.current) return;
      const all = [...box.current.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)')], at = all.indexOf(document.activeElement as HTMLElement);
      if (all.length && (e.shiftKey ? at <= 0 : at === all.length - 1)) { e.preventDefault(); all[e.shiftKey ? all.length - 1 : 0].focus(); }
    };
    document.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('keydown', key, true); if (before instanceof HTMLElement) before.focus(); };
  }, []);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) close.current(); }}>
      <div ref={box} tabIndex={-1} role="alertdialog" aria-modal="true" aria-label={title} className="max-h-full w-full max-w-lg overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl focus:outline-none">
        <h2 className="text-lg font-bold text-slate-900">{title}</h2>
        <div className="mt-2 space-y-3 text-sm text-slate-600">{children}</div>
        {error && <p role="alert" className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{error}</p>}
        <div className="mt-5 flex justify-end gap-2"><Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button><Button variant={danger ? 'danger' : 'primary'} disabled={busy} onClick={onConfirm}>{busy ? 'One moment…' : confirm}</Button></div>
      </div>
    </div>
  );
}

/** Stopping: what happens to the people who are inside? */
export function StopDialog({ name, stats, onStop, onClose }: { name: string; stats?: JourneyStats | null; onStop: (a: StateAction) => Promise<void>; onClose: () => void }) {
  const inside = stats?.totals?.inside ?? 0, ending = stats?.state === 'stopping';
  const [how, setHow] = useState<'finish' | 'stop'>(ending ? 'stop' : 'finish');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const people = inside === 1 ? '1 person is' : `${inside.toLocaleString()} people are`;
  const go = async () => {
    setBusy(true); setError('');
    try { await onStop(how); onClose(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); setBusy(false); }
  };
  const options = [
    ['finish', 'Let them finish', 'Nobody new enters. People inside go through the remaining steps, get their messages and leave at the end.'],
    ['stop', 'Take everybody out now', 'Everybody leaves at the step where they are. Waits, AI calls and messages that are not sent yet are cancelled.'],
  ] as const;
  return (
    <AskDialog title={ending ? `Take everybody out of "${name}"?` : `Stop "${name}"?`} confirm={how === 'stop' && inside > 0 ? 'Stop and take out' : 'Stop journey'} danger busy={busy} error={error} onConfirm={() => void go()} onClose={onClose}>
      {!inside ? <p>Nobody is inside now. Nobody new will enter.</p>
        : ending ? <p>{people} still finishing. They leave at the step where they are; waits, AI calls and messages that are not sent yet are cancelled.</p>
        : <>
          <p><b className="text-slate-900">{people} inside this journey now.</b> What should happen to them?</p>
          <div role="radiogroup" aria-label="What happens to people inside" className="space-y-2">{options.map(([k, title, text]) => (
            <label key={k} className={`flex cursor-pointer items-start gap-2.5 rounded-xl border px-3.5 py-3 ${how === k ? 'border-indigo-400 bg-indigo-50/60' : 'border-slate-200 hover:border-slate-300'}`}>
              <input type="radio" name="how-to-stop" checked={how === k} onChange={() => setHow(k)} className="mt-1" />
              <span><span className="block text-sm font-semibold text-slate-900">{title}</span><span className="block text-xs text-slate-600">{text}</span></span>
            </label>))}</div>
        </>}
      <p className="text-xs text-slate-500">The status becomes Stopped. Messages already sent stay sent. To start it again, publish it.</p>
    </AskDialog>
  );
}
