// Campaign Send steps (D-029 Phase B). Today: Web Push only, through the existing push outbox
// (enqueue_web_push_internal → push-worker), so exclusions, the daily cap, idempotency and retries
// are the same as Web Push broadcasts. Email / SMS / WhatsApp steps still have no executor and are skipped.
//
// A step sends only when ALL hold (otherwise nothing is queued):
//   - the run is a real run (full/resume/partial — dry runs and previews are skipped earlier in index.ts);
//   - the run carries send_authorization (set only by start_campaign_send — sql/101). Pipeline schedule
//     runs never send: members can edit a workflow's cron, so a recurring send needs its own approval (later);
//   - the workflow belongs to a campaign that is not archived, paused, cancelled or ended;
//   - campaign_approvals has content AND targeting approved for this step, and the graph being executed
//     matches the approved snapshots exactly (approval.ts).

import type { ExecContext, Dataset, ExecResult } from './executors.ts';
import type { GNode } from './graph.ts';
import { approvalSnapshot, snapshotsEqual } from './approval.ts';

/** The step is not sent; the run carries on (state 'skipped', nothing counted as sent). */
export class SkipError extends Error {
  constructor(message: string) { super(message); this.name = 'SkipError'; }
}
/** The step must not send and retrying will not help (state 'failed', no retries). */
export class GateError extends Error {
  constructor(message: string) { super(message); this.name = 'GateError'; }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHUNK = 50_000; // enqueue_web_push_internal accepts up to 50,000 customers per call
const cfgText = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim());
const httpUrl = (v: unknown) => {
  const s = cfgText(v);
  return /^https?:\/\//i.test(s) ? s : '';
};

type Approval = { kind: string; status: string; snapshot: unknown };

async function checkGate(ctx: ExecContext, node: GNode): Promise<{ journeyId: string; deliveryKey: string }> {
  const run = ctx.run;
  if (!run?.sendAuthorization) {
    throw new SkipError('Not sent: campaign messages go out only with Send now or Schedule on the campaign. Test runs and workflow schedules never send.');
  }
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
  if (!journey) throw new GateError('Not sent: the campaign was not found.');
  const meta = ((journey.settings ?? {}) as { campaign?: { cancelled_at?: string } }).campaign ?? {};
  if (journey.status === 'archived') throw new SkipError('Not sent: the campaign is archived.');
  if (journey.status === 'paused') throw new SkipError('Not sent: the campaign is paused.');
  if (meta.cancelled_at) throw new SkipError('Not sent: the campaign was cancelled.');
  if (journey.ends_at && new Date(String(journey.ends_at)).getTime() < Date.now()) throw new SkipError('Not sent: the campaign has ended.');

  const deliveryKey = `${run.jobId}:${node.id}`;
  const { data: rows, error: aErr } = await ctx.supabase
    .from('campaign_approvals')
    .select('kind, status, snapshot')
    .eq('journey_id', journey.id)
    .eq('delivery_key', deliveryKey);
  if (aErr) throw new Error(`Approval lookup failed: ${aErr.message}`);
  const byKind = new Map((rows as Approval[] ?? []).map((r) => [r.kind, r]));
  for (const kind of ['content', 'targeting'] as const) {
    const a = byKind.get(kind);
    if (!a || a.status !== 'approved') throw new GateError(`Not sent: the ${kind} of this delivery is not approved.`);
    if (!snapshotsEqual(a.snapshot, approvalSnapshot(ctx.graph, node.id, kind))) {
      throw new GateError(`Not sent: the ${kind} changed after it was approved. Approve it again, then send.`);
    }
  }

  return { journeyId: String(journey.id), deliveryKey };
}

export async function executeCampaignPush(ctx: ExecContext, node: GNode, input: Dataset): Promise<ExecResult> {
  const provider = cfgText(node.config.provider) || 'fcm';
  if (provider === 'apns') throw new GateError('Apple (APNs) push is not supported. Use Web Push.');

  const { journeyId, deliveryKey } = await checkGate(ctx, node);

  const content: Record<string, unknown> = {
    title: cfgText(node.config.title),
    body: cfgText(node.config.body),
    icon_url: httpUrl(node.config.icon) || undefined,
    image_url: httpUrl(node.config.image) || undefined,
    click_url: httpUrl(node.config.url) || undefined,
  };
  if (!content.title) throw new GateError('Not sent: the push has no title.');
  if (JSON.stringify(content).includes('{{')) {
    throw new GateError('Not sent: personalisation like {{first_name}} is not supported in push yet. Remove it and approve again.');
  }
  if (input.truncated) {
    throw new GateError(`Not sent: the audience is larger than ${ctx.rowCap.toLocaleString()} people, the limit for one run. Narrow the targeting.`);
  }

  const ids: string[] = [];
  let noId = 0;
  const seen = new Set<string>();
  for (const row of input.rows) {
    const id = cfgText(row.customer_id) || cfgText(row.id);
    if (!UUID_RE.test(id)) { noId++; continue; }
    if (!seen.has(id)) { seen.add(id); ids.push(id); }
  }

  const totals = { queued: 0, devices: 0, excluded: 0, duplicate: 0, capped: 0, no_subscription: 0 };
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { data, error } = await ctx.supabase.rpc('enqueue_web_push_internal', {
      p_tenant_id: ctx.tenantId,
      p_environment: ctx.environment,
      p_customer_ids: ids.slice(i, i + CHUNK),
      p_subscriber_ids: [],
      p_content: content,
      // Same key on a retry or resume → the outbox never queues a device twice for this run + step.
      p_idempotency_key: `campaign:${ctx.runId}:${node.id}:${i / CHUNK}`.slice(0, 200),
      p_journey_id: journeyId,
      p_delivery_id: deliveryKey,
      p_delivery_name: node.label,
      p_provider_id: null,
    });
    if (error) throw new Error(`Queueing the push failed: ${error.message}`);
    const r = (data ?? {}) as Record<string, number>;
    for (const k of Object.keys(totals) as Array<keyof typeof totals>) totals[k] += Number(r[k] ?? 0);
  }

  await ctx.log(
    totals.capped ? 'warn' : 'info',
    `Web Push queued for ${totals.queued.toLocaleString()} device(s) · ${ids.length.toLocaleString()} customer(s) · ` +
      `${totals.no_subscription} without a subscription · ${totals.excluded} excluded · ${totals.duplicate} already queued · ` +
      `${totals.capped} over the daily cap${noId ? ` · ${noId} row(s) without a customer id` : ''}`,
    node.id,
    { ...totals, customers: ids.length, no_customer_id: noId },
  );

  return {
    out: input,
    recordsIn: input.rows.length,
    recordsOut: totals.queued,
    recordsFailed: totals.capped,
    checkpoint: { channel: 'web_push', customers: ids.length, no_customer_id: noId, ...totals },
  };
}
