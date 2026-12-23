import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Asterisk, CalendarDays, CheckCircle2, Circle, Settings2, Trash2, Type, X } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import {
  FILE_NAME_DEFAULT_TZ, fileNameMatchesTemplate, resolveFileNameTemplate,
} from '../../../../../supabase/functions/_shared/file-name-template';

/**
 * File Arrival step (trigger_file) settings, read by the server (supabase/sql/152_file_arrival_options.sql):
 *   file_name_type 'template' + file_name_pattern  a built name, e.g. Customer_Daily_Load_{today:DDMMYYYY}
 *   name_tz            time zone for the dates (default India time)
 *   include_existing   on Start, also run matching files already in the folder
 *   repeat_mode        once | times | always, repeat_max for times
 * The side panel shows a summary; Configure opens the full editor in a large popup.
 */

type Piece =
  | { kind: 'text'; text: string }
  | { kind: 'any' }
  | { kind: 'date'; source: string; days: number; format: string };

const DATE_SOURCES: Array<{ id: string; label: string }> = [
  { id: 'today', label: 'Today' },
  { id: 'yesterday', label: 'Yesterday' },
  { id: 'tomorrow', label: 'Tomorrow' },
  { id: 'ago', label: 'Days ago…' },
  { id: 'ahead', label: 'Days ahead…' },
  { id: 'month_start', label: 'First day of this month' },
  { id: 'month_end', label: 'Last day of this month' },
  { id: 'last_month_start', label: 'First day of last month' },
  { id: 'last_month_end', label: 'Last day of last month' },
];
const FORMATS = ['DDMMYYYY', 'YYYYMMDD', 'DD-MM-YYYY', 'YYYY-MM-DD', 'DD_MM_YYYY', 'DD.MM.YYYY', 'DD-MMM-YYYY', 'DDMMMYYYY', 'MMYYYY', 'YYYYMM', 'MMMM_YYYY', 'DDMMYY'];
const TIME_ZONES = ['Asia/Kolkata', 'UTC', 'Asia/Dubai', 'Asia/Singapore', 'Europe/London', 'America/New_York'];

function parsePattern(p: string): Piece[] {
  const out: Piece[] = [];
  for (const part of String(p ?? '').split(/(\{[^{}]{1,40}\}|\*)/)) {
    if (!part) continue;
    if (part === '*') { out.push({ kind: 'any' }); continue; }
    const m = /^\{([^{}]+)\}$/.exec(part);
    if (m) {
      const k = m[1].indexOf(':');
      const src = (k >= 0 ? m[1].slice(0, k) : 'today').trim().toLowerCase();
      const format = (k >= 0 ? m[1].slice(k + 1) : m[1]).trim();
      const off = /^today\s*([+-])\s*(\d{1,4})$/.exec(src);
      if (off) { out.push({ kind: 'date', source: off[1] === '-' ? 'ago' : 'ahead', days: Number(off[2]), format }); continue; }
      if (DATE_SOURCES.some((d) => d.id === src)) { out.push({ kind: 'date', source: src, days: 1, format }); continue; }
    }
    out.push({ kind: 'text', text: part });
  }
  return out;
}

function buildPattern(pieces: Piece[]): string {
  return pieces.map((p) => {
    if (p.kind === 'text') return p.text;
    if (p.kind === 'any') return '*';
    const src = p.source === 'ago' ? `today-${Math.max(0, p.days)}` : p.source === 'ahead' ? `today+${Math.max(0, p.days)}` : p.source;
    return `{${src}:${p.format || 'DDMMYYYY'}}`;
  }).join('');
}

const inp = 'h-8 rounded-md border border-gray-200 bg-white px-2 text-xs text-gray-800 focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20';
const str = (v: unknown) => (v === null || v === undefined ? '' : String(v));

type Props = {
  config: Record<string, unknown>;
  onPatch: (patch: Record<string, unknown>) => void;
  tenantId?: string | null;
  environment?: string | null;
};

function repeatLabel(c: Record<string, unknown>): string {
  const mode = str(c.repeat_mode) || 'always';
  if (mode === 'once') return 'once per file name';
  if (mode === 'times') return `up to ${Number(c.repeat_max) || 1} times per file name`;
  return 'every upload';
}

