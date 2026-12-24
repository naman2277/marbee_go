// Campaigns → Web Push Campaigns (D-026): campaigns in folders, filters, move, and a composer
// that sends one push to all subscribers, a filtered group or a Marbee audience — on every
// website or chosen ones — now or scheduled. Sending runs on the server.
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BarChart3, CalendarClock, FolderPlus, Globe, Megaphone, Pencil, RefreshCw, Search, Send, Trash2, Users, X } from 'lucide-react';
import { Button, Card } from '@/components/ui';
import { JourneyFolderSidebar } from '@/components/journeys/JourneyFolderSidebar';
import { ConfirmDialog } from '@/components/audiences/ConfirmDialog';
import { JOURNEY_DRAG_MIME } from '@/lib/journey-folders';
import { WebPushComposer } from '@/components/content-templates/channel-studio/WebPushComposer';
import { WebPushPreview } from '@/components/content-templates/channel-studio/WebPushPreview';
import type { WebPushContent } from '@/lib/content-templates';
import { fetchContentTemplates, webPushTemplateContent } from '@/lib/content-templates';
import { fetchAudiences } from '@/lib/audiences';
import { fetchWebPushSubscribers, sendTestWebPushNotification } from '@/lib/web-analytics';
import {
  buildCampaignFolderTree,
  cancelBroadcast,
  countAudience,
  deleteBroadcast,
  deleteCampaignFolder,
  describePushFilter,
  fetchCampaignFolders,
  fetchPushSites,
  filterFor,
  hasTokens,
  listBroadcasts,
  moveBroadcast,
  saveCampaignFolder,
  sendBroadcast,
  toPushPayload,
  type AudienceChoice,
  type BroadcastFilter,
  type BroadcastOfferChoice,
  type BroadcastRow,
  type FolderContents,
} from '@/lib/web-push-broadcasts';
import { BroadcastOffer, offerProblem } from './BroadcastOffer';
import { ChannelDraftComposer } from '@/components/campaigns/broadcast/ChannelDraftComposer';
import { Conditions } from '@/components/campaigns/broadcast/TargetingCard';
import { ExclusionEditor, Note, PlainSummary, WaterfallTable } from '@/components/campaigns/broadcast/TargetingParts';
import { describeConditions, describeExclusion, excludedPeople, newCondition, fetchCustomerFields, targetingProblems, type ConditionGroup, type Exclusion } from '@/lib/broadcast-targeting';
import { PUSH_FIELDS, fetchPushAudiences, pushAudienceText } from '@/lib/push-audiences';
import { describeAudienceRules } from '@/lib/audience-rules-text';
import { ChannelBadge } from '@/components/campaigns/broadcast/ChannelBadge';
import { NewCampaignDialog } from '@/components/campaigns/broadcast/NewCampaignDialog';
import { deleteDraft, draftSummary, listDrafts, moveDraft, type DraftChannel, type DraftRow } from '@/lib/broadcast-drafts';
import { channelLabel } from '@/lib/content-templates';

/** Marks a dragged draft, so the drop knows which table to move it in. */
const DRAFT_DRAG = 'draft:';

const BROWSERS = ['Chrome', 'Edge', 'Firefox', 'Safari', 'Other'];
const DEVICES = ['desktop', 'mobile', 'tablet'];
const OSES = ['Windows', 'macOS', 'Android', 'iOS', 'Linux'];

const EMPTY: WebPushContent = { title: '', body: '', action_url: '' };

const statusStyle: Record<BroadcastRow['status'], string> = {
  scheduled: 'bg-amber-50 text-amber-800 border-amber-200',
  sending: 'bg-sky-50 text-sky-800 border-sky-200',
  sent: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  cancelled: 'bg-slate-100 text-slate-600 border-slate-200',
};

const folderLabel = (path: string) => (path === '/' ? 'All' : path.slice(path.lastIndexOf('/') + 1));

