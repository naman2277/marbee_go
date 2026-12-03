// Campaign Send steps (D-030, delivery lifecycle). Today: Web Push only.
//
// A Send step no longer sends. It PREPARES a delivery (SQL 105):
//   1. preparing   — campaign_delivery_begin + one customer_delivery_log row per person ('pending')
//   2. suppressing — campaign_delivery_suppress applies exclusion list → deleted/merged → no subscription
//   3. ready       — a person with journeys.publish presses Send now on the campaign (send_campaign_delivery),
//                    which queues the push outbox (same exclusions, daily cap, idempotency and retries as
//                    broadcasts). Nothing in this file ever sends.
//
// Prepares only when:
//   - the run is a real run (dry runs and previews skip Send steps earlier, in index.ts);
//   - the workflow belongs to a campaign that is not archived, paused, cancelled or ended.
// Content approval is checked at Send now against the content snapshot stored here.
// Email / SMS / WhatsApp steps still have no executor and are skipped.

import type { ExecContext, Dataset, ExecResult } from './executors.ts';
import type { GNode } from './graph.ts';
import { approvalSnapshot } from './approval.ts';

/** The step is not prepared; the run carries on (state 'skipped'). */
export class SkipError extends Error {
  constructor(message: string) { super(message); this.name = 'SkipError'; }
}
/** The step cannot be prepared and retrying will not help (state 'failed', no retries). */
export class GateError extends Error {
  constructor(message: string) { super(message); this.name = 'GateError'; }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHUNK = 5_000; // campaign_delivery_add_recipients accepts up to 10,000 per call
const cfgText = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim());
const httpUrl = (v: unknown) => {
  const s = cfgText(v);
  return /^https?:\/\//i.test(s) ? s : '';
};

async function checkCampaign(ctx: ExecContext): Promise<void> {
  const run = ctx.run;
  if (!run) throw new SkipError('Not prepared: no run context.');
  const { data: job, error: jobErr } = await ctx.supabase
    .from('data_jobs')
    .select('campaign_id')
    .eq('id', run.jobId)
    .eq('tenant_id', ctx.tenantId)
    .maybeSingle();
  if (jobErr) throw new Error(`Campaign lookup failed: ${jobErr.message}`);
  if (!job?.campaign_id) throw new SkipError('Not sent: only workflows that belong to a campaign can send.');

  const { data: journey, error: jErr } = await ctx.supabase
    .from('journeys')
    .select('id, status, ends_at, settings')
    .eq('id', job.campaign_id)
    .eq('tenant_id', ctx.tenantId)
    .maybeSingle();
  if (jErr) throw new Error(`Campaign lookup failed: ${jErr.message}`);
  if (!journey) throw new GateError('Not prepared: the campaign was not found.');
  const meta = ((journey.settings ?? {}) as { campaign?: { cancelled_at?: string } }).campaign ?? {};
  if (journey.status === 'archived') throw new SkipError('Not prepared: the campaign is archived.');
  if (journey.status === 'paused') throw new SkipError('Not prepared: the campaign is paused.');
  if (meta.cancelled_at) throw new SkipError('Not prepared: the campaign was cancelled.');
  if (journey.ends_at && new Date(String(journey.ends_at)).getTime() < Date.now()) throw new SkipError('Not prepared: the campaign has ended.');
}

async function rpc<T>(ctx: ExecContext, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await ctx.supabase.rpc(fn, args);
  if (error) throw new Error(`${fn} failed: ${error.message}`);
  return data as T;
}