export function FileArrivalConfig({ config, onPatch, tenantId, environment }: Props) {
  const [open, setOpen] = useState(false);
  const type = str(config.file_name_type) || 'wildcard';
  const pattern = str(config.file_name_pattern);
  const tz = str(config.name_tz) || FILE_NAME_DEFAULT_TZ;
  const folder = str(config.watch_folder);
  const lookingFor = type === 'template' ? resolveFileNameTemplate(pattern, new Date(), tz) : pattern;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  return (
    <div className="rounded-xl border border-gray-200 bg-white">
      <div className="space-y-1.5 px-3 py-2.5 text-xs">
        <Row label="File name" value={lookingFor || 'any file in the folder'} mono={Boolean(lookingFor)} />
        <Row label="Already in folder" value={config.include_existing === true || config.include_existing === 'true' ? 'picked up on Start' : 'ignored (new uploads only)'} />
        <Row label="Same file name" value={repeatLabel(config)} />
        <Row label="Output" value={str(config.output) === 'file_info' ? 'one row describing the file' : 'all rows in the file'} />
      </div>
      <div className="border-t border-gray-100 p-3">
        <button type="button" onClick={() => setOpen(true)}
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white shadow-sm hover:bg-indigo-700">
          <Settings2 className="h-3.5 w-3.5" /> Configure
        </button>
      </div>
      {open && createPortal(
        <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-slate-900/40 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div role="dialog" aria-modal="true" aria-label="Configure File Arrival" className="flex h-[85vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
            <div className="flex items-center gap-2 border-b border-gray-200 px-5 py-3">
              <Settings2 className="h-4 w-4 text-indigo-600" />
              <h2 className="text-sm font-semibold text-gray-900">File Arrival</h2>
              <span className="truncate font-mono text-xs text-gray-400">{folder || 'pick a watch folder in the side panel'}</span>
              <button type="button" onClick={() => setOpen(false)} aria-label="Close" className="ml-auto rounded-md p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700">
                <X className="h-4 w-4" />
              </button>
            </div>
            <FileArrivalEditor config={config} onPatch={onPatch} tenantId={tenantId} environment={environment} />
            <div className="flex justify-end border-t border-gray-200 px-5 py-3">
              <button type="button" onClick={() => setOpen(false)} className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700">Done</button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}

function Row({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-start gap-2">
      <span className="w-28 shrink-0 text-gray-500">{label}</span>
      <span className={`min-w-0 flex-1 break-all text-gray-800 ${mono ? 'font-mono' : ''}`}>{value}</span>
    </div>
  );
}

function FileArrivalEditor({ config, onPatch, tenantId, environment }: Props) {
  const type = str(config.file_name_type) || 'wildcard';
  const pattern = str(config.file_name_pattern);
  const tz = str(config.name_tz) || FILE_NAME_DEFAULT_TZ;
  const folder = str(config.watch_folder);
  const [typing, setTyping] = useState(false);
  const pieces = useMemo(() => parsePattern(pattern), [pattern]);
  const setPieces = (next: Piece[]) => onPatch({ file_name_type: 'template', file_name_pattern: buildPattern(next) });
  const patchPiece = (i: number, p: Partial<Piece>) => setPieces(pieces.map((x, j) => (j === i ? ({ ...x, ...p } as Piece) : x)));
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= pieces.length) return;
    const next = [...pieces];
    [next[i], next[j]] = [next[j], next[i]];
    setPieces(next);
  };
  const includeExisting = config.include_existing === true || config.include_existing === 'true';
  const repeatMode = str(config.repeat_mode) || 'always';

  // Files in the watch folder now (row-level security keeps this to the workspace).
  const normFolder = folder ? `/${folder.replace(/^\/+|\/+$/g, '')}`.replace(/^\/$/, '/') : '';
  const filesQ = useQuery({
    queryKey: ['file-arrival-preview', tenantId, environment, normFolder],
    enabled: Boolean(tenantId && normFolder),
    queryFn: async () => {
      const { data, error } = await supabase.from('file_entries').select('id, name, uploaded_at')
        .eq('tenant_id', tenantId!).eq('environment', environment || 'production').eq('folder', normFolder)
        .order('uploaded_at', { ascending: false }).limit(100);
      if (error) throw error;
      return (data ?? []) as Array<{ id: string; name: string; uploaded_at: string }>;
    },
  });
  const now = new Date();
  const matches = (name: string) => {
    const p = pattern.trim();
    if (type === 'template') return fileNameMatchesTemplate(name, p, now, tz);
    if (!p) return true;
    const n = name.toLowerCase();
    if (type === 'wildcard') {
      const re = new RegExp('^' + p.toLowerCase().split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
      return re.test(n) || re.test(n.replace(/\.[^.]+$/, ''));
    }
    return n === p.toLowerCase() || n.replace(/\.[^.]+$/, '') === p.toLowerCase();
  };
  const resolved = type === 'template' ? resolveFileNameTemplate(pattern, now, tz) : pattern;
  const files = filesQ.data ?? [];
  const hits = files.filter((f) => matches(f.name));

  return (
    <div className="grid min-h-0 flex-1 grid-cols-[1fr_340px] overflow-hidden">
      <div className="min-h-0 space-y-6 overflow-y-auto p-5">
        {/* File name */}
        <section className="space-y-3">
          <div className="flex items-center gap-3">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-500">File name</h3>
            <select value={type} onChange={(e) => onPatch({ file_name_type: e.target.value })} className={inp}>
              <option value="template">Build a name (text + dates)</option>
              <option value="static">Exact name</option>
              <option value="wildcard">Name pattern (* = anything)</option>
              {type === 'dynamic' && <option value="dynamic">Name with today's date (old)</option>}
            </select>
          </div>

          {type === 'template' ? (
            <div className="space-y-3 rounded-xl border border-gray-200 bg-gray-50/60 p-3">
              {pieces.length === 0 && <p className="text-xs text-gray-500">No pieces yet: every file in the folder matches. Add text and dates below.</p>}
              {pieces.map((p, i) => (
                <div key={i} className="flex flex-wrap items-center gap-2 rounded-lg border border-gray-200 bg-white px-2.5 py-2">
                  <span className="w-16 shrink-0 text-[11px] font-medium text-gray-500">{p.kind === 'text' ? 'Text' : p.kind === 'any' ? 'Anything' : 'Date'}</span>
                  {p.kind === 'text' && (
                    <input value={p.text} onChange={(e) => patchPiece(i, { text: e.target.value.replace(/[{}*]/g, '') })} placeholder="Customer_Daily_Load_" className={`${inp} min-w-0 flex-1 font-mono`} />
                  )}
                  {p.kind === 'any' && <span className="flex-1 text-xs text-gray-500">any characters (*)</span>}
                  {p.kind === 'date' && (
                    <>
                      <select value={p.source} onChange={(e) => patchPiece(i, { source: e.target.value })} className={inp}>
                        {DATE_SOURCES.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
                      </select>
                      {(p.source === 'ago' || p.source === 'ahead') && (
                        <input type="number" min={0} max={3660} value={p.days} onChange={(e) => patchPiece(i, { days: Math.min(3660, Math.max(0, Number(e.target.value) || 0)) })} className={`${inp} w-20`} aria-label="Days" />
                      )}
                      <select value={FORMATS.includes(p.format) ? p.format : '__custom'} onChange={(e) => patchPiece(i, { format: e.target.value === '__custom' ? 'DD.MM.YY' : e.target.value })} className={inp} aria-label="Date format">
                        {FORMATS.map((f) => <option key={f} value={f}>{f}</option>)}
                        <option value="__custom">Custom format…</option>
                      </select>
                      {!FORMATS.includes(p.format) && (
                        <input value={p.format} onChange={(e) => patchPiece(i, { format: e.target.value.replace(/[{}:*]/g, '') })} placeholder="DD.MM.YY" className={`${inp} w-32 font-mono`} aria-label="Custom date format" />
                      )}
                      <span className="font-mono text-xs text-indigo-700">{resolveFileNameTemplate(buildPattern([p]), now, tz)}</span>
                    </>
                  )}
                  <div className="ml-auto flex items-center gap-0.5">
                    <button type="button" onClick={() => move(i, -1)} disabled={i === 0} className="rounded p-1 text-gray-400 hover:bg-gray-100 disabled:opacity-30" aria-label="Move up"><ArrowUp className="h-3.5 w-3.5" /></button>
                    <button type="button" onClick={() => move(i, 1)} disabled={i === pieces.length - 1} className="rounded p-1 text-gray-400 hover:bg-gray-100 disabled:opacity-30" aria-label="Move down"><ArrowDown className="h-3.5 w-3.5" /></button>
                    <button type="button" onClick={() => setPieces(pieces.filter((_, j) => j !== i))} className="rounded p-1 text-gray-400 hover:bg-red-50 hover:text-red-600" aria-label="Remove"><Trash2 className="h-3.5 w-3.5" /></button>
                  </div>
                </div>
              ))}
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" onClick={() => setPieces([...pieces, { kind: 'text', text: '' }])} className="inline-flex items-center gap-1 rounded-md border border-gray-200 bg-white px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:border-indigo-300"><Type className="h-3.5 w-3.5" /> Text</button>
                <button type="button" onClick={() => setPieces([...pieces, { kind: 'date', source: 'today', days: 1, format: 'DDMMYYYY' }])} className="inline-flex items-center gap-1 rounded-md border border-gray-200 bg-white px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:border-indigo-300"><CalendarDays className="h-3.5 w-3.5" /> Date</button>
                <button type="button" onClick={() => setPieces([...pieces, { kind: 'any' }])} className="inline-flex items-center gap-1 rounded-md border border-gray-200 bg-white px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:border-indigo-300"><Asterisk className="h-3.5 w-3.5" /> Anything</button>
                <label className="ml-auto flex items-center gap-2 text-xs text-gray-600">
                  Time zone
                  <select value={TIME_ZONES.includes(tz) ? tz : tz} onChange={(e) => onPatch({ name_tz: e.target.value })} className={inp}>
                    {(TIME_ZONES.includes(tz) ? TIME_ZONES : [tz, ...TIME_ZONES]).map((z) => <option key={z} value={z}>{z === 'Asia/Kolkata' ? 'India (Asia/Kolkata)' : z}</option>)}
                  </select>
                </label>
              </div>
              <div className="border-t border-gray-200 pt-2">
                <button type="button" onClick={() => setTyping((v) => !v)} className="text-[11px] font-medium text-indigo-600 hover:underline">{typing ? 'Hide the pattern' : 'Type the pattern instead'}</button>
                {typing && (
                  <div className="mt-2 space-y-1">
                    <input value={pattern} onChange={(e) => onPatch({ file_name_type: 'template', file_name_pattern: e.target.value })} className={`${inp} w-full font-mono`} placeholder="Customer_Daily_Load_{today:DDMMYYYY}" />
                    <p className="text-[11px] text-gray-500">Dates: {'{today:DDMMYYYY}'}, {'{yesterday:YYYY-MM-DD}'}, {'{today-7:DD.MM.YY}'}, {'{month_end:DD-MMM-YYYY}'}. Formats use YYYY YY MMMM MMM MM DD; * matches anything.</p>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-1">
              <input value={pattern} onChange={(e) => onPatch({ file_name_pattern: e.target.value })} className={`${inp} w-full font-mono`}
                placeholder={type === 'static' ? 'Daily_Import' : type === 'dynamic' ? 'Daily_Import_{DDMMYYYY}' : 'orders_*.csv'} />
              <p className="text-[11px] text-gray-500">{type === 'static' ? 'With or without the extension.' : type === 'dynamic' ? 'Old style, dates in UTC. Switch to "Build a name" for any format and India time.' : 'Leave empty for every file in the folder.'} Not case-sensitive.</p>
            </div>
          )}
        </section>

        {/* Output */}
        <section className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-500">What this step passes on</h3>
          <div className="space-y-1.5 rounded-xl border border-gray-200 p-3 text-xs">
            <label className="flex items-start gap-2">
              <input type="radio" name="fa_output" className="mt-0.5" checked={str(config.output) !== 'file_info'} onChange={() => onPatch({ output: 'rows' })} />
              <span><span className="font-medium text-gray-800">All rows in the file</span>
                <span className="block text-gray-500">CSV, JSON or JSONL, read by the file's extension. Up to 20 MB and 50,000 rows.</span></span>
            </label>
            <label className="flex items-start gap-2">
              <input type="radio" name="fa_output" className="mt-0.5" checked={str(config.output) === 'file_info'} onChange={() => onPatch({ output: 'file_info' })} />
              <span><span className="font-medium text-gray-800">One row describing the file</span>
                <span className="block text-gray-500">File name, folder, size and upload time, for workflows that only react to the file.</span></span>
            </label>
          </div>
        </section>

        {/* Files already there */}
        <section className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-500">Files already in the folder</h3>
          <label className="flex items-start gap-2 rounded-xl border border-gray-200 p-3 text-xs">
            <input type="checkbox" checked={includeExisting} onChange={(e) => onPatch({ include_existing: e.target.checked })} className="mt-0.5" />
            <span>
              <span className="font-medium text-gray-800">Pick up matching files already in the folder when the workflow is Started</span>
              <span className="mt-0.5 block text-gray-500">Up to 200 files, oldest first. Off: only files uploaded after Start.</span>
            </span>
          </label>
        </section>

        {/* Same file name */}
        <section className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-500">Same file name again</h3>
          <div className="space-y-1.5 rounded-xl border border-gray-200 p-3 text-xs">
            {([['once', 'Process it once'], ['times', 'Process it up to'], ['always', 'Process every upload']] as const).map(([id, label]) => (
              <label key={id} className="flex items-center gap-2">
                <input type="radio" name="repeat_mode" checked={repeatMode === id} onChange={() => onPatch({ repeat_mode: id, ...(id === 'times' && !config.repeat_max ? { repeat_max: 2 } : {}) })} />
                <span className="text-gray-800">{label}</span>
                {id === 'times' && (
                  <>
                    <input type="number" min={1} max={1000} value={Number(config.repeat_max) || 2} disabled={repeatMode !== 'times'}
                      onChange={(e) => onPatch({ repeat_max: Math.min(1000, Math.max(1, Number(e.target.value) || 1)) })} className={`${inp} w-20`} aria-label="Times" />
                    <span className="text-gray-800">times</span>
                  </>
                )}
              </label>
            ))}
            <p className="pt-1 text-gray-500">A file doesn't run again while its run is waiting or after it succeeded. Failed or stopped runs don't count: Start picks those files up again.</p>
          </div>
        </section>
      </div>

      {/* Preview */}
      <aside className="min-h-0 space-y-3 overflow-y-auto border-l border-gray-200 bg-gray-50/60 p-4">
        <div className="rounded-xl border border-indigo-100 bg-white p-3">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-gray-500">Today this looks for</p>
          <p className="mt-1 break-all font-mono text-sm text-indigo-700">{resolved || 'any file'}</p>
          {type === 'template' && <p className="mt-1 text-[11px] text-gray-400">Dates in {tz === 'Asia/Kolkata' ? 'India time' : tz}. Extension optional, case ignored.</p>}
        </div>
        <div>
          <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-gray-500">
            In {normFolder || 'the folder'} now {files.length ? `· ${hits.length} of ${files.length} match` : ''}
          </p>
          {!normFolder ? <p className="text-xs text-gray-500">Pick a watch folder in the side panel.</p>
            : filesQ.isLoading ? <p className="text-xs text-gray-500">Loading…</p>
            : filesQ.isError ? <p className="text-xs text-red-600">Could not list the folder.</p>
            : files.length === 0 ? <p className="text-xs text-gray-500">The folder is empty.</p>
            : (
              <ul className="space-y-1">
                {files.map((f) => {
                  const hit = matches(f.name);
                  return (
                    <li key={f.id} className={`flex items-center gap-2 rounded-md px-2 py-1 text-xs ${hit ? 'bg-emerald-50 text-emerald-800' : 'text-gray-500'}`}>
                      {hit ? <CheckCircle2 className="h-3.5 w-3.5 shrink-0" /> : <Circle className="h-3.5 w-3.5 shrink-0 text-gray-300" />}
                      <span className="min-w-0 flex-1 truncate font-mono">{f.name}</span>
                    </li>
                  );
                })}
              </ul>
            )}
        </div>
      </aside>
    </div>
  );
}
