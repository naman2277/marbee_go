import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Code2, Eye, LayoutTemplate, Loader2, Monitor, MoreHorizontal, Pencil, PowerOff, Redo2, Smartphone, Tablet, Undo2, ZoomIn, ZoomOut } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Badge, Button } from '@/components/ui';

export type Device = 'desktop' | 'tablet' | 'mobile';
export type StudioView = 'build' | 'settings' | 'share' | 'responses';
const VIEWS: Array<{ id: StudioView; label: string }> = [{ id: 'build', label: 'Build' }, { id: 'settings', label: 'Settings' }, { id: 'share', label: 'Share' }, { id: 'responses', label: 'Responses' }];
const DEVICES: Array<{ key: Device; icon: typeof Monitor; label: string }> = [{ key: 'desktop', icon: Monitor, label: 'Computer' }, { key: 'tablet', icon: Tablet, label: 'Tablet' }, { key: 'mobile', icon: Smartphone, label: 'Phone' }];

type Props = {
  name: string; status: 'draft' | 'published'; liveVersion?: number; view: StudioView; onViewChange: (v: StudioView) => void;
  device: Device; onDeviceChange: (d: Device) => void; zoom: number; onZoomChange: (z: number) => void; previewing: boolean; onPreviewToggle: () => void;
  canUndo: boolean; canRedo: boolean; onUndo: () => void; onRedo: () => void;
  /** Undefined: the view cannot be changed here. */
  code: boolean; onCodeChange: (code: boolean) => void;
  onSave: () => void; onPublish: () => void; onOffline: () => void; onRename: (name: string) => void;
  busy: 'save' | 'publish' | 'offline' | null; dirty: boolean; canEdit: boolean; backTo?: string; problems: number;
};
const icon = 'flex h-9 w-9 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 disabled:opacity-35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500';

