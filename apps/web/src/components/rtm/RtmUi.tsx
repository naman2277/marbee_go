// Small shared pieces for the Real-Time Messaging console (D-045).
import { useEffect, useState, type ReactNode } from 'react';
import { AlertTriangle, Check, Copy, Info, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { DISPATCH_STATUS_TONE, ERROR_HELP, ERROR_TITLE, EVENT_STATUS_TONE, type DispatchStatus, type EventStatus, type RtmApi } from '@/lib/rtm-console';

export type Can = (permission: string) => boolean;
export type ScreenProps = { api: RtmApi; qk: readonly unknown[]; can: Can };

const LABEL: Record<string, string> = {
  NO_MAPPING: 'No mapping', DEAD_LETTER: 'Dead letter', PARTIAL: 'Partial',
};

export function StatusPill({ status, kind = 'event' }: { status: EventStatus | DispatchStatus; kind?: 'event' | 'dispatch' }) {
  const tone = kind === 'event' ? EVENT_STATUS_TONE[status as EventStatus] : DISPATCH_STATUS_TONE[status as DispatchStatus];
  const text = LABEL[status] ?? status.charAt(0) + status.slice(1).toLowerCase().replace(/_/g, ' ');
  return <span className={cn('inline-flex items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-semibold', tone ?? 'border-slate-200 bg-slate-50 text-slate-600')}>{text}</span>;
}

export function ErrorCode({ code }: { code: string | null | undefined }) {
  if (!code) return null;
  return (
    <span title={`${code} — ${ERROR_HELP[code] ?? ''}`} className="inline-flex cursor-help items-center gap-1 rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-700">
      {ERROR_TITLE[code] ?? code}
    </span>
  );
}

export function Kpi({ label, value, hint, tone = 'default', icon }: { label: string; value: string; hint?: string; tone?: 'default' | 'good' | 'bad' | 'warn'; icon?: ReactNode }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <p className="flex items-center gap-1.5 text-xs font-medium text-slate-500">{icon}{label}</p>
      <p className={cn('mt-1 text-2xl font-bold tabular-nums text-slate-900', tone === 'bad' && 'text-red-700', tone === 'good' && 'text-emerald-700', tone === 'warn' && 'text-amber-700')}>{value}</p>
      {hint && <p className="mt-0.5 text-xs text-slate-500">{hint}</p>}
    </div>
  );
}

export function Section({ title, subtitle, action, children, className }: { title: string; subtitle?: string; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn('rounded-xl border border-slate-200 bg-white shadow-sm', className)}>
      <header className={cn('flex flex-wrap items-start justify-between gap-2 px-5 py-3', children != null && children !== false && 'border-b border-slate-100')}>
        <div>
          <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
          {subtitle && <p className="mt-0.5 text-xs text-slate-500">{subtitle}</p>}
        </div>
        {action}
      </header>
      {children != null && children !== false && <div className="p-5">{children}</div>}
    </section>
  );
}

export function Drawer({ open, title, subtitle, onClose, children, footer, wide }: {
  open: boolean; title: string; subtitle?: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean;
}) {
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/30" onClick={onClose} role="presentation">
      <aside role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}
        className={cn('flex h-full w-full flex-col bg-white shadow-2xl', wide ? 'max-w-5xl' : 'max-w-2xl')}>
        <header className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold text-slate-900">{title}</h2>
            {subtitle && <div className="mt-0.5 text-xs text-slate-500">{subtitle}</div>}
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100" aria-label="Close"><X className="h-4 w-4" /></button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer && <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 px-5 py-3">{footer}</footer>}
      </aside>
    </div>
  );
}

export function Field({ label, hint, children, error }: { label: string; hint?: string; children: ReactNode; error?: string | null }) {
  return (
    <label className="block">
      <span className="text-xs font-semibold text-slate-700">{label}</span>
      <div className="mt-1">{children}</div>
      {hint && !error && <span className="mt-1 block text-[11px] text-slate-500">{hint}</span>}
      {error && <span className="mt-1 block text-[11px] text-red-600">{error}</span>}
    </label>
  );
}

export const inputCls = 'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-100 disabled:bg-slate-50';
export const selectCls = inputCls;
/** Same look without w-full, for controls given an explicit width (filters, toolbars). */
export const fieldCls = inputCls.replace('w-full ', '');

export function Notice({ tone = 'info', children }: { tone?: 'info' | 'error' | 'warn' | 'success'; children: ReactNode }) {
  const Icon = tone === 'error' || tone === 'warn' ? AlertTriangle : tone === 'success' ? Check : Info;
  return (
    <div role={tone === 'error' ? 'alert' : 'status'} className={cn('flex items-start gap-2 rounded-lg border px-3 py-2 text-sm',
      tone === 'info' && 'border-sky-200 bg-sky-50 text-sky-900', tone === 'error' && 'border-red-200 bg-red-50 text-red-800',
      tone === 'warn' && 'border-amber-200 bg-amber-50 text-amber-900', tone === 'success' && 'border-emerald-200 bg-emerald-50 text-emerald-900')}>
      <Icon className="mt-0.5 h-4 w-4 shrink-0" /><div className="min-w-0">{children}</div>
    </div>
  );
}

export function JsonView({ value, maxHeight = 320 }: { value: unknown; maxHeight?: number }) {
  return (
    <pre className="overflow-auto rounded-lg bg-slate-950 p-3 font-mono text-[12px] leading-relaxed text-slate-100" style={{ maxHeight }}>
      {JSON.stringify(value, null, 2)}
    </pre>
  );
}

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" onClick={() => { void navigator.clipboard.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }); }}
      className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50">
      {done ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}{done ? 'Copied' : label}
    </button>
  );
}

export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)}
      className={cn('relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:opacity-50', checked ? 'bg-brand-600' : 'bg-slate-300')}>
      <span className={cn('inline-block h-4 w-4 rounded-full bg-white shadow transition-transform', checked ? 'translate-x-4' : 'translate-x-0.5')} />
    </button>
  );
}

export function Loading({ label = 'Loading…' }: { label?: string }) {
  return <p className="py-10 text-center text-sm text-slate-500">{label}</p>;
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="rounded-xl border border-dashed border-slate-300 px-6 py-10 text-center">
      <p className="text-sm font-semibold text-slate-800">{title}</p>
      {children && <div className="mt-1 text-sm text-slate-500">{children}</div>}
    </div>
  );
}

export const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
