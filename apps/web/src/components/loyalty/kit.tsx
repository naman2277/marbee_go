import { useEffect, useId, useRef, type ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import { AlertTriangle, X } from 'lucide-react';
import { Badge, Button, Card, type BadgeVariant } from '@/components/ui';
import { cn } from '@/lib/utils';

/** Small building blocks shared by the loyalty and decision screens (docs/cpo/06-design-system.md). */

export const inputClass = 'h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-200 disabled:bg-slate-50 disabled:text-slate-500';

export function errorText(e: unknown): string {
  const m = (e as { message?: string } | null)?.message;
  if (!m) return 'Something went wrong. Please try again.';
  if (/could not find the function|does not exist|schema cache/i.test(m)) return 'This part of the database is not installed yet (SQL 200 to 204).';
  if (/failed to fetch|networkerror/i.test(m)) return 'No connection to the server. Check your internet and try again.';
  return m;
}

const SECTIONS = [
  { to: '/loyalty', label: 'Loyalty program' },
  { to: '/loyalty/offers', label: 'Offers' },
  { to: '/loyalty/coupons', label: 'Vouchers' },
  { to: '/loyalty/decision-engine', label: 'Decision engine' },
];

/** Title, one primary action, and the four areas of the section. */
export function SectionHeader({ title, description, action }: { title: string; description: string; action?: ReactNode }) {
  return (
    <div className="mb-6 space-y-4">
      <nav aria-label="Loyalty and decisions" className="flex flex-wrap gap-x-6 border-b border-slate-200">
        {SECTIONS.map((s) => (
          <NavLink key={s.to} to={s.to} end className={({ isActive }) => cn('-mb-px border-b-2 px-0.5 pb-2.5 text-sm font-medium focus-visible:outline-2 focus-visible:outline-brand-600',
            isActive ? 'border-brand-600 text-brand-700' : 'border-transparent text-slate-500 hover:text-slate-900')}>{s.label}</NavLink>
        ))}
      </nav>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">{title}</h1>
          <p className="mt-1 max-w-2xl text-sm text-slate-600">{description}</p>
        </div>
        {action}
      </div>
    </div>
  );
}

export function Tabs<T extends string>({ tabs, value, onChange, label }: { tabs: Array<{ id: T; label: string }>; value: T; onChange: (id: T) => void; label: string }) {
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  const move = (step: number) => {
    const next = tabs[(tabs.findIndex((t) => t.id === value) + step + tabs.length) % tabs.length];
    onChange(next.id);
    refs.current[next.id]?.focus();
  };
  return (
    <div role="tablist" aria-label={label} className="mb-5 inline-flex flex-wrap gap-1 rounded-xl border border-slate-200 bg-white p-1"
      onKeyDown={(e) => { if (e.key === 'ArrowRight') move(1); if (e.key === 'ArrowLeft') move(-1); }}>
      {tabs.map((t) => (
        <button key={t.id} ref={(el) => { refs.current[t.id] = el; }} type="button" role="tab" aria-selected={t.id === value} tabIndex={t.id === value ? 0 : -1} onClick={() => onChange(t.id)}
          className={cn('rounded-lg px-4 py-1.5 text-sm font-medium focus-visible:outline-2 focus-visible:outline-brand-600', t.id === value ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100')}>
          {t.label}
        </button>
      ))}
    </div>
  );
}

export function Kpi({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <Card className="p-4">
      <p className="text-sm text-slate-600">{label}</p>
      <p className="mt-1 text-2xl font-bold tabular-nums text-slate-900">{value ?? '—'}</p>
      {hint && <p className="mt-0.5 text-xs text-slate-500">{hint}</p>}
    </Card>
  );
}

export function Loading({ rows = 4 }: { rows?: number }) {
  return (
    <div role="status" aria-label="Loading" className="space-y-3">
      {Array.from({ length: rows }, (_, i) => <div key={i} className="h-14 animate-pulse rounded-xl bg-slate-100" />)}
    </div>
  );
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      <p className="flex-1">{errorText(error)}</p>
      {onRetry && <Button size="sm" variant="secondary" onClick={onRetry}>Try again</Button>}
    </div>
  );
}

export function Field({ label, hint, children, className }: { label: string; hint?: string; children: (id: string) => ReactNode; className?: string }) {
  const id = useId();
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1 block text-sm font-medium text-slate-700">{label}</label>
      {children(id)}
      {hint && <p className="mt-1 text-xs text-slate-500">{hint}</p>}
    </div>
  );
}

type NumProps = { label: string; hint?: string; value: string; onChange: (v: string) => void; suffix?: string; prefix?: string; placeholder?: string; className?: string; disabled?: boolean };
/** A number typed as text, so an empty field means "not set". */
export function NumberField({ label, hint, value, onChange, suffix, prefix, placeholder, className, disabled }: NumProps) {
  return (
    <Field label={label} hint={hint} className={className}>
      {(id) => (
        <div className="relative">
          {prefix && <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-slate-500">{prefix}</span>}
          <input id={id} inputMode="decimal" disabled={disabled} className={cn(inputClass, prefix && 'pl-7', suffix && 'pr-16')} value={value} placeholder={placeholder}
            onChange={(e) => onChange(e.target.value.replace(/[^\d.]/g, ''))} />
          {suffix && <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-slate-500">{suffix}</span>}
        </div>
      )}
    </Field>
  );
}

export function Check({ label, hint, checked, onChange, disabled }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <label className={cn('flex items-start gap-3 rounded-lg p-2 text-sm', disabled ? 'opacity-60' : 'cursor-pointer hover:bg-slate-50')}>
      <input type="checkbox" className="mt-0.5 h-4 w-4 accent-brand-600" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span><span className="font-medium text-slate-800">{label}</span>{hint && <span className="block text-xs text-slate-500">{hint}</span>}</span>
    </label>
  );
}

/** Dialog on the right (long forms) or in the centre. Esc closes; focus stays inside and returns afterwards. */
export function Dialog({ title, description, onClose, children, footer, side, wide }: { title: string; description?: string; onClose: () => void; children: ReactNode; footer?: ReactNode; side?: boolean; wide?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const id = useId();
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const items = () => Array.from(box.current?.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea') ?? []).filter((el) => !el.hasAttribute('disabled') && el.offsetParent !== null);
    (box.current?.querySelector<HTMLElement>('[data-body] input, [data-body] select, [data-body] textarea') ?? items()[0])?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close.current();
      if (e.key !== 'Tab') return;
      const all = items();
      const first = all[0]; const last = all[all.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
    };
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('keydown', key); before?.focus(); };
  }, []);
  return (
    <div className={cn('fixed inset-0 z-50 flex bg-slate-900/40', side ? 'justify-end' : 'items-center justify-center p-4')} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={box} role="dialog" aria-modal="true" aria-labelledby={id} className={cn('flex flex-col bg-white shadow-xl', side ? 'h-full w-full max-w-2xl' : cn('max-h-[90vh] w-full rounded-2xl', wide ? 'max-w-3xl' : 'max-w-lg'))}>
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-6 py-4">
          <div><h2 id={id} className="text-lg font-semibold text-slate-900">{title}</h2>{description && <p className="mt-0.5 text-sm text-slate-600">{description}</p>}</div>
          <button type="button" aria-label="Close" onClick={onClose} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"><X className="h-5 w-5" /></button>
        </div>
        <div data-body className="flex-1 overflow-y-auto px-6 py-5">{children}</div>
        {footer && <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 px-6 py-4">{footer}</div>}
      </div>
    </div>
  );
}

export function Confirm({ title, text, action, onConfirm, onClose, busy, error }: { title: string; text: string; action: string; onConfirm: () => void; onClose: () => void; busy?: boolean; error?: unknown }) {
  return (
    <Dialog title={title} onClose={onClose} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button variant="danger" disabled={busy} onClick={onConfirm}>{busy ? 'Working…' : action}</Button></>}>
      <p className="text-sm text-slate-700">{text}</p>
      {error ? <div className="mt-4"><ErrorState error={error} /></div> : null}
    </Dialog>
  );
}

const STATUS: Record<string, [string, BadgeVariant]> = { draft: ['Draft', 'neutral'], scheduled: ['Scheduled', 'info'], active: ['Live', 'success'], paused: ['Paused', 'warning'], expired: ['Ended', 'neutral'], exhausted: ['Used up', 'neutral'], archived: ['Archived', 'neutral'], suspended: ['Suspended', 'warning'], churned: ['Left', 'neutral'] };
export function Status({ value, member }: { value: string; member?: boolean }) {
  const [label, variant] = STATUS[value] ?? [value, 'neutral' as BadgeVariant];
  return <Badge variant={variant}>{member && value === 'active' ? 'Active' : label}</Badge>;
}

export function Pager({ page, size, total, onPage }: { page: number; size: number; total: number; onPage: (p: number) => void }) {
  if (total <= size) return null;
  return (
    <div className="flex items-center justify-between border-t border-slate-100 px-4 py-3 text-sm text-slate-600">
      <span>{(page - 1) * size + 1}–{Math.min(page * size, total)} of {total.toLocaleString()}</span>
      <span className="flex gap-2">
        <Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</Button>
        <Button size="sm" variant="secondary" disabled={page * size >= total} onClick={() => onPage(page + 1)}>Next</Button>
      </span>
    </div>
  );
}

export const th = 'px-4 py-3 text-left text-xs font-semibold text-slate-600';
export const td = 'px-4 py-3 text-sm text-slate-700 align-middle';

export const num = (n: number | string | null | undefined) => (n === null || n === undefined ? '—' : Number(n).toLocaleString('en-IN'));
export const money = (n: number | string | null | undefined) => (n === null || n === undefined ? '—' : `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`);
export const day = (v: string | null | undefined) => (v ? new Date(v).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
export const percent = (v: number | null | undefined, digits = 1) => (v === null || v === undefined ? '—' : `${(v * 100).toFixed(digits)}%`);
