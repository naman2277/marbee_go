// Google Drive connector (D-060 #10): ingest CSV / Excel / JSONL files (and native Google Sheets, exported as CSV)
// dropped into a folder shared with the workspace's service account; push writes one CSV per run into the folder.
// Same service-account login as Google Sheets; hosts are pinned. ≤1,000-row resumable slices, md5/modifiedTime ledger.

import { ConnectorError, httpCall, parseJson, str } from './core.ts';
import type { Batch, ConnectorType, Ctx, Row, TestResult } from './core.ts';
import { MAX_FILE_BYTES, parseAny, toCsv } from './files.ts';
import { googleAccessToken, parseServiceAccount } from './google-sheets.ts';
import { patternToRegex } from './sftp.ts';

export type DriveHosts = { tokenUrl: string; api: string; upload: string };
export const DRIVE: DriveHosts = { tokenUrl: 'https://oauth2.googleapis.com/token', api: 'https://www.googleapis.com/drive/v3', upload: 'https://www.googleapis.com/upload/drive/v3' };
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive';
const SHEET_MIME = 'application/vnd.google-apps.spreadsheet';
type DriveFile = { id: string; name: string; mimeType: string; size?: string; modifiedTime: string; md5Checksum?: string };

function folderId(ctx: Ctx): string {
  const raw = str(ctx.config.folder_id || ctx.config.folder_url);
  const id = raw.match(/folders\/([a-zA-Z0-9_-]{10,})/)?.[1] ?? raw;
  if (!/^[a-zA-Z0-9_-]{10,}$/.test(id)) throw new ConnectorError('config', 'Folder ID or URL is not valid');
  return id;
}

