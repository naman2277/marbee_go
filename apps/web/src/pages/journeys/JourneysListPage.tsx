import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Copy, ExternalLink, GripVertical, MoreHorizontal, Pause, Pencil, Play, Plus, Search, Trash2, Workflow, X } from 'lucide-react';
import { Button, Card } from '@/components/ui';
import { JourneyFolderSidebar } from '@/components/journeys/JourneyFolderSidebar';
import { JourneyLibraryToolbar } from '@/components/journeys/JourneyLibraryToolbar';
import { RenameModal } from '@/components/journeys/RenameModal';
import { CreateFolderModal } from '@/components/assets/CreateFolderModal';
import { AskDialog, StopDialog } from '@/components/journeys/studio/Dialogs';
import { StateBadge } from '@/components/journeys/studio/JourneyStudio';
import { useAuth } from '@/contexts/AuthContext';
import { compactNumber, formatDate } from '@/lib/campaigns';
import { buildJourneyFolderTree, folderNameFromPath, joinFolderPath, JOURNEY_DRAG_MIME, journeysInFolder, normalizeFolderPath, parentFolderPath, ROOT_FOLDER_LABEL } from '@/lib/journey-folders';
import { createJourney, createJourneyFolder, deleteJourney, deleteJourneyFolder, duplicateJourney, fetchJourneyFolders, fetchJourneys, journeyType, moveJourneyToFolder, renameJourneyFolder, type JourneyRow } from '@/lib/journeys';
import { fetchJourneyListStats, isRunning, setJourneyState, STATE_META, when, type JourneyListStat, type JourneyState, type JourneyStats, type StateAction } from '@/lib/journey-engine';

type Row = { j: JourneyRow; s: JourneyListStat | null; state: JourneyState };
type Col = 'name' | 'state' | 'entered' | 'inside' | 'messages' | 'failed' | 'next' | 'updated';
const COLS: { id: Col; label: string; right?: boolean }[] = [
  { id: 'name', label: 'Journey' }, { id: 'state', label: 'Status' }, { id: 'entered', label: 'Entered', right: true }, { id: 'inside', label: 'Inside now', right: true },
  { id: 'messages', label: 'Messages', right: true }, { id: 'failed', label: 'Failed', right: true }, { id: 'next', label: 'Next entry' }, { id: 'updated', label: 'Last updated' },
];
const PAGE = 20;
const must = (r: { error?: string }) => { if (r.error) throw new Error(r.error); };