export function StudioTopBar(p: Props) {
  const [editing, setEditing] = useState(false), [draft, setDraft] = useState(p.name), [menu, setMenu] = useState(false), box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const off = (e: MouseEvent | KeyboardEvent) => { if (e instanceof KeyboardEvent ? e.key === 'Escape' : !box.current?.contains(e.target as Node)) setMenu(false); };
    window.addEventListener('mousedown', off); window.addEventListener('keydown', off);
    return () => { window.removeEventListener('mousedown', off); window.removeEventListener('keydown', off); };
  }, [menu]);
  const commit = () => { const n = draft.trim(); if (n && n !== p.name) p.onRename(n); setEditing(false); };
  const leave = (e: React.MouseEvent) => { if (p.dirty && !window.confirm('Leave without saving your changes?')) e.preventDefault(); };
  const live = p.status === 'published', building = p.view === 'build';
  return (
    <header className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-slate-200 bg-white px-3 py-2">
      <Link to={p.backTo ?? '/content/forms'} onClick={leave} aria-label="Back to forms" title="Back to forms" className={icon}><ArrowLeft className="h-4 w-4" /></Link>
      {editing ? (
        <input aria-label="Form name" value={draft} maxLength={120} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') commit(); if (e.key === 'Escape') setEditing(false); }} autoFocus className="w-56 rounded border border-brand-500 px-2 py-1 text-sm font-semibold text-slate-900 focus:outline-none" />
      ) : (
        <button type="button" disabled={!p.canEdit} onClick={() => { setDraft(p.name); setEditing(true); }} className="group flex min-w-0 max-w-[240px] items-center gap-1.5 rounded px-1 text-sm font-semibold text-slate-900" title={p.canEdit ? 'Rename' : p.name}><span className="truncate">{p.name}</span>{p.canEdit && <Pencil className="h-3 w-3 shrink-0 text-slate-400 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100" />}</button>
      )}
      <Badge variant={live ? 'success' : 'warning'}>{live ? `Live v${p.liveVersion || 1}` : 'Draft'}</Badge>
      <nav aria-label="Form" className="order-last flex w-full gap-1 overflow-x-auto md:order-none md:mx-auto md:w-auto">
        {VIEWS.map((v) => <button key={v.id} type="button" aria-current={p.view === v.id ? 'page' : undefined} onClick={() => p.onViewChange(v.id)} className={`rounded-lg px-3 py-1.5 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${p.view === v.id ? 'bg-brand-50 text-brand-700' : 'text-slate-600 hover:bg-slate-100'}`}>{v.label}</button>)}
      </nav>
      {building && !p.previewing && (
        <div role="group" aria-label="Edit as" className="flex rounded-lg border border-slate-200 bg-slate-50 p-0.5">
          {[false, true].map((c) => <button key={String(c)} type="button" aria-pressed={p.code === c} onClick={() => { if (p.code !== c) p.onCodeChange(c); }} className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${p.code === c ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'}`}>{c ? <Code2 className="h-3.5 w-3.5" aria-hidden /> : <LayoutTemplate className="h-3.5 w-3.5" aria-hidden />}{c ? 'HTML' : 'Visual'}</button>)}
        </div>
      )}
      {building && (
        <div className="hidden items-center gap-1 lg:flex">
          <button type="button" onClick={p.onUndo} disabled={!p.canUndo} aria-label="Undo" title="Undo (Ctrl+Z)" className={icon}><Undo2 className="h-4 w-4" /></button>
          <button type="button" onClick={p.onRedo} disabled={!p.canRedo} aria-label="Redo" title="Redo (Ctrl+Y)" className={icon}><Redo2 className="h-4 w-4" /></button>
          <div role="group" aria-label="Screen size" className="flex rounded-lg border border-slate-200 bg-slate-50 p-0.5">
            {DEVICES.map(({ key, icon: I, label }) => <button key={key} type="button" aria-pressed={p.device === key} aria-label={label} title={label} onClick={() => p.onDeviceChange(key)} className={`rounded-md p-1.5 ${p.device === key ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-500 hover:text-slate-800'}`}><I className="h-3.5 w-3.5" /></button>)}
          </div>
          <div className="hidden items-center xl:flex">
            <button type="button" onClick={() => p.onZoomChange(Math.max(50, p.zoom - 10))} aria-label="Smaller" className={icon}><ZoomOut className="h-3.5 w-3.5" /></button>
            <span className="w-10 text-center text-xs text-slate-600">{p.zoom}%</span>
            <button type="button" onClick={() => p.onZoomChange(Math.min(150, p.zoom + 10))} aria-label="Larger" className={icon}><ZoomIn className="h-3.5 w-3.5" /></button>
          </div>
        </div>
      )}
      <div className="ml-auto flex items-center gap-2 md:ml-0">
        <span role="status" className="hidden text-xs text-slate-500 sm:inline">{p.busy === 'save' ? 'Saving…' : p.dirty ? (live ? 'Not published yet' : 'Not saved') : 'Saved'}</span>
        {building && <Button size="sm" variant="ghost" aria-pressed={p.previewing} onClick={p.onPreviewToggle}>{p.previewing ? <Pencil className="mr-1.5 h-3.5 w-3.5" /> : <Eye className="mr-1.5 h-3.5 w-3.5" />}{p.previewing ? 'Edit' : 'Try it'}</Button>}
        {p.canEdit && !live && <Button size="sm" variant="secondary" onClick={p.onSave} disabled={p.busy !== null || !p.dirty} title="Save (Ctrl+S)">Save</Button>}
        {p.canEdit && (!live || p.dirty) && <Button size="sm" onClick={p.onPublish} disabled={p.busy !== null}>{p.busy === 'publish' && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}{live ? 'Publish changes' : 'Publish'}</Button>}
        {p.canEdit && live && (
          <div ref={box} className="relative">
            <button type="button" aria-label="More" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((m) => !m)} className={icon}><MoreHorizontal className="h-4 w-4" /></button>
            {menu && <div role="menu" className="absolute right-0 z-30 mt-1 w-44 rounded-lg border border-slate-200 bg-white p-1 shadow-lg"><button role="menuitem" type="button" onClick={() => { setMenu(false); p.onOffline(); }} className="flex w-full items-center gap-2 rounded px-3 py-2 text-left text-sm text-slate-700 hover:bg-slate-100"><PowerOff className="h-4 w-4" /> Take offline</button></div>}
          </div>
        )}
      </div>
    </header>
  );
}
