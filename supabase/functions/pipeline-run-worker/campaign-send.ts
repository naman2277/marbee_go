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
import { scanTokens, valueText } from '../_shared/push-personalization.ts';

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
const P_CHUNK = 2_000; // campaign_delivery_set_personalization accepts up to 5,000 rows per call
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

/** The Web Push channel (channel_providers) this step sends through: the one picked on the step, else the
 *  environment default. Pinned on the delivery at preparation so Send now cannot silently switch channel. */
async function resolveChannel(ctx: ExecContext, node: GNode): Promise<{ id: string; name: string }> {
  const picked = cfgText(node.config.provider_id);
  if (picked && !UUID_RE.test(picked)) throw new GateError('Not prepared: the Web Push channel on this step is not valid. Pick it again.');
  let q = ctx.supabase
    .from('channel_providers')
    .select('id, name, status')
    .eq('tenant_id', ctx.tenantId)
    .eq('environment', ctx.environment)
    .eq('channel', 'web_push');
  q = picked ? q.eq('id', picked) : q.eq('is_default', true);
  const { data, error } = await q.limit(1).maybeSingle();
  if (error) throw new Error(`Channel lookup failed: ${error.message}`);
  if (!data) {
    throw new GateError(picked
      ? 'Not prepared: the Web Push channel picked on this step no longer exists. Pick another channel.'
      : 'Not prepared: no default Web Push channel in this environment. Pick a channel on the step or set a default in Channels.');
  }
  if (data.status && data.status !== 'active') throw new GateError(`Not prepared: the Web Push channel "${data.name}" is disabled.`);
  return { id: String(data.id), name: String(data.name ?? 'Web Push') };
}

/** Name of the Web Push template the step was built from (display only; the step's own fields are what is sent). */
async function templateName(ctx: ExecContext, node: GNode): Promise<{ id: string; name: string } | null> {
  const id = cfgText(node.config.content_template_id);
  if (!id || !UUID_RE.test(id)) return null;
  const { data } = await ctx.supabase
    .from('content_templates')
    .select('id, name')
    .eq('id', id)
    .eq('tenant_id', ctx.tenantId)
    .maybeSingle();
  return { id, name: String(data?.name ?? cfgText(node.config.template_name) ?? 'Template') || 'Template' };
}

async function rpc<T>(ctx: ExecContext, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await ctx.supabase.rpc(fn, args);
  if (error) throw new Error(`${fn} failed: ${error.message}`);
  return data as T;
}

/** Who a Send step targets (D-034).
 *  - `ids`: customer ids, one per person. A row's own `id` is a customer id only when the row has no
 *    `customer_id` column (a customers row).
 *  - `deviceIds`: rows that have a `customer_id` column but leave it empty — anonymous Web Push devices
 *    (web_push_subscribers). Their `id` is a device id: it is never used as a customer id, only offered to
 *    campaign_delivery_add_devices, which keeps it only if it is an anonymous device of this workspace.
 *  - `noId`: rows with neither. */
export function recipientIds(rows: Record<string, unknown>[]): { ids: string[]; deviceIds: string[]; noId: number; duplicates: number } {
  const ids: string[] = [];
  const deviceIds: string[] = [];
  let noId = 0;
  let duplicates = 0;
  const seen = new Set<string>();
  const seenDevice = new Set<string>();
  for (const row of rows) {
    const hasCustomerCol = Object.prototype.hasOwnProperty.call(row, 'customer_id');
    const id = cfgText(hasCustomerCol ? row.customer_id : row.id).toLowerCase();
    if (UUID_RE.test(id)) {
      if (seen.has(id)) { duplicates++; continue; }
      seen.add(id);
      ids.push(id);
      continue;
    }
    const device = hasCustomerCol ? cfgText(row.id).toLowerCase() : '';
    if (!UUID_RE.test(device)) { noId++; continue; }
    if (seenDevice.has(device)) { duplicates++; continue; }
    seenDevice.add(device);
    deviceIds.push(device);
  }
  return { ids, deviceIds, noId, duplicates };
}

/** Per-recipient values of the personalisation columns (D-035), keyed like recipientIds: a customer row by its
 *  customer id (`c`), an anonymous device row by its device id (`s`). The first row of a recipient wins;
 *  only non-empty values are kept. */
