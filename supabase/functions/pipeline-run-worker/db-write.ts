// Database Write step (D-032; Configure popup D-058). Two targets:
//  - 'table'   : a schema table of this workspace. Insert / Update / Insert or update / Delete, rows matched on one
//                or more reconcile keys (inbound column = table column, each case sensitive or not), values from
//                the column mapping (each a transform expression, _shared/transform-expr.ts).
//  - 'inbound' : the rows flowing through the workflow. Update = set mapped columns, Insert = add mapped columns only
//                where empty, Delete = drop the listed columns. Nothing is written to a table.
// Tenant-safe by construction: existing rows are found inside this tenant + environment only, then updated or
// deleted by their own id; tenant_id / environment / id can never be mapped; new rows are plain inserts.
import { compileTransform, type TxRow } from '../_shared/transform-expr.ts';

type Row = Record<string, unknown>;

export type DbWriteKey = { source: string; dest: string; case_sensitive: boolean };
export type DbWriteMapping = { dest: string; expr: string };
export type DbWriteSettings = {
  target: 'table' | 'inbound';
  schema: string;
  operation: 'insert' | 'update' | 'upsert' | 'delete';
  /** direct: the inbound rows come from this same table, matched on its own key (primary key fields, else id).
   *  reconcile: matched on the listed key pairs. */
  match: 'direct' | 'reconcile';
  keys: DbWriteKey[];
  mappings: DbWriteMapping[];
  batchSize: number;
};

const COL_RE = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;
const PROTECTED = new Set(['id', 'tenant_id', 'environment']);
const dbwStr = (v: unknown) => (v === null || v === undefined ? '' : String(v));

/** Reads the step's settings, including the older shape (mode + match_key, D-032). Throws on anything unsafe. */
export function dbWriteSettings(c: Record<string, unknown>): DbWriteSettings {
  // 'inbound' is kept for steps saved with it; the popup always writes to a table (founder, 2026-12-19).
  const target = dbwStr(c.target) === 'inbound' && !dbwStr(c.schema).trim() ? 'inbound' : 'table';
  const rawOp = dbwStr(c.operation) || dbwStr(c.mode) || 'upsert';
  const operation = (rawOp === 'merge' ? 'upsert' : rawOp) as DbWriteSettings['operation'];
  if (!['insert', 'update', 'upsert', 'delete'].includes(operation)) throw new Error(`Database Write: unknown action "${rawOp}"`);

  let keys: DbWriteKey[] = [];
  if (Array.isArray(c.keys)) {
    keys = (c.keys as unknown[]).map((k) => {
      const o = (k && typeof k === 'object' ? k : {}) as Record<string, unknown>;
      return { source: dbwStr(o.source).trim(), dest: dbwStr(o.dest).trim(), case_sensitive: o.case_sensitive !== false };
    }).filter((k) => k.source || k.dest);
  } else if (dbwStr(c.match_key).trim()) {
    const k = dbwStr(c.match_key).trim();
    keys = [{ source: k, dest: k, case_sensitive: true }];
  }
  for (const k of keys) {
    if (!k.source || !k.dest) throw new Error('Database Write: every reconcile row needs an inbound column and a table column');
    if (!COL_RE.test(k.dest)) throw new Error(`Database Write: "${k.dest}" is not a valid table column`);
  }
  if (keys.length > 5) throw new Error('Database Write: at most 5 reconcile columns');
  const match: 'direct' | 'reconcile' = c.match === 'direct' ? 'direct' : c.match === 'reconcile' || keys.length ? 'reconcile' : 'direct';

  const mappings: DbWriteMapping[] = Array.isArray(c.mappings)
    ? (c.mappings as unknown[]).map((m) => {
        const o = (m && typeof m === 'object' ? m : {}) as Record<string, unknown>;
        return { dest: dbwStr(o.dest).trim(), expr: dbwStr(o.expr).trim() };
      }).filter((m) => m.dest || m.expr)
    : [];
  if (mappings.length > 200) throw new Error('Database Write: at most 200 mapped columns');
  const seen = new Set<string>();
  for (const m of mappings) {
    if (!m.dest) throw new Error(`Database Write: a mapping has no destination column (source: ${m.expr})`);
    if (!COL_RE.test(m.dest)) throw new Error(`Database Write: "${m.dest}" is not a valid column name (letters, digits, _)`);
    if (target === 'table' && PROTECTED.has(m.dest)) throw new Error(`Database Write: "${m.dest}" is set by Marbee and cannot be mapped`);
    if (seen.has(m.dest)) throw new Error(`Database Write: "${m.dest}" is mapped twice`);
    seen.add(m.dest);
    if (!m.expr && !(target === 'inbound' && operation === 'delete')) throw new Error(`Database Write: "${m.dest}" has no source`);
  }

  const schema = dbwStr(c.schema).trim();
  if (target === 'table') {
    if (!schema) throw new Error('Database Write: pick the table to write to');
    if (match === 'reconcile' && (operation === 'update' || operation === 'upsert' || operation === 'delete') && !keys.length) {
      throw new Error('Database Write: add at least one reconcile column, so rows can be matched to the table');
    }
  } else if (!mappings.length) {
    throw new Error('Database Write: list the columns to change in the inbound data');
  }
  const batchSize = Math.min(1000, Math.max(1, Number(c.batch_size) || 500));
  return { target, schema, operation, match, keys: match === 'direct' ? [] : keys, mappings, batchSize };
}

