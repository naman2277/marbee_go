// Decision Engine step (decision_engine): D-075, replaces the scoring of D-050 that lived here.
//
// The decision itself is made in the database (public.decide_actions, sql/202): one engine for workflows, broadcasts,
// journeys and the app. This step only passes the people on, in parts, and puts the answer into columns.
// The request key is this run and this step: a retry or resume gives the same offers and the same codes.
// Tests and previews reserve and record nothing. What is not sent is given back by decision_message_sync (sql/204).

import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';

type Row = Record<string, unknown>;
type Ctx = {
  supabase: SupabaseClient;
  tenantId: string;
  environment: string;
  runId: string;
  run?: { runMode: string };
  log: (level: 'debug' | 'info' | 'warn' | 'error', message: string, nodeId?: string) => Promise<void>;
};

const OD_CHUNK = 500; // the API returns at most 1,000 rows per call
const OD_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const odTxt = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim());
// Names used by steps saved before D-075.
const OD_CHANNELS: Record<string, string> = { push: 'web_push', web: 'any', app: 'any', journey: 'any' };

export function decisionSettings(c: Row) {
  const mode = odTxt(c.mode) === 'fixed' ? 'fixed' : 'engine';
  const policy = mode === 'fixed' ? '' : odTxt(c.policy_slug ?? c.policy);
  const offerId = odTxt(c.offer_id).toLowerCase();
  if (mode === 'engine' && !policy) throw new Error('Decision Engine: choose the decision policy (Loyalty → Decision engine)');
  if (mode === 'fixed' && !OD_UUID.test(offerId)) throw new Error('Decision Engine: choose the offer');
  const channel = odTxt(c.channel);
  return {
    mode, policy, offerId,
    channel: OD_CHANNELS[channel] ?? channel,
    placement: odTxt(c.placement),
    idField: odTxt(c.customer_field) || 'customer_id',
    cartField: odTxt(c.cart_value_field),
    prefix: odTxt(c.output_prefix) || 'offer_',
  };
}

export async function runDecisionStep(ctx: Ctx, node: { id: string; config: Row }, input: { rows: Row[]; truncated: boolean }) {
  const s = decisionSettings(node.config ?? {});
  const recording = !['preview', 'dry_run'].includes(ctx.run?.runMode ?? '');
  const idOf = (r: Row) => odTxt(r[s.idField] ?? r.customer_id ?? r.id).toLowerCase();

  const carts = new Map<string, number>(); // one decision per person per run; the highest cart value counts
  const ids = new Set<string>();
  for (const r of input.rows) {
    const id = idOf(r);
    if (!OD_UUID.test(id)) continue;
    ids.add(id);
    const cart = s.cartField && odTxt(r[s.cartField]) !== '' ? Number(r[s.cartField]) : NaN;
    if (Number.isFinite(cart) && cart >= 0) carts.set(id, Math.max(cart, carts.get(id) ?? 0));
  }

  const decided = new Map<string, Row>();
  const list = [...ids].sort(); // the same parts on a retry
  for (let i = 0; i < list.length; i += OD_CHUNK) {
    const part = list.slice(i, i + OD_CHUNK);
    const context: Row = { only_offers: true };
    if (s.channel) context.channel = s.channel;
    if (s.placement) context.placement = s.placement;
    if (s.mode === 'fixed') context.offer_id = s.offerId;
    if (s.cartField) context.carts = Object.fromEntries(part.filter((id) => carts.has(id)).map((id) => [id, carts.get(id)]));
    const { data, error } = await ctx.supabase.rpc('decide_actions', {
      p_tenant_id: ctx.tenantId, p_environment: ctx.environment, p_policy: s.policy || null, p_customer_ids: part,
      p_context: context, p_request_key: recording ? `run:${ctx.runId}:${node.id}` : null, p_preview: !recording,
    });
    if (error) {
      throw new Error(/decide_actions|PGRST202|42883/i.test(`${error.code ?? ''} ${error.message}`)
        ? 'Decision Engine: run supabase/sql/200 to 204 first' : `Decision Engine: ${error.message}`);
    }
    for (const d of (data ?? []) as Row[]) decided.set(odTxt(d.customer_id), d);
  }

  const offerOut: Row[] = [], noOffer: Row[] = [], holdout: Row[] = [];
  const P = s.prefix;
  for (const r of input.rows) {
    const d = decided.get(idOf(r));
    const base = { ...r, [`${P}reason`]: odTxt(d?.reason) || 'customer_missing', [`${P}decision_id`]: d?.decision_id ?? null };
    if (d?.is_control === true) holdout.push(base);
    else if (!d?.offer_id) noOffer.push(base);
    else offerOut.push({
      ...base,
      [`${P}id`]: d.offer_id, [`${P}name`]: d.offer_name, [`${P}type`]: d.offer_type, [`${P}value`]: d.offer_value, [`${P}text`]: d.offer_text,
      voucher_code: d.voucher_code ?? null, voucher_expires_at: d.voucher_expires_at ?? null,
    });
  }
  await ctx.log('info',
    `${s.mode === 'fixed' ? 'Fixed offer' : `Policy "${s.policy}"`}: ${offerOut.length} with an offer, ${noOffer.length} without, ${holdout.length} in the control group${recording ? '' : ' · test run: nothing reserved or recorded, no codes given'}`,
    node.id);

  return {
    out: { rows: offerOut, truncated: input.truncated },
    branches: {
      offer: { rows: offerOut, truncated: input.truncated },
      no_offer: { rows: noOffer, truncated: input.truncated },
      holdout: { rows: holdout, truncated: input.truncated },
    },
    recordsIn: input.rows.length,
    recordsOut: offerOut.length,
    recordsFailed: 0,
    checkpoint: { policy: s.policy || null, offer: s.offerId || null, offered: offerOut.length, no_offer: noOffer.length, holdout: holdout.length },
  };
}
