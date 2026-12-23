import type { ReactNode } from 'react';
import { BadgePercent, Banknote, Bell, CheckCircle2, Coins, Crown, Gift, Hourglass, Layers, MinusCircle, PackagePlus, Sparkles, Star, Ticket, Truck, TrendingUp, Wallet, type LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { OfferType } from '@/lib/loyalty-types';

/** Pictures and shapes of the loyalty section. Every number they show is passed in; nothing here is made up. */

export type Tone = 'brand' | 'violet' | 'emerald' | 'amber' | 'sky' | 'rose' | 'slate';
export const TONE: Record<Tone, { tile: string; glow: string; bar: string }> = {
  brand: { tile: 'bg-brand-50 text-brand-600 ring-brand-100', glow: 'from-brand-50', bar: 'bg-brand-600' },
  violet: { tile: 'bg-violet-50 text-violet-600 ring-violet-100', glow: 'from-violet-50', bar: 'bg-violet-600' },
  emerald: { tile: 'bg-emerald-50 text-emerald-600 ring-emerald-100', glow: 'from-emerald-50', bar: 'bg-emerald-600' },
  amber: { tile: 'bg-amber-50 text-amber-600 ring-amber-100', glow: 'from-amber-50', bar: 'bg-amber-500' },
  sky: { tile: 'bg-sky-50 text-sky-600 ring-sky-100', glow: 'from-sky-50', bar: 'bg-sky-600' },
  rose: { tile: 'bg-rose-50 text-rose-600 ring-rose-100', glow: 'from-rose-50', bar: 'bg-rose-600' },
  slate: { tile: 'bg-slate-100 text-slate-600 ring-slate-200', glow: 'from-slate-100', bar: 'bg-slate-500' },
};

export function IconTile({ icon: Icon, tone = 'brand', className }: { icon: LucideIcon; tone?: Tone; className?: string }) {
  return <span aria-hidden className={cn('flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ring-1', TONE[tone].tile, className)}><Icon className="h-5 w-5" /></span>;
}

/** How much of a limit is used. `held` is the part promised but not used yet. */
export function Meter({ value, held = 0, max, label, tone = 'brand' }: { value: number; held?: number; max: number; label: string; tone?: Tone }) {
  const pct = (n: number) => (max > 0 ? Math.min(100, Math.max(0, (n / max) * 100)) : 0);
  const a = pct(value); const b = Math.min(100 - a, pct(held));
  return (
    <div role="img" aria-label={label} title={label} className="flex h-2 gap-0.5 overflow-hidden rounded-full bg-slate-100">
      {a > 0 && <span className={cn('h-full rounded-full', TONE[tone].bar)} style={{ width: `${a}%` }} />}
      {b > 0 && <span className="h-full rounded-full bg-brand-100" style={{ width: `${b}%` }} />}
    </div>
  );
}

export const initials = (name: string) => name.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((x) => x[0]!.toUpperCase()).join('') || '?';
const FACE = ['bg-brand-100 text-brand-700', 'bg-violet-100 text-violet-700', 'bg-emerald-100 text-emerald-800', 'bg-amber-100 text-amber-800', 'bg-sky-100 text-sky-800', 'bg-rose-100 text-rose-700'];
export function Face({ name, className }: { name: string; className?: string }) {
  const i = [...name].reduce((s, c) => s + c.charCodeAt(0), 0) % FACE.length;
  return <span aria-hidden className={cn('flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-xs font-bold', FACE[i], className)}>{initials(name)}</span>;
}

export const OFFER_LOOK: Record<OfferType, { icon: LucideIcon; art: string }> = {
  discount_percent: { icon: BadgePercent, art: 'from-indigo-600 to-violet-700' }, discount_fixed: { icon: Banknote, art: 'from-sky-700 to-indigo-700' }, cashback: { icon: Wallet, art: 'from-emerald-700 to-teal-800' },
  bogo: { icon: PackagePlus, art: 'from-rose-600 to-pink-700' }, free_shipping: { icon: Truck, art: 'from-teal-700 to-sky-800' }, points_bonus: { icon: Coins, art: 'from-amber-700 to-orange-700' },
  bundle: { icon: Layers, art: 'from-fuchsia-700 to-purple-800' }, tier_upgrade: { icon: Crown, art: 'from-violet-700 to-purple-900' }, custom: { icon: Gift, art: 'from-slate-700 to-slate-900' },
};

/** The coloured top of an offer: its own picture when it has one, otherwise a colour and icon for its type. */
export function OfferArt({ type, value, image, children, tall }: { type: OfferType; value: string; image?: string | null; children?: ReactNode; tall?: boolean }) {
  const { icon: Icon, art } = OFFER_LOOK[type] ?? OFFER_LOOK.custom;
  return (
    <div className={cn('relative overflow-hidden bg-gradient-to-br text-white', art, tall ? 'h-44' : 'h-32')}>
      <span aria-hidden className="absolute -right-8 -top-10 h-36 w-36 rounded-full border-[18px] border-white/10" /><span aria-hidden className="absolute -bottom-14 right-16 h-28 w-28 rounded-full bg-white/10" />
      <Icon aria-hidden className={cn('absolute right-5 top-1/2 -translate-y-1/2 text-white/30', tall ? 'h-20 w-20' : 'h-14 w-14')} />
      {image && <><img src={image} alt="" className="absolute inset-0 h-full w-full object-cover" onError={(e) => { e.currentTarget.style.display = 'none'; }} /><span aria-hidden className="absolute inset-0 bg-gradient-to-t from-slate-950/80 via-slate-950/30 to-transparent" /></>}
      {children}
      <p className={cn('absolute bottom-3 left-4 right-20 font-extrabold tracking-tight drop-shadow-sm', tall ? 'line-clamp-2 text-3xl leading-tight' : 'truncate text-2xl')}>{type === 'discount_fixed' && /\d$/.test(value) ? `${value} off` : value}</p>
    </div>
  );
}

/** A voucher drawn as a ticket. */
export function TicketStub({ text, muted, className }: { text: string; muted?: boolean; className?: string }) {
  const [head, ...rest] = text.split(' ');
  return (
    <div className={cn('relative flex w-28 shrink-0 flex-col items-center justify-center bg-gradient-to-br px-2 py-4 text-center text-white', muted ? 'from-slate-500 to-slate-600' : 'from-brand-600 to-violet-700', className)}>
      <Ticket aria-hidden className="mb-1 h-4 w-4 text-white/70" /><span className="text-xl font-extrabold leading-tight">{head}</span><span className="text-xs font-semibold uppercase tracking-wide text-white/90">{rest.join(' ')}</span>
      <span aria-hidden className="absolute -right-2 -top-2 h-4 w-4 rounded-full bg-slate-50 ring-1 ring-slate-200" /><span aria-hidden className="absolute -bottom-2 -right-2 h-4 w-4 rounded-full bg-slate-50 ring-1 ring-slate-200" />
    </div>
  );
}

/** The card of a loyalty member. */
export function MemberCard({ program, name, tier, color, points, note }: { program: string; name: string; tier: string; color: string; points: string; note?: string }) {
  return (
    <div className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-slate-900 via-slate-900 to-indigo-950 p-5 text-white shadow-lg">
      <span aria-hidden className="absolute -right-12 -top-16 h-48 w-48 rounded-full opacity-40 blur-2xl" style={{ background: color }} />
      <div className="relative flex items-start justify-between gap-3"><p className="text-sm font-semibold text-white/80">{program}</p>
        <span className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-2.5 py-1 text-xs font-semibold ring-1 ring-white/20"><span aria-hidden className="h-2 w-2 rounded-full" style={{ background: color }} />{tier}</span></div>
      <p className="relative mt-7 text-3xl font-bold tabular-nums">{points}<span className="ml-1.5 text-sm font-medium text-white/70">points</span></p>
      <div className="relative mt-4 flex items-end justify-between gap-3 text-sm"><span className="font-medium">{name}</span>{note && <span className="text-xs text-white/70">{note}</span>}</div>
    </div>
  );
}

export const ACTION_LOOK: Record<string, { icon: LucideIcon; tone: Tone }> = {
  offer: { icon: Gift, tone: 'brand' }, voucher: { icon: Ticket, tone: 'violet' }, points_bonus: { icon: Coins, tone: 'amber' }, tier_nudge: { icon: Star, tone: 'sky' }, expiry_nudge: { icon: Hourglass, tone: 'rose' }, none: { icon: MinusCircle, tone: 'slate' },
};
export const actionLook = (a: string) => ACTION_LOOK[a] ?? { icon: Bell, tone: 'slate' as Tone };
export const GOAL_LOOK: Record<string, { icon: LucideIcon; tone: Tone }> = { margin: { icon: TrendingUp, tone: 'emerald' }, revenue: { icon: Banknote, tone: 'brand' }, orders: { icon: Sparkles, tone: 'amber' } };

/** A choice shown as a tile instead of a line in a list. */
export function Choice({ icon, tone, label, hint, on, onClick, disabled }: { icon: LucideIcon; tone?: Tone; label: string; hint?: string; on: boolean; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" aria-pressed={on} disabled={disabled} onClick={onClick}
      className={cn('relative flex w-full gap-3 rounded-xl border p-3 text-left transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600 disabled:opacity-60', hint ? 'items-start' : 'items-center', on ? 'border-brand-600 bg-brand-50/60 ring-1 ring-brand-600' : 'border-slate-200 bg-white hover:border-slate-300 hover:shadow-sm')}>
      <IconTile icon={icon} tone={tone} className="h-9 w-9" />
      <span className="min-w-0 pr-4"><span className="block text-sm font-semibold text-slate-900">{label}</span>{hint && <span className="mt-0.5 block text-xs text-slate-600">{hint}</span>}</span>
      {on && <CheckCircle2 aria-hidden className="absolute right-2.5 top-2.5 h-4 w-4 text-brand-600" />}
    </button>
  );
}

/** One block of a form. */
export function Group({ icon, tone, title, hint, children }: { icon: LucideIcon; tone?: Tone; title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5">
      <div className="mb-4 flex items-center gap-3"><IconTile icon={icon} tone={tone} className="h-9 w-9" /><div><h3 className="text-base font-semibold text-slate-900">{title}</h3>{hint && <p className="text-xs text-slate-600">{hint}</p>}</div></div>
      {children}
    </section>
  );
}