type Compiled = { dest: string; fn: ((r: TxRow, now?: Date) => unknown) | null };
function compileMappings(s: DbWriteSettings): Compiled[] {
  return s.mappings.map((m) => {
    if (!m.expr) return { dest: m.dest, fn: null };
    try {
      return { dest: m.dest, fn: compileTransform(m.expr) };
    } catch (e) {
      throw new Error(`Database Write: column "${m.dest}": ${(e as Error).message}`);
    }
  });
}

/** Inbound target: change the rows in the stream. Rows whose transform fails are kept unchanged and counted. */
export function applyInbound(rows: Row[], s: DbWriteSettings, now = new Date()): { rows: Row[]; failed: number; firstError: string | null } {
  const maps = compileMappings(s);
  let failed = 0;
  let firstError: string | null = null;
  const out = rows.map((r) => {
    if (s.operation === 'delete') {
      const copy: Row = { ...r };
      for (const m of maps) delete copy[m.dest];
      return copy;
    }
    try {
      const copy: Row = { ...r };
      for (const m of maps) {
        const empty = copy[m.dest] === undefined || copy[m.dest] === null || copy[m.dest] === '';
        if (s.operation === 'insert' && !empty) continue;
        copy[m.dest] = m.fn!(r, now);
      }
      return copy;
    } catch (e) {
      failed++;
      firstError ??= (e as Error).message;
      return r;
    }
  });
  return { rows: out, failed, firstError };
}

/** Table target: the values to write for one inbound row (all its columns when nothing is mapped). */
/** Values to write. No mappings: inbound columns with the same name as a table column (case ignored) are copied;
 *  when the table's columns are known, other inbound columns are left out instead of failing the insert. */
export function tableRow(r: Row, maps: Compiled[], now: Date, tableCols?: Map<string, string>): Row {
  if (!maps.length) {
    const copy: Row = {};
    for (const [k, v] of Object.entries(r)) {
      if (!COL_RE.test(k) || PROTECTED.has(k)) continue;
      if (tableCols && tableCols.size) {
        const dest = tableCols.get(k.toLowerCase());
        if (dest && !PROTECTED.has(dest)) copy[dest] = v;
      } else copy[k] = v;
    }
    return copy;
  }
  const out: Row = {};
  for (const m of maps) out[m.dest] = m.fn ? m.fn(r, now) : null;
  return out;
}

const keyText = (v: unknown, cs: boolean) => {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  if (!s) return null;
  return cs ? s : s.toLowerCase();
};
/** The match key of an inbound row (null when a key column is empty: such a row never matches). */
export function inboundKey(r: Row, keys: DbWriteKey[]): string | null {
  const parts: string[] = [];
  for (const k of keys) {
    const v = keyText(r[k.source] ?? readLoose(r, k.source), k.case_sensitive);
    if (v === null) return null;
    parts.push(v);
  }
  return JSON.stringify(parts);
}
function tableKey(r: Row, keys: DbWriteKey[]): string | null {
  const parts: string[] = [];
  for (const k of keys) {
    const v = keyText(r[k.dest], k.case_sensitive);
    if (v === null) return null;
    parts.push(v);
  }
  return JSON.stringify(parts);
}
function readLoose(r: Row, name: string): unknown {
  const lower = name.toLowerCase();
  for (const k of Object.keys(r)) if (k.toLowerCase() === lower) return r[k];
  return undefined;
}

