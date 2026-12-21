// The sync-job loop of connector-worker (D-060), with database calls injected so it is tested in node.
// One invocation pulls batches until the time budget is spent, saving the cursor after every batch; if the
// budget runs out the job is re-queued and the same run continues next time (resume, no re-reading from start).
import { ConnectorError, detectDrift, hasDrift, recordKey, redact, str } from './core.ts';
import type { ConnectorType, Ctx, RejectedRow } from './core.ts';
import { applyMapping, type MappingRow } from './registry.ts';

export const INGEST_CHUNK = 1000;

export type SyncDeps = {
  startRun: () => Promise<string>;
  /** Upsert keyed rows into the target schema (connector_ingest_batch). */
  ingest: (rows: Array<{ key: string; row: Record<string, unknown> }>) => Promise<{ inserted: number; updated: number; rejected: Array<{ key: string; reason: string }> }>;
  saveCursor: (cursor: Record<string, unknown>) => Promise<void>;
  finishRun: (runId: string, r: { ok: boolean; rowsIn: number; rejected: number; code: string | null; message: string; cursor: Record<string, unknown> | null; errors: RejectedRow[]; drift: unknown }) => Promise<void>;
  now: () => number;
};

export type SyncState = { run_id?: string; rows_in?: number; rejected?: number; inner?: unknown; columns_checked?: boolean; drift?: unknown; final?: unknown };

export async function runSync(type: ConnectorType, ctx: Ctx, mapping: MappingRow[], savedColumns: string[], cursor: SyncState & Record<string, unknown>, deps: SyncDeps, budgetMs: number): Promise<'done' | 'continue' | 'failed'> {
  if (!type.pull) throw new ConnectorError('config', 'This connector cannot pull');
  const started = deps.now();
  const st: SyncState = cursor.run_id ? { ...cursor } : { run_id: await deps.startRun(), rows_in: 0, rejected: 0, inner: cursor.final ?? cursor };
  const keyFields = Array.isArray(ctx.config.key_fields) ? (ctx.config.key_fields as unknown[]).map(str).filter(Boolean) : [];
  const errors: RejectedRow[] = [];
  try {
    for await (const b of type.pull(ctx, st.inner)) {
      if (!st.columns_checked && b.rows.length && savedColumns.length) {
        const d = detectDrift(savedColumns, Object.keys(b.rows[0]));
        if (hasDrift(d)) st.drift = d;
        st.columns_checked = true;
      }
      const mapped = applyMapping(b.rows, mapping);
      const keyed = mapped.map((row) => ({ key: recordKey(row, keyFields), row }));
      // connector_ingest_batch takes at most 1,000 rows per call (sql/161); sources may return more per batch.
      const res = { inserted: 0, updated: 0, rejected: [] as Array<{ key: string; reason: string }> };
      for (let i = 0; i < keyed.length; i += INGEST_CHUNK) {
        const r = await deps.ingest(keyed.slice(i, i + INGEST_CHUNK));
        res.inserted += r.inserted; res.updated += r.updated; res.rejected.push(...r.rejected);
      }
      st.rows_in = (st.rows_in ?? 0) + b.rows.length;
      st.rejected = (st.rejected ?? 0) + b.rejected.length + res.rejected.length;
      errors.push(...b.rejected.slice(0, 50), ...res.rejected.slice(0, 50).map((r, i) => ({ index: i, reason: `${r.key.slice(0, 60)}: ${r.reason}` })));
      st.inner = b.cursor;
      if (b.done) {
        await deps.finishRun(st.run_id!, { ok: true, rowsIn: st.rows_in, rejected: st.rejected, code: null, message: `${st.rows_in} rows read`, cursor: { final: b.cursor }, errors, drift: st.drift ?? null });
        return 'done';
      }
      await deps.saveCursor({ ...st } as Record<string, unknown>);
      if (deps.now() - started > budgetMs) return 'continue';
    }
    await deps.finishRun(st.run_id!, { ok: true, rowsIn: st.rows_in ?? 0, rejected: st.rejected ?? 0, code: null, message: `${st.rows_in ?? 0} rows read`, cursor: { final: st.inner }, errors, drift: st.drift ?? null });
    return 'done';
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Sync failed';
    // Database refusals about setup (no target schema, unmapped columns) are configuration errors, not network faults.
    const err = e instanceof ConnectorError ? e : new ConnectorError(/target schema|mapping|not mapped|no such column/i.test(msg) ? 'config' : 'network', msg);
    // Keep the resume point: the next run continues from the last good batch.
    await deps.finishRun(st.run_id!, { ok: false, rowsIn: st.rows_in ?? 0, rejected: st.rejected ?? 0, code: err.code, message: redact(err.message, ctx.secrets), cursor: { final: st.inner }, errors, drift: st.drift ?? null });
    return 'failed';
  }
}