function Chips({ options, value, onChange, labels }: { options: string[]; value: string[]; onChange: (v: string[]) => void; labels?: Record<string, string> }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {options.map((o) => {
        const on = value.includes(o);
        return (
          <button
            key={o}
            type="button"
            onClick={() => onChange(on ? value.filter((x) => x !== o) : [...value, o])}
            className={`rounded-full border px-2.5 py-1 text-xs font-medium ${on ? 'border-brand-600 bg-brand-50 text-brand-700' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}
            aria-pressed={on}
          >
            {labels?.[o] ?? o}
          </button>
        );
      })}
    </div>
  );
}

export function WebPushBroadcasts({ tenantId, environment }: { tenantId: string; environment: string }) {
  const [mode, setMode] = useState<
    | { view: 'list' }
    | { view: 'web_push' }
    | { view: 'draft'; channel: DraftChannel; draft: DraftRow | null }
  >({ view: 'list' });
  const [folder, setFolder] = useState('/');
  const [choosing, setChoosing] = useState(false);
  const back = () => setMode({ view: 'list' });

  if (mode.view === 'web_push') return <BroadcastComposer tenantId={tenantId} environment={environment} folderPath={folder} onDone={back} />;
  if (mode.view === 'draft') {
    return (
      <ChannelDraftComposer tenantId={tenantId} environment={environment} channel={mode.channel} draft={mode.draft}
        folderPath={mode.draft?.folder_path ?? folder} onDone={back} />
    );
  }
  return (
    <>
      <CampaignExplorer tenantId={tenantId} environment={environment} folder={folder} onFolder={setFolder}
        onNew={() => setChoosing(true)} onOpenDraft={(d) => setMode({ view: 'draft', channel: d.channel, draft: d })} />
      {choosing && (
        <NewCampaignDialog tenantId={tenantId} environment={environment} initialFolder={folder} onClose={() => setChoosing(false)}
          onCreate={(channel, path) => {
            setChoosing(false);
            setFolder(path);
            setMode(channel === 'web_push' ? { view: 'web_push' } : { view: 'draft', channel, draft: null });
          }} />
      )}
    </>
  );
}

// ---------------------------------------------------------------- explorer (folders + list)
function CampaignExplorer({ tenantId, environment, folder, onFolder, onNew, onOpenDraft }: {
  tenantId: string; environment: string; folder: string; onFolder: (p: string) => void; onNew: () => void;
  onOpenDraft: (d: DraftRow) => void;
}) {
  const qc = useQueryClient();
  const listKey = ['web-push-broadcasts', tenantId, environment];
  const foldersKey = ['web-push-campaign-folders', tenantId, environment];
  const [limit, setLimit] = useState(500);
  const { data = [], isLoading, error, refetch, isFetching } = useQuery({
    queryKey: [...listKey, limit],
    queryFn: () => listBroadcasts(tenantId, environment, limit),
    placeholderData: (prev) => prev,
    enabled: Boolean(tenantId),
    refetchInterval: 10_000,
  });
  const folders = useQuery({ queryKey: foldersKey, queryFn: () => fetchCampaignFolders(tenantId, environment), enabled: Boolean(tenantId) });
  const draftsKey = ['broadcast-drafts', tenantId, environment];
  const draftList = useQuery({ queryKey: draftsKey, queryFn: () => listDrafts(tenantId, environment), enabled: Boolean(tenantId) });
  const drafts = useMemo(() => draftList.data ?? [], [draftList.data]);
  const tree = useMemo(() => buildCampaignFolderTree(folders.data ?? [], [...data, ...drafts]), [folders.data, data, drafts]);

  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<'' | 'draft' | BroadcastRow['status']>('');
  const [channel, setChannel] = useState<'' | 'web_push' | DraftChannel>('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [folderInput, setFolderInput] = useState<{ op: 'create' | 'rename'; value: string } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<
    | { kind: 'delete'; id: string; name: string; unsent: boolean }
    | { kind: 'cancel'; id: string; name: string }
    | { kind: 'draft'; id: string; name: string }
    | { kind: 'folder'; path: string; name: string; inside: FolderContents }
    | null
  >(null);

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: listKey });
    void qc.invalidateQueries({ queryKey: foldersKey });
    void qc.invalidateQueries({ queryKey: draftsKey });
  };
  const cancel = useMutation({ mutationFn: cancelBroadcast, onSuccess: refresh });
  const remove = useMutation({ mutationFn: deleteBroadcast, onSuccess: refresh, onError: (e) => setMsg((e as Error).message) });
  const removeDraft = useMutation({ mutationFn: deleteDraft, onSuccess: refresh, onError: (e) => setMsg((e as Error).message) });
  const move = useMutation({
    mutationFn: ({ id, path }: { id: string; path: string }) =>
      (id.startsWith(DRAFT_DRAG) ? moveDraft(id.slice(DRAFT_DRAG.length), path) : moveBroadcast(id, path)),
    onSuccess: refresh,
    onError: (e) => setMsg((e as Error).message),
  });
  const folderOp = useMutation({
    mutationFn: ({ op, name }: { op: 'create' | 'rename'; name?: string }) => saveCampaignFolder(tenantId, environment, op, folder, name),
    onSuccess: (path, v) => {
      setFolderInput(null);
      setMsg(null);
      if (v.op !== 'create') onFolder(path);
      refresh();
    },
    onError: (e) => setMsg((e as Error).message),
  });

  // Ask the server what is inside first, so the popup states exactly what will be deleted.
  const checkFolder = useMutation({
    mutationFn: (path: string) => deleteCampaignFolder(tenantId, environment, path, true),
    onSuccess: (inside, path) => { setMsg(null); setConfirm({ kind: 'folder', path, name: folderLabel(path), inside }); },
    onError: (e) => setMsg((e as Error).message),
  });
  const removeFolder = useMutation({
    mutationFn: (path: string) => deleteCampaignFolder(tenantId, environment, path, false),
    onSuccess: (done) => { onFolder(done.path ?? '/'); setMsg(null); },
    onError: (e) => setMsg((e as Error).message),
    onSettled: refresh,
  });

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const fromT = from ? new Date(`${from}T00:00:00`).getTime() : null;
    const toT = to ? new Date(`${to}T23:59:59`).getTime() : null;
    const inView = (r: { id: string; name: string; folder_path: string; created_at: string }, text: string) => {
      // Search spans every folder; otherwise show the open folder only.
      if (q) {
        if (!`${r.name} ${r.id} ${text}`.toLowerCase().includes(q)) return false;
      } else if (folder !== '/' && (r.folder_path || '/') !== folder) {
        return false; // "All" shows every campaign; a folder shows its own
      }
      const t = new Date(r.created_at).getTime();
      return !(fromT && t < fromT) && !(toT && t > toT);
    };
    const sent = status === 'draft' || (channel && channel !== 'web_push') ? [] : data
      .filter((b) => (!status || b.status === status) && inView(b, `${String(b.content.title ?? '')} ${String(b.content.body ?? '')}`))
      .map((b) => ({ kind: 'push' as const, at: b.created_at, b }));
    const saved = (status && status !== 'draft') || channel === 'web_push' ? [] : drafts
      .filter((d) => (!channel || d.channel === channel) && inView(d, draftSummary(d.channel, d.content)))
      .map((d) => ({ kind: 'draft' as const, at: d.created_at, d }));
    return [...sent, ...saved].sort((a, b) => b.at.localeCompare(a.at));
  }, [data, drafts, search, status, channel, from, to, folder]);

  const subfolders = findNode(tree, folder)?.children ?? [];

  return (
    <Card className="overflow-hidden p-0">
      <div className="flex flex-col lg:flex-row">
        <JourneyFolderSidebar
          tree={tree}
          currentPath={folder}
          dropTarget={dropTarget}
          dragging={dragging}
          onSelect={(p) => { onFolder(p); setFolderInput(null); setMsg(null); }}
          onDragOver={setDropTarget}
          onDrop={(path, id) => { setDragging(false); setDropTarget(null); move.mutate({ id, path }); }}
        />

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 px-5 py-4">
            <div>
              <p className="text-xs text-slate-500">
                {folder === '/' ? 'All' : ['All', ...folder.split('/').filter(Boolean)].join(' / ')}
              </p>
              <h3 className="text-lg font-bold text-slate-900">{folderLabel(folder)}</h3>
              <p className="text-xs text-slate-500">{rows.length} campaign{rows.length === 1 ? '' : 's'}{subfolders.length ? ` · ${subfolders.length} folder${subfolders.length === 1 ? '' : 's'}` : ''}</p>
            </div>
            <div className="flex flex-wrap gap-2">
              {folder !== '/' && (
                <>
                  <Button variant="ghost" size="sm" onClick={() => setFolderInput({ op: 'rename', value: folderLabel(folder) })}>
                    <Pencil className="mr-1 h-3.5 w-3.5" /> Rename
                  </Button>
                  <Button variant="ghost" size="sm" disabled={checkFolder.isPending || removeFolder.isPending}
                    onClick={() => checkFolder.mutate(folder)}>
                    <Trash2 className="mr-1 h-3.5 w-3.5" /> Delete
                  </Button>
                </>
              )}
              <Button variant="secondary" size="sm" onClick={() => setFolderInput({ op: 'create', value: '' })}>
                <FolderPlus className="mr-1.5 h-3.5 w-3.5" /> New folder
              </Button>
              <Button variant="secondary" size="sm" onClick={() => refetch()} disabled={isFetching} aria-label="Refresh">
                <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? 'animate-spin' : ''}`} />
              </Button>
              <Button size="sm" onClick={onNew}>
                <Megaphone className="mr-1.5 h-3.5 w-3.5" /> New campaign
              </Button>
            </div>
          </div>

          {folderInput && (
            <form
              className="flex flex-wrap items-center gap-2 border-b border-slate-100 bg-slate-50 px-5 py-3"
              onSubmit={(e) => { e.preventDefault(); folderOp.mutate({ op: folderInput.op, name: folderInput.value }); }}
            >
              <span className="text-xs font-semibold text-slate-600">
                {folderInput.op === 'create' ? `New folder in “${folderLabel(folder)}”` : 'Rename folder'}
              </span>
              <input autoFocus maxLength={60} value={folderInput.value} onChange={(e) => setFolderInput({ ...folderInput, value: e.target.value })}
                placeholder="Folder name" className="w-56 rounded-lg border border-slate-200 px-3 py-1.5 text-sm" />
              <Button size="sm" type="submit" disabled={!folderInput.value.trim() || folderOp.isPending}>Save</Button>
              <Button size="sm" variant="ghost" type="button" onClick={() => setFolderInput(null)}>Cancel</Button>
            </form>
          )}

          <div className="space-y-3 px-5 py-4">
            <div className="flex flex-wrap gap-2">
              <div className="relative min-w-[240px] flex-1">
                <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, campaign ID, title… (all folders)"
                  className="w-full rounded-lg border border-slate-200 py-2 pl-9 pr-3 text-sm" />
              </div>
              <select value={status} onChange={(e) => setStatus(e.target.value as typeof status)} className="rounded-lg border border-slate-200 px-3 py-2 text-sm">
                <option value="">All statuses</option>
                <option value="draft">Draft</option>
                <option value="scheduled">Scheduled</option>
                <option value="sending">Sending</option>
                <option value="sent">Sent</option>
                <option value="cancelled">Cancelled</option>
              </select>
              <select value={channel} onChange={(e) => setChannel(e.target.value as typeof channel)} aria-label="Channel" className="rounded-lg border border-slate-200 px-3 py-2 text-sm">
                <option value="">All channels</option>
                {(['web_push', 'email', 'whatsapp', 'sms', 'rcs'] as const).map((c) => <option key={c} value={c}>{channelLabel(c)}</option>)}
              </select>
              <label className="flex items-center gap-1 rounded-lg border border-slate-200 px-2 text-xs text-slate-500">
                Created
                <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="py-1.5 text-sm text-slate-700" aria-label="Created from" />
                –
                <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="py-1.5 text-sm text-slate-700" aria-label="Created to" />
              </label>
            </div>

            {msg && <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{msg}</p>}
            {error && <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{(error as Error).message}</p>}
            {draftList.error && <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">Drafts could not load: {(draftList.error as Error).message}</p>}

            {!search && subfolders.length > 0 && (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4">
                {subfolders.map((f) => (
                  <button key={f.path} type="button" onClick={() => onFolder(f.path)}
                    onDragOver={(e) => { if (dragging) { e.preventDefault(); setDropTarget(f.path); } }}
                    onDragLeave={() => setDropTarget(null)}
                    onDrop={(e) => { e.preventDefault(); const id = e.dataTransfer.getData(JOURNEY_DRAG_MIME); setDragging(false); setDropTarget(null); if (id) move.mutate({ id, path: f.path }); }}
                    className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-left text-sm hover:bg-slate-50 ${dropTarget === f.path ? 'border-blue-400 bg-blue-50' : 'border-slate-200'}`}>
                    <span className="text-blue-500">📁</span>
                    <span className="min-w-0 flex-1 truncate font-medium text-slate-800">{f.name}</span>
                    <span className="text-[11px] tabular-nums text-slate-400">{f.directCount}</span>
                  </button>
                ))}
              </div>
            )}

            {isLoading ? (
              <p className="text-xs text-slate-500">Loading…</p>
            ) : rows.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-200 p-8 text-center">
                <Megaphone className="mx-auto h-6 w-6 text-slate-400" />
                <p className="mt-2 text-sm font-semibold text-slate-800">{search || status || channel || from || to ? 'No campaigns match' : 'No campaigns in this folder'}</p>
                <p className="text-xs text-slate-500">Create one with “New campaign”.</p>
              </div>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-500">
                    <tr>
                      <th className="px-3 py-2 font-semibold">Campaign</th>
                      <th className="px-3 py-2 font-semibold">Channel</th>
                      <th className="px-3 py-2 font-semibold">Status</th>
                      <th className="px-3 py-2 font-semibold">When</th>
                      <th className="px-3 py-2 text-right font-semibold">Queued</th>
                      <th className="px-3 py-2 text-right font-semibold">Delivered</th>
                      <th className="px-3 py-2 text-right font-semibold">Failed</th>
                      <th className="px-3 py-2 text-right font-semibold">Clicked</th>
                      <th className="px-3 py-2 text-right font-semibold">CTR</th>
                      <th className="px-3 py-2" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {rows.map((row) => {
                      if (row.kind === 'draft') {
                        const d = row.d;
                        return (
                          <tr key={d.id} className="align-top" draggable
                            onDragStart={(e) => { e.dataTransfer.setData(JOURNEY_DRAG_MIME, DRAFT_DRAG + d.id); e.dataTransfer.effectAllowed = 'move'; setDragging(true); }}
                            onDragEnd={() => { setDragging(false); setDropTarget(null); }}>
                            <td className="px-3 py-2">
                              <button type="button" onClick={() => onOpenDraft(d)} className="text-left font-semibold text-slate-900 hover:text-brand-700 hover:underline">{d.name}</button>
                            </td>
                            <td className="px-3 py-2"><ChannelBadge channel={d.channel} /></td>
                            <td className="px-3 py-2"><span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-semibold text-slate-600">draft</span></td>
                            <td className="px-3 py-2 text-slate-600">{d.planned_at ? `Planned ${new Date(d.planned_at).toLocaleString()}` : 'Not set'}</td>
                            {[0, 1, 2, 3, 4].map((i) => <td key={i} className="px-3 py-2 text-right text-slate-400">—</td>)}
                            <td className="whitespace-nowrap px-3 py-2 text-right">
                              <button type="button" onClick={() => onOpenDraft(d)} aria-label={`Edit ${d.name}`}
                                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-brand-700 hover:bg-brand-50">
                                <Pencil className="h-3.5 w-3.5" /> Edit
                              </button>
                              <button type="button" title="Delete draft" aria-label={`Delete ${d.name}`} disabled={removeDraft.isPending}
                                onClick={() => setConfirm({ kind: 'draft', id: d.id, name: d.name })}
                                className="ml-0.5 inline-flex items-center rounded-lg p-1.5 align-middle text-slate-400 hover:bg-red-50 hover:text-red-600 disabled:opacity-50">
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </td>
                          </tr>
                        );
                      }
                      const b = row.b;
                      const ctr = b.delivered ? `${((b.clicked / b.delivered) * 100).toFixed(1)}%` : '—';
                      const when = b.scheduled_at ?? b.created_at;
                      return (
                        <tr key={b.id} className="align-top" draggable
                          onDragStart={(e) => { e.dataTransfer.setData(JOURNEY_DRAG_MIME, b.id); e.dataTransfer.effectAllowed = 'move'; setDragging(true); }}
                          onDragEnd={() => { setDragging(false); setDropTarget(null); }}>
                          <td className="px-3 py-2">
                            <Link to={`/campaigns/broadcast/${b.id}`} className="font-semibold text-slate-900 hover:text-brand-700 hover:underline">{b.name}</Link>
                          </td>
                          <td className="px-3 py-2"><ChannelBadge channel="web_push" /></td>
                          <td className="px-3 py-2">
                            <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${statusStyle[b.status]}`}>{b.result.preparing && b.status === 'sent' ? 'preparing' : b.status}</span>
                            {b.result.problem && <p className="mt-1 max-w-56 text-[11px] text-red-700">{b.result.problem}</p>}
                            {b.result.with_offer !== undefined && <p className="mt-1 text-[11px] text-slate-600">{b.result.with_offer} with an offer, {b.result.without_offer} without</p>}
                            {(b.result.capped ?? 0) > 0 && <p className="mt-1 text-[11px] text-amber-700">{b.result.capped} held by daily cap</p>}
                          </td>
                          <td className="px-3 py-2 text-slate-600">{new Date(when).toLocaleString()}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{b.queued}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{b.delivered}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{b.failed}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{b.clicked}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{ctr}</td>
                          <td className="whitespace-nowrap px-3 py-2 text-right">
                            <Link
                              to={`/campaigns/broadcast/${b.id}`}
                              title="Open report"
                              aria-label={`Open report for ${b.name}`}
                              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-brand-700 hover:bg-brand-50"
                            >
                              <BarChart3 className="h-3.5 w-3.5" /> Report
                            </Link>
                            <button
                              type="button"
                              title="Delete campaign"
                              aria-label={`Delete ${b.name}`}
                              disabled={remove.isPending}
                              onClick={() => setConfirm({ kind: 'delete', id: b.id, name: b.name, unsent: b.status === 'scheduled' || b.queued > 0 })}
                              className="ml-0.5 inline-flex items-center rounded-lg p-1.5 align-middle text-slate-400 hover:bg-red-50 hover:text-red-600 disabled:opacity-50"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                            {(b.status === 'scheduled' || (b.status === 'sending' && b.queued > 0)) && (
                              <Button
                                variant="ghost"
                                size="sm"
                                disabled={cancel.isPending}
                                onClick={() => setConfirm({ kind: 'cancel', id: b.id, name: b.name })}
                              >
                                <X className="mr-1 h-3.5 w-3.5" /> Cancel
                              </Button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {data.length >= limit && (
              <div className="text-center">
                <Button variant="secondary" size="sm" disabled={isFetching} onClick={() => setLimit((l) => l + 500)}>
                  Load older campaigns
                </Button>
                <p className="mt-1 text-[11px] text-slate-400">Showing the newest {data.length.toLocaleString()} campaigns; folder counts and search cover these.</p>
              </div>
            )}
            <p className="text-[11px] text-slate-400">Tip: drag a campaign onto a folder to move it. Deleting a folder also deletes the campaigns inside it. “All” is Marbee’s default folder and can’t be deleted.</p>
            <ConfirmDialog
              open={confirm !== null}
              title={
                confirm?.kind === 'delete' || confirm?.kind === 'draft' ? `Delete “${confirm.name}”?`
                  : confirm?.kind === 'cancel' ? `Cancel “${confirm.name}”?`
                    : `Delete folder “${confirm?.name ?? ''}”?`
              }
              message={
                confirm?.kind === 'delete'
                  ? `This can't be undone.${confirm.unsent ? ' Pushes not yet sent will not go out.' : ''} Its report will be removed; customer click history is kept.`
                  : confirm?.kind === 'draft'
                    ? "This can't be undone. The draft was never sent."
                  : confirm?.kind === 'cancel'
                    ? 'Pushes not yet sent will not go out. Pushes already delivered stay delivered.'
                    : confirm?.kind === 'folder' ? folderWarning(confirm.inside) : ''
              }
              confirmLabel={confirm?.kind === 'cancel' ? 'Cancel campaign' : confirm?.kind === 'folder' ? (confirm.inside.campaigns ? 'Delete folder and campaigns' : 'Delete folder') : confirm?.kind === 'draft' ? 'Delete draft' : 'Delete campaign'}
              loadingLabel={confirm?.kind === 'cancel' ? 'Cancelling…' : 'Deleting…'}
              loading={remove.isPending || removeDraft.isPending || cancel.isPending || removeFolder.isPending}
              onCancel={() => setConfirm(null)}
              onConfirm={() => {
                if (!confirm) return;
                const done = { onSettled: () => setConfirm(null) };
                if (confirm.kind === 'delete') remove.mutate(confirm.id, done);
                else if (confirm.kind === 'draft') removeDraft.mutate(confirm.id, done);
                else if (confirm.kind === 'cancel') cancel.mutate(confirm.id, done);
                else removeFolder.mutate(confirm.path, done);
              }}
            />
          </div>
        </div>
      </div>
    </Card>
  );
}

function folderWarning({ campaigns, subfolders, unsent }: FolderContents): string {
  const sub = subfolders ? ` and ${subfolders} subfolder${subfolders === 1 ? '' : 's'}` : '';
  if (!campaigns) return subfolders ? `This folder${sub} will be deleted. There are no campaigns inside.` : 'This folder is empty.';
  return `${campaigns} campaign${campaigns === 1 ? '' : 's'}${sub} inside will be deleted too, with ${campaigns === 1 ? 'its report' : 'their reports'}. This can't be undone.`
    + `${unsent ? ' Pushes not yet sent will not go out.' : ''} Customer click history is kept.`;
}

function findNode(n: ReturnType<typeof buildCampaignFolderTree>, path: string): ReturnType<typeof buildCampaignFolderTree> | null {
  if (n.path === path) return n;
  for (const c of n.children) {
    const f = findNode(c, path);
    if (f) return f;
  }
  return null;
}

// ---------------------------------------------------------------- composer
function BroadcastComposer({ tenantId, environment, folderPath, onDone }: { tenantId: string; environment: string; folderPath: string; onDone: () => void }) {
  const qc = useQueryClient();
  const [clientKey] = useState(() => crypto.randomUUID());
  const [name, setName] = useState('');
  const [content, setContent] = useState<WebPushContent>(EMPTY);
  const [offer, setOffer] = useState<BroadcastOfferChoice | null>(null);
  const [kind, setKind] = useState<AudienceChoice['kind']>('all');
  const [filter, setFilter] = useState<BroadcastFilter>({ linked: 'any' });
  const [audienceId, setAudienceId] = useState('');
  const [siteIds, setSiteIds] = useState<string[]>([]);
  const [exclusions, setExclusions] = useState<Exclusion[]>([]);
  const [conditions, setConditions] = useState<ConditionGroup>(() => ({ kind: 'group', operator: 'and', children: [newCondition()] }));
  const [when, setWhen] = useState<'now' | 'later'>('now');
  const [at, setAt] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [testToken, setTestToken] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

  const templates = useQuery({
    queryKey: ['content-templates', tenantId, environment],
    queryFn: () => fetchContentTemplates(tenantId, environment),
    enabled: Boolean(tenantId),
  });
  const pushTemplates = (templates.data ?? []).filter((t) => t.channel === 'web_push');
  const [templateId, setTemplateId] = useState('');
  const ruleTemplate = pushTemplates.find((t) => t.id === templateId && t.settings?.suppression?.rule_ids?.length);
  const audiences = useQuery({
    queryKey: ['audiences', tenantId, environment],
    queryFn: () => fetchAudiences(tenantId, environment),
    enabled: Boolean(tenantId) && kind === 'audience',
  });
  // Only audiences linked to the Web Push Subscriber schema (D-069).
  const linkedAudiences = useQuery({
    queryKey: ['push-audiences', tenantId, environment],
    queryFn: () => fetchPushAudiences(tenantId, environment),
    enabled: Boolean(tenantId) && kind === 'audience',
  });
  const audienceFields = useQuery({
    queryKey: ['broadcast-customer-fields', tenantId, environment],
    queryFn: () => fetchCustomerFields(tenantId, environment),
    enabled: Boolean(tenantId) && (kind === 'audience' || kind === 'custom'),
    staleTime: 5 * 60_000,
  });

  const subscribers = useQuery({
    queryKey: ['web-push-subscribers', tenantId, environment, 'broadcast-test'],
    queryFn: () => fetchWebPushSubscribers(tenantId, environment),
    enabled: Boolean(tenantId),
  });
  const activeSubs = (subscribers.data ?? []).filter((s) => s.subscriptionStatus === 'active').slice(0, 50);
  const sites = useQuery({
    queryKey: ['web-push-sites', tenantId, environment],
    queryFn: () => fetchPushSites(tenantId, environment),
    enabled: Boolean(tenantId),
  });
  const knownSites = (sites.data ?? []).filter((s) => s.site_id);
  const unknownSiteDevices = (sites.data ?? []).find((s) => !s.site_id)?.devices ?? 0;
  const siteLabel = (id: string) => {
    const s = knownSites.find((x) => x.site_id === id);
    return s ? `${s.name || s.domain || id} (${s.devices})` : id;
  };

  const selectedAudience = (audiences.data ?? []).find((a) => a.id === audienceId);
  const pushAudience = linkedAudiences.data?.find((a) => a.id === audienceId);

  const choice: AudienceChoice = useMemo(
    () => (kind === 'all' ? { kind } : kind === 'filter' ? { kind, filter } : kind === 'custom' ? { kind, conditions } : { kind, audienceId, audienceName: selectedAudience?.name ?? '' }),
    [kind, filter, conditions, audienceId, selectedAudience?.name],
  );
  const effectiveFilter: BroadcastFilter = useMemo(
    () => ({
      ...filterFor(choice),
      ...(siteIds.length ? { sites: siteIds } : {}),
      ...(exclusions.length ? { exclusions: exclusions.map((x) => ({ kind: x.kind, channels: x.channels, window: x.window })) } : {}),
      ...(ruleTemplate ? { template_id: ruleTemplate.id } : {}),
    }),
    [choice, siteIds, exclusions, ruleTemplate],
  );
  const exclusionProblems = targetingProblems(kind === 'custom' ? { kind, conditions, exclusions } : { kind: 'all', exclusions });
  const countReady = (kind !== 'audience' || (Boolean(pushAudience) && !pushAudience?.error)) && exclusionProblems.length === 0;

  const scheduledAt = when === 'later' && at && !Number.isNaN(new Date(at).getTime()) ? new Date(at).toISOString() : null;
  const capDay = scheduledAt ? scheduledAt.slice(0, 10) : null;

  // Debounced live count (cap room is for the day the push goes out).
  const currentKey = JSON.stringify([effectiveFilter, capDay]);
  const [countKey, setCountKey] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setCountKey(currentKey), 350);
    return () => clearTimeout(t);
  }, [currentKey]);
  const count = useQuery({
    queryKey: ['broadcast-count', tenantId, environment, countKey],
    queryFn: () => countAudience(tenantId, environment, effectiveFilter, scheduledAt),
    enabled: Boolean(tenantId) && countReady && countKey !== '',
  });

  const payload = toPushPayload(content);
  // An older database ignores exclusions and conditions: never send as if they had been applied.
  const missingSql = (kind === 'custom' || kind === 'audience') && !count.data?.push_schema ? 'Subscriber audiences and conditions are not switched on for this database yet. Run SQL 176 first'
    : ruleTemplate && count.data?.removed?.length === exclusions.length ? 'The suppression rules of this template are not switched on for this database yet. Run SQL 231 first'
    : count.data && (exclusions.length || ruleTemplate) && count.data.removed?.length !== exclusions.length + (ruleTemplate ? 1 : 0) ? 'Exclusions are not switched on for this database yet. Run SQL 173 first' : '';
  const counted = countReady && countKey === currentKey && !count.isFetching && count.data && !missingSql ? count.data : null;
  const removed = (counted?.removed ?? []).reduce((a, b) => a + b, 0);
  const reach = count.data ? Math.min(count.data.devices - count.data.excluded, count.data.cap_remaining) : 0;
  const problems = [
    !name.trim() && 'Give the campaign a name',
    !payload.title && 'Add a title',
    when === 'later' && (!at || new Date(at).getTime() <= Date.now()) && 'Pick a future date and time',
    kind === 'audience' && !audienceId && 'Pick an audience',
    kind === 'audience' && pushAudience?.error,
    ...exclusionProblems,
    count.data && countKey === currentKey && missingSql,
    offerProblem(offer, payload),
    !offer && hasTokens(payload) && 'Remove personalisation like {{first_name}} (title, text, buttons and links) — one message goes to every subscriber, including anonymous ones. To use names or codes, choose an offer',
    count.data && count.data.devices === 0 && 'Nobody matches this audience yet',
    counted && counted.devices > 0 && reach === 0 && 'Nobody is left to send to after opt-outs, exclusions and the daily limit',
  ].filter(Boolean) as string[];

  const send = useMutation({
    mutationFn: () => sendBroadcast({
      tenantId, environment, clientKey, name: name.trim(), content: payload,
      audience: { ...choice, ...(exclusions.length ? { exclusions: effectiveFilter.exclusions } : {}), ...(siteIds.length ? { sites: siteIds, siteNames: siteIds.map((id) => knownSites.find((x) => x.site_id === id)?.name || id) } : {}) },
      filter: effectiveFilter, scheduledAt, folderPath, offer,
    }),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ['web-push-broadcasts', tenantId, environment] });
      setNotice(r.already_sent ? 'This campaign was already sent.' : r.preparing ? (scheduledAt ? 'Scheduled. The offers are chosen 20 minutes before.' : 'Choosing the offers. Sending starts within a minute.') : `${scheduledAt ? 'Scheduled' : 'Sending'}: ${r.queued} push${r.queued === 1 ? '' : 'es'} queued${r.capped ? `, ${r.capped} held by the daily cap` : ''}.`);
      setTimeout(onDone, 1200);
    },
    onError: (e) => { setConfirming(false); setNotice((e as Error).message); },
  });

  const test = useMutation({
    mutationFn: () => sendTestWebPushNotification({
      title: String(payload.title || 'Test'),
      body: String(payload.body ?? ''),
      iconUrl: payload.icon_url as string | undefined,
      clickUrl: payload.click_url as string | undefined,
      tenantId,
      environment,
      fcmToken: testToken,
    }),
    onSuccess: (r) => setNotice(r.ok ? 'Test sent to that browser.' : r.message),
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-bold text-slate-900">New web push campaign</h3>
          <p className="text-[11px] text-slate-500">Saved in folder: {folderPath === '/' ? 'All (top level)' : folderPath.slice(1)}</p>
        </div>
        <Button variant="ghost" size="sm" onClick={onDone}><X className="mr-1 h-3.5 w-3.5" /> Close</Button>
      </div>

      <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
        <div className="space-y-4">
          <Card className="space-y-3 p-4">
            <label className="block text-xs font-semibold text-slate-700">
              Name (internal)
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder="e.g. Diwali flash sale"
                className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
            </label>
            {pushTemplates.length > 0 && (
              <label className="block text-xs font-semibold text-slate-700">
                Start from a template
                <select className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" defaultValue=""
                  onChange={(e) => {
                    const t = pushTemplates.find((x) => x.id === e.target.value);
                    setTemplateId(t?.id ?? '');
                    if (t) setContent({ ...EMPTY, ...webPushTemplateContent(t) });
                  }}>
                  <option value="">— write it here —</option>
                  {pushTemplates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
                {ruleTemplate && <span className="mt-1 block text-[11px] font-normal text-slate-500">The suppression rules chosen on this template also apply to this campaign.</span>}
              </label>
            )}
            <WebPushComposer content={content} onChange={setContent} />
          </Card>

          <BroadcastOffer tenantId={tenantId} environment={environment} value={offer} onChange={setOffer} payload={payload} filter={effectiveFilter}
            onToken={(t) => setContent((c) => ({ ...c, body: `${c.body ?? ''}${c.body && !/\s$/.test(c.body) ? ' ' : ''}${t}` }))} />

          <Card className="space-y-3 p-4">
            <div className="space-y-1.5">
              <p className="flex items-center gap-1.5 text-xs font-bold text-slate-900"><Globe className="h-3.5 w-3.5" /> Website</p>
              {knownSites.length === 0 ? (
                <p className="text-[11px] text-slate-500">All websites (no websites registered yet).</p>
              ) : (
                <>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button type="button" onClick={() => setSiteIds([])} aria-pressed={siteIds.length === 0}
                      className={`rounded-full border px-2.5 py-1 text-xs font-medium ${siteIds.length === 0 ? 'border-brand-600 bg-brand-50 text-brand-700' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}>
                      All websites
                    </button>
                    <Chips options={knownSites.map((s) => s.site_id as string)} value={siteIds} onChange={setSiteIds}
                      labels={Object.fromEntries(knownSites.map((s) => [s.site_id as string, siteLabel(s.site_id as string)]))} />
                  </div>
                  {siteIds.length > 0 && unknownSiteDevices > 0 && (
                    <p className="text-[11px] text-amber-700">{unknownSiteDevices} subscriber{unknownSiteDevices === 1 ? '' : 's'} haven’t revisited since websites started being recorded, so they are only reached with “All websites”.</p>
                  )}
                </>
              )}
            </div>
            <p className="flex items-center gap-1.5 text-xs font-bold text-slate-900"><Users className="h-3.5 w-3.5" /> Who</p>
            <div className="flex flex-wrap gap-2">
              {([['all', 'All subscribers'], ['filter', 'Filtered'], ['audience', 'Marbee audience'], ['custom', 'Custom condition']] as const).map(([k, label]) => (
                <button key={k} type="button" onClick={() => setKind(k)}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-semibold ${kind === k ? 'border-brand-600 bg-brand-50 text-brand-700' : 'border-slate-200 text-slate-600'}`}>
                  {label}
                </button>
              ))}
            </div>
            {kind === 'custom' && (
              <>
                <Conditions tenantId={tenantId} environment={environment} group={conditions} onChange={setConditions} extraFields={PUSH_FIELDS} who="Subscribers" />
                <p className="text-[11px] text-slate-500">Web Push subscriber fields work for every device. Customer fields match only devices we know belong to a customer.</p>
              </>
            )}
            {kind === 'filter' && (
              <div className="space-y-3 rounded-lg bg-slate-50 p-3">
                <div><p className="mb-1 text-[11px] font-semibold text-slate-500">Browser</p>
                  <Chips options={BROWSERS} value={filter.browsers ?? []} onChange={(v) => setFilter({ ...filter, browsers: v.length ? v : undefined })} /></div>
                <div><p className="mb-1 text-[11px] font-semibold text-slate-500">Device</p>
                  <Chips options={DEVICES} value={filter.devices ?? []} onChange={(v) => setFilter({ ...filter, devices: v.length ? v : undefined })} /></div>
                <div><p className="mb-1 text-[11px] font-semibold text-slate-500">Operating system</p>
                  <Chips options={OSES} value={filter.os ?? []} onChange={(v) => setFilter({ ...filter, os: v.length ? v : undefined })} /></div>
                <div className="grid gap-3 sm:grid-cols-3">
                  <label className="text-[11px] font-semibold text-slate-500">Subscribed in last (days)
                    <input type="number" min={1} max={3650} value={filter.subscribed_within_days ?? ''} className="mt-1 w-full rounded-lg border border-slate-200 px-2 py-1.5 text-sm"
                      onChange={(e) => setFilter({ ...filter, subscribed_within_days: e.target.value ? Number(e.target.value) : undefined })} /></label>
                  <label className="text-[11px] font-semibold text-slate-500">Active in last (days)
                    <input type="number" min={1} max={3650} value={filter.active_within_days ?? ''} className="mt-1 w-full rounded-lg border border-slate-200 px-2 py-1.5 text-sm"
                      onChange={(e) => setFilter({ ...filter, active_within_days: e.target.value ? Number(e.target.value) : undefined })} /></label>
                  <label className="text-[11px] font-semibold text-slate-500">Known customers
                    <select value={filter.linked ?? 'any'} className="mt-1 w-full rounded-lg border border-slate-200 px-2 py-1.5 text-sm"
                      onChange={(e) => setFilter({ ...filter, linked: e.target.value as BroadcastFilter['linked'] })}>
                      <option value="any">Everyone</option>
                      <option value="linked">Known customers only</option>
                      <option value="anonymous">Anonymous visitors only</option>
                    </select></label>
                </div>
              </div>
            )}
            {kind === 'audience' && (
              <div className="space-y-2 rounded-lg bg-slate-50 p-3">
                <select value={audienceId} onChange={(e) => setAudienceId(e.target.value)} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm">
                  <option value="">Pick an audience…</option>
                  {(linkedAudiences.data ?? []).map((a) => <option key={a.id} value={a.id}>{a.name}{a.error ? ' (needs fixing)' : ` (${pushAudienceText(a)})`}</option>)}
                </select>
                {linkedAudiences.error && <p className="text-[11px] text-red-700">{(linkedAudiences.error as Error).message}</p>}
                {linkedAudiences.data === null && <p className="text-[11px] text-amber-700">Subscriber audiences are not switched on for this database yet. Run SQL 176 first.</p>}
                {linkedAudiences.data?.length === 0 && <p className="text-[11px] text-slate-600">No audience is linked to the Web Push Subscriber schema yet. Create one under Audience and pick that schema.</p>}
                {pushAudience?.error && <p className="text-[11px] text-red-700">{pushAudience.error}. Edit this audience's rules to use it.</p>}
                <p className="text-[11px] text-slate-500">Only audiences linked to the Web Push Subscriber schema are listed. A scheduled send uses the audience as it is now.</p>
              </div>
            )}
            <ExclusionEditor value={exclusions} onChange={setExclusions}
              always="Customers who opted out of Web push, or are on the do-not-contact list, are always removed." />
            {exclusionProblems.length > 0 ? <Note>{exclusionProblems[0]} to see how many devices you can reach.</Note>
              : kind === 'audience' && !audienceId ? <Note>Pick an audience to see how many devices you can reach.</Note>
              : count.error ? <Note error>{(count.error as Error).message}</Note>
              : !counted ? <Note>{!missingSql || countKey !== currentKey || count.isFetching ? 'Counting…' : `${missingSql}.`}</Note>
              : (
                <WaterfallTable total={counted.devices + removed} unit="Devices left" finalLabel="Targetable devices"
                  start={kind === 'audience' ? 'Subscribed devices in this audience' : kind === 'filter' ? 'Subscribed devices matching your filters' : kind === 'custom' ? 'Subscribed devices matching your conditions' : 'All subscribed devices'}
                  steps={[
                    { label: 'Opted out of Web push, or on the do-not-contact list', removed: counted.excluded },
                    ...exclusions.map((x, i) => ({ label: describeExclusion(x, channelLabel), removed: counted.removed?.[i] ?? 0 })),
                    ...(ruleTemplate ? [{ label: `Suppression rules of the template “${ruleTemplate.name}”`, removed: counted.removed?.[exclusions.length] ?? 0 }] : []),
                    ...(counted.devices - counted.excluded > counted.cap_remaining
                      ? [{ label: `Over the daily limit (${counted.cap_remaining.toLocaleString('en-IN')} left ${scheduledAt ? 'on that day' : 'today'})`, removed: counted.devices - counted.excluded - counted.cap_remaining }] : []),
                  ]}
                  note={`${(counted.linked - counted.excluded).toLocaleString('en-IN')} of these devices belong to known customers and ${counted.anonymous.toLocaleString('en-IN')} are anonymous. Each device is counted at the first step that removes it.`} />
              )}
            <PlainSummary
              targeting={`${kind === 'all' ? 'Everyone who subscribed to web push'
                : kind === 'audience' ? (selectedAudience ? `Subscribers in the audience “${selectedAudience.name}”` : 'No audience picked yet')
                : kind === 'custom' ? describeConditions(conditions, [...PUSH_FIELDS, ...(audienceFields.data ?? [])]).replace(/^Customers where/, 'Subscribers where').replace(/\.$/, '')
                : describePushFilter(filter)}${siteIds.length ? `, on the website ${siteIds.map((id) => knownSites.find((x) => x.site_id === id)?.name || id).join(' OR ')}` : ''}.${kind === 'audience' && selectedAudience && !audienceFields.isLoading ? ` Its rules: ${describeAudienceRules(selectedAudience, audienceFields.data ?? [])}.` : ''}`}
              excluding={['Customers who opted out of Web push, or are on the do-not-contact list', ...exclusions.map((x) => excludedPeople(x, channelLabel)), ...(ruleTemplate ? [`Customers matching the suppression rules of the template “${ruleTemplate.name}”`] : [])]}
              final={exclusionProblems.length ? `${exclusionProblems[0]} to see the number.` : kind === 'audience' && !audienceId ? 'Pick an audience to see the number.'
                : counted ? `${reach.toLocaleString('en-IN')} device${reach === 1 ? '' : 's'} out of ${(counted.devices + removed).toLocaleString('en-IN')}.${scheduledAt && exclusions.length ? ' Exclusions are applied when you schedule, not again at the send time.' : ''}`
                : count.error || (missingSql && countKey === currentKey && !count.isFetching) ? 'Not available.' : 'Counting…'} />
          </Card>

          <Card className="space-y-3 p-4">
            <p className="flex items-center gap-1.5 text-xs font-bold text-slate-900"><CalendarClock className="h-3.5 w-3.5" /> When</p>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={() => setWhen('now')} className={`rounded-lg border px-3 py-1.5 text-xs font-semibold ${when === 'now' ? 'border-brand-600 bg-brand-50 text-brand-700' : 'border-slate-200 text-slate-600'}`}>Send now</button>
              <button type="button" onClick={() => setWhen('later')} className={`rounded-lg border px-3 py-1.5 text-xs font-semibold ${when === 'later' ? 'border-brand-600 bg-brand-50 text-brand-700' : 'border-slate-200 text-slate-600'}`}>Schedule</button>
              {when === 'later' && (
                <input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} className="rounded-lg border border-slate-200 px-2 py-1.5 text-sm" />
              )}
            </div>
          </Card>
        </div>

        <div className="space-y-3">
          <Card className="p-4">
            <p className="mb-2 text-xs font-bold text-slate-900">Preview</p>
            <WebPushPreview content={content} />
          </Card>
          <Card className="space-y-2 p-4">
            <p className="text-xs font-bold text-slate-900">Send a test</p>
            <select value={testToken} onChange={(e) => setTestToken(e.target.value)} className="w-full rounded-lg border border-slate-200 px-2 py-1.5 text-xs">
              <option value="">Pick a subscribed browser…</option>
              {activeSubs.map((s) => (
                <option key={s.id} value={s.fcmToken}>{s.browser} · {s.os} · {new Date(s.lastSeen).toLocaleDateString()}</option>
              ))}
            </select>
            <Button variant="secondary" size="sm" className="w-full" disabled={!testToken || !payload.title || test.isPending} onClick={() => test.mutate()}>
              <Send className="mr-1.5 h-3.5 w-3.5" /> Send test
            </Button>
          </Card>
          {notice && <p className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700" role="status">{notice}</p>}
          {problems.length > 0 && <ul className="list-disc pl-5 text-[11px] text-slate-500">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
          {!confirming ? (
            <Button className="w-full" disabled={problems.length > 0 || !counted || reach === 0} onClick={() => setConfirming(true)}>
              <Megaphone className="mr-1.5 h-4 w-4" /> {when === 'later' ? 'Schedule campaign' : 'Send campaign'}
            </Button>
          ) : (
            <Card className="space-y-2 border-brand-200 p-3">
              <p className="text-xs text-slate-800">
                {when === 'later' ? 'Schedule' : 'Send'} <strong>{payload.title as string}</strong> to <strong>{reach.toLocaleString()}</strong> device{reach === 1 ? '' : 's'}
                {scheduledAt ? ` on ${new Date(scheduledAt).toLocaleString()}` : ' now'}?
                {offer && (offer.without_offer === 'skip' ? ' Only customers who get an offer receive it, so the number will be lower.' : ' Customers without an offer get the other message.')}
              </p>
              <div className="flex gap-2">
                <Button size="sm" className="flex-1" disabled={send.isPending || problems.length > 0 || !counted || reach === 0} onClick={() => send.mutate()}>{send.isPending ? 'Sending…' : 'Yes, send'}</Button>
                <Button size="sm" variant="secondary" onClick={() => setConfirming(false)}>Back</Button>
              </div>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
