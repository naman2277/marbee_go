import { AlertTriangle, CheckCircle2, CircleSlash, Loader2, XCircle } from 'lucide-react';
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
