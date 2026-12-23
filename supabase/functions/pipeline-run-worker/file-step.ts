// File source (source_file) and File Arrival trigger (trigger_file): D-049, plan D-044 S5.
//
// Files live in the Files module: a `file_entries` row (tenant, environment, folder, name, storage_path) and the
// object in the private `files` bucket under `<tenant_id>/…`. The worker reads with the service role, so every
// lookup is scoped to the run's workspace, and the object path must start with that workspace's id. A trigger
// payload is never trusted for the path: only its file id is used, and it is looked up again here.
// Formats: CSV, JSON, JSONL. Excel / Parquet / XML are refused with a clear message (they need a parser dependency).
// Caps: 20 MB per file, 50,000 rows. Larger files are refused, never cut short silently.

import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { fileNameMatchesTemplate, FILE_NAME_DEFAULT_TZ } from '../_shared/file-name-template.ts';

type Row = Record<string, unknown>;
type GraphLike = { nodes: Array<{ id: string; type: string; config: Record<string, unknown>; disabled?: boolean }> };
type Ctx = {
  supabase: SupabaseClient;
  tenantId: string;
  environment: string;
  rowCap: number;
  triggerPayload?: Record<string, unknown>;
  graph: GraphLike;
  log: (level: 'debug' | 'info' | 'warn' | 'error', message: string, nodeId?: string) => Promise<void>;
};

export const FILE_MAX_BYTES = 20 * 1024 * 1024;
export const FILE_MAX_ROWS = 50_000;
export const FILE_FORMATS = ['csv', 'json', 'jsonl'] as const;
export const FILES_BUCKET = 'files';

const fTxt = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim());

// ─── File names ─────────────────────────────────────────────────────────────

/** "/imports/customers.csv" → { folder: '/imports', name: 'customers.csv' }; "a.csv" → folder '/'. */
export function splitFilePath(path: string): { folder: string; name: string } {
  const p = fTxt(path).replace(/\\/g, '/').replace(/\/+/g, '/');
  const i = p.lastIndexOf('/');
  if (i < 0) return { folder: '/', name: p };
  const folder = p.slice(0, i) || '/';
  return { folder: folder.startsWith('/') ? folder : `/${folder}`, name: p.slice(i + 1) };
}

/** Folder as the Files module stores it: leading slash, no trailing slash, '/' for the root. */
export function normFolder(folder: unknown): string {
  const f = fTxt(folder).replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/$/, '');
  if (!f) return '/';
  return f.startsWith('/') ? f : `/${f}`;
}

const fPad = (n: number) => String(n).padStart(2, '0');
/** Date tokens of the File Arrival "dynamic" name, filled in UTC (the SQL trigger does the same). */
export function fillFileDateTokens(pattern: string, now = new Date()): string {
  const Y = String(now.getUTCFullYear()), M = fPad(now.getUTCMonth() + 1), D = fPad(now.getUTCDate());
  return pattern
    .replace(/\{DDMMYYYY\}/g, D + M + Y).replace(/\{YYYYMMDD\}/g, Y + M + D)
    .replace(/\{YYYY\}/g, Y).replace(/\{MM\}/g, M).replace(/\{DD\}/g, D)
    .replace(/\{HH\}/g, fPad(now.getUTCHours())).replace(/\{mm\}/g, fPad(now.getUTCMinutes()));
}

const stem = (name: string) => name.replace(/\.[^.]+$/, '');
/**
 * Does an arriving file name match the step? Case-insensitive; static and dynamic names compare with or without
 * the extension; wildcard uses * for any characters. An empty pattern matches every file in the folder.
 * Mirrors public.file_name_matches() in supabase/sql/119_file_workflows.sql.
 */
