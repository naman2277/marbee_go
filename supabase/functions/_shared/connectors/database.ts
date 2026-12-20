// Database connector (D-060 #8): read a table from the customer's Postgres or MySQL, incrementally.
// - No raw SQL from users: table, columns and cursor columns are validated identifiers, quoted per dialect.
// - Every read runs inside START TRANSACTION READ ONLY, so even a mis-granted user can't write through Marbee.
// - Keyset pagination on (cursor_column, key_column) → no gaps or duplicates when many rows share a timestamp.
// - The host is resolved and checked (SSRF guard) and the driver connects to the checked address.
// The network driver is injected: tests use PGlite (a real Postgres engine); the edge driver depends on the
// SFTP/MySQL spike (docs/cpo/connectors/spike-sftp-mysql-deno.md) — until then this type is not in the registry.

import { ConnectorError, discoverColumns, str } from './core.ts';
import type { Batch, ConnectorType, Ctx, Row, TestResult } from './core.ts';
import { resolveHost, type Resolver } from './guard.ts';

export type Dialect = 'postgres' | 'mysql';
export type DbSession = { query(sql: string, params?: unknown[]): Promise<Row[]>; close(): Promise<void> };
export type DbDriver = { connect(o: { dialect: Dialect; address: string; host: string; port: number; user: string; password: string; database: string; ssl: boolean; timeoutMs: number }): Promise<DbSession>; resolve: Resolver };

const IDENT = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;
const DB_PAGE = 1000;

export function ident(d: Dialect, name: string): string {
  if (!IDENT.test(name)) throw new ConnectorError('config', `"${name.slice(0, 40)}" is not a valid column/table name (letters, digits, _)`);
  return d === 'mysql' ? `\`${name}\`` : `"${name}"`;
}

