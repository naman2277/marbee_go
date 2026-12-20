// File parsing for CSV / Excel upload (connector #5) and every file-based connector (SFTP, S3, Drive). Runs on the
// server: the browser only uploads the file to Storage; the connector reads it by path and parses it here.
//
// CSV: RFC 4180 (quoted fields, "" escapes, newlines inside quotes), delimiter auto-detected (, ; tab |), BOM and
// encoding detection (UTF-8, UTF-16 LE/BE, Windows-1252 fallback). Ragged rows go to the reject list with their
// line number. Excel: first sheet or a named one, via an injected SheetJS reader.
// Export: cells that start with = + - @ (formula injection) are prefixed with ' so spreadsheets show them as text.

import { ConnectorError, discoverColumns, str } from './core.ts';
import type { Batch, ConnectorType, Ctx, RejectedRow, Row, TestResult, XlsxReader } from './core.ts';

export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_FILE_ROWS = 100_000;
const BATCH = 1000;

export function decodeText(bytes: Uint8Array, encoding = 'auto'): string {
  if (encoding !== 'auto') return new TextDecoder(encoding).decode(bytes);
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder('utf-8').decode(bytes.subarray(3));
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

export function detectDelimiter(text: string): string {
  const head = text.slice(0, 4096).split(/\r?\n/).slice(0, 5);
  let best = ',';
  let bestScore = -1;
  for (const d of [',', ';', '\t', '|']) {
    const counts = head.map((l) => splitLine(l, d).length);
    const score = counts[0] > 1 && counts.every((c) => c === counts[0]) ? counts[0] * 10 : counts[0] ?? 0;
    if (score > bestScore) { best = d; bestScore = score; }
  }
  return best;
}

function splitLine(line: string, d: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (q) { if (ch === '"' && line[i + 1] === '"') { cur += '"'; i += 1; } else if (ch === '"') q = false; else cur += ch; }
    else if (ch === '"') q = true;
    else if (ch === d) { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

/** Parse CSV text into records (line numbers are 1-based physical lines of the record start). */
export function* csvRecords(text: string, delimiter: string): Generator<{ line: number; cells: string[] } | { line: number; error: string }> {
  let i = 0;
  let line = 1;
  const n = text.length;
  while (i < n) {
    const startLine = line;
    const cells: string[] = [];
    let cur = '';
    let q = false;
    let quotedCell = false;
    let bad = '';
    for (; i < n; i += 1) {
      const ch = text[i];
      if (q) {
        if (ch === '"') {
          if (text[i + 1] === '"') { cur += '"'; i += 1; } else { q = false; }
        } else { if (ch === '\n') line += 1; cur += ch; }
      } else if (ch === '"' && cur === '' && !quotedCell) { q = true; quotedCell = true; }
      else if (ch === '"') { bad = bad || 'Stray quote inside an unquoted field'; cur += ch; }
      else if (ch === delimiter) { cells.push(cur); cur = ''; quotedCell = false; }
      else if (ch === '\r') { /* CRLF */ }
      else if (ch === '\n') { line += 1; i += 1; break; }
      else cur += ch;
    }
    if (q) { yield { line: startLine, error: 'Unclosed quote' }; return; }
    cells.push(cur);
    if (cells.length === 1 && cells[0] === '') continue; // blank line
    if (bad) yield { line: startLine, error: bad };
    else yield { line: startLine, cells };
  }
}

function headerNames(raw: string[]): string[] {
  const seen = new Map<string, number>();
  return raw.map((h, i) => {
    let name = h.replace(/^\uFEFF/, '').trim() || `column_${i + 1}`;
    const c = seen.get(name.toLowerCase()) ?? 0;
    seen.set(name.toLowerCase(), c + 1);
    if (c) name = `${name}_${c + 1}`;
    return name;
  });
}

export type ParsedFile = { columns: string[]; rows: Row[]; rejected: RejectedRow[]; sheets?: string[] };

export function parseCsv(bytes: Uint8Array, opts: { encoding?: string; delimiter?: string; maxRows?: number } = {}): ParsedFile {
  if (bytes.byteLength > MAX_FILE_BYTES) throw new ConnectorError('too_large', `File is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB`);
  const text = decodeText(bytes, opts.encoding);
  const d = opts.delimiter || detectDelimiter(text);
  const maxRows = opts.maxRows ?? MAX_FILE_ROWS;
  let columns: string[] | null = null;
  const rows: Row[] = [];
  const rejected: RejectedRow[] = [];
  for (const rec of csvRecords(text, d)) {
    if ('error' in rec) { if (!columns) throw new ConnectorError('invalid_data', `Header line ${rec.line}: ${rec.error}`); rejected.push({ index: rec.line, reason: `Line ${rec.line}: ${rec.error}` }); continue; }
    if (!columns) { columns = headerNames(rec.cells); continue; }
    if (rec.cells.length !== columns.length) {
      rejected.push({ index: rec.line, reason: `Line ${rec.line}: ${rec.cells.length} values, expected ${columns.length}` });
      continue;
    }
    if (rows.length >= maxRows) throw new ConnectorError('too_large', `File has more than ${maxRows.toLocaleString('en-IN')} rows`);
    const r: Row = {};
    columns.forEach((c, j) => { r[c] = rec.cells[j]; });
    rows.push(r);
  }
  return { columns: columns ?? [], rows, rejected };
}

export function parseXlsx(bytes: Uint8Array, xlsx: XlsxReader, opts: { sheet?: string; maxRows?: number } = {}): ParsedFile {
  if (bytes.byteLength > MAX_FILE_BYTES) throw new ConnectorError('too_large', `File is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB`);
  const zip = bytes[0] === 0x50 && bytes[1] === 0x4b; // xlsx / xlsm
  const ole = bytes[0] === 0xd0 && bytes[1] === 0xcf; // legacy xls
  if (!zip && !ole) throw new ConnectorError('invalid_data', 'Not a readable Excel file');
  let wb;
  try {
    wb = xlsx.read(bytes, { type: 'array', cellDates: true, dense: true });
  } catch {
    throw new ConnectorError('invalid_data', 'Not a readable Excel file');
  }
  const name = opts.sheet || wb.SheetNames[0];
  if (!name || !wb.Sheets[name]) throw new ConnectorError('not_found', `Sheet "${opts.sheet}" not found (sheets: ${wb.SheetNames.join(', ')})`);
  const grid = xlsx.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: '', blankrows: false });
  const maxRows = opts.maxRows ?? MAX_FILE_ROWS;
  if (grid.length - 1 > maxRows) throw new ConnectorError('too_large', `Sheet has more than ${maxRows.toLocaleString('en-IN')} rows`);
  const columns = headerNames((grid[0] ?? []).map((c) => str(c)));
  const rows: Row[] = grid.slice(1).map((cells) => {
    const r: Row = {};
    columns.forEach((c, j) => {
      const v = cells[j];
      r[c] = v instanceof Date ? v.toISOString() : v ?? '';
    });
    return r;
  });
  return { columns, rows, rejected: [], sheets: wb.SheetNames };
}

/** Neutralise spreadsheet formula injection in exported cells. */
export function safeCell(v: unknown): string {
  const s = str(v);
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
}

export function toCsv(rows: Row[], columns?: string[]): string {
  const cols = columns ?? [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const esc = (v: unknown) => { const s = safeCell(typeof v === 'object' && v !== null ? JSON.stringify(v) : v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [cols.map(esc).join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\r\n') + '\r\n';
}

export function parseAny(bytes: Uint8Array, fileName: string, ctx: Pick<Ctx, 'xlsx'>, opts: { sheet?: string; encoding?: string; delimiter?: string; maxRows?: number } = {}): ParsedFile {
  if (/\.(xlsx|xlsm|xls)$/i.test(fileName)) {
    if (!ctx.xlsx) throw new ConnectorError('config', 'Excel reader not available');
    return parseXlsx(bytes, ctx.xlsx, opts);
  }
  return parseCsv(bytes, opts);
}

// Storage paths must be "<tenant-uuid>/<plain segments>". Rejects %-encoding (%2e%2e collapses to ".." inside
// fetch's URL parser and would escape the bucket with the service-role key), backslashes, ?, #, and . / .. segments.
const SAFE_SEGMENT = /^[A-Za-z0-9 _().,@+=-][A-Za-z0-9 _().,@+=.-]{0,200}$/;
export function isSafeTenantPath(tenantId: string | undefined, path: string): boolean {
  if (!tenantId || typeof path !== 'string' || path.length > 1024) return false;
  const parts = path.split('/');
  if (parts.length < 2 || parts[0] !== tenantId) return false;
  return parts.slice(1).every((p) => SAFE_SEGMENT.test(p) && p !== '.' && p !== '..' && !p.includes('..'));
}
function assertTenantPath(ctx: Ctx, path: string): void {
  if (!isSafeTenantPath(ctx.tenantId, path)) throw new ConnectorError('blocked', 'File is outside this workspace');
}

export const csvUploadType: ConnectorType = {
  key: 'csv_upload',
  version: '1.0.0',
  directions: ['pull'],
  secretKeys: [],
  async test(ctx: Ctx): Promise<TestResult> {
    const path = str(ctx.config.file_path);
    try {
      if (!path) return { ok: true, checks: [{ label: 'Upload', ok: true, detail: 'Ready for a file' }], message: 'Ready for a file' };
      assertTenantPath(ctx, path);
      const parsed = parseAny(await ctx.files!.read(path), path, ctx, { sheet: str(ctx.config.sheet) || undefined });
      return { ok: true, checks: [{ label: 'File readable', ok: true, detail: `${parsed.columns.length} columns` }], message: `${parsed.columns.length} columns found` };
    } catch (e) {
      const err = e instanceof ConnectorError ? e : new ConnectorError('invalid_data', 'Could not read the file');
      return { ok: false, checks: [{ label: 'File readable', ok: false, detail: err.message }], message: err.message, code: err.code };
    }
  },
  async discover(ctx) {
    const path = str(ctx.config.file_path);
    assertTenantPath(ctx, path);
    return discoverColumns(parseAny(await ctx.files!.read(path), path, ctx, { sheet: str(ctx.config.sheet) || undefined}).rows.slice(0, 1000));
  },
  async *pull(ctx: Ctx, cursor: unknown): AsyncGenerator<Batch> {
    const path = str(ctx.config.file_path);
    if (!ctx.files) throw new ConnectorError('config', 'File storage not available');
    assertTenantPath(ctx, path);
    const parsed = parseAny(await ctx.files.read(path), path, ctx, {
      sheet: str(ctx.config.sheet) || undefined,
      encoding: str(ctx.config.encoding) || undefined,
      delimiter: str(ctx.config.delimiter) || undefined,
      maxRows: Math.min(ctx.limits.maxRowsPerRun, MAX_FILE_ROWS),
    });
    const start = Number((cursor as { offset?: number } | null)?.offset ?? 0);
    if (start === 0 && !parsed.rows.length) { yield { rows: [], rejected: parsed.rejected, cursor: { offset: 0 }, done: true }; return; }
    for (let i = start; i < parsed.rows.length; i += BATCH) {
      const done = i + BATCH >= parsed.rows.length;
      yield { rows: parsed.rows.slice(i, i + BATCH), rejected: i === start ? parsed.rejected : [], cursor: done ? { offset: 0 } : { offset: i + BATCH }, done };
    }
  },
};