export function JourneysListPage() {
  const { tenantId, environment, hasPermission } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const canWrite = hasPermission('journeys.write'), canPublish = hasPermission('journeys.publish');
  const [folder, setFolder] = useState('/');
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<JourneyState | 'all'>('all');
  const [dropFolder, setDropFolder] = useState(false);
  const [stopping, setStopping] = useState<Row | null>(null);
  const [sort, setSort] = useState<{ col: Col; asc: boolean }>({ col: 'updated', asc: false });
  const [page, setPage] = useState(1);
  const [menu, setMenu] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [dialog, setDialog] = useState<null | { kind: 'create' } | { kind: 'delete'; row: Row } | { kind: 'folder' } | { kind: 'renameFolder'; path: string }>(null);
  const [name, setName] = useState('');
  const [dialogError, setDialogError] = useState('');
  const [drag, setDrag] = useState<string | null>(null);
  const [drop, setDrop] = useState<string | null>(null);
  useEffect(() => setPage(1), [folder, search, filter]);

  const journeysQ = useQuery({ queryKey: ['journeys', tenantId, environment], queryFn: () => fetchJourneys(tenantId, environment) });
  const foldersQ = useQuery({ queryKey: ['journey-folders', tenantId, environment], queryFn: () => fetchJourneyFolders(tenantId, environment) });
  const statsQ = useQuery({ queryKey: ['journey-list-stats', tenantId, environment], queryFn: () => fetchJourneyListStats(tenantId, environment), refetchInterval: 30_000, retry: false });
  const journeys = useMemo(() => (journeysQ.data ?? []).filter((j) => journeyType(j) === 'flow'), [journeysQ.data]);
  const rows = useMemo<Row[]>(() => {
    const by = new Map((statsQ.data ?? []).map((s) => [s.journey_id, s]));
    return journeys.map((j) => ({ j, s: by.get(j.id) ?? null, state: by.get(j.id)?.state ?? 'draft' }));
  }, [journeys, statsQ.data]);

  const refresh = () => ['journeys', 'journey-folders', 'journey-list-stats'].forEach((k) => void qc.invalidateQueries({ queryKey: [k] }));
  const act = useMutation({ mutationFn: (fn: () => Promise<unknown>) => fn(), onSuccess: refresh, onError: (e: Error) => setError(e.message) });
  const submit = useMutation({
    mutationFn: async () => {
      if (dialog?.kind === 'create') return (await createJourney({ tenantId, environment, name, type: 'flow', folderPath: folder })).id;
      if (dialog?.kind === 'folder') must(await createJourneyFolder(tenantId, environment, folder, name));
      if (dialog?.kind === 'renameFolder') { must(await renameJourneyFolder(tenantId, environment, dialog.path, name)); if (normalizeFolderPath(folder) === normalizeFolderPath(dialog.path)) setFolder(normalizeFolderPath(joinFolderPath(parentFolderPath(dialog.path), name))); }
      if (dialog?.kind === 'delete') must(await deleteJourney(dialog.row.j.id, tenantId, environment, dialog.row.j.name));
      return null;
    },
    onSuccess: (id) => { setDialog(null); refresh(); if (id) navigate(`/journeys/${id}/canvas`); },
    onError: (e: Error) => setDialogError(e.message),
  });
  const open = (d: NonNullable<typeof dialog>, n = '') => { setMenu(null); setName(n); setDialogError(''); setDialog(d); };

  const inFolder = useMemo(() => new Set(journeysInFolder(journeys, folder).map((j) => j.id)), [journeys, folder]);
  const isRoot = normalizeFolderPath(folder) === '/';
  const q = search.trim().toLowerCase();
  const value = (r: Row): string | number => ({ name: r.j.name.toLowerCase(), state: STATE_META[r.state].label, entered: r.s?.entered ?? 0, inside: r.s?.inside ?? 0, messages: r.s?.messages ?? 0, failed: r.s?.failed ?? 0, next: r.s?.next_entry_at ?? '', updated: r.j.updated_at ?? '' })[sort.col];
  const shown = rows.filter((r) => (q ? `${r.j.name} ${r.j.description ?? ''}`.toLowerCase().includes(q) : isRoot || inFolder.has(r.j.id)) && (filter === 'all' || r.state === filter))
    .sort((a, b) => { const x = value(a), y = value(b); return (x < y ? -1 : x > y ? 1 : 0) * (sort.asc ? 1 : -1); });
  const pages = Math.max(1, Math.ceil(shown.length / PAGE));
  const at = Math.min(page, pages);
  const tree = useMemo(() => buildJourneyFolderTree(journeys, foldersQ.data ?? []), [journeys, foldersQ.data]);
  const label = isRoot ? ROOT_FOLDER_LABEL : folderNameFromPath(folder);
  const loadError = (journeysQ.error ?? statsQ.error) as Error | null;
  const item = 'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-slate-700 hover:bg-slate-50';

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-extrabold tracking-tight text-slate-900">Journeys<span className="rounded-full border border-indigo-200/60 bg-indigo-50 px-2.5 py-0.5 text-xs font-semibold text-indigo-700">{journeys.length}</span></h1>
          <p className="mt-1 max-w-2xl text-xs text-slate-500 sm:text-sm">Each customer enters on their own and follows their own path, day and night.</p>
        </div>
        {canWrite && <Button onClick={() => open({ kind: 'create' })} className="bg-gradient-to-r from-indigo-600 via-purple-600 to-indigo-700 text-white shadow-md hover:shadow-indigo-500/20"><Plus className="mr-1.5 h-4 w-4" />Create Journey</Button>}
      </div>
      {(error || loadError) && (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-xs font-medium text-red-700">
          <span className="flex items-center gap-2"><AlertTriangle className="h-4 w-4 shrink-0" />{error || loadError?.message}</span>
          {error ? <button type="button" aria-label="Dismiss" onClick={() => setError('')}><X className="h-3.5 w-3.5" /></button> : <button type="button" className="font-semibold underline" onClick={refresh}>Try again</button>}
        </div>
      )}
      <Card className="overflow-hidden p-0">
        <div className="flex flex-col lg:flex-row">
          <JourneyFolderSidebar tree={tree} currentPath={folder} dropTarget={drop} dragging={drag !== null} onDragOver={setDrop} onSelect={(p) => { setFolder(p); setSearch(''); }}
            onDrop={(path, id) => { setDrag(null); setDrop(null); act.mutate(async () => must(await moveJourneyToFolder(id, path))); }} />
          <div className="min-w-0 flex-1">
            <JourneyLibraryToolbar canEdit={canWrite} currentFolder={folder} folderLabel={label} folderTitle={isRoot ? 'All journeys' : label} itemCount={shown.length} onNavigateFolder={setFolder} onNewFolder={() => open({ kind: 'folder' })} canDeleteFolder={!isRoot}
              onRenameFolder={isRoot ? undefined : () => open({ kind: 'renameFolder', path: folder }, label)}
              onDeleteFolder={() => setDropFolder(true)} />
            <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-4 py-3 sm:px-5">
              <div className="relative min-w-[220px] flex-1">
                <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input aria-label="Search journeys" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name or description" className="w-full rounded-lg border border-slate-200 bg-slate-50/50 py-1.5 pl-9 pr-3 text-sm focus:border-indigo-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-100" />
              </div>
              <select aria-label="Status" value={filter} onChange={(e) => setFilter(e.target.value as JourneyState | 'all')} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 focus:border-indigo-400 focus:outline-none">
                <option value="all">All statuses</option>
                {(Object.keys(STATE_META) as JourneyState[]).map((s) => <option key={s} value={s}>{STATE_META[s].label} ({rows.filter((r) => r.state === s).length})</option>)}
              </select>
            </div>
            <div className="overflow-x-auto pb-24">
              <table className="w-full min-w-[860px] text-sm">
                <thead><tr className="border-b border-slate-100 bg-slate-50/70 text-left text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  {COLS.map((c) => <th key={c.id} aria-sort={sort.col === c.id ? (sort.asc ? 'ascending' : 'descending') : undefined} className={`whitespace-nowrap px-3 py-2.5 first:pl-5 ${c.right ? 'text-right' : ''}`}><button type="button" onClick={() => setSort((s) => ({ col: c.id, asc: s.col === c.id ? !s.asc : c.id === 'name' }))} className={`inline-flex items-center gap-1 hover:text-slate-800 ${sort.col === c.id ? 'text-indigo-700' : ''}`}>{c.label}{sort.col === c.id && (sort.asc ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />)}</button></th>)}
                  <th className="w-12 px-3 py-2.5 pr-5 text-right">Action</th>
                </tr></thead>
                <tbody className="divide-y divide-slate-100">
                  {journeysQ.isLoading ? <tr><td colSpan={9} className="py-14 text-center text-sm text-slate-500">Loading journeys…</td></tr>
                    : shown.length === 0 ? (
                      <tr><td colSpan={9} className="py-14 text-center"><Workflow className="mx-auto h-8 w-8 text-slate-300" /><p className="mt-2 text-sm font-semibold text-slate-700">No journeys {q || filter !== 'all' ? 'found' : 'here yet'}</p><p className="mt-1 text-xs text-slate-500">{q || filter !== 'all' ? 'Try another search or status.' : 'Create a journey, draw the steps, test it and publish.'}</p></td></tr>
                    ) : shown.slice((at - 1) * PAGE, at * PAGE).map((r) => (
                      <tr key={r.j.id} draggable={canWrite} onDragStart={(e) => { e.dataTransfer.setData(JOURNEY_DRAG_MIME, r.j.id); e.dataTransfer.setData('text/plain', r.j.id); setDrag(r.j.id); }} onDragEnd={() => { setDrag(null); setDrop(null); }} onClick={() => navigate(`/journeys/${r.j.id}`)} className={`group cursor-pointer hover:bg-indigo-50/40 ${drag === r.j.id ? 'opacity-40' : ''}`}>
                        <td className="px-3 py-2.5 pl-5"><div className="flex items-center gap-2"><GripVertical className="h-3.5 w-3.5 shrink-0 text-slate-300 opacity-0 group-hover:opacity-100" /><div className="min-w-0 max-w-[280px]"><Link to={`/journeys/${r.j.id}`} onClick={(e) => e.stopPropagation()} className="block truncate text-sm font-semibold text-slate-900 hover:text-indigo-700">{r.j.name}</Link><p className="truncate text-[11px] text-slate-500">{r.s ? `Version ${r.s.version_no}` : 'Not published'}{r.j.description ? `. ${r.j.description}` : ''}</p></div></div></td>
                        <td className="px-3 py-2.5"><StateBadge state={r.state} size="sm" />{r.s?.last_error && <AlertTriangle aria-label={r.s.last_error} className="ml-1.5 inline h-3.5 w-3.5 text-amber-600" />}</td>
                        {(['entered', 'inside', 'messages', 'failed'] as const).map((k) => <td key={k} className={`px-3 py-2.5 text-right tabular-nums ${k === 'failed' && r.s?.failed ? 'font-semibold text-red-700' : 'text-slate-700'}`}>{r.s ? compactNumber(r.s[k]) : '—'}</td>)}
                        <td className="whitespace-nowrap px-3 py-2.5 text-xs text-slate-600">{r.state === 'live' ? when(r.s?.next_entry_at) : '—'}</td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-xs text-slate-600">{formatDate(r.j.updated_at)}</td>
                        <td className="relative px-3 py-2.5 pr-5 text-right" onClick={(e) => e.stopPropagation()}>
                          <button type="button" aria-label={`Actions for ${r.j.name}`} aria-haspopup="menu" onClick={() => setMenu(menu === r.j.id ? null : r.j.id)} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"><MoreHorizontal className="h-4 w-4" /></button>
                          {menu === r.j.id && <><div className="fixed inset-0 z-30" onClick={() => setMenu(null)} /><div role="menu" className="absolute right-5 top-9 z-40 w-44 rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl">
                            <button role="menuitem" type="button" className={item} onClick={() => navigate(`/journeys/${r.j.id}`)}><ExternalLink className="h-3.5 w-3.5" />Results</button>
                            <button role="menuitem" type="button" className={item} onClick={() => navigate(`/journeys/${r.j.id}/canvas`)}><Pencil className="h-3.5 w-3.5" />Open canvas</button>
                            {canPublish && isRunning(r.state) && <button role="menuitem" type="button" className={item} onClick={() => { setMenu(null); const a: StateAction = r.state === 'paused' ? 'resume' : 'pause'; act.mutate(() => setJourneyState(r.j.id, a)); }}>{r.state === 'paused' ? <><Play className="h-3.5 w-3.5" />Resume</> : <><Pause className="h-3.5 w-3.5" />Pause</>}</button>}
                            {canPublish && isRunning(r.state) && <button role="menuitem" type="button" className={item} onClick={() => { setMenu(null); setStopping(r); }}><X className="h-3.5 w-3.5" />Stop…</button>}
                            {canWrite && <button role="menuitem" type="button" className={item} onClick={() => { setMenu(null); act.mutate(() => duplicateJourney(r.j, tenantId, environment)); }}><Copy className="h-3.5 w-3.5" />Duplicate</button>}
                            {canWrite && <button role="menuitem" type="button" className={`${item} !text-red-600`} onClick={() => open({ kind: 'delete', row: r })}><Trash2 className="h-3.5 w-3.5" />Delete</button>}
                          </div></>}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
            {shown.length > PAGE && <div className="flex items-center justify-end gap-1 border-t border-slate-100 px-5 py-2.5 text-xs text-slate-500"><button type="button" aria-label="Previous page" disabled={at <= 1} onClick={() => setPage(at - 1)} className="rounded-md p-1 hover:bg-slate-100 disabled:opacity-30"><ChevronLeft className="h-4 w-4" /></button>{at} / {pages}<button type="button" aria-label="Next page" disabled={at >= pages} onClick={() => setPage(at + 1)} className="rounded-md p-1 hover:bg-slate-100 disabled:opacity-30"><ChevronRight className="h-4 w-4" /></button></div>}
          </div>
        </div>
      </Card>

      {stopping && <StopDialog name={stopping.j.name} stats={{ state: stopping.state, totals: { inside: stopping.s?.inside ?? 0 } } as JourneyStats} onClose={() => setStopping(null)}
        onStop={async (a) => { await setJourneyState(stopping.j.id, a); await qc.invalidateQueries(); }} />}
      {dropFolder && <AskDialog title={`Delete folder "${label}"?`} confirm="Delete folder" danger onClose={() => setDropFolder(false)} onConfirm={() => { setDropFolder(false); act.mutate(async () => { must(await deleteJourneyFolder(tenantId, environment, folder)); setFolder(parentFolderPath(folder)); }); }}><p>Journeys inside move to the parent folder.</p></AskDialog>}
      {dialog?.kind === 'create' && <RenameModal title="Create journey" subtitle="You draw the steps next. Nothing runs until you publish." name={name} onNameChange={setName} onSubmit={() => submit.mutate()} onClose={() => setDialog(null)} loading={submit.isPending} error={dialogError} placeholder="e.g. Welcome new customers" />}
      {dialog?.kind === 'renameFolder' && <RenameModal title="Rename folder" subtitle={label} name={name} onNameChange={setName} onSubmit={() => submit.mutate()} onClose={() => setDialog(null)} loading={submit.isPending} error={dialogError} placeholder="Folder name" />}
      {dialog?.kind === 'folder' && <CreateFolderModal parentPath={folder} name={name} onNameChange={setName} onSubmit={() => submit.mutate()} onClose={() => setDialog(null)} loading={submit.isPending} error={dialogError} />}
      {dialog?.kind === 'delete' && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4" onKeyDown={(e) => e.key === 'Escape' && setDialog(null)}>
          <div role="alertdialog" aria-modal="true" aria-labelledby="delete-journey" className="w-full max-w-md space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
            <h3 id="delete-journey" className="text-base font-bold text-slate-900">Delete "{dialog.row.j.name}"?</h3>
            <p className="text-sm text-slate-600">{isRunning(dialog.row.state) ? 'This journey is running. Stop it first, then delete it.' : 'The drawing, its results and the path of everybody who was in it are deleted. This cannot be undone.'}</p>
            {dialogError && <p role="alert" className="text-xs text-red-700">{dialogError}</p>}
            <div className="flex justify-end gap-2 border-t border-slate-100 pt-3"><Button autoFocus variant="ghost" onClick={() => setDialog(null)} className="text-xs">Cancel</Button><Button variant="danger" disabled={submit.isPending || isRunning(dialog.row.state)} onClick={() => submit.mutate()} className="text-xs font-semibold">{submit.isPending ? 'Deleting…' : 'Delete journey'}</Button></div>
          </div>
        </div>
      )}
    </div>
  );
}
