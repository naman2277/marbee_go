import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, CheckCircle2, CircleSlash, Loader2, X, XCircle } from 'lucide-react';
import { cn } from '@/lib/utils';

/** A run-level message shown above the steps: why the run failed (error) or a check on the workflow (warn). */
export type ExecutionNotice = { tone: 'error' | 'warn'; label: string; message: string; onClick?: () => void };

export type ExecutionRow = {
  key: string;
  nodeId?: string | null;
  title: string;
  status: string;
  ms?: number | null;
  rowsIn?: number | null;
  rowsOut?: number | null;
  rowsError?: number | null;
  summary?: string;
};

const OK = new Set(['success', 'succeeded', 'completed']);
const BAD = new Set(['error', 'failed']);
const RUNNING = new Set(['running', 'queued', 'retrying']);

/** Notice rows in the Execution Log style (shared by the workflow editor and the run page). */
export function ExecutionNoticeRows({ notices, colSpan }: { notices: ExecutionNotice[]; colSpan: number }) {
  return (
    <>
      {notices.map((n, i) => (
        <tr
          key={`notice-${i}`}
          onClick={n.onClick}
          className={cn(n.tone === 'error' ? 'bg-red-50/70 text-red-800' : 'bg-amber-50/70 text-amber-800', n.onClick && 'cursor-pointer hover:brightness-95')}
        >
          <td className="px-4 py-1.5">
            {n.tone === 'error' ? <XCircle className="h-3 w-3" /> : <AlertTriangle className="h-3 w-3" />}
          </td>
          <td className="px-4 py-1.5 font-semibold">{n.label}</td>
          <td className="px-4 py-1.5 text-[11px] font-medium">{n.tone === 'error' ? 'failed' : 'warning'}</td>
          <td colSpan={colSpan - 3} className="px-4 py-1.5">{n.message}</td>
        </tr>
      ))}
    </>
  );
}

/** The Execution Log table: run notices first, then one row per step. */
export function ExecutionLogTable({ rows, notices = [], onRowClick, activeNodeId, emptyText = 'No steps ran.' }: {
  rows: ExecutionRow[];
  notices?: ExecutionNotice[];
  onRowClick?: (row: ExecutionRow) => void;
  activeNodeId?: string | null;
  emptyText?: string;
}) {
  const num = (v: number | null | undefined) => (v == null ? '—' : v.toLocaleString());
  return (
    <table className="w-full text-xs">
      <thead className="sticky top-0 border-b border-gray-200 bg-gray-50 text-gray-600">
        <tr>
          <th className="w-8 px-4 py-1.5 text-left font-semibold">#</th>
          <th className="px-4 py-1.5 text-left font-semibold">Node</th>
          <th className="px-4 py-1.5 text-left font-semibold">Status</th>
          <th className="px-4 py-1.5 text-left font-semibold">Time</th>
          <th className="px-4 py-1.5 text-left font-semibold">Rows In</th>
          <th className="px-4 py-1.5 text-left font-semibold">Rows Out</th>
          <th className="px-4 py-1.5 text-left font-semibold">Errors</th>
          <th className="px-4 py-1.5 text-left font-semibold">Summary</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-gray-100 bg-white">
        <ExecutionNoticeRows notices={notices} colSpan={8} />
        {rows.map((r, i) => {
          const s = r.status.toLowerCase();
          return (
            <tr
              key={r.key}
              onClick={onRowClick ? () => onRowClick(r) : undefined}
              className={cn('transition-colors hover:bg-indigo-50/40', onRowClick && 'cursor-pointer', activeNodeId && r.nodeId === activeNodeId && 'bg-indigo-50/60')}
            >
              <td className="px-4 py-1.5 font-mono text-[11px] text-gray-400">{i + 1}</td>
              <td className="px-4 py-1.5 font-medium text-gray-800">{r.title}</td>
              <td className="px-4 py-1.5">
                <span className={cn('inline-flex items-center gap-1 text-[11px] font-medium', OK.has(s) ? 'text-emerald-600' : BAD.has(s) ? 'text-red-600' : RUNNING.has(s) ? 'text-indigo-600' : 'text-gray-500')}>
                  {OK.has(s) ? <CheckCircle2 className="h-3 w-3" /> : BAD.has(s) ? <XCircle className="h-3 w-3" /> : RUNNING.has(s) ? <Loader2 className="h-3 w-3 animate-spin" /> : <CircleSlash className="h-3 w-3" />}
                  {r.status}
                </span>
              </td>
              <td className="px-4 py-1.5 font-mono text-[11px] text-gray-500">{r.ms == null ? '—' : `${r.ms}ms`}</td>
              <td className="px-4 py-1.5 font-mono text-[11px] text-gray-500">{num(r.rowsIn)}</td>
              <td className="px-4 py-1.5 font-mono text-[11px] text-gray-500">{num(r.rowsOut)}</td>
              <td className="px-4 py-1.5 font-mono text-[11px]">
                {(r.rowsError ?? 0) > 0 ? <span className="font-semibold text-red-600">{num(r.rowsError)}</span> : <span className="text-gray-400">0</span>}
              </td>
              <td className="max-w-[360px] truncate px-4 py-1.5 text-gray-600" title={r.summary}>{r.summary ?? ''}</td>
            </tr>
          );
        })}
        {!rows.length && !notices.length && (
          <tr>
            <td colSpan={8} className="px-4 py-6 text-center text-gray-400">{emptyText}</td>
          </tr>
        )}
      </tbody>
    </table>
  );
}