export async function executeCampaignPush(ctx: ExecContext, node: GNode, input: Dataset): Promise<ExecResult> {
  const provider = cfgText(node.config.provider) || 'fcm';
  if (provider === 'apns') throw new GateError('Apple (APNs) push is not supported. Use Web Push.');

  await checkCampaign(ctx);

  const content: Record<string, unknown> = {
    title: cfgText(node.config.title),
    body: cfgText(node.config.body),
    icon_url: httpUrl(node.config.icon) || undefined,
    image_url: httpUrl(node.config.image) || undefined,
    click_url: httpUrl(node.config.url) || undefined,
  };
  if (!content.title) throw new GateError('Not prepared: the push has no title.');
  if (JSON.stringify(content).includes('{{')) {
    throw new GateError('Not prepared: personalisation like {{first_name}} is not supported in push yet. Remove it.');
  }
  if (input.truncated) {
    throw new GateError(`Not prepared: the audience is larger than ${ctx.rowCap.toLocaleString()} people, the limit for one run. Narrow the targeting.`);
  }

  const ids: string[] = [];
  let noId = 0;
  let duplicates = 0;
  const seen = new Set<string>();
  for (const row of input.rows) {
    const id = (cfgText(row.customer_id) || cfgText(row.id)).toLowerCase();
    if (!UUID_RE.test(id)) { noId++; continue; }
    if (seen.has(id)) { duplicates++; continue; }
    seen.add(id);
    ids.push(id);
  }

  const begun = await rpc<{ id: string; status: string; existing?: boolean }>(ctx, 'campaign_delivery_begin', {
    p_tenant_id: ctx.tenantId,
    p_environment: ctx.environment,
    p_run_id: ctx.runId,
    p_job_id: ctx.run!.jobId,
    p_node_id: node.id,
    p_name: node.label,
    p_content: JSON.parse(JSON.stringify(content)),
    p_content_snapshot: approvalSnapshot(ctx.graph, node.id, 'content'),
    p_stats: { rows: input.rows.length, no_customer_id: noId, duplicates },
  });
  const deliveryId = begun.id;

  if (begun.existing) {
    // A retry or resume of a step that was already prepared: never prepare (or send) twice.
    await ctx.log('info', `Delivery already ${begun.status}; nothing to prepare again.`, node.id, { delivery_id: deliveryId });
    return { out: input, recordsIn: input.rows.length, recordsOut: 0, recordsFailed: 0, checkpoint: { channel: 'web_push', delivery_id: deliveryId, delivery_status: begun.status } };
  }

  let counts: { targeted: number; excluded: number; targetable: number };
  try {
    for (let i = 0; i < ids.length; i += CHUNK) {
      await rpc<number>(ctx, 'campaign_delivery_add_recipients', { p_delivery_id: deliveryId, p_customer_ids: ids.slice(i, i + CHUNK) });
    }
    await rpc<null>(ctx, 'campaign_delivery_mark_suppressing', { p_delivery_id: deliveryId });
    counts = await rpc<{ targeted: number; excluded: number; targetable: number }>(ctx, 'campaign_delivery_suppress', { p_delivery_id: deliveryId });
  } catch (e) {
    // Shown on the delivery as Failed; a retry of this step starts the preparation again.
    await ctx.supabase.rpc('campaign_delivery_fail', { p_delivery_id: deliveryId, p_error: e instanceof Error ? e.message : String(e) });
    throw e;
  }

  await ctx.log(
    'info',
    `Delivery ready to send: ${counts.targetable.toLocaleString()} of ${counts.targeted.toLocaleString()} people ` +
      `(${counts.excluded.toLocaleString()} excluded${noId ? ` · ${noId} row(s) without a customer id` : ''}` +
      `${duplicates ? ` · ${duplicates} duplicate row(s)` : ''}). Nothing is sent until someone presses Send now on the campaign.`,
    node.id,
    { delivery_id: deliveryId, ...counts, no_customer_id: noId, duplicates },
  );

  // records_out = 0: preparing is not sending (the dashboard counts sends from the delivery, not the step).
  return {
    out: input,
    recordsIn: input.rows.length,
    recordsOut: 0,
    recordsFailed: 0,
    checkpoint: { channel: 'web_push', delivery_id: deliveryId, delivery_status: 'ready', ...counts, no_customer_id: noId, duplicates },
  };
}
