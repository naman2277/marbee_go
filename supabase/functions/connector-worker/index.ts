// Connector worker (D-060): runs every sync server-side. Called by pg_cron (connector_tick → pg_net) with the
// worker key, never by browsers.
//   1. seal plaintext secrets moved out of config (sql/160 inbox)
//   2. sync jobs: pull → map → idempotent ingest into the target schema, cursor saved per batch, ~100 s budget,
//      re-queued to continue (resume) — health updated in the same transaction as the run (sql/161)
//   3. inbound events: map + ingest stored webhook events
//   4. outbox: signed deliveries for webhook_out / rest_push with retry → DLQ
import { serve } from 'https://deno.land/std@0.208.0/http/server.ts';
import { getServiceClient } from '../_shared/supabase.ts';
import { isServiceCaller } from '../_shared/tenant-guard.ts';
import { constantTimeEqual } from '../_shared/webhook-sig.ts';
import { connectorType, applyMapping, type MappingRow } from '../_shared/connectors/registry.ts';
import { recordKey, redact, str } from '../_shared/connectors/core.ts';
import { deliverOnce } from '../_shared/connectors/webhooks.ts';
import { buildCtx, CONNECTOR_COLS, sealInbox, type ConnectorRow } from '../_shared/connectors/runtime.ts';
import { runSync } from '../_shared/connectors/worker-core.ts';

const BUDGET_MS = 100_000;

function authorized(req: Request): boolean {
  if (isServiceCaller(req)) return true;
  const secret = Deno.env.get('CONNECTOR_WORKER_SECRET') ?? '';
  const h = req.headers.get('authorization') ?? '';
  const token = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  return secret.length >= 32 && constantTimeEqual(token, secret);
}

const mappingOf = (c: ConnectorRow): MappingRow[] => (Array.isArray(c.mapping) ? (c.mapping as MappingRow[]) : []);