export function personalizationRows(
  rows: Record<string, unknown>[],
  columns: string[],
): Array<{ c?: string; s?: string; v: Record<string, string> }> {
  if (columns.length === 0) return [];
  const out: Array<{ c?: string; s?: string; v: Record<string, string> }> = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const hasCustomerCol = Object.prototype.hasOwnProperty.call(row, 'customer_id');
    const id = cfgText(hasCustomerCol ? row.customer_id : row.id).toLowerCase();
    let key: { c?: string; s?: string };
    if (UUID_RE.test(id)) key = { c: id };
    else {
      const device = hasCustomerCol ? cfgText(row.id).toLowerCase() : '';
      if (!UUID_RE.test(device)) continue;
      key = { s: device };
    }
    const k = key.c ? `c:${key.c}` : `s:${key.s}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const v: Record<string, string> = {};
    for (const col of columns) {
      const text = valueText(row[col]).trim();
      if (text) v[col] = text;
    }
    if (Object.keys(v).length > 0) out.push({ ...key, v });
  }
  return out;
}

const TZ_RE = /^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+){0,2}$/;

export async function executeCampaignPush(ctx: ExecContext, node: GNode, input: Dataset): Promise<ExecResult> {
  const provider = cfgText(node.config.provider) || 'fcm';
  if (provider === 'apns') throw new GateError('Apple (APNs) push is not supported. Use Web Push.');

  await checkCampaign(ctx);
  const channel = await resolveChannel(ctx, node);
  const template = await templateName(ctx, node);

  const content: Record<string, unknown> = {
    title: cfgText(node.config.title),
    body: cfgText(node.config.body),
    icon_url: httpUrl(node.config.icon) || undefined,
    image_url: httpUrl(node.config.image) || undefined,
    click_url: httpUrl(node.config.url) || undefined,
  };
  if (!content.title) throw new GateError('Not prepared: the push has no title.');
  // Badge, buttons and delivery behaviour (D-037). push-worker's normalizeContent applies the same limits again.
  const badge = httpUrl(node.config.badge);
  if (badge) content.badge_url = badge;
  const rawActions = Array.isArray(node.config.actions) ? (node.config.actions as Array<Record<string, unknown>>) : [];
  const actions = rawActions.slice(0, 2)
    .map((a, i) => ({ action: `action_${i + 1}`, title: cfgText(a?.title).slice(0, 40), url: httpUrl(a?.url) || undefined }))
    .filter((a) => a.title);
  if (actions.length) content.actions = actions;
  if (node.config.require_interaction === true) content.require_interaction = true;
  const ttlHours = Number(node.config.ttl_hours);
  if (Number.isFinite(ttlHours) && ttlHours > 0) content.ttl_seconds = Math.min(Math.round(ttlHours), 672) * 3600;
  // Personalisation (D-035): tokens in title, body and link only; filled in per recipient at send time (sql/114).
  if (`${node.config.icon ?? ''}${node.config.image ?? ''}${node.config.badge ?? ''}${JSON.stringify(rawActions)}`.includes('{{')) {
    throw new GateError('Not prepared: personalisation is allowed in the title, body and click link only.');
  }
  const tokens = scanTokens(String(content.title), String(content.body ?? ''), String(content.click_url ?? ''));
  if (tokens.problems.length) throw new GateError(`Not prepared: ${tokens.problems[0]}`);
  if (tokens.columns.length && input.rows.length) {
    const present = new Set<string>();
    for (const row of input.rows.slice(0, 200)) Object.keys(row).forEach((k) => present.add(k));
    const missing = tokens.columns.filter((c) => !present.has(c));
    if (missing.length) {
      throw new GateError(`Not prepared: the rows reaching this step have no column ${missing.map((c) => `"${c}"`).join(', ')} used in the message.`);
    }
  }
  if (tokens.columns.length || tokens.system.length) {
    const tz = cfgText(node.config.personalization_tz);
    content.personalization_tz = TZ_RE.test(tz) ? tz : 'UTC';
  }
  if (input.truncated) {
    throw new GateError(`Not prepared: the audience is larger than ${ctx.rowCap.toLocaleString()} people, the limit for one run. Narrow the targeting.`);
  }

  const { ids, deviceIds, noId: noIdRows, duplicates } = recipientIds(input.rows);
  let noId = noIdRows;

  const stats: Record<string, unknown> = {
    rows: input.rows.length,
    no_customer_id: noId,
    duplicates,
    channel_name: channel.name,
    ...(tokens.columns.length ? { personalization_columns: tokens.columns } : {}),
    ...(template ? { template_id: template.id, template_name: template.name } : {}),
  };
  const begun = await rpc<{ id: string; status: string; existing?: boolean }>(ctx, 'campaign_delivery_begin', {
    p_tenant_id: ctx.tenantId,
    p_environment: ctx.environment,
    p_run_id: ctx.runId,
    p_job_id: ctx.run!.jobId,
    p_node_id: node.id,
    p_name: node.label,
    p_content: JSON.parse(JSON.stringify(content)),
    p_content_snapshot: approvalSnapshot(ctx.graph, node.id, 'content'),
    p_stats: stats,
    p_provider_id: channel.id,
  });
  const deliveryId = begun.id;

  if (begun.existing) {
    // A retry or resume of a step that was already prepared: never prepare (or send) twice.
    await ctx.log('info', `Delivery already ${begun.status}; nothing to prepare again.`, node.id, { delivery_id: deliveryId });
    return { out: input, recordsIn: input.rows.length, recordsOut: 0, recordsFailed: 0, checkpoint: { channel: 'web_push', delivery_id: deliveryId, delivery_status: begun.status } };
  }

  let counts: { targeted: number; excluded: number; targetable: number };
  let notACustomer = 0;
  try {
    let added = 0;
    for (let i = 0; i < ids.length; i += CHUNK) {
      added += Number(await rpc<number>(ctx, 'campaign_delivery_add_recipients', { p_delivery_id: deliveryId, p_customer_ids: ids.slice(i, i + CHUNK) })) || 0;
    }
    // Ids the delivery skipped (sql/110): not a customer of this workspace, e.g. deleted since the audience was read.
    // Kept on the delivery so its Exclusions tab accounts for every row the workflow passed in.
    notACustomer = Math.max(0, ids.length - added);
    // Anonymous Web Push devices (no customer profile): one recipient row per device (sql/111).
    let devicesAdded = 0;
    for (let i = 0; i < deviceIds.length; i += CHUNK) {
      const { data, error } = await ctx.supabase.rpc('campaign_delivery_add_devices', { p_delivery_id: deliveryId, p_subscriber_ids: deviceIds.slice(i, i + CHUNK) });
      if (error) {
        // sql/111 not run yet: keep the old behaviour (devices are counted, not sent to) instead of failing.
        if (/campaign_delivery_add_devices|PGRST202|42883/i.test(`${error.code ?? ''} ${error.message}`)) {
          await ctx.log('warn', 'Anonymous devices were not added: run supabase/sql/111 to let campaigns reach them.', node.id);
          break;
        }
        throw new Error(`campaign_delivery_add_devices failed: ${error.message}`);
      }
      devicesAdded += Number(data) || 0;
    }
    // Rows that are neither a customer nor an anonymous device of this workspace.
    noId += deviceIds.length - devicesAdded;
    // Personalisation values per recipient (D-035), filled into the message at send time.
    const pRows = personalizationRows(input.rows, tokens.columns);
    for (let i = 0; i < pRows.length; i += P_CHUNK) {
      const { error } = await ctx.supabase.rpc('campaign_delivery_set_personalization', { p_delivery_id: deliveryId, p_rows: pRows.slice(i, i + P_CHUNK) });
      if (error) {
        throw new Error(/campaign_delivery_set_personalization|PGRST202|42883/i.test(`${error.code ?? ''} ${error.message}`)
          ? 'Personalisation needs supabase/sql/114 to be run first.'
          : `campaign_delivery_set_personalization failed: ${error.message}`);
      }
    }
    if (notACustomer || devicesAdded || noId !== noIdRows) {
      const { error: statsErr } = await ctx.supabase
        .from('deliveries')
        .update({ stats: { ...stats, no_customer_id: noId, not_a_customer: notACustomer, devices: devicesAdded } })
        .eq('id', deliveryId)
        .eq('tenant_id', ctx.tenantId);
      if (statsErr) await ctx.log('warn', `Could not record row counts on the delivery: ${statsErr.message}`, node.id);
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
      `(${counts.excluded.toLocaleString()} excluded${noId ? ` · ${noId} row(s) with no customer or active device` : ''}` +
      `${notACustomer ? ` · ${notACustomer} id(s) not a customer of this workspace` : ''}` +
      `${duplicates ? ` · ${duplicates} duplicate row(s)` : ''}). Nothing is sent until someone presses Send now on the campaign.`,
    node.id,
    { delivery_id: deliveryId, ...counts, no_customer_id: noId, not_a_customer: notACustomer, duplicates },
  );

  // records_out = 0: preparing is not sending (the dashboard counts sends from the delivery, not the step).
  return {
    out: input,
    recordsIn: input.rows.length,
    recordsOut: 0,
    recordsFailed: 0,
    checkpoint: { channel: 'web_push', delivery_id: deliveryId, delivery_status: 'ready', ...counts, no_customer_id: noId, not_a_customer: notACustomer, duplicates },
  };
}
