import { useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowUpRight,
  Bell,
  Copy,
  LayoutGrid,
  Mail,
  MessageSquare,
  Plus,
  Rows3,
  Search,
  Smartphone,
  Sparkles,
  Trash2,
  TriangleAlert,
  X,
} from 'lucide-react';
import { Button, EmptyState } from '@/components/ui';
import { CreateTemplateModal } from '@/components/content-templates/CreateTemplateModal';
import { ConfirmDialog } from '@/components/audiences/ConfirmDialog';
import { useAuth } from '@/contexts/AuthContext';
import {
  deleteContentTemplate,
  duplicateContentTemplate,
  fetchContentTemplates,
  templateStatusMeta,
  type ContentChannel,
} from '@/lib/content-templates';
import { PERMISSIONS } from '@/lib/permissions';
import { formatSchemaDate } from '@/lib/schema-stats';

const CHANNEL_CARDS: Array<{
  id: ContentChannel;
  label: string;
  icon: typeof Mail;
  fg: string;
}> = [
  // The same colour per channel as in Campaigns (ChannelBadge).
  { id: 'email', label: 'Email', icon: Mail, fg: 'text-sky-600' },
  { id: 'rcs', label: 'RCS', icon: Smartphone, fg: 'text-violet-600' },
  { id: 'sms', label: 'SMS', icon: MessageSquare, fg: 'text-amber-600' },
  { id: 'whatsapp', label: 'WhatsApp', icon: MessageSquare, fg: 'text-green-600' },
  { id: 'web_push', label: 'Web Push', icon: Bell, fg: 'text-indigo-600' },
];

type SortKey = 'recent' | 'name' | 'channel';

function Ring({ value, total, className }: { value: number; total: number; className?: string }) {
  const pct = total === 0 ? 0 : (value / total) * 100;
  const r = 15;
  const c = 2 * Math.PI * r;
  return (
    <svg viewBox="0 0 36 36" className={`h-9 w-9 -rotate-90 ${className ?? ''}`}>
      <circle cx="18" cy="18" r={r} fill="none" stroke="currentColor" strokeOpacity="0.12" strokeWidth="4" />
      <circle
        cx="18"
        cy="18"
        r={r}
        fill="none"
        stroke="currentColor"
        strokeWidth="4"
        strokeLinecap="round"
        strokeDasharray={c}
        strokeDashoffset={c - (pct / 100) * c}
      />
    </svg>
  );
}