serve(async (req) => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  if (!authorized(req)) return new Response('Unauthorized', { status: 401 });
  const service = getServiceClient();
  const started = Date.now();
  const summary = { sealed: 0, jobs: 0, delivered: 0, retried: 0, dead: 0 };
  summary.sealed = await sealInbox(service).catch(() => 0);

  // ---- jobs
  const { data: jobs } = await service.rpc('connector_jobs_claim', { p_limit: 5 });
  for (const job of (jobs ?? []) as Array<{ id: number; connector_id: string; kind: string }>) {
    summary.jobs += 1;
    const { data: row } = await service.from('connectors').select(CONNECTOR_COLS).eq('id', job.connector_id).maybeSingle();
    const c = row as ConnectorRow | null;
    const type = c ? connectorType(c.connector_type) : null;
    if (!c || !type || c.status !== 'active') { await service.rpc('connector_jobs_finish', { p_job: job.id, p_ok: false }); continue; }
    try {
      const ctx = await buildCtx(service, c, { needsXlsx: /\.(xlsx|xlsm|xls)$/i.test(str(c.config?.file_path)) });
      if (job.kind === 'inbound') {
        const { data: evs } = await service.from('connector_inbound_events').select('id, event_id, payload')
          .eq('connector_id', c.id).is('processed_at', null).order('id').limit(500);
        const list = (evs ?? []) as Array<{ id: number; event_id: string; payload: unknown }>;
        const path = str(c.config?.records_path) || str(c.config?.payload_path);
        const keyFields = Array.isArray(c.config?.key_fields) ? (c.config.key_fields as string[]) : [];
        const rows: Array<{ src: Record<string, unknown>; ev: string; i: number }> = [];
        const expandRejected: unknown[] = [];
        for (const e of list) {
          if (type.expandInbound) {
            // Events that only carry an id (Meta leadgen): fetch the record from the source.
            const x = await type.expandInbound(ctx, e.payload);
            x.rows.forEach((src, i) => rows.push({ src, ev: e.event_id, i }));
            expandRejected.push(...x.rejected.map((r) => ({ ...r, event_id: e.event_id })));
            continue;
          }
          const v = path ? path.split('.').reduce<unknown>((a, k) => (a && typeof a === 'object' ? (a as Record<string, unknown>)[k] : undefined), e.payload) : e.payload;
          const arr = Array.isArray(v) ? v : [v];
          arr.filter((x) => x && typeof x === 'object').forEach((x, i) => rows.push({ src: x as Record<string, unknown>, ev: e.event_id, i }));
        }
        const mapped = applyMapping(rows.map((r) => r.src), mappingOf(c));
        const keyed = mapped.map((row, i) => ({ key: keyFields.length ? recordKey(row, keyFields) : `${rows[i].ev}#${rows[i].i}`, row }));
        const runId = (await service.rpc('connector_start_run', { p_connector: c.id, p_kind: 'inbound', p_trigger: 'webhook' })).data as string;
        let rejected = expandRejected.length;
        const errors: unknown[] = expandRejected.slice(0, 50);
        try {
          for (let i = 0; i < keyed.length; i += 1000) {
            const { data: res, error } = await service.rpc('connector_ingest_batch', { p_connector: c.id, p_rows: keyed.slice(i, i + 1000) });
            if (error) throw new Error(error.message);
            rejected += (res?.rejected ?? []).length;
            errors.push(...(res?.rejected ?? []).slice(0, 50));
          }
        } catch (e) {
          // Close the run as failed so health reflects it; events stay unprocessed and are retried next job.
          await service.rpc('connector_finish_run', { p_run: runId, p_ok: false, p_rows_in: rows.length, p_rows_out: 0, p_rejected: rejected, p_bytes: 0, p_code: 'server', p_message: redact(e instanceof Error ? e.message : 'Ingest failed', ctx.secrets).slice(0, 500), p_cursor: null, p_errors: errors });
          throw e;
        }
        if (list.length) await service.from('connector_inbound_events').update({ processed_at: new Date().toISOString() }).in('id', list.map((e) => e.id));
        await service.rpc('connector_finish_run', { p_run: runId, p_ok: true, p_rows_in: rows.length, p_rows_out: 0, p_rejected: rejected, p_bytes: 0, p_code: null, p_message: `${list.length} events processed`, p_cursor: null, p_errors: errors });
        // A full page means more events may be waiting: re-queue so the backlog drains without a new webhook.
        await service.rpc('connector_jobs_finish', { p_job: job.id, p_ok: true, p_requeue: list.length === 500 });
        continue;
      }
      const saved = (c.config?.saved_columns as string[] | undefined) ?? [];
      const outcome = await runSync(type, ctx, mappingOf(c), saved, (c.sync_cursor ?? {}) as Record<string, unknown>, {
        startRun: async () => (await service.rpc('connector_start_run', { p_connector: c.id, p_kind: 'sync', p_trigger: 'schedule' })).data as string,
        ingest: async (rows) => {
          const { data, error } = await service.rpc('connector_ingest_batch', { p_connector: c.id, p_rows: rows });
          if (error) throw new Error(error.message);
          return data;
        },
        saveCursor: async (cur) => { await service.from('connectors').update({ sync_cursor: cur }).eq('id', c.id); },
        finishRun: async (runId, r) => {
          await service.rpc('connector_finish_run', { p_run: runId, p_ok: r.ok, p_rows_in: r.rowsIn, p_rows_out: 0, p_rejected: r.rejected, p_bytes: 0,
            p_code: r.code, p_message: r.message, p_cursor: r.cursor, p_errors: r.errors, p_drift: r.drift });
        },
        now: () => Date.now(),
      }, Math.max(10_000, BUDGET_MS - (Date.now() - started)));
      await service.rpc('connector_jobs_finish', { p_job: job.id, p_ok: outcome !== 'failed', p_requeue: outcome === 'continue' });
    } catch (e) {
      console.error('connector job failed', job.id, e instanceof Error ? e.message : e);
      await service.rpc('connector_jobs_finish', { p_job: job.id, p_ok: false });
    }
    if (Date.now() - started > BUDGET_MS) break;
  }

  // ---- outbox
  if (Date.now() - started < BUDGET_MS) {
    const { data: due } = await service.rpc('connector_outbox_claim', { p_limit: 100 });
    const ctxCache = new Map<string, Awaited<ReturnType<typeof buildCtx>>>();
    for (const o of (due ?? []) as Array<{ id: number; connector_id: string; event_id: string; topic: string; payload: unknown; attempts: number }>) {
      let r: Awaited<ReturnType<typeof deliverOnce>>;
      try {
        let ctx = ctxCache.get(o.connector_id);
        if (!ctx) {
          const { data: row } = await service.from('connectors').select(CONNECTOR_COLS).eq('id', o.connector_id).maybeSingle();
          if (!row) { await service.rpc('connector_outbox_complete', { p_id: o.id, p_outcome: 'dead', p_status: null, p_error: 'Connector removed', p_retry_ms: null }); continue; }
          ctx = await buildCtx(service, row as ConnectorRow);
          ctxCache.set(o.connector_id, ctx);
        }
        r = await deliverOnce(ctx, { eventId: o.event_id, topic: o.topic, payload: o.payload, attempt: o.attempts });
      } catch (e) {
        // One broken connector must not stall every tenant's deliveries: retry this row later, carry on.
        console.error('outbox row failed', o.id, e instanceof Error ? e.message : e);
        r = { outcome: 'retry', error: 'Delivery could not be prepared', retryInMs: 60_000 } as Awaited<ReturnType<typeof deliverOnce>>;
      }
      summary[r.outcome === 'delivered' ? 'delivered' : r.outcome === 'retry' ? 'retried' : 'dead'] += 1;
      await service.rpc('connector_outbox_complete', { p_id: o.id, p_outcome: r.outcome, p_status: r.status ?? null, p_error: r.error ?? null, p_retry_ms: r.retryInMs ?? null });
      if (Date.now() - started > BUDGET_MS) break;
    }
  }
  return new Response(JSON.stringify(summary), { headers: { 'content-type': 'application/json' } });
});