export function fileNameMatches(name: string, type: unknown, pattern: unknown, now = new Date(), tz: unknown = FILE_NAME_DEFAULT_TZ): boolean {
  // Built names (sql/152): text + date pieces in any format + *.
  if (fTxt(type) === 'template') return fileNameMatchesTemplate(fTxt(name), fTxt(pattern), now, fTxt(tz) || FILE_NAME_DEFAULT_TZ);
  const n = fTxt(name).toLowerCase();
  let p = fTxt(pattern).toLowerCase();
  if (!p) return true;
  const t = fTxt(type) || 'static';
  if (t === 'wildcard') {
    const re = new RegExp('^' + p.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
    return re.test(n) || re.test(stem(n));
  }
  if (t === 'dynamic') p = fillFileDateTokens(fTxt(pattern), now).toLowerCase();
  return n === p || stem(n) === p;
}

// ─── Parsing ────────────────────────────────────────────────────────────────

export function decodeFile(bytes: Uint8Array, encoding: unknown): string {
  const e = fTxt(encoding).toLowerCase();
  let label = 'utf-8';
  if (e === 'latin1' || e === 'iso-8859-1') label = 'windows-1252';
  else if (e === 'utf-16' || e === 'utf-16le') label = bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-16le';
  return new TextDecoder(label).decode(bytes).replace(/^﻿/, '');
}

/** Column names: blanks become column_N, repeats get _2, _3 … */
function headerNames(cells: string[]): string[] {
  const seen = new Map<string, number>();
  return cells.map((c, i) => {
    const base = c.trim() || `column_${i + 1}`;
    const k = seen.get(base) ?? 0;
    seen.set(base, k + 1);
    return k ? `${base}_${k + 1}` : base;
  });
}

/** RFC 4180 CSV: quoted fields, "" inside quotes, CRLF or LF, any single-character delimiter. */
export function parseCsv(
  text: string,
  opts: { delimiter?: unknown; hasHeader?: unknown; skipRows?: unknown; maxRows?: number } = {},
): { rows: Row[]; columns: string[] } {
  const raw = String(opts.delimiter ?? ',');
  const d = raw === '\\t' || raw.toLowerCase() === 'tab' ? '\t' : (raw || ',').slice(0, 1);
  const header = opts.hasHeader !== false;
  const skip = Math.max(0, Math.trunc(Number(opts.skipRows) || 0));
  const max = opts.maxRows ?? FILE_MAX_ROWS;
  const records: string[][] = [];
  let cell = '', rec: string[] = [], q = false, i = 0;
  const endRec = () => {
    rec.push(cell); cell = '';
    if (!(rec.length === 1 && rec[0] === '')) records.push(rec); // blank lines are skipped
    rec = [];
    if (records.length > skip + max + (header ? 1 : 0)) throw new Error(`File has more than ${max.toLocaleString()} rows (the limit)`);
  };
  while (i < text.length) {
    const ch = text[i];
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i += 2; continue; } q = false; i++; continue; }
      cell += ch; i++; continue;
    }
    if (ch === '"' && cell === '') { q = true; i++; continue; }
    if (ch === d) { rec.push(cell); cell = ''; i++; continue; }
    if (ch === '\r') { i++; if (text[i] === '\n') i++; endRec(); continue; }
    if (ch === '\n') { i++; endRec(); continue; }
    cell += ch; i++;
  }
  if (cell !== '' || rec.length) endRec();
  const body = records.slice(skip);
  if (!body.length) return { rows: [], columns: [] };
  const width = Math.max(...body.map((r) => r.length));
  const columns = header ? headerNames(body[0]) : Array.from({ length: width }, (_, k) => `column_${k + 1}`);
  while (columns.length < width) columns.push(`column_${columns.length + 1}`);
  const rows = (header ? body.slice(1) : body).map((r) => {
    const o: Row = {};
    columns.forEach((c, k) => { o[c] = r[k] ?? ''; });
    return o;
  });
  return { rows, columns };
}

const asRow = (v: unknown): Row => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Row) : { value: v });

/** JSON: an array, or an object holding one under data / rows / items / records; a single object is one row. */
export function parseJsonFile(text: string): Row[] {
  let v: unknown;
  try { v = JSON.parse(text); } catch (e) { throw new Error(`File is not valid JSON (${e instanceof Error ? e.message : e})`); }
  if (Array.isArray(v)) return v.map(asRow);
  if (v && typeof v === 'object') {
    for (const k of ['data', 'rows', 'items', 'records', 'results']) {
      const inner = (v as Row)[k];
      if (Array.isArray(inner)) return inner.map(asRow);
    }
    return [v as Row];
  }
  return [asRow(v)];
}

export function parseJsonl(text: string): Row[] {
  const out: Row[] = [];
  text.split(/\r?\n/).forEach((line, i) => {
    if (!line.trim()) return;
    try { out.push(asRow(JSON.parse(line))); } catch { throw new Error(`Line ${i + 1} of the file is not valid JSON`); }
  });
  return out;
}

/** Format from the step setting, else from the file's extension. */
export function fileFormat(configured: unknown, name: string): (typeof FILE_FORMATS)[number] {
  const ext = (name.match(/\.([^.]+)$/)?.[1] ?? '').toLowerCase();
  const f = (fTxt(configured) || ext || 'csv').toLowerCase();
  if (f === 'ndjson') return 'jsonl';
  if ((FILE_FORMATS as readonly string[]).includes(f)) return f as (typeof FILE_FORMATS)[number];
  if (['xlsx', 'xls', 'parquet', 'xml'].includes(f)) {
    throw new Error(`${f.toUpperCase()} files cannot be read yet. Save the file as CSV, JSON or JSONL`);
  }
  throw new Error(`Unknown file format "${f}" (CSV, JSON or JSONL)`);
}

export function parseFileText(text: string, format: (typeof FILE_FORMATS)[number], c: Row): Row[] {
  if (format === 'csv') {
    return parseCsv(text, { delimiter: c.delimiter, hasHeader: c.has_header, skipRows: c.skip_rows }).rows;
  }
  const rows = format === 'json' ? parseJsonFile(text) : parseJsonl(text);
  if (rows.length > FILE_MAX_ROWS) throw new Error(`File has ${rows.length.toLocaleString()} rows; the limit is ${FILE_MAX_ROWS.toLocaleString()}`);
  return rows;
}

