import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, ArrowDown, ArrowUp, FileSpreadsheet, MonitorSmartphone, Pencil, RefreshCw, SlidersHorizontal, Sparkles, Target, Trash2, Users, Zap } from 'lucide-react';
import { DeleteConfirmModal } from '@/components/journeys/DeleteConfirmModal';
import { SelectCheckbox } from '@/components/bulk/SelectCheckbox';
import { cronLabel, formatRelativeTime, type Audience } from '@/lib/audiences';
import { isPushSchema, pushAudienceText, type PushAudience } from '@/lib/push-audiences';
import { cn } from '@/lib/utils';
import { AudienceSizeSparkline } from './AudienceSizeSparkline';

const TYPE = {
  ai: { label: 'AI', icon: Sparkles, tile: 'bg-violet-50 text-violet-600' },
  diy: { label: 'Rules', icon: SlidersHorizontal, tile: 'bg-brand-50 text-brand-600' },
  list: { label: 'List', icon: FileSpreadsheet, tile: 'bg-amber-50 text-amber-600' },
  template: { label: 'Template', icon: Target, tile: 'bg-emerald-50 text-emerald-600' },
} as const;
const typeOf = (a: Audience) => (a.creation_mode === 'ai' ? TYPE.ai : a.creation_mode === 'diy' ? TYPE.diy : a.creation_mode === 'list' ? TYPE.list : TYPE.template);

type SortKey = 'name' | 'members' | 'updated';
const iconBtn =
  'inline-flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 disabled:opacity-50';

