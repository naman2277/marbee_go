import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Columns3, ExternalLink, Filter, Plus, Search, Users, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { ResizeHandle, useColumnWidths } from './ResizableColumns';
import {
  DEFAULT_MEMBER_COLUMNS,
  DEFAULT_PUSH_COLUMNS,
  LINKED_FIELDS,
  MEMBER_FIELDS,
  PUSH_MEMBER_FIELDS,
  cleanColumns,
  cleanFilters,
  columnLabel,
  fetchAudienceMemberPage,
  fetchPushMemberPage,
  formatCell,
  opsFor,
  type MemberFilter,
  type MemberFilterOp,
  type MemberRow,
  type MemberSort,
} from '@/lib/audience-members';

const PAGE = 50;
const prefKey = (id: string) => `marbee.audienceMembers.columns.${id}`;

function usePopover() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  return { open, setOpen, ref };
}

const btn =
  'inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50';
const field =
  'rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs focus:border-brand-400 focus:outline-none focus:ring-2 focus:ring-brand-100';

/** Members of a saved audience (customers, or the devices of a Web Push Subscriber audience): search, filters, sort, configurable columns, paging, profile links. */
export function AudienceMembersTable({ audienceId, isList, sheetColumns = [], total: knownTotal, memberIds, push }: {
  audienceId: string;
  isList: boolean;
  sheetColumns?: string[];
  total: number;
  /** Set when the server can't run this audience yet: the members the browser worked out. */
  memberIds?: string[];
  /** Set for a Web Push Subscriber audience: rows are devices. `version` changes when the rules do. */
  push?: { tenantId: string; environment: string; version: string };
}) {
  const fields = push ? PUSH_MEMBER_FIELDS : MEMBER_FIELDS;
  const defaults = push ? DEFAULT_PUSH_COLUMNS : DEFAULT_MEMBER_COLUMNS;
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [filters, setFilters] = useState<MemberFilter[]>([]);
  const [sort, setSort] = useState<MemberSort>({ field: push ? 'push.created_at' : 'updated_at', dir: 'desc' });
  const [page, setPage] = useState(0);
  const [columns, setColumns] = useState<string[]>(() => {
    try {
      return cleanColumns(JSON.parse(localStorage.getItem(prefKey(audienceId)) ?? 'null'), sheetColumns, fields, defaults);
    } catch {
      return defaults;
    }
  });

  // Sheet columns arrive after the list info loads: re-read the saved choice with them (so saved sheet
  // columns survive a reload), or show them all by default when nothing is saved yet.
  useEffect(() => {
    if (!sheetColumns.length) return;
    const saved = localStorage.getItem(prefKey(audienceId));
    if (saved) {
      try {
        setColumns(cleanColumns(JSON.parse(saved), sheetColumns));
      } catch {
        /* keep current */
      }
      return;
    }
    setColumns((c) => [...new Set([...c, ...sheetColumns.map((s) => `sheet:${s}`)])]);
  }, [sheetColumns, audienceId]);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search), 300);
    return () => clearTimeout(t);
  }, [search]);
  const memberKey = memberIds?.join(',');
  const cols = useColumnWidths(`marbee.audienceMembers.widths.${audienceId}`);
  const PROFILE_W = 130;
  const tableWidth = columns.reduce((n, c) => n + cols.widthOf(c), PROFILE_W);
  useEffect(() => setPage(0), [debounced, filters, sort, memberKey]);

  const saveColumns = (next: string[]) => {
    const clean = cleanColumns(next, sheetColumns, fields, defaults);
    setColumns(clean);
    localStorage.setItem(prefKey(audienceId), JSON.stringify(clean));
  };

  const activeFilters = useMemo(() => cleanFilters(filters, fields), [filters, fields]);
  const { data, isFetching, error } = useQuery({
    queryKey: ['audience-member-page', audienceId, isList, debounced, activeFilters, sort, page, memberKey, push],
    queryFn: () =>
      push
        ? fetchPushMemberPage({ ...push, audienceId, search: debounced, filters: activeFilters, sort, page, pageSize: PAGE })
        : fetchAudienceMemberPage({ audienceId, isList, search: debounced, filters: activeFilters, sort, page, pageSize: PAGE, memberIds }),
    placeholderData: keepPreviousData,
  });
  const rows = data?.rows ?? [];
  const total = data?.total ?? knownTotal;
  const pages = Math.max(1, Math.ceil(total / PAGE));

  const isPush = Boolean(push);
  const colPop = usePopover();
  const [colSearch, setColSearch] = useState('');
  const columnGroups = useMemo(() => {
    const groups: { name: string; cols: string[] }[] = [];
    const add = (name: string, col: string) => {
      const g = groups.find((x) => x.name === name);
      if (g) g.cols.push(col);
      else groups.push({ name, cols: [col] });
    };
    if (!isPush) add('Profile', 'name');
    fields.forEach((f) => {
      if (isPush && f.key === 'title') add(f.group, 'name');
      add(f.group, f.key);
    });
    LINKED_FIELDS.forEach((f) => add(f.group, `m:${f.key}`));
    sheetColumns.forEach((s) => add('From the sheet', `sheet:${s}`));
    return groups;
  }, [sheetColumns, fields, isPush]);
  const filterPop = usePopover();
  const [draft, setDraft] = useState<MemberFilter>({ field: push ? 'push.browser' : 'city', op: 'contains', value: '' });
  const draftField = fields.find((f) => f.key === draft.field)!;
  const draftOps = opsFor(draftField.type);
  const draftNeedsValue = draftOps.find((o) => o.key === draft.op)?.needsValue ?? false;

  const cell = (r: MemberRow, col: string) => {
    if (col === 'name') return [r.first_name, r.last_name].filter(Boolean).join(' ') || '—';
    if (col.startsWith('sheet:')) return r.sheet?.[col.slice(6)] ?? '—';
    if (col.startsWith('m:')) return formatCell(col, r.metrics?.[col.slice(2)]);
    return formatCell(col, r[col]);
  };
  const sortable = (col: string) => col === 'name' || fields.some((f) => f.key === col);
  const toggleSort = (col: string) => {
    if (!sortable(col)) return;
    setSort((s) => (s.field === col ? { field: col, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { field: col, dir: 'asc' }));
  };

  return (
    <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
      {/* Header + toolbar */}
      <div className="flex flex-col gap-3 border-b border-slate-100 bg-slate-50/50 px-5 py-3 lg:flex-row lg:items-center lg:justify-between">
        <h3 className="flex items-center gap-2 font-semibold text-slate-900">
          <Users className="h-4 w-4 text-brand-600" />
          Cohort members
          <span className="rounded-full bg-brand-50 px-2 py-0.5 text-xs font-bold text-brand-700">{total.toLocaleString()}{push ? (total === 1 ? ' device' : ' devices') : ''}</span>
          {memberIds && (
            <span className="text-[11px] font-normal text-slate-400" title="The server can't run this audience's rules yet, so the members were worked out in your browser.">
              {knownTotal > memberIds.length ? `· first ${memberIds.length.toLocaleString()} of ${knownTotal.toLocaleString()}, worked out in the browser` : '· worked out in the browser'}
            </span>
          )}
        </h3>
        <div className="flex flex-wrap items-center gap-2">
          <label className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={push ? 'Search name, email, city, browser' : 'Search name, email, mobile, city'}
              aria-label="Search members"
              className={cn(field, 'w-60 py-1.5 pl-8')}
            />
          </label>

          <div className="relative" ref={filterPop.ref}>
            <button type="button" className={btn} onClick={() => filterPop.setOpen((o) => !o)} aria-expanded={filterPop.open}>
              <Filter className="h-3.5 w-3.5" /> Filter{activeFilters.length ? ` (${activeFilters.length})` : ''}
            </button>
            {filterPop.open && (
              <div className="absolute right-0 z-20 mt-1 w-80 space-y-2 rounded-xl border border-slate-200 bg-white p-3 shadow-lg">
                <p className="text-xs font-semibold text-slate-800">Add a filter</p>
                <select
                  className={cn(field, 'w-full')}
                  value={draft.field}
                  onChange={(e) => {
                    const f = fields.find((x) => x.key === e.target.value)!;
                    setDraft({ field: f.key, op: opsFor(f.type)[0].key, value: '' });
                  }}
                >
                  {fields.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
                </select>
                <div className="flex gap-2">
                  <select className={cn(field, 'flex-1')} value={draft.op} onChange={(e) => setDraft({ ...draft, op: e.target.value as MemberFilterOp })}>
                    {draftOps.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
                  </select>
                  {draftNeedsValue && (
                    <input
                      type={draftField.type === 'date' ? 'date' : 'text'}
                      className={cn(field, 'min-w-0 flex-1')}
                      value={draft.value ?? ''}
                      maxLength={200}
                      onChange={(e) => setDraft({ ...draft, value: e.target.value })}
                    />
                  )}
                </div>
                <button
                  type="button"
                  disabled={!cleanFilters([draft], fields).length}
                  onClick={() => {
                    setFilters((f) => [...f, draft]);
                    setDraft({ ...draft, value: '' });
                    filterPop.setOpen(false);
                  }}
                  className="inline-flex w-full items-center justify-center gap-1 rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-700 disabled:opacity-50"
                >
                  <Plus className="h-3.5 w-3.5" /> Add filter
                </button>
              </div>
            )}
          </div>

          <label className="inline-flex items-center gap-1.5 text-xs text-slate-500">
            Sort
            <select className={field} value={sort.field} onChange={(e) => setSort({ field: e.target.value, dir: sort.dir })}>
              {[{ key: 'name', label: 'Name' }, ...fields].map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
            </select>
            <button
              type="button"
              className={cn(btn, 'px-2')}
              onClick={() => setSort({ ...sort, dir: sort.dir === 'asc' ? 'desc' : 'asc' })}
              aria-label={sort.dir === 'asc' ? 'Ascending' : 'Descending'}
              title={sort.dir === 'asc' ? 'Ascending' : 'Descending'}
            >
              {sort.dir === 'asc' ? <ArrowUp className="h-3.5 w-3.5" /> : <ArrowDown className="h-3.5 w-3.5" />}
            </button>
          </label>

          <div className="relative" ref={colPop.ref}>
            <button type="button" className={btn} onClick={() => colPop.setOpen((o) => !o)} aria-expanded={colPop.open}>
              <Columns3 className="h-3.5 w-3.5" /> Columns
            </button>
            {colPop.open && (
              <div className="absolute right-0 z-20 mt-1 w-[min(92vw,520px)] rounded-xl border border-slate-200 bg-white shadow-lg">
                <div className="flex items-center gap-2 border-b border-slate-100 p-3">
                  <label className="relative flex-1">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                    <input autoFocus value={colSearch} onChange={(e) => setColSearch(e.target.value)} placeholder="Find a column" className={cn(field, 'w-full pl-8')} />
                  </label>
                  <span className="text-[11px] text-slate-400">{columns.length} shown</span>
                  <button type="button" className="text-[11px] font-semibold text-brand-700 hover:underline" onClick={() => {
                    localStorage.removeItem(prefKey(audienceId));
                    setColumns([...defaults, ...sheetColumns.map((s) => `sheet:${s}`)]);
                  }}>Reset</button>
                </div>
                <div className="max-h-80 space-y-3 overflow-y-auto p-3">
                  {columnGroups
                    .map((g) => ({ ...g, cols: g.cols.filter((c) => columnLabel(c).toLowerCase().includes(colSearch.trim().toLowerCase())) }))
                    .filter((g) => g.cols.length)
                    .map((g) => (
                      <div key={g.name}>
                        <p className="mb-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">{g.name}</p>
                        <div className="grid grid-cols-2 gap-x-4 sm:grid-cols-3">
                          {g.cols.map((c) => (
                            <label key={c} className="flex items-center gap-2 rounded px-1 py-1 text-xs text-slate-700 hover:bg-slate-50">
                              <input type="checkbox" checked={columns.includes(c)} onChange={(e) => saveColumns(e.target.checked ? [...columns, c] : columns.filter((x) => x !== c))} />
                              <span className="truncate">{columnLabel(c)}</span>
                            </label>
                          ))}
                        </div>
                      </div>
                    ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {activeFilters.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-5 py-2">
          {activeFilters.map((f, i) => {
            const fld = fields.find((x) => x.key === f.field)!;
            const op = opsFor(fld.type).find((o) => o.key === f.op)!;
            return (
              <span key={i} className="inline-flex items-center gap-1 rounded-full bg-brand-50 px-2.5 py-1 text-[11px] font-medium text-brand-800">
                {fld.label} {op.label}{op.needsValue ? ` "${f.value}"` : ''}
                <button type="button" aria-label="Remove filter" onClick={() => setFilters((all) => all.filter((x) => x !== f))} className="rounded-full p-0.5 hover:bg-brand-100">
                  <X className="h-3 w-3" />
                </button>
              </span>
            );
          })}
          <button type="button" onClick={() => setFilters([])} className="text-[11px] font-semibold text-slate-500 hover:text-slate-800">Clear all</button>
        </div>
      )}

      <div className="overflow-x-auto">
        <table className={cn('min-w-full table-fixed text-sm', isFetching && 'opacity-70')} style={{ width: tableWidth }}>
          <colgroup>
            {columns.map((c) => <col key={c} style={{ width: cols.widthOf(c) }} />)}
            <col style={{ width: PROFILE_W }} />
          </colgroup>
          <thead>
            <tr className="border-b border-slate-100 text-left text-xs text-slate-500">
              {columns.map((c) => (
                <th key={c} className="relative whitespace-nowrap px-5 py-2.5 font-medium">
                  <button type="button" disabled={!sortable(c)} onClick={() => toggleSort(c)} title={columnLabel(c)} className={cn('inline-flex max-w-full items-center gap-1', sortable(c) && 'hover:text-slate-900')}>
                    <span className="truncate">{columnLabel(c)}</span>
                    {sort.field === c && (sort.dir === 'asc' ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />)}
                  </button>
                  <ResizeHandle label={columnLabel(c)} onPointerDown={(e) => cols.startResize(c, e)} onDoubleClick={() => cols.reset(c)} />
                </th>
              ))}
              <th className="whitespace-nowrap px-5 py-2.5 text-right font-medium">Profile</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-b border-slate-50 hover:bg-brand-50/30">
                {columns.map((c) => (
                  <td key={c} className="truncate whitespace-nowrap px-5 py-2.5 text-slate-700" title={String(cell(r, c))}>{cell(r, c)}</td>
                ))}
                <td className="whitespace-nowrap px-5 py-2.5 text-right">
                  {push && !r.customer_id ? <span className="text-xs text-slate-500">Anonymous</span> : <Link to={`/customers/${push ? r.customer_id : r.id}`} className="inline-flex items-center gap-1 text-xs font-semibold text-brand-700 hover:underline">
                    View profile <ExternalLink className="h-3 w-3" />
                  </Link>}
                </td>
              </tr>
            ))}
            {!rows.length && (
              <tr>
                <td colSpan={columns.length + 1} className="px-5 py-14 text-center text-sm text-slate-500">
                  {error ? `Could not load members: ${(error as Error).message}` : isFetching ? 'Loading members…' : activeFilters.length || debounced ? 'No members match these filters' : 'No members yet'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="flex items-center justify-between border-t border-slate-100 px-5 py-2.5 text-xs text-slate-500">
        <span>{total ? `${(page * PAGE + 1).toLocaleString()}–${Math.min(total, (page + 1) * PAGE).toLocaleString()} of ${total.toLocaleString()}` : '0 members'}</span>
        <div className="flex items-center gap-1">
          <button type="button" className={cn(btn, 'px-2')} disabled={page === 0} onClick={() => setPage((p) => p - 1)} aria-label="Previous page"><ChevronLeft className="h-3.5 w-3.5" /></button>
          <span className="px-2">Page {page + 1} of {pages}</span>
          <button type="button" className={cn(btn, 'px-2')} disabled={page + 1 >= pages} onClick={() => setPage((p) => p + 1)} aria-label="Next page"><ChevronRight className="h-3.5 w-3.5" /></button>
        </div>
      </div>
    </div>
  );
}