// ─── Finding the file ───────────────────────────────────────────────────────

type FileEntry = { id: string; name: string; folder: string; size: number; mime_type?: string; storage_path: string; uploaded_at?: string };
const ENTRY_COLS = 'id, name, folder, size, mime_type, storage_path, uploaded_at';

/** The File Arrival payload, as the SQL trigger writes it (only `file_id` is trusted, and looked up again). */
export function fileTriggerInfo(payload: unknown): Row | null {
  const f = (payload && typeof payload === 'object' ? (payload as Row)._file : null) as Row | null;
  return f && typeof f === 'object' && fTxt(f.file_id) ? f : null;
}

/** The File Arrival step's output row: facts about the file, never its storage path. */
export function fileTriggerRow(payload: unknown): Row | null {
  const f = fileTriggerInfo(payload);
  if (!f) return null;
  return { file_id: f.file_id, file_name: f.name, folder: f.folder, size: f.size, mime_type: f.mime_type, uploaded_at: f.uploaded_at };
}

async function findEntry(ctx: Ctx, c: Row): Promise<{ entry: FileEntry; how: string }> {
  const scoped = () => ctx.supabase.from('file_entries').select(ENTRY_COLS)
    .eq('tenant_id', ctx.tenantId).eq('environment', ctx.environment);
  const mode = fTxt(c.file_source) || (fTxt(c.path) ? 'path' : 'trigger');
  if (mode === 'trigger') {
    const info = fileTriggerInfo(ctx.triggerPayload);
    if (info) {
      const { data } = await scoped().eq('id', fTxt(info.file_id)).maybeSingle();
      if (!data) throw new Error('The file that started this run is no longer in Files (deleted?)');
      return { entry: data as FileEntry, how: 'the file that started this run' };
    }
    // Test / preview / manual run: use the newest matching file in the File Arrival step's folder.
    const watch = ctx.graph.nodes.find((n) => n.type === 'trigger_file' && !n.disabled);
    if (!watch) throw new Error('File: no file started this run. Add a File Arrival trigger, or read a file by path');
    const folder = normFolder(watch.config.watch_folder);
    const { data } = await scoped().eq('folder', folder).order('uploaded_at', { ascending: false }).limit(200);
    const hit = ((data ?? []) as FileEntry[]).find((e) => fileNameMatches(e.name, watch.config.file_name_type, watch.config.file_name_pattern, new Date(), watch.config.name_tz));
    if (!hit) throw new Error(`File: no matching file in ${folder} to test with. Upload one in Files`);
    return { entry: hit, how: `the newest matching file in ${folder} (no file started this run)` };
  }
  const { folder, name } = splitFilePath(fTxt(c.path));
  if (!name) throw new Error('File: set the file path, e.g. /imports/customers.csv');
  const { data } = await scoped().eq('folder', folder).eq('name', name).order('uploaded_at', { ascending: false }).limit(1);
  const entry = ((data ?? []) as FileEntry[])[0];
  if (!entry) throw new Error(`File: "${name}" was not found in ${folder} (Files)`);
  return { entry, how: `${folder === '/' ? '' : folder}/${name}` };
}

export async function runFileSource(ctx: Ctx, node: { id: string; config: Row }): Promise<{ rows: Row[]; truncated: boolean; name: string }> {
  const c = node.config ?? {};
  const { entry, how } = await findEntry(ctx, c);
  if (!String(entry.storage_path ?? '').startsWith(`${ctx.tenantId}/`)) {
    throw new Error('File: this file is not stored under this workspace, so it was not read');
  }
  if (Number(entry.size) > FILE_MAX_BYTES) {
    throw new Error(`File: "${entry.name}" is ${(Number(entry.size) / 1048576).toFixed(1)} MB; the limit is 20 MB`);
  }
  const format = fileFormat(c.format, entry.name);
  const { data: blob, error } = await ctx.supabase.storage.from(FILES_BUCKET).download(entry.storage_path);
  if (error || !blob) throw new Error(`File: could not download "${entry.name}" (${error?.message ?? 'not in storage'})`);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (bytes.byteLength > FILE_MAX_BYTES) throw new Error(`File: "${entry.name}" is larger than 20 MB`);
  const all = parseFileText(decodeFile(bytes, c.encoding), format, c);
  const truncated = all.length > ctx.rowCap;
  const rows = truncated ? all.slice(0, ctx.rowCap) : all;
  await ctx.log('info', `Read ${all.length.toLocaleString()} row(s) from "${entry.name}" (${format.toUpperCase()}, ${how})${truncated ? `; kept the first ${ctx.rowCap.toLocaleString()} for this run` : ''}`, node.id);
  return { rows, truncated, name: entry.name };
}
