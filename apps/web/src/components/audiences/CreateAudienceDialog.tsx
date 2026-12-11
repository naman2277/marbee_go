import { useEffect, useRef } from 'react';
import { FileSpreadsheet, LayoutTemplate, SlidersHorizontal, Sparkles, X, type LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

export type CreateAudienceWay = 'diy' | 'recommended' | 'ai' | 'list';

const WAYS: { key: CreateAudienceWay; title: string; body: string; icon: LucideIcon; tile: string; soon?: string }[] = [
  {
    key: 'diy',
    title: 'Build with rules',
    body: 'Pick fields, events, other audiences and channels. See the size as you go.',
    icon: SlidersHorizontal,
    tile: 'bg-brand-50 text-brand-600',
  },
  {
    key: 'recommended',
    title: 'Templates & recommendations',
    body: 'Ready audiences for your store: abandoned carts, win-backs, champions and more.',
    icon: LayoutTemplate,
    tile: 'bg-emerald-50 text-emerald-600',
  },
  {
    key: 'ai',
    title: 'Build with AI',
    body: 'Describe who you want in plain words. Marbee builds and counts the rules.',
    icon: Sparkles,
    tile: 'bg-violet-50 text-violet-600',
  },
  {
    key: 'list',
    title: 'Build from a list',
    body: 'Upload a CSV or Excel file and match it to your customers by email, mobile or ID.',
    icon: FileSpreadsheet,
    tile: 'bg-amber-50 text-amber-600',
    soon: 'Coming next',
  },
];

/** "Create audience": choose how to build it. */
export function CreateAudienceDialog({
  open,
  onClose,
  onPick,
}: {
  open: boolean;
  onClose: () => void;
  onPick: (way: CreateAudienceWay) => void;
}) {
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    first.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="create-audience-title"
        className="w-full max-w-2xl rounded-2xl bg-white shadow-xl"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 border-b border-slate-100 px-6 py-4">
          <div>
            <h2 id="create-audience-title" className="text-base font-semibold text-slate-900">Create audience</h2>
            <p className="mt-0.5 text-xs text-slate-500">How do you want to build it?</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="grid gap-3 p-6 sm:grid-cols-2">
          {WAYS.map((w, i) => {
            const Icon = w.icon;
            return (
              <button
                key={w.key}
                ref={i === 0 ? first : undefined}
                type="button"
                disabled={Boolean(w.soon)}
                onClick={() => onPick(w.key)}
                className={cn(
                  'flex items-start gap-3 rounded-xl border border-slate-200 p-4 text-left transition',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500',
                  w.soon ? 'cursor-not-allowed opacity-70' : 'hover:border-brand-300 hover:bg-brand-50/40',
                )}
              >
                <span className={cn('flex h-9 w-9 shrink-0 items-center justify-center rounded-lg', w.tile)}>
                  <Icon className="h-4 w-4" />
                </span>
                <span className="min-w-0">
                  <span className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                    {w.title}
                    {w.soon && (
                      <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-500">{w.soon}</span>
                    )}
                  </span>
                  <span className="mt-1 block text-xs leading-relaxed text-slate-500">{w.body}</span>
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