/** PostgREST array literal for ilike(any): each value quoted, LIKE wildcards escaped so they match literally. */
export function ilikeAnyList(values: string[]): string {
  const q = values.map((v) => {
    const like = v.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
    return `"${like.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  });
  return `{${q.join(',')}}`;
}

// The parts of the Supabase client this step uses (a fake in the tests).
// deno-lint-ignore no-explicit-any
type Client = { from: (t: string) => any };
export type DbWriteCtx = {
  supabase: Client;
  tenantId: string;
  environment: string;
  log: (level: 'debug' | 'info' | 'warn' | 'error', msg: string, nodeId?: string) => Promise<void> | void;
};

export async function runDatabaseWrite(
  ctx: DbWriteCtx,
  node: { id: string; config: Record<string, unknown> },
  input: { rows: Row[]; truncated?: boolean },
  resolveWritableTable: (schema: string) => Promise<string | { table: string; primaryKeys: string[]; columns?: string[] }>,
): Promise<{ out: { rows: Row[]; truncated: boolean }; recordsIn: number; recordsOut: number; recordsFailed: number; branches?: Record<string, { rows: Row[]; truncated: boolean }> }> {
  const s = dbWriteSettings(node.config);
  // "Send error records to their own transition": failed rows go to the Errors output (with _error) instead of
  // failing the step; the other rows go to the Written output.
  const outputErrors = node.config.output_errors === true || node.config.output_errors === 'true';
  const errorRows: Row[] = [];
  const errorSet = new Set<Row>();
  const markError = (r: Row, msg: string) => { if (!errorSet.has(r)) { errorSet.add(r); errorRows.push({ ...r, _error: msg }); } };
  const now = new Date();
  const truncated = !!input.truncated;

  if (s.target === 'inbound') {
    const r = applyInbound(input.rows, s, now);
    const verb = s.operation === 'delete' ? 'removed' : s.operation === 'insert' ? 'filled where empty' : 'set';
    await ctx.log('info', `Database Write (inbound data): ${s.mappings.map((m) => m.dest).join(', ')} ${verb} on ${input.rows.length} row(s)`, node.id);
    if (r.failed) await ctx.log('warn', `Database Write: ${r.failed} row(s) kept unchanged: ${r.firstError}`, node.id);
    return { out: { rows: r.rows, truncated }, recordsIn: input.rows.length, recordsOut: input.rows.length - r.failed, recordsFailed: r.failed };
  }

  const resolved = await resolveWritableTable(s.schema);
  const table = typeof resolved === 'string' ? resolved : resolved.table;
  if (s.match === 'direct') {
    // Same table in and out: match on the table's own key, the same column name on both sides, exact.
    const pk = (typeof resolved === 'string' ? [] : resolved.primaryKeys).filter((k) => COL_RE.test(k)).slice(0, 5);
    s.keys = (pk.length ? pk : ['id']).map((k) => ({ source: k, dest: k, case_sensitive: true }));
  }
  const maps = compileMappings(s);
  const tableCols = new Map<string, string>();
  if (typeof resolved !== 'string') for (const c of resolved.columns ?? []) if (COL_RE.test(c)) tableCols.set(c.toLowerCase(), c);
  if (!maps.length && tableCols.size && s.operation !== 'delete' && input.rows.length) {
    const skippedCols = Object.keys(input.rows[0]).filter((k) => !tableCols.has(k.toLowerCase()) && !PROTECTED.has(k));
    if (skippedCols.length) await ctx.log('warn', `Database Write: no column mapping, so ${skippedCols.length} inbound column(s) the table does not have are not written: ${skippedCols.slice(0, 10).join(', ')}${skippedCols.length > 10 ? '…' : ''}`, node.id);
  }
  const LOOKUP = 200;
  let inserted = 0, updated = 0, deleted = 0, skipped = 0, failed = 0;
  let firstError: string | null = null;

  for (let i = 0; i < input.rows.length; i += s.batchSize) {
    const batch = input.rows.slice(i, i + s.batchSize);
    // Values to write (not needed for Delete) and the match key of each row.
    const prepared: Array<{ key: string | null; values: Row; src: Row }> = [];
    for (const r of batch) {
      try {
        const values = s.operation === 'delete' ? {} : tableRow(r, maps, now, tableCols);
        prepared.push({ key: s.keys.length ? inboundKey(r, s.keys) : null, values, src: r });
      } catch (e) {
        failed++;
        firstError ??= (e as Error).message;
        markError(r, (e as Error).message);
      }
    }

    // Existing rows of this tenant + environment, found by the first reconcile column, matched on all of them.
    const existing = new Map<string, string[]>();
    if (s.keys.length) {
      const first = s.keys[0];
      const lookupValues = [...new Set(prepared.map((p) => (p.key ? (JSON.parse(p.key) as string[])[0] : null)).filter((v): v is string => v !== null))];
      const cols = ['id', ...new Set(s.keys.map((k) => k.dest))].join(', ');
      for (let k = 0; k < lookupValues.length; k += LOOKUP) {
        const chunk = lookupValues.slice(k, k + LOOKUP);
        let q = ctx.supabase.from(table).select(cols).eq('tenant_id', ctx.tenantId).eq('environment', ctx.environment);
        q = first.case_sensitive ? q.in(first.dest, chunk) : q.filter(first.dest, 'ilike(any)', ilikeAnyList(chunk));
        const { data, error } = await q;
        if (error) throw new Error(`Database Write: look up ${table}.${first.dest} failed: ${error.message}`);
        for (const row of (data ?? []) as Row[]) {
          const tk = tableKey(row, s.keys);
          if (tk === null) continue;
          const list = existing.get(tk) ?? [];
          list.push(String(row.id));
          existing.set(tk, list);
        }
      }
    }

    // The same key twice in one batch: the last row wins.
    const lastIndex = new Map<string, number>();
    prepared.forEach((p, idx) => { if (p.key !== null) lastIndex.set(p.key, idx); });
    const toInsert: Row[] = [];
    const toUpdate: Row[] = [];
    const insertSrc: Row[] = [];
    const updateSrc: Row[] = [];
    const toDelete = new Set<string>();
    for (const [idx, p] of prepared.entries()) {
      if (p.key !== null && lastIndex.get(p.key) !== idx) { skipped++; continue; }
      const ids = p.key === null ? undefined : existing.get(p.key);
      if (s.operation === 'delete') {
        if (ids?.length) ids.forEach((id) => toDelete.add(id)); else skipped++;
        continue;
      }
      if (ids?.length) {
        if (s.operation === 'insert') { skipped++; continue; }
        for (const id of ids) { toUpdate.push({ ...p.values, id, tenant_id: ctx.tenantId, environment: ctx.environment }); updateSrc.push(p.src); }
      } else if (s.operation === 'update') {
        skipped++;
      } else {
        toInsert.push({ ...p.values, tenant_id: ctx.tenantId, environment: ctx.environment });
        insertSrc.push(p.src);
      }
    }

    // Write a batch. With error records on, a failed batch is retried row by row so only the bad rows go to Errors.
    const write = async (rows: Row[], srcs: Row[], verb: string, run: (r: Row[]) => PromiseLike<{ error: { message: string } | null }>) => {
      if (!rows.length) return 0;
      const { error } = await run(rows);
      if (!error) return rows.length;
      if (!outputErrors) throw new Error(`Database Write: ${verb} ${table} failed: ${error.message}`);
      let ok = 0;
      for (let k = 0; k < rows.length; k++) {
        const one = await run([rows[k]]);
        if (one.error) { failed++; firstError ??= one.error.message; markError(srcs[k], one.error.message); } else ok++;
      }
      return ok;
    };
    updated += await write(toUpdate, updateSrc, 'update', (r) => ctx.supabase.from(table).upsert(r, { onConflict: 'id', ignoreDuplicates: false, defaultToNull: false }));
    inserted += await write(toInsert, insertSrc, 'insert into', (r) => ctx.supabase.from(table).insert(r, { defaultToNull: false }));
    const delIds = [...toDelete];
    for (let k = 0; k < delIds.length; k += LOOKUP) {
      const chunk = delIds.slice(k, k + LOOKUP);
      const { error } = await ctx.supabase.from(table).delete().eq('tenant_id', ctx.tenantId).eq('environment', ctx.environment).in('id', chunk);
      if (error) throw new Error(`Database Write: delete from ${table} failed: ${error.message}`);
      deleted += chunk.length;
    }
    await ctx.log('debug', `${table}: ${inserted} inserted, ${updated} updated, ${deleted} deleted, ${skipped} skipped so far`, node.id);
  }

  const on = s.keys.length ? ` on ${s.match === 'direct' ? 'its key ' : ''}${s.keys.map((k) => `${k.source}=${k.dest}${k.case_sensitive ? '' : ' (any case)'}`).join(' + ')}` : '';
  await ctx.log('info', `Database Write → ${table} (${s.operation}${on}): ${inserted} inserted, ${updated} updated, ${deleted} deleted, ${skipped} skipped`, node.id);
  if (failed) await ctx.log('warn', `Database Write: ${failed} row(s) not written${outputErrors ? ' (sent to the Errors output)' : ''}: ${firstError}`, node.id);
  return {
    out: { rows: input.rows, truncated },
    recordsIn: input.rows.length,
    recordsOut: inserted + updated + deleted,
    recordsFailed: failed,
    ...(outputErrors ? {
      branches: {
        written: { rows: input.rows.filter((r) => !errorSet.has(r)), truncated },
        errors: { rows: errorRows, truncated: false },
      },
    } : {}),
  };
}