/**
 * Error / warning icons with counts for a toolbar. Hover or click opens a floating box above the
 * icons (rendered in a portal with fixed position, so it never shifts or clips the layout);
 * click keeps it open until the X is pressed or you click outside.
 */
export function IssueBadges({ notices }: { notices: ExecutionNotice[] }) {
  const errors = notices.filter((n) => n.tone === 'error');
  const warns = notices.filter((n) => n.tone === 'warn');
  const [open, setOpen] = useState<null | 'error' | 'warn'>(null);
  const [pinned, setPinned] = useState(false);
  const [pos, setPos] = useState<{ left: number; bottom: number } | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<number | undefined>(undefined);

  const show = (tone: 'error' | 'warn', pin: boolean) => {
    window.clearTimeout(closeTimer.current);
    const r = wrapRef.current?.getBoundingClientRect();
    if (r) setPos({ left: Math.max(8, Math.min(r.right - 360, window.innerWidth - 368)), bottom: window.innerHeight - r.top + 8 });
    setOpen(tone);
    if (pin) setPinned(true);
  };
  const hideSoon = () => {
    if (pinned) return;
    window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => setOpen(null), 180);
  };
  const close = () => { setOpen(null); setPinned(false); };

  useEffect(() => {
    if (!pinned) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!boxRef.current?.contains(t) && !wrapRef.current?.contains(t)) close();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [pinned]);
  useEffect(() => () => window.clearTimeout(closeTimer.current), []);

  if (!errors.length && !warns.length) return null;
  const list = open === 'error' ? errors : warns;

  return (
    <div ref={wrapRef} className="flex items-center gap-1.5">
      {([['error', errors], ['warn', warns]] as const).map(([tone, items]) => items.length > 0 && (
        <button
          key={tone}
          type="button"
          aria-label={`${items.length} ${tone === 'error' ? 'error' : 'warning'}${items.length > 1 ? 's' : ''}`}
          aria-expanded={open === tone}
          onMouseEnter={() => show(tone, false)}
          onMouseLeave={hideSoon}
          onClick={() => (pinned && open === tone ? close() : show(tone, true))}
          className={cn('inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold',
            tone === 'error' ? 'border-red-200 bg-red-50 text-red-700 hover:bg-red-100' : 'border-amber-200 bg-amber-50 text-amber-700 hover:bg-amber-100',
            open === tone && 'ring-2 ring-offset-1 ' + (tone === 'error' ? 'ring-red-300' : 'ring-amber-300'))}
        >
          {tone === 'error' ? <XCircle className="h-3 w-3" /> : <AlertTriangle className="h-3 w-3" />}
          {items.length}
        </button>
      ))}
      {open && pos && list.length > 0 && createPortal(
        <div
          ref={boxRef}
          role="dialog"
          aria-label={open === 'error' ? 'Errors' : 'Warnings'}
          onMouseEnter={() => window.clearTimeout(closeTimer.current)}
          onMouseLeave={hideSoon}
          style={{ position: 'fixed', left: pos.left, bottom: pos.bottom, width: 360 }}
          className="z-[1000] overflow-hidden rounded-xl border border-gray-200 bg-white shadow-xl"
        >
          <div className={cn('flex items-center gap-2 border-b px-3 py-2 text-xs font-semibold', open === 'error' ? 'border-red-100 bg-red-50 text-red-800' : 'border-amber-100 bg-amber-50 text-amber-800')}>
            {open === 'error' ? <XCircle className="h-3.5 w-3.5" /> : <AlertTriangle className="h-3.5 w-3.5" />}
            {list.length} {open === 'error' ? 'error' : 'warning'}{list.length > 1 ? 's' : ''}
            <button type="button" onClick={close} aria-label="Close" className="ml-auto rounded p-0.5 hover:bg-black/5">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <ul className="max-h-64 divide-y divide-gray-100 overflow-y-auto">
            {list.map((n, i) => (
              <li key={i}>
                <button
                  type="button"
                  disabled={!n.onClick}
                  onClick={() => { n.onClick?.(); close(); }}
                  className="w-full px-3 py-2 text-left text-xs enabled:hover:bg-gray-50 disabled:cursor-default"
                >
                  <span className="block text-[10px] font-semibold uppercase tracking-wide text-gray-400">{n.label}</span>
                  <span className="text-gray-800">{n.message}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>,
        document.body,
      )}
    </div>
  );
}