export function TemplatesPage() {
  const { tenantId, environment, hasPermission, accessLoading } = useAuth();
  const canEdit = hasPermission(PERMISSIONS.CONTENT_MANAGE);
  const viewOnly = !canEdit && !accessLoading;
  const navigate = useNavigate();

  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [selectedChannel, setSelectedChannel] = useState<'all' | ContentChannel>('all');
  const [singleDelete, setSingleDelete] = useState<{ id: string; name: string } | null>(null);
  const [view, setView] = useState<'table' | 'grid'>('table');
  const [sort, setSort] = useState<SortKey>('recent');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const toggleId = (id: string) =>
    setSelectedIds((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  const clearSelection = () => setSelectedIds(new Set());

  const {
    data: templates = [],
    refetch,
    isLoading,
    isError,
  } = useQuery({
    queryKey: ['content-templates', tenantId, environment],
    queryFn: () => fetchContentTemplates(tenantId, environment),
    enabled: Boolean(tenantId),
    staleTime: 0,
    refetchOnMount: true,
  });

  const duplicateMutation = useMutation({
    mutationFn: async (templateId: string) => {
      const result = await duplicateContentTemplate(templateId, tenantId, environment);
      if (result.error) throw new Error(result.error);
      return result.template;
    },
    onMutate: () => setActionError(null),
    onSuccess: (newTpl) => {
      refetch();
      if (newTpl) navigate(`/content/templates/${newTpl.id}`);
    },
    onError: (e) => setActionError(`The template was not duplicated. ${e.message}`),
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await deleteContentTemplate(id);
      if (error) throw new Error(error);
      return id;
    },
    onMutate: () => setActionError(null),
    onSuccess: (id) =>
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      }),
    onError: (e) => setActionError(`The template was not deleted. ${e.message}`),
    onSettled: () => {
      setSingleDelete(null);
      refetch();
    },
  });

  const bulkDeleteMutation = useMutation({
    mutationFn: async (ids: string[]) => {
      const failed: Array<{ id: string; error: string }> = [];
      for (const id of ids) {
        const { error } = await deleteContentTemplate(id).catch((e: Error) => ({ error: e.message }));
        if (error) failed.push({ id, error });
      }
      return { total: ids.length, failed };
    },
    onMutate: () => setActionError(null),
    onSuccess: ({ total, failed }) => {
      setSelectedIds(new Set(failed.map((f) => f.id)));
      if (failed.length) setActionError(`${total - failed.length} of ${total} deleted. ${failed[0].error}`);
    },
    onSettled: () => {
      setBulkDeleteOpen(false);
      refetch();
    },
  });

  const channelStats = useMemo(() => {
    const stats: Record<ContentChannel, { total: number; published: number }> = {
      email: { total: 0, published: 0 },
      rcs: { total: 0, published: 0 },
      sms: { total: 0, published: 0 },
      whatsapp: { total: 0, published: 0 },
      web_push: { total: 0, published: 0 },
    };
    for (const t of templates) {
      if (stats[t.channel]) {
        stats[t.channel].total += 1;
        if (t.status === 'published') stats[t.channel].published += 1;
      }
    }
    return stats;
  }, [templates]);

  const filtered = useMemo(() => {
    let list = templates;
    if (selectedChannel !== 'all') list = list.filter((t) => t.channel === selectedChannel);
    const q = search.trim().toLowerCase();
    if (q) {
      list = list.filter(
        (t) =>
          t.name.toLowerCase().includes(q) ||
          t.slug.toLowerCase().includes(q) ||
          (t.settings.description ?? '').toLowerCase().includes(q),
      );
    }
    const sorted = [...list];
    if (sort === 'name') sorted.sort((a, b) => a.name.localeCompare(b.name));
    else if (sort === 'channel') sorted.sort((a, b) => a.channel.localeCompare(b.channel));
    else sorted.sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1));
    return sorted;
  }, [templates, selectedChannel, search, sort]);

  const totalCount = templates.length;
  const publishedCount = templates.filter((t) => t.status === 'published').length;

  const filteredIds = useMemo(() => filtered.map((t) => t.id), [filtered]);
  const selectedInView = filteredIds.filter((id) => selectedIds.has(id));
  const allInViewSelected = filteredIds.length > 0 && selectedInView.length === filteredIds.length;
  const toggleAllInView = () =>
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allInViewSelected) filteredIds.forEach((id) => next.delete(id));
      else filteredIds.forEach((id) => next.add(id));
      return next;
    });
  // Also templates hidden by the current filter: what the dialog names is exactly what is deleted.
  const selected = templates.filter((t) => selectedIds.has(t.id));
  const hiddenSelected = selected.length - selectedInView.length;
  const selectedNames = selected.map((t) => t.name);
  const filtering = Boolean(search.trim()) || selectedChannel !== 'all';

  return (
    <div className="space-y-5">
      {/* header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-slate-900">Message Templates</h1>
          <p className="mt-1 max-w-2xl text-xs text-slate-500 sm:text-sm">
            {isLoading || isError ? 'Email, SMS, WhatsApp, RCS and web push' : `${totalCount} template${totalCount === 1 ? '' : 's'} · ${publishedCount} published across 5 channels`}
          </p>
        </div>
      </div>

      {/* channel stat cards */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {CHANNEL_CARDS.map((card) => {
          const Icon = card.icon;
          const isSelected = selectedChannel === card.id;
          const stat = channelStats[card.id];
          const drafts = stat.total - stat.published;
          return (
            <button
              type="button"
              key={card.id}
              aria-pressed={isSelected}
              onClick={() => setSelectedChannel(isSelected ? 'all' : card.id)}
              className={`group relative overflow-hidden rounded-xl border bg-white p-4 text-left shadow-sm transition-all ${
                isSelected
                  ? 'border-brand-600 ring-1 ring-brand-600'
                  : 'border-slate-200 hover:border-slate-300 hover:shadow-md'
              }`}
            >
              <div className="relative flex items-start justify-between">
                <div>
                  <span className="text-xs font-semibold text-slate-600">{card.label}</span>
                  <div className="mt-2 text-2xl font-bold leading-none text-slate-900">
                    {stat.published}
                    <span className="text-base font-semibold text-slate-400"> / {stat.total}</span>
                  </div>
                  <span className="mt-1 block text-[11px] text-slate-500">
                    {drafts > 0 ? `${drafts} draft${drafts === 1 ? '' : 's'}` : 'Published / Total'}
                  </span>
                </div>
                <span className={`relative ${card.fg}`}>
                  <Ring value={stat.published} total={stat.total} />
                  <Icon className="absolute left-1/2 top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2" />
                </span>
              </div>
            </button>
          );
        })}
      </div>

      {/* toolbar */}
      <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-3 shadow-sm sm:flex-row sm:items-center sm:justify-between">
        <div className="relative flex-1 sm:max-w-sm">
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search templates…"
            aria-label="Search templates"
            className="h-9 w-full rounded-lg border border-slate-200 bg-white pl-9 pr-4 text-sm text-slate-900 placeholder:text-slate-400 focus:border-brand-500 focus:outline-hidden"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {selectedChannel !== 'all' && (
            <button
              type="button"
              onClick={() => setSelectedChannel('all')}
              className="rounded-lg px-2 text-xs font-semibold text-brand-600 hover:underline"
            >
              Clear filter
            </button>
          )}

          <select
            value={sort}
            onChange={(e) => setSort(e.target.value as SortKey)}
            aria-label="Sort templates"
            className="h-9 cursor-pointer rounded-lg border border-slate-200 bg-white px-2.5 text-sm text-slate-700 focus:border-brand-500 focus:outline-hidden"
          >
            <option value="recent">Most recent</option>
            <option value="name">Name A–Z</option>
            <option value="channel">Channel</option>
          </select>

          <div className="flex rounded-lg border border-slate-200 bg-white p-0.5">
            <button
              type="button"
              onClick={() => setView('table')}
              className={`rounded-lg p-1.5 transition ${view === 'table' ? 'bg-brand-50 text-brand-700' : 'text-slate-500 hover:text-slate-700'}`}
              title="Table view"
              aria-pressed={view === 'table'}
            >
              <Rows3 className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setView('grid')}
              className={`rounded-lg p-1.5 transition ${view === 'grid' ? 'bg-brand-50 text-brand-700' : 'text-slate-500 hover:text-slate-700'}`}
              title="Grid view"
              aria-pressed={view === 'grid'}
            >
              <LayoutGrid className="h-4 w-4" />
            </button>
          </div>

          <Button
            onClick={() => setCreateModalOpen(true)}
            disabled={!canEdit}
            title={viewOnly ? 'Your role can view templates, not change them' : undefined}
            className="h-9 gap-1.5 whitespace-nowrap"
          >
            <Plus className="h-4 w-4" />
            Create Template
          </Button>
        </div>
      </div>

      {viewOnly && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          View only. Your role cannot create, change or delete templates; a workspace admin can give you “Manage content”.
        </div>
      )}
      {actionError && (
        <div role="alert" className="flex items-start justify-between gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
          <span>{actionError}</span>
          <button type="button" onClick={() => setActionError(null)} aria-label="Close message">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* bulk selection bar */}
      {selectedIds.size > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-brand-100 bg-brand-50 px-4 py-2.5 shadow-sm animate-in fade-in slide-in-from-top-1">
          <div className="flex items-center gap-3 text-xs font-semibold text-brand-700">
            <button
              type="button"
              onClick={clearSelection}
              className="flex h-6 w-6 items-center justify-center rounded-lg text-brand-500 transition hover:bg-brand-100"
              title="Clear selection"
            >
              <X className="h-4 w-4" />
            </button>
            <span>
              {selectedIds.size} selected{hiddenSelected > 0 ? ` (${hiddenSelected} not shown by the filter)` : ''}
            </span>
            {!allInViewSelected && filteredIds.length > selectedInView.length && (
              <button type="button" onClick={toggleAllInView} className="font-semibold text-brand-600 hover:underline">
                Select all {filteredIds.length}
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => setBulkDeleteOpen(true)}
            disabled={bulkDeleteMutation.isPending}
            className="flex items-center gap-1.5 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white shadow-sm transition hover:bg-red-700 disabled:opacity-50"
          >
            <Trash2 className="h-3.5 w-3.5" />
            {bulkDeleteMutation.isPending ? 'Deleting…' : `Delete ${selectedIds.size}`}
          </button>
        </div>
      )}

      {/* results */}
      {isLoading ? (
        <div className="divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm" aria-busy="true" aria-label="Loading templates">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="flex items-center gap-3 px-5 py-4">
              <div className="h-8 w-8 animate-pulse rounded-lg bg-slate-100" />
              <div className="h-3 w-48 animate-pulse rounded bg-slate-100" />
            </div>
          ))}
        </div>
      ) : isError ? (
        <div className="rounded-xl border border-slate-200 bg-white shadow-sm">
          <EmptyState
            icon={TriangleAlert}
            title="Templates could not be loaded"
            description="The server did not answer. Your templates are safe; check your connection and try again."
            action={<Button onClick={() => void refetch()}>Try again</Button>}
          />
        </div>
      ) : filtered.length === 0 && filtering ? (
        <div className="rounded-xl border border-slate-200 bg-white shadow-sm">
          <EmptyState
            icon={Search}
            title="No templates match"
            description="Try another word or channel."
            action={
              <Button
                variant="secondary"
                onClick={() => {
                  setSearch('');
                  setSelectedChannel('all');
                }}
              >
                Clear search and filter
              </Button>
            }
          />
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white shadow-sm">
          <EmptyState
            icon={Sparkles}
            title="No templates yet"
            description="Create a template to design and preview email, SMS, WhatsApp, RCS or web push messages."
            action={
              <Button onClick={() => setCreateModalOpen(true)} disabled={!canEdit} className="gap-1.5">
                <Plus className="h-4 w-4" />
                Create Template
              </Button>
            }
          />
        </div>
      ) : view === 'grid' ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map((tpl) => {
            const card = CHANNEL_CARDS.find((c) => c.id === tpl.channel) || CHANNEL_CARDS[0];
            const Icon = card.icon;
            const st = templateStatusMeta(tpl.status);
            const checked = selectedIds.has(tpl.id);
            return (
              <div
                key={tpl.id}
                onClick={() => navigate(`/content/templates/${tpl.id}`)}
                className={`group relative flex cursor-pointer flex-col rounded-xl border bg-white p-4 shadow-sm transition-all hover:border-brand-500 hover:shadow-md ${
                  checked ? 'border-brand-500 ring-2 ring-brand-100' : 'border-slate-200'
                }`}
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={checked}
                      onClick={(e) => e.stopPropagation()}
                      onChange={() => toggleId(tpl.id)}
                      disabled={!canEdit}
                      aria-label={`Select ${tpl.name}`}
                      className="h-3.5 w-3.5 cursor-pointer accent-brand-600"
                    />
                    <span className={`flex h-9 w-9 items-center justify-center rounded-lg bg-slate-50 ${card.fg}`}>
                      <Icon className="h-4 w-4" />
                    </span>
                  </div>
                  <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium ${st.chip}`}>
                    <span className={`h-1.5 w-1.5 rounded-full ${st.dot}`} />
                    {st.label}
                  </span>
                </div>
                <div className="mt-3 flex-1">
                  <Link
                    to={`/content/templates/${tpl.id}`}
                    onClick={(e) => e.stopPropagation()}
                    className="break-words text-sm font-semibold text-slate-900 group-hover:text-brand-700"
                  >
                    {tpl.name}
                  </Link>
                  <div className="text-[11px] text-slate-500">/{tpl.slug}</div>
                </div>
                <div className="mt-3 flex items-center justify-between border-t border-slate-100 pt-3 text-[11px] text-slate-500">
                  <span>{card.label}</span>
                  <span>{formatSchemaDate(tpl.updated_at)}</span>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
          <table className="w-full min-w-[860px] text-left text-sm">
            <thead>
              <tr className="border-b border-slate-100 bg-slate-50/70 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <th className="w-10 py-2.5 pl-5 pr-1">
                  <input
                    type="checkbox"
                    checked={allInViewSelected}
                    ref={(el) => {
                      if (el) el.indeterminate = selectedInView.length > 0 && !allInViewSelected;
                    }}
                    onChange={toggleAllInView}
                    disabled={!canEdit}
                    aria-label="Select all templates"
                    className="h-3.5 w-3.5 cursor-pointer accent-brand-600"
                    title={allInViewSelected ? 'Clear selection' : 'Select all'}
                  />
                </th>
                <th className="px-3 py-2.5">Template</th>
                <th className="px-4 py-2.5">Channel</th>
                <th className="px-4 py-2.5">Versions</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5">Updated</th>
                <th className="px-5 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map((tpl) => {
                const card = CHANNEL_CARDS.find((c) => c.id === tpl.channel) || CHANNEL_CARDS[0];
                const Icon = card.icon;
                const st = templateStatusMeta(tpl.status);
                const ec = tpl.content as any;
                const enabledVersions: string[] = ec?.enabled_versions || ['html', 'amp', 'text'];
                const checked = selectedIds.has(tpl.id);
                return (
                  <tr
                    key={tpl.id}
                    onClick={() => navigate(`/content/templates/${tpl.id}`)}
                    className={`group cursor-pointer transition ${checked ? 'bg-brand-50/60' : 'hover:bg-slate-50/80'}`}
                  >
                    <td className="py-2.5 pl-5 pr-1" onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleId(tpl.id)}
                        disabled={!canEdit}
                        aria-label={`Select ${tpl.name}`}
                        className="h-3.5 w-3.5 cursor-pointer accent-brand-600"
                      />
                    </td>
                    <td className="min-w-[200px] px-3 py-2.5 [overflow-wrap:anywhere]">
                      <div className="flex items-center gap-3">
                        <div className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-50 ${card.fg}`}>
                          <Icon className="h-4 w-4" />
                        </div>
                        <div className="min-w-0">
                          <span className="font-semibold text-slate-900 transition group-hover:text-brand-700">{tpl.name}</span>
                          <span className="block text-[11px] text-slate-500">/{tpl.slug}</span>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-2.5">
                      <span className={`inline-flex items-center gap-1.5 rounded-lg bg-slate-50 px-2.5 py-1 text-xs font-semibold ${card.fg}`}>
                        {card.label}
                      </span>
                    </td>
                    <td className="px-4 py-2.5">
                      {tpl.channel === 'email' ? (
                        <div className="flex items-center gap-1.5">
                          {enabledVersions.includes('html') && (
                            <span className="rounded border border-brand-100 bg-brand-50 px-1.5 py-0.5 text-[11px] font-semibold text-brand-700">HTML</span>
                          )}
                          {enabledVersions.includes('amp') && (
                            <span className="rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[11px] font-semibold text-amber-700">AMP ⚡</span>
                          )}
                          {enabledVersions.includes('text') && (
                            <span className="rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 text-[11px] font-semibold text-slate-600">TXT</span>
                          )}
                        </div>
                      ) : (
                        <span className="text-xs text-slate-500">Standard</span>
                      )}
                    </td>
                    <td className="px-4 py-2.5">
                      <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${st.chip}`}>
                        <span className={`h-1.5 w-1.5 rounded-full ${st.dot}`} />
                        {st.label}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-xs text-slate-600">{formatSchemaDate(tpl.updated_at)}</td>
                    <td className="px-5 py-2.5 text-right" onClick={(e) => e.stopPropagation()}>
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => duplicateMutation.mutate(tpl.id)}
                          disabled={!canEdit || duplicateMutation.isPending}
                          aria-label={`Duplicate ${tpl.name}`}
                          className="rounded-lg p-1.5 text-slate-500 transition hover:bg-slate-100 hover:text-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
                          title="Duplicate"
                        >
                          <Copy className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setSingleDelete({ id: tpl.id, name: tpl.name })}
                          disabled={!canEdit}
                          aria-label={`Delete ${tpl.name}`}
                          className="rounded-lg p-1.5 text-slate-500 transition hover:bg-slate-100 hover:text-red-600 disabled:cursor-not-allowed disabled:opacity-40"
                          title="Delete"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                        <Link
                          to={`/content/templates/${tpl.id}`}
                          className="ml-1 inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50"
                        >
                          Open Studio
                          <ArrowUpRight className="h-3 w-3" />
                        </Link>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <CreateTemplateModal
        open={createModalOpen}
        onClose={() => {
          setCreateModalOpen(false);
          refetch();
        }}
      />

      {singleDelete && (
        <ConfirmDialog
          open={Boolean(singleDelete)}
          title="Delete Template"
          message={`Are you sure you want to delete "${singleDelete.name}"? This action cannot be undone. Campaigns that already copied its content keep their copy.`}
          confirmLabel="Delete"
          loading={deleteMutation.isPending}
          onConfirm={() => deleteMutation.mutate(singleDelete.id)}
          onCancel={() => setSingleDelete(null)}
        />
      )}

      {bulkDeleteOpen && (
        <ConfirmDialog
          open={bulkDeleteOpen}
          title={`Delete ${selected.length} template${selected.length === 1 ? '' : 's'}`}
          message={`This permanently deletes ${
            selectedNames.length <= 3
              ? selectedNames.map((n) => `"${n}"`).join(', ')
              : `${selectedNames.slice(0, 3).map((n) => `"${n}"`).join(', ')} and ${selectedNames.length - 3} more`
          }. This action cannot be undone.`}
          confirmLabel={`Delete ${selected.length}`}
          loading={bulkDeleteMutation.isPending}
          onConfirm={() => bulkDeleteMutation.mutate(selected.map((t) => t.id))}
          onCancel={() => setBulkDeleteOpen(false)}
        />
      )}
    </div>
  );
}