export function googleDriveType(h: DriveHosts = DRIVE): ConnectorType {
  const call = async (ctx: Ctx, url: string, init: { method?: string; body?: string | Uint8Array; headers?: Record<string, string> } = {}) => {
    const t = await googleAccessToken(ctx, h.tokenUrl, DRIVE_SCOPE);
    try {
      return await httpCall(ctx, { url, method: init.method ?? 'GET', body: init.body, headers: { authorization: `Bearer ${t}`, ...init.headers } });
    } catch (e) {
      if (e instanceof ConnectorError && (e.status === 403 || e.status === 404)) {
        const email = (() => { try { return parseServiceAccount(ctx.secrets.service_account_json).client_email; } catch { return 'the service account'; } })();
        throw new ConnectorError(e.status === 404 ? 'not_found' : 'auth', e.status === 404 ? `Folder or file not found — share the folder with ${email}` : `No access — share the folder with ${email}`, { status: e.status });
      }
      throw e;
    }
  };
  async function list(ctx: Ctx, extraQ = ''): Promise<DriveFile[]> {
    const out: DriveFile[] = [];
    let token = '';
    do {
      const q = new URLSearchParams({ q: `'${folderId(ctx)}' in parents and trashed = false${extraQ}`, fields: 'nextPageToken,files(id,name,mimeType,size,modifiedTime,md5Checksum)',
        pageSize: '1000', orderBy: 'modifiedTime', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true' });
      if (token) q.set('pageToken', token);
      const j = parseJson((await call(ctx, `${h.api}/files?${q}`)).text) as { files?: DriveFile[]; nextPageToken?: string };
      out.push(...(j?.files ?? []));
      token = j?.nextPageToken ?? '';
    } while (token && out.length < 10_000);
    return out;
  }
  type Cursor = { processed?: Record<string, string>; file?: string; offset?: number };
  return {
    key: 'google_drive',
    version: '1.0.0',
    directions: ['pull', 'push'],
    secretKeys: ['service_account_json'],
    async test(ctx: Ctx): Promise<TestResult> {
      try {
        const j = parseJson((await call(ctx, `${h.api}/files/${folderId(ctx)}?fields=id,name,mimeType&supportsAllDrives=true`)).text) as { name?: string; mimeType?: string };
        if (j?.mimeType !== 'application/vnd.google-apps.folder') throw new ConnectorError('config', 'That ID is a file, not a folder');
        return { ok: true, checks: [{ label: 'Folder', ok: true, detail: str(j.name) }], message: 'Connection test passed' };
      } catch (e) {
        const err = e instanceof ConnectorError ? e : new ConnectorError('network', 'Could not reach Google Drive');
        return { ok: false, checks: [{ label: 'Folder', ok: false, detail: err.message }], message: err.message, code: err.code };
      }
    },
    async *pull(ctx: Ctx, cursorIn: unknown): AsyncGenerator<Batch> {
      const cur = (cursorIn ?? {}) as Cursor;
      const processed = { ...(cur.processed ?? {}) };
      const now = ctx.env.now();
      const re = patternToRegex(str(ctx.config.file_pattern) || '*', new Date(now));
      const minAge = (Number(ctx.config.min_age_seconds ?? 60) || 0) * 1000;
      const files = (await list(ctx)).filter((f) => {
        const version = f.md5Checksum || f.modifiedTime;
        const kind = f.mimeType === SHEET_MIME || /\.(csv|tsv|txt|xlsx|xlsm|xls|jsonl?)$/i.test(f.name);
        return kind && re.test(f.name) && now - Date.parse(f.modifiedTime) >= minAge && processed[f.id] !== version;
      });
      if (cur.file) files.sort((a, b) => (a.id === cur.file ? -1 : b.id === cur.file ? 1 : 0));
      if (!files.length) { yield { rows: [], rejected: [], cursor: { processed }, done: true }; return; }
      for (let fi = 0; fi < files.length; fi += 1) {
        const f = files[fi];
        const lastFile = fi === files.length - 1;
        const version = f.md5Checksum || f.modifiedTime;
        if (Number(f.size ?? 0) > MAX_FILE_BYTES) {
          processed[f.id] = version;
          yield { rows: [], rejected: [{ index: 0, reason: `${f.name}: larger than 20 MB, skipped` }], cursor: { processed }, done: lastFile };
          continue;
        }
        const native = f.mimeType === SHEET_MIME;
        const bytes = (await call(ctx, native ? `${h.api}/files/${f.id}/export?mimeType=text%2Fcsv` : `${h.api}/files/${f.id}?alt=media&supportsAllDrives=true`)).bytes;
        const name = native ? `${f.name}.csv` : f.name;
        const parsed = /\.jsonl?$/i.test(name)
          ? { rows: new TextDecoder().decode(bytes).split(/\r?\n/).filter((l) => l.trim()).flatMap((l) => { try { const v = JSON.parse(l); return v && typeof v === 'object' ? [v as Row] : []; } catch { return []; } }), rejected: [] as Batch['rejected'] }
          : parseAny(bytes, name, ctx, { sheet: str(ctx.config.sheet) || undefined });
        const rows = parsed.rows.map((r) => ({ ...r, _file: f.name }));
        const start = cur.file === f.id ? cur.offset ?? 0 : 0;
        if (start === 0 && !rows.length) { processed[f.id] = version; yield { rows: [], rejected: parsed.rejected, cursor: { processed }, done: lastFile }; continue; }
        for (let i = start; i < rows.length; i += 1000) {
          const fileDone = i + 1000 >= rows.length;
          if (fileDone) processed[f.id] = version;
          yield { rows: rows.slice(i, i + 1000), rejected: i === start ? parsed.rejected.map((r) => ({ ...r, reason: `${f.name}: ${r.reason}` })) : [],
            cursor: fileDone ? { processed: { ...processed } } : { processed: { ...processed }, file: f.id, offset: i + 1000 }, done: fileDone && lastFile };
        }
      }
    },
    async push(ctx: Ctx, rows: Row[], idempotencyKey: string) {
      const d = new Date(ctx.env.now());
      const name = (str(ctx.config.push_file_name) || 'marbee_export_{today:YYYYMMDD}.csv').replace(/\{today:([^}]+)\}/g, (_m, spec: string) =>
        spec.replace('YYYY', String(d.getUTCFullYear())).replace('MM', String(d.getUTCMonth() + 1).padStart(2, '0')).replace('DD', String(d.getUTCDate()).padStart(2, '0')));
      if (!name || name.includes('/') || name.includes("'") || name.includes('\\')) throw new ConnectorError('config', 'File name must not contain / \\ or quotes');
      if ((await list(ctx, ` and name = '${name}'`)).length) return { sent: 0, failed: [{ index: 0, reason: `${name} already exists (${idempotencyKey}); not overwritten` }] };
      const boundary = `marbee${idempotencyKey.replace(/[^a-zA-Z0-9]/g, '').slice(0, 30)}${d.getTime()}`;
      const meta = JSON.stringify({ name, parents: [folderId(ctx)], mimeType: 'text/csv' });
      const body = `--${boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\ncontent-type: text/csv; charset=UTF-8\r\n\r\n${toCsv(rows)}\r\n--${boundary}--`;
      await call(ctx, `${h.upload}/files?uploadType=multipart&supportsAllDrives=true`, { method: 'POST', body: new TextEncoder().encode(body), headers: { 'content-type': `multipart/related; boundary=${boundary}` } });
      return { sent: rows.length, failed: [] };
    },
  };
}
