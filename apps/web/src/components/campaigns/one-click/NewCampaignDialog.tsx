// New campaign popup: pick the channel and the folder it is saved in, then the composer opens.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AppWindow, BellRing, FolderPlus, Mail, MessageCircle, MessageSquare, MessagesSquare, Smartphone, X } from 'lucide-react';
import { Button } from '@/components/ui';
import { cn } from '@/lib/utils';
import type { OneClickChannel } from '@/lib/one-click-campaigns';
import { buildCampaignFolderTree, fetchCampaignFolders, saveCampaignFolder, type CampaignFolderNode } from '@/lib/web-push-broadcasts';

const CHANNELS: { key: OneClickChannel; label: string; icon: typeof Mail; ready: boolean }[] = [
  { key: 'web_push', label: 'Web Push', icon: BellRing, ready: true },
  { key: 'email', label: 'Email', icon: Mail, ready: false },
  { key: 'whatsapp', label: 'WhatsApp', icon: MessageCircle, ready: false },
  { key: 'sms', label: 'SMS', icon: MessageSquare, ready: false },
  { key: 'rcs', label: 'RCS', icon: MessagesSquare, ready: false },
];
const SOON = [
  { label: 'App Push', icon: Smartphone },
  { label: 'In-App', icon: AppWindow },
];

const flatten = (n: CampaignFolderNode, depth = 0): { path: string; label: string }[] => [
  { path: n.path, label: n.path === '/' ? 'All (top level)' : `${'\u00a0\u00a0\u00a0'.repeat(depth)}${n.name}` },
  ...n.children.flatMap((c) => flatten(c, depth + 1)),
];

export function NewCampaignDialog({ tenantId, environment, initialFolder, onClose, onCreate }: {
  tenantId: string; environment: string; initialFolder: string; onClose: () => void; onCreate: (channel: OneClickChannel, folder: string) => void;
}) {
  const qc = useQueryClient();
  const [channel, setChannel] = useState<OneClickChannel | null>(null);
  const [folder, setFolder] = useState(initialFolder);
  const [newFolder, setNewFolder] = useState<string | null>(null);

  const foldersKey = ['web-push-campaign-folders', tenantId, environment];
  const folders = useQuery({ queryKey: foldersKey, queryFn: () => fetchCampaignFolders(tenantId, environment) });
  const options = useMemo(
    () => flatten(buildCampaignFolderTree(folders.data ?? [], folder === '/' ? [] : [{ folder_path: folder }])),
    [folders.data, folder],
  );
  const create = useMutation({
    mutationFn: (name: string) => saveCampaignFolder(tenantId, environment, 'create', folder, name),
    onSuccess: (path) => { setFolder(path); setNewFolder(null); void qc.invalidateQueries({ queryKey: foldersKey }); },
  });

  // Focus the popup, not a channel: a focus ring on the first one looks like a selection.
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => { dialog.current?.focus(); }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button type="button" className="absolute inset-0 bg-slate-900/50 backdrop-blur-sm" aria-label="Close" onClick={onClose} />
      <div ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="new-campaign-title"
        className="relative max-h-full w-full max-w-xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl outline-none">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 id="new-campaign-title" className="text-lg font-bold text-slate-900">New campaign</h3>
            <p className="text-sm text-slate-500">Choose the channel and where to save it.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600">
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="mt-5 text-xs font-semibold text-slate-700">Channel</p>
        <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {CHANNELS.map((c) => (
            <button key={c.key} type="button" aria-pressed={channel === c.key} onClick={() => setChannel(c.key)}
              className={cn('rounded-xl border p-3 text-left',
                channel === c.key ? 'border-brand-600 bg-brand-50 ring-1 ring-brand-600' : 'border-slate-200 hover:bg-slate-50')}>
              <c.icon className={cn('h-5 w-5', channel === c.key ? 'text-brand-700' : 'text-slate-500')} aria-hidden />
              <span className="mt-2 block text-sm font-semibold text-slate-900">{c.label}</span>
              <span className={cn('text-[11px] font-medium', c.ready ? 'text-emerald-700' : 'text-amber-700')}>{c.ready ? 'Ready to send' : 'Draft only'}</span>
            </button>
          ))}
          {SOON.map((c) => (
            <div key={c.label} aria-disabled="true" className="rounded-xl border border-dashed border-slate-200 bg-slate-50 p-3">
              <c.icon className="h-5 w-5 text-slate-400" aria-hidden />
              <span className="mt-2 block text-sm font-semibold text-slate-500">{c.label}</span>
              <span className="text-[11px] font-medium text-slate-500">Coming soon</span>
            </div>
          ))}
        </div>

        <label className="mt-5 block text-xs font-semibold text-slate-700" htmlFor="new-campaign-folder">Save in folder</label>
        <div className="mt-2 flex gap-2">
          <select id="new-campaign-folder" value={folder} onChange={(e) => setFolder(e.target.value)}
            className="min-w-0 flex-1 rounded-lg border border-slate-200 px-3 py-2 text-sm">
            {options.map((o) => <option key={o.path} value={o.path}>{o.label}</option>)}
          </select>
          {newFolder === null && (
            <Button variant="secondary" size="sm" onClick={() => { create.reset(); setNewFolder(''); }}>
              <FolderPlus className="mr-1.5 h-3.5 w-3.5" /> New folder
            </Button>
          )}
        </div>
        {newFolder !== null && (
          <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (newFolder.trim()) create.mutate(newFolder); }}>
            <input autoFocus maxLength={60} value={newFolder} onChange={(e) => setNewFolder(e.target.value)} aria-label="New folder name"
              placeholder={`New folder in ${folder === '/' ? 'All' : folder.slice(1)}`} className="min-w-0 flex-1 rounded-lg border border-slate-200 px-3 py-1.5 text-sm" />
            <Button size="sm" type="submit" disabled={!newFolder.trim() || create.isPending}>Add</Button>
            <Button size="sm" variant="ghost" onClick={() => setNewFolder(null)}>Cancel</Button>
          </form>
        )}
        {(create.error || folders.error) && <p role="alert" className="mt-2 text-xs text-red-700">{((create.error ?? folders.error) as Error).message}</p>}

        <div className="mt-6 flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button disabled={!channel} onClick={() => channel && onCreate(channel, folder)}>Continue</Button>
        </div>
      </div>
    </div>
  );
}