/** Audiences as a table: select, name, type, size + 30-day line, refresh, last update, actions. */
export function AudienceTable({
  audiences,
  trends,
  pushStats,
  isSelected,
  onToggle,
  onToggleAll,
  allSelected,
  refreshingId,
  deletingId,
  onRefresh,
  onDelete,
}: {
  audiences: Audience[];
  trends?: Record<string, number[]>;
  /** Live numbers of audiences made of push devices, by audience id. */
  pushStats?: Record<string, PushAudience>;
  isSelected: (id: string) => boolean;
  onToggle?: (id: string) => void;
  onToggleAll?: () => void;
  allSelected?: boolean;
  refreshingId: string | null;
  deletingId: string | null;
  onRefresh: (id: string) => void;
  onDelete?: (id: string) => void;
}) {
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>({ key: 'updated', dir: 'desc' });
  const [confirm, setConfirm] = useState<Audience | null>(null);

  const rows = useMemo(() => {
    const v = (a: Audience) =>
      sort.key === 'name' ? a.name.toLowerCase() : sort.key === 'members' ? a.member_count ?? 0 : a.last_refreshed_at ?? a.updated_at ?? '';
    return [...audiences].sort((x, y) => {
      const a = v(x);
      const b = v(y);
      const c = a < b ? -1 : a > b ? 1 : 0;
      return sort.dir === 'asc' ? c : -c;
    });
  }, [audiences, sort]);

  const head = (key: SortKey, label: string, cls = '') => (
    <th className={cn('px-4 py-2.5 font-medium', cls)}>
      <button
        type="button"
        onClick={() => setSort((s) => (s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: key === 'name' ? 'asc' : 'desc' }))}
        className="inline-flex items-center gap-1 hover:text-slate-900"
      >
        {label}
        {sort.key === key && (sort.dir === 'asc' ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />)}
      </button>
    </th>
  );

  return (
    <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-slate-100 bg-slate-50/60 text-left text-xs text-slate-500">
              {onToggle && (
                <th className="w-10 px-4 py-2.5">
                  <SelectCheckbox checked={Boolean(allSelected)} onChange={() => onToggleAll?.()} aria-label="Select all audiences" />
                </th>
              )}
              {head('name', 'Audience')}
              <th className="px-4 py-2.5 font-medium">Type</th>
              <th className="px-4 py-2.5 font-medium">Linked to</th>
              {head('members', 'Members', 'text-right')}
              <th className="px-4 py-2.5 font-medium">Trend · 30d</th>
              <th className="px-4 py-2.5 font-medium">Refresh</th>
              {head('updated', 'Updated')}
              <th className="px-4 py-2.5 text-right font-medium">Actions</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((a) => {
              const t = typeOf(a);
              const Icon = t.icon;
              const push = isPushSchema(a.schema_slug);
              const stat = push ? pushStats?.[a.id] : undefined;
              const detail = `/customers/audiences/${a.id}`;
              return (
                <tr key={a.id} className={cn('border-b border-slate-50 transition hover:bg-slate-50/60', isSelected(a.id) && 'bg-brand-50/40')}>
                  {onToggle && (
                    <td className="px-4 py-3">
                      <SelectCheckbox checked={isSelected(a.id)} onChange={() => onToggle(a.id)} aria-label={`Select ${a.name}`} />
                    </td>
                  )}
                  <td className="max-w-[320px] px-4 py-3">
                    <Link to={detail} className="block truncate font-semibold text-slate-900 hover:text-brand-700">{a.name}</Link>
                    <p className={cn('truncate text-xs', a.description ? 'text-slate-500' : 'italic text-slate-400')}>{a.description || 'No description'}</p>
                  </td>
                  <td className="whitespace-nowrap px-4 py-3">
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600">
                      <span className={cn('flex h-6 w-6 items-center justify-center rounded-md', t.tile)}><Icon className="h-3.5 w-3.5" /></span>
                      {t.label}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-xs font-medium text-slate-600">
                    <span className="inline-flex items-center gap-1.5">
                      {push ? <MonitorSmartphone className="h-3.5 w-3.5 text-slate-400" /> : <Users className="h-3.5 w-3.5 text-slate-400" />}
                      {push ? 'Web Push Subscriber' : ['customer', 'customers'].includes(a.schema_slug || 'customer') ? 'Customer' : a.schema_slug.replace(/_/g, ' ')}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums text-slate-900">
                    <span className="text-base font-bold">{(stat?.devices ?? a.member_count ?? 0).toLocaleString()}</span>
                    {push && <span className="ml-1 text-xs text-slate-500">devices</span>}
                    {stat && <p className={cn('text-[11px]', stat.error ? 'text-rose-700' : 'text-slate-500')}>{stat.error ?? pushAudienceText(stat)}</p>}
                  </td>
                  <td className="px-4 py-3"><AudienceSizeSparkline points={trends?.[a.id]} /></td>
                  <td className="whitespace-nowrap px-4 py-3">
                    {a.refresh_error && !(stat && !stat.error) ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2 py-0.5 text-[11px] font-medium text-rose-700" title={a.refresh_error}>
                        <AlertTriangle className="h-3 w-3" /> Failed
                      </span>
                    ) : a.auto_refresh ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700">
                        <Zap className="h-3 w-3" /> {cronLabel(a.refresh_cron) ?? 'Auto'}
                      </span>
                    ) : (
                      <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">Manual</span>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-500">
                    {stat && !stat.error ? 'Live' : a.last_refreshed_at ? formatRelativeTime(a.last_refreshed_at) : 'Not counted yet'}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3">
                    <div className="flex items-center justify-end">
                      <button type="button" className={iconBtn} title="Refresh count" aria-label={`Refresh ${a.name}`} disabled={refreshingId === a.id} onClick={() => onRefresh(a.id)}>
                        <RefreshCw className={cn('h-3.5 w-3.5', refreshingId === a.id && 'animate-spin text-brand-600')} />
                      </button>
                      {a.creation_mode !== 'list' && (
                        <Link to={`${detail}?tab=rules`} className={iconBtn} title="Edit rules" aria-label={`Edit rules of ${a.name}`}>
                          <Pencil className="h-3.5 w-3.5" />
                        </Link>
                      )}
                      {onDelete && (
                        <button type="button" className={cn(iconBtn, 'hover:bg-rose-50 hover:text-rose-600')} title="Delete" aria-label={`Delete ${a.name}`} disabled={deletingId === a.id} onClick={() => setConfirm(a)}>
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                      <Link to={detail} className="ml-1 rounded-lg px-2 py-1 text-xs font-semibold text-brand-700 hover:bg-brand-50">Open</Link>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {confirm && (
        <DeleteConfirmModal
          open
          title={`Delete audience "${confirm.name}"?`}
          name={confirm.name}
          itemType="campaign"
          loading={deletingId === confirm.id}
          onClose={() => setConfirm(null)}
          onConfirm={() => {
            const id = confirm.id;
            setConfirm(null);
            onDelete?.(id);
          }}
        />
      )}
    </div>
  );
}
