// RTM event processor (D-045, spec §4): claim → plan → personalise → mask → record. Runs in the rtm-events
// edge function (fast path right after ingest, and the cron-kicked worker). All persistence goes through
// service-role RPCs in sql/132; this file only decides. `RpcClient` is the tiny slice of supabase-js used,
// so the same code runs against PGlite in the integration test.
import { MAX_ATTEMPTS } from './errors.ts';
import { planDispatches, renderForChannel, type MappingRow, type TemplateRow } from './mapping.ts';
import { maskPayload, maskRecipient } from './mask.ts';
import { eventContext } from './personalize.ts';
import { validatePayload, type SchemaField } from './validate.ts';

export type RpcClient = {
  rpc(fn: string, args?: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message: string } | null }>;
};

type ClaimCtx = {
  event: {
    id: string; received_at: string; tenant_id: string; environment: string; event_name: string;
    external_event_id: string | null; customer_ref: string | null; event_ts: string | null; locale: string | null;
    payload: Record<string, unknown>; source_code: string | null; is_test: boolean; attempts: number;
    /** Direct contacts from the request (sql/136). Absent on events stored before it. */
    contact?: { email?: string | null; mobile?: string | null; token?: string | null } | null;
  };
  event_type: { id: string; status: string; payload_schema: SchemaField[] } | null;
  mappings: MappingRow[];
  templates: Record<string, TemplateRow & { approved_version: TemplateRow['approved_version'] & { settings?: Record<string, unknown> | null } }>;
  customer: { id: string; first_name: string | null; last_name: string | null; full_name: string | null; email: string | null;
    mobile: string | null; city: string | null; country: string | null } | null;
};

export type ProcessSummary = { claimed: number; completed: number; retried: number; dead: number; errors: string[] };

async function call<T = unknown>(db: RpcClient, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as T;
}

/** Turn one claimed event into the result rtm_record_processing stores. Pure: no I/O. */
export function buildResult(ctx: ClaimCtx): Record<string, unknown> {
  const e = ctx.event;
  const payload = e.payload ?? {};
  const schema = ctx.event_type?.payload_schema ?? [];
  const payload_masked = maskPayload(payload, schema);
  const customer_id = ctx.customer?.id ?? null;
  const base = { customer_id, payload_masked };

  if (!ctx.event_type || ctx.event_type.status !== 'active') {
    return { ...base, outcome: 'EVENT_INACTIVE', detail: 'The event was deactivated after it was accepted' };
  }
  // The registry may have changed since ingest; re-check so the stored validation is current.
  const fieldErrors = validatePayload(schema, payload);
  if (fieldErrors.length) {
    return { ...base, outcome: 'PAYLOAD_INVALID', detail: fieldErrors.map((f) => f.message).join('; '), validation: fieldErrors };
  }

  const contact = e.contact ?? {};
  const eventCtx = eventContext({
    eventName: e.event_name, eventId: e.external_event_id, source: e.source_code, customerId: e.customer_ref,
    timestamp: e.event_ts ?? e.received_at, locale: e.locale, email: contact.email, mobile: contact.mobile, payload,
  });
  // {{profile.first_name}} etc. — the Marbee profile, snake_case as in the spec (§5).
  const profile = ctx.customer ? { ...ctx.customer } : null;
  const plan = planDispatches(ctx.mappings ?? [], ctx.templates ?? {}, { payload, event: eventCtx, profile });
  if (!plan.ok) return { ...base, outcome: 'NO_MAPPING', detail: 'No active template is mapped to this event', stages: [] };

  const recipient_label = maskRecipient({
    customerRef: e.customer_ref, email: contact.email ?? ctx.customer?.email, mobile: contact.mobile ?? ctx.customer?.mobile, token: contact.token,
  });
  let sends = 0;
  const dispatches = plan.items.map((item) => {
    const t = item.template;
    const common = {
      mapping_id: item.mapping.id, template_id: t?.id ?? null, template_name: t?.name ?? 'Deleted template',
      channel: t?.channel ?? 'unknown', category: t?.category ?? 'transactional', recipient_label,
    };
    if (item.kind === 'skip') {
      const fail = item.code !== 'CONDITION_NOT_MET';
      return { ...common, action: fail ? 'fail' : 'skip', code: item.code, detail: item.detail,
        template_version_id: t?.approved_version?.id ?? null, template_version: t?.approved_version?.version ?? null, rendered: null };
    }
    const out = renderForChannel(item.channel, item.version, {
      payload, event: eventCtx, profile, locale: e.locale ?? undefined,
    });
    const settings = (item.version.settings ?? {}) as Record<string, unknown>;
    const v = { template_version_id: item.version.id, template_version: item.version.version };
    if (!out.ok) return { ...common, ...v, action: 'fail', code: out.code, detail: out.detail, rendered: null };
    sends += 1;
    return { ...common, ...v, action: 'send', rendered: out.rendered,
      recipient_limit: settings.recipient_limit ?? null };
  });

  return {
    ...base, outcome: 'DISPATCH', dispatches,
    stages: [
      { stage: 'MAPPED', detail: `${plan.items.length} template${plan.items.length === 1 ? '' : 's'}` },
      { stage: 'PERSONALIZED', detail: `${sends} ready to send` },
    ],
  };
}

/** Claim and process up to `limit` due events (or exactly one, by id, for the fast path). Never throws. */
export async function processEvents(db: RpcClient, opts: { limit?: number; eventId?: string | null } = {}): Promise<ProcessSummary> {
  const summary: ProcessSummary = { claimed: 0, completed: 0, retried: 0, dead: 0, errors: [] };
  let claimed: ClaimCtx[];
  try {
    const data = await call<ClaimCtx[] | ClaimCtx | null>(db, 'rtm_claim_events', { p_limit: opts.limit ?? 20, p_event_id: opts.eventId ?? null });
    claimed = Array.isArray(data) ? data : data ? [data] : [];
  } catch (err) {
    summary.errors.push(String((err as Error).message ?? err));
    return summary;
  }
  summary.claimed = claimed.length;

  for (const ctx of claimed) {
    const attempt = ctx.event.attempts;
    try {
      const result = buildResult(ctx);
      const r = await call<{ ok: boolean; reason?: string }>(db, 'rtm_record_processing',
        { p_event_id: ctx.event.id, p_attempt: attempt, p_result: result });
      if (r?.ok) summary.completed += 1;
      else summary.errors.push(`${ctx.event.id}: ${r?.reason ?? 'not recorded'}`);
    } catch (err) {
      const detail = String((err as Error).message ?? err).slice(0, 500);
      summary.errors.push(`${ctx.event.id}: ${detail}`);
      try {
        const s = await call<string>(db, 'rtm_fail_event', {
          p_event_id: ctx.event.id, p_attempt: attempt, p_code: 'ENGINE_ERROR', p_detail: detail, p_retryable: attempt < MAX_ATTEMPTS,
        });
        if (s === 'retry') summary.retried += 1;
        else if (s === 'dead_letter') summary.dead += 1;
      } catch (e2) {
        // The lease expires in 60 s and the next claim retries it; nothing more to do here.
        summary.errors.push(`${ctx.event.id}: fail_event ${String((e2 as Error).message ?? e2)}`);
      }
    }
  }
  return summary;
}