export type DbConfig = { dialect: Dialect; host: string; port: number; user: string; password: string; database: string; ssl: boolean };
export function dbConfig(ctx: Ctx): DbConfig {
  const cs = ctx.secrets.connection_string ?? '';
  if (cs) {
    let u: URL;
    try { u = new URL(cs); } catch { throw new ConnectorError('config', 'Connection string is not valid'); }
    const dialect: Dialect = /^postgres(ql)?:$/.test(u.protocol) ? 'postgres' : u.protocol === 'mysql:' ? 'mysql' : (() => { throw new ConnectorError('config', 'Connection string must start with postgresql:// or mysql://'); })();
    return { dialect, host: u.hostname, port: Number(u.port) || (dialect === 'mysql' ? 3306 : 5432), user: decodeURIComponent(u.username), password: decodeURIComponent(u.password),
      database: decodeURIComponent(u.pathname.replace(/^\//, '')), ssl: !/sslmode=disable|ssl=false/i.test(u.search) };
  }
  const dialect: Dialect = str(ctx.config.engine) === 'mysql' ? 'mysql' : 'postgres';
  return { dialect, host: str(ctx.config.host), port: Number(ctx.config.port) || (dialect === 'mysql' ? 3306 : 5432), user: str(ctx.config.username),
    password: ctx.secrets.password ?? '', database: str(ctx.config.database), ssl: str(ctx.config.ssl) !== 'false' };
}

export type DbCursor = { last?: [unknown, unknown] };

/** The keyset query for one page. Exported for the MySQL SQL-shape tests. */
export function pageQuery(d: Dialect, cfg: { schema?: string; table: string; columns: string[]; cursorCol: string; keyCol: string }, last?: [unknown, unknown]): { sql: string; params: unknown[] } {
  const p = (n: number) => (d === 'mysql' ? '?' : `$${n}`);
  const from = cfg.schema ? `${ident(d, cfg.schema)}.${ident(d, cfg.table)}` : ident(d, cfg.table);
  const cols = cfg.columns.length ? [...new Set([...cfg.columns, cfg.cursorCol, cfg.keyCol])].map((c) => ident(d, c)).join(', ') : '*';
  const c = ident(d, cfg.cursorCol); const k = ident(d, cfg.keyCol);
  const where = last ? ` WHERE (${c}, ${k}) > (${p(1)}, ${p(2)})` : '';
  return { sql: `SELECT ${cols} FROM ${from}${where} ORDER BY ${c}, ${k} LIMIT ${DB_PAGE}`, params: last ? [...last] : [] };
}

const jsonSafe = (v: unknown): unknown => (typeof v === 'bigint' ? v.toString() : v instanceof Date ? v.toISOString() : v instanceof Uint8Array ? `\\x${Array.from(v, (b) => b.toString(16).padStart(2, '0')).join('')}` : v);

export function databaseType(driver: DbDriver): ConnectorType {
  const open = async (ctx: Ctx) => {
    const cfg = dbConfig(ctx);
    if (!cfg.host || !cfg.user || !cfg.database) throw new ConnectorError('config', 'Host, user and database are required');
    const [address] = await resolveHost(cfg.host, driver.resolve, cfg.port);
    try {
      return { cfg, s: await driver.connect({ ...cfg, address, timeoutMs: ctx.limits.timeoutMs }) };
    } catch (e) {
      const m = e instanceof Error ? e.message : '';
      if (/password|auth|access denied|role .* does not exist/i.test(m)) throw new ConnectorError('auth', 'Database refused the login (user / password)');
      if (/timed? ?out/i.test(m)) throw new ConnectorError('timeout', 'Timed out connecting to the database');
      if (/does not exist|unknown database/i.test(m)) throw new ConnectorError('not_found', 'Database not found');
      throw new ConnectorError('network', 'Could not connect to the database');
    }
  };
  const tableCfg = (ctx: Ctx) => {
    const columns = str(ctx.config.columns).split(',').map((s) => s.trim()).filter(Boolean);
    const out = { schema: str(ctx.config.schema) || undefined, table: str(ctx.config.table), columns, cursorCol: str(ctx.config.cursor_column) || 'updated_at', keyCol: str(ctx.config.key_column) || 'id' };
    for (const n of [out.table, out.cursorCol, out.keyCol, ...columns, ...(out.schema ? [out.schema] : [])]) ident('postgres', n);
    return out;
  };
  async function readOnly<T>(s: DbSession, fn: () => Promise<T>): Promise<T> {
    await s.query('START TRANSACTION READ ONLY');
    try { return await fn(); } finally { await s.query('ROLLBACK').catch(() => {}); }
  }
  return {
    key: 'database',
    version: '1.0.0',
    directions: ['pull'],
    secretKeys: ['password', 'connection_string'],
    async test(ctx: Ctx): Promise<TestResult> {
      const checks: TestResult['checks'] = [];
      let conn: { cfg: DbConfig; s: DbSession } | null = null;
      try {
        const t = tableCfg(ctx);
        conn = await open(ctx);
        checks.push({ label: 'Login', ok: true, detail: `${conn.cfg.dialect} · ${conn.cfg.database}` });
        const q = pageQuery(conn.cfg.dialect, t);
        await readOnly(conn.s, () => conn!.s.query(q.sql.replace(/LIMIT \d+$/, 'LIMIT 1')));
        checks.push({ label: 'Table readable', ok: true, detail: `${t.schema ? `${t.schema}.` : ''}${t.table} (cursor ${t.cursorCol}, key ${t.keyCol})` });
        return { ok: true, checks, message: 'Connection test passed' };
      } catch (e) {
        const m = e instanceof Error ? e.message : '';
        const err = e instanceof ConnectorError ? e : /does not exist|doesn't exist|unknown column/i.test(m) ? new ConnectorError('not_found', 'Table or column not found') : /permission denied|command denied/i.test(m) ? new ConnectorError('auth', 'No SELECT permission on this table') : new ConnectorError('client', 'Query failed');
        checks.push({ label: 'Connection', ok: false, detail: err.message });
        return { ok: false, checks, message: err.message, code: err.code };
      } finally {
        await conn?.s.close().catch(() => {});
      }
    },
    async discover(ctx) {
      for await (const b of this.pull!(ctx, {})) return discoverColumns(b.rows);
      return [];
    },
    async *pull(ctx: Ctx, cursorIn: unknown): AsyncGenerator<Batch> {
      const t = tableCfg(ctx);
      const { cfg, s } = await open(ctx);
      let last = (cursorIn as DbCursor | null)?.last;
      try {
        for (;;) {
          const q = pageQuery(cfg.dialect, t, last);
          let rows: Row[];
          try {
            rows = await readOnly(s, () => s.query(q.sql, q.params));
          } catch (e) {
            const m = e instanceof Error ? e.message : '';
            if (/does not exist|doesn't exist|unknown column/i.test(m)) throw new ConnectorError('not_found', 'Table or column not found');
            if (/permission denied|command denied/i.test(m)) throw new ConnectorError('auth', 'No SELECT permission on this table');
            throw new ConnectorError('server', 'Query failed');
          }
          const out = rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, jsonSafe(v)])));
          if (rows.length) { const z = rows[rows.length - 1]; last = [jsonSafe(z[t.cursorCol]), jsonSafe(z[t.keyCol])]; }
          const done = rows.length < DB_PAGE;
          yield { rows: out, rejected: [], cursor: { last }, done };
          if (done) return;
        }
      } finally {
        await s.close().catch(() => {});
      }
    },
  };
}
