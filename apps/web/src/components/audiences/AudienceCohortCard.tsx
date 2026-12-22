import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  FileSpreadsheet,
  ArrowRight,
  Pencil,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  Target,
  Trash2,
  Users,
  Zap,
} from 'lucide-react';
import { DeleteConfirmModal } from '@/components/journeys/DeleteConfirmModal';
import { SelectCheckbox } from '@/components/bulk/SelectCheckbox';
import { cronLabel, formatRelativeTime, type Audience } from '@/lib/audiences';
import { cn } from '@/lib/utils';
import { isPushSchema, pushAudienceText, type PushAudience } from '@/lib/push-audiences';
import { AudienceSizeSparkline } from './AudienceSizeSparkline';

type Props = {
  audience: Audience;
  onRefresh: () => void;
  refreshing?: boolean;
  onDelete?: () => void;
  deleting?: boolean;
  /** Bulk selection (shown only when given). */
  selected?: boolean;
  onToggleSelect?: () => void;
  /** Daily member counts (oldest first) for the growth line. */
  trend?: number[];
  /** Live numbers when the audience is made of push devices. */
  pushStat?: PushAudience;
};

const MODE = {
  ai: { label: 'AI', icon: Sparkles, accent: 'bg-violet-500', tile: 'bg-violet-50 text-violet-600' },
  diy: { label: 'Rules', icon: SlidersHorizontal, accent: 'bg-brand-500', tile: 'bg-brand-50 text-brand-600' },
  list: { label: 'List', icon: FileSpreadsheet, accent: 'bg-amber-500', tile: 'bg-amber-50 text-amber-600' },
  template: { label: 'Template', icon: Target, accent: 'bg-emerald-500', tile: 'bg-emerald-50 text-emerald-600' },
} as const;

const iconButton =
  'inline-flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 disabled:opacity-50';

export function AudienceCohortCard({
  audience,
  onRefresh,
  refreshing,
  onDelete,
  deleting,
  selected,
  onToggleSelect,
  trend,
  pushStat,
}: Props) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const mode = audience.creation_mode === 'ai' ? MODE.ai : audience.creation_mode === 'diy' ? MODE.diy : audience.creation_mode === 'list' ? MODE.list : MODE.template;
  const ModeIcon = mode.icon;
  const detail = `/customers/audiences/${audience.id}`;
  const isList = audience.creation_mode === 'list';

  return (
    <>
      <article
        className={cn(
          'group relative flex h-full flex-col overflow-hidden rounded-xl border bg-white transition hover:border-slate-300 hover:shadow-md',
          selected ? 'border-brand-400 ring-2 ring-brand-100' : 'border-slate-200',
        )}
      >
        <div className={cn('h-1 w-full', mode.accent)} aria-hidden />

        <div className="flex flex-1 flex-col gap-4 p-4">
          {/* Header: select · type · actions */}
          <div className="flex items-center gap-2.5">
            {onToggleSelect && (
              <SelectCheckbox checked={Boolean(selected)} onChange={onToggleSelect} aria-label={`Select ${audience.name}`} />
            )}
            <span className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-lg', mode.tile)}>
              <ModeIcon className="h-4 w-4" />
            </span>
            <div className="flex min-w-0 flex-1 items-center gap-1.5 text-[11px] font-medium text-slate-500">
              <span className="truncate capitalize">{`Linked to ${(audience.schema_slug || 'customer').replace(/_/g, ' ')}`}</span>
              <span className="text-slate-300">·</span>
              <span>{mode.label}</span>
            </div>
            <div className="flex shrink-0 items-center">
              <button type="button" title="Refresh count" aria-label={`Refresh ${audience.name}`} onClick={onRefresh} disabled={refreshing} className={iconButton}>
                <RefreshCw className={cn('h-3.5 w-3.5', refreshing && 'animate-spin text-brand-600')} />
              </button>
              {!isList && <Link to={`${detail}?tab=rules`} title="Edit rules" aria-label={`Edit rules of ${audience.name}`} className={iconButton}>
                <Pencil className="h-3.5 w-3.5" />
              </Link>}
              {onDelete && (
                <button
                  type="button"
                  title="Delete"
                  aria-label={`Delete ${audience.name}`}
                  onClick={() => setConfirmDelete(true)}
                  className={cn(iconButton, 'hover:bg-rose-50 hover:text-rose-600')}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* Name & description */}
          <div className="min-h-[44px]">
            <Link to={detail} className="block">
              <h3 className="truncate text-[15px] font-semibold leading-snug text-slate-900 transition group-hover:text-brand-700">
                {audience.name}
              </h3>
            </Link>
            <p className={cn('mt-0.5 line-clamp-1 text-xs', audience.description ? 'text-slate-500' : 'italic text-slate-400')}>
              {audience.description || 'No description'}
            </p>
          </div>

          {/* Size, growth & refresh */}
          <div className="flex items-end justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-baseline gap-1.5">
                <span className="text-2xl font-bold tabular-nums tracking-tight text-slate-900">
                  {(pushStat?.devices ?? audience.member_count ?? 0).toLocaleString()}
                </span>
                <span className="text-xs font-medium text-slate-500">{isPushSchema(audience.schema_slug) ? 'devices' : 'members'}</span>
              </div>
              {pushStat && <p className={cn('text-[11px]', pushStat.error ? 'text-rose-700' : 'text-slate-600')}>{pushStat.error ?? pushAudienceText(pushStat)}</p>}
              <p className="mt-0.5 flex items-center gap-1 text-[11px] text-slate-400">
                <Users className="h-3 w-3" />
                {audience.last_refreshed_at ? `Updated ${formatRelativeTime(audience.last_refreshed_at)}` : 'Not counted yet'}
              </p>
            </div>
            <AudienceSizeSparkline points={trend} />
          </div>
          <div className="-mt-1 flex items-center">
            {audience.refresh_error ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2 py-0.5 text-[11px] font-medium text-rose-700" title={audience.refresh_error}>
                <AlertTriangle className="h-3 w-3" /> Refresh failed
              </span>
            ) : audience.auto_refresh ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700">
                <Zap className="h-3 w-3" />
                {cronLabel(audience.refresh_cron) ?? 'Auto'}
              </span>
            ) : (
              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">Manual</span>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center border-t border-slate-100">
          <Link
            to={detail}
            className="inline-flex flex-1 items-center justify-center gap-1.5 px-3 py-2.5 text-xs font-semibold text-brand-700 transition hover:bg-brand-50"
          >
            Explore members <ArrowRight className="h-3.5 w-3.5" />
          </Link>
          {!isList && <span className="h-5 w-px bg-slate-100" aria-hidden />}
          {!isList && <Link
            to={`${detail}?tab=rules`}
            className="inline-flex items-center justify-center px-4 py-2.5 text-xs font-semibold text-slate-600 transition hover:bg-slate-50"
          >
            Rules
          </Link>}
        </div>
      </article>

      {confirmDelete && (
        <DeleteConfirmModal
          open={confirmDelete}
          title={`Delete audience "${audience.name}"?`}
          name={audience.name}
          itemType="campaign"
          loading={deleting}
          onClose={() => setConfirmDelete(false)}
          onConfirm={() => {
            setConfirmDelete(false);
            onDelete?.();
          }}
        />
      )}
    </>
  );
}
