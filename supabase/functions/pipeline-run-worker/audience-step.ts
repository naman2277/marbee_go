// Audience step (action_audience) — D-047, plan D-044 S3.
//
// Adds, removes or replaces the people in the stream in a STATIC audience (Customer → Audience, cohort_type
// 'static'). Rule-based (dynamic) audiences are refused: their members come from their rules.
// Membership is written where both readers look:
//   • a new cohort_snapshots row with the full member list (the cohort studio shows the latest one), and
//   • cohort_members (what "in cohort" rules compile against, lib/cohorts/compile.ts).
// Every person is looked up in this workspace's customers, so a row can never add someone from another tenant.
// Dry runs and previews skip action steps (index.ts), so they never change an audience.

import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';

type Row = Record<string, unknown>;
type Ctx = {
  supabase: SupabaseClient;
  tenantId: string;
  environment: string;
  runId: string;
  log: (level: 'debug' | 'info' | 'warn' | 'error', message: string, nodeId?: string) => Promise<void>;
};

export const AUDIENCE_MATCH_FIELDS = ['customer_id', 'email', 'mobile'] as const;
export type AudienceOp = 'add' | 'remove' | 'replace';
/** Most members a static audience may hold (one snapshot array). */
export const AUDIENCE_MAX_MEMBERS = 250_000;

const AUD_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const audTxt = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim());

/** Settings as the step uses them; older values (purge_refresh, create, free-text match) map onto them. */
export function audienceSettings(c: Record<string, unknown>, now = new Date()): {
  op: AudienceOp; ref: string; create: boolean; match: (typeof AUDIENCE_MATCH_FIELDS)[number];
} {
  const raw = audTxt(c.operation) || 'add';
  const op: AudienceOp = raw === 'remove' ? 'remove' : raw === 'replace' || raw === 'purge_refresh' ? 'replace' : 'add';
  const create = raw === 'create' || c.create_if_missing === true;
  const date = now.toISOString().slice(0, 10);
  const ref = (audTxt(c.audience_id) || audTxt(c.audience_name))
    .replace(/\{\{\s*(date|today)\s*\}\}|\{date\}/g, date)
    .trim();
  if (!ref) throw new Error('Audience: pick the audience (or type a name and turn on "Create it if it doesn\'t exist")');
  if (raw !== 'add' && raw !== 'remove' && raw !== 'replace' && raw !== 'purge_refresh' && raw !== 'create') {
    throw new Error(`Audience: unknown operation "${raw}"`);
  }
  const m = audTxt(c.match_field).toLowerCase().split(',')[0].trim() || 'customer_id';
  const match = m === 'id' ? 'customer_id' : m === 'phone' ? 'mobile' : m;
  if (!(AUDIENCE_MATCH_FIELDS as readonly string[]).includes(match)) {
    throw new Error(`Audience: match people by customer_id, email or mobile (not "${m}")`);
  }
  return { op, ref, create, match: match as (typeof AUDIENCE_MATCH_FIELDS)[number] };
}

export function audienceSlug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 64) || 'cohort';
}

/** New member list after the operation. */
export function applyAudienceOp(current: string[], people: string[], op: AudienceOp): { members: string[]; added: number; removed: number } {
  const before = new Set(current);
  let after: Set<string>;
  if (op === 'add') after = new Set([...current, ...people]);
  else if (op === 'remove') { const drop = new Set(people); after = new Set(current.filter((id) => !drop.has(id))); }
  else after = new Set(people);
  let added = 0;
  for (const id of after) if (!before.has(id)) added++;
  let removed = 0;
  for (const id of before) if (!after.has(id)) removed++;
  return { members: [...after], added, removed };
}

/** The row's value for the match field (customer_id falls back to id, like the other steps). */
function rowKey(row: Row, match: string): string {
  if (match === 'customer_id') return audTxt(Object.prototype.hasOwnProperty.call(row, 'customer_id') ? row.customer_id : row.id).toLowerCase();
  if (match === 'email') return audTxt(row.email).toLowerCase();
  return audTxt(row.mobile ?? row.phone);
}

/**
 * Customer id per row key, looked up in this tenant's customers (never trusted from the row alone).
 * Emails: customer emails are not normalised (no lower(email) index), so a row matches the email as the row
 * writes it or in lower case; other spellings land on "No profile" (visible on that output and in the log).
 */
async function resolveCustomers(ctx: Ctx, keys: string[], match: string, raws: string[] = keys): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const col = match === 'customer_id' ? 'id' : match;
  const wanted = [...new Set(keys.filter((k) => k && (match !== 'customer_id' || AUD_UUID.test(k))))];
  for (let i = 0; i < wanted.length; i += 200) {
    const chunk = wanted.slice(i, i + 200);
    const ask = match === 'email'
      ? [...new Set([...chunk, ...raws.filter((r) => chunk.includes(r.toLowerCase()))])]
      : chunk;
    const { data, error } = await ctx.supabase
      .from('customers')
      .select(`id, ${col}`)
      .eq('tenant_id', ctx.tenantId)
      .eq('environment', ctx.environment)
      .in(col, ask);
    if (error) throw new Error(`Audience: customer lookup failed: ${error.message}`);
    for (const c of (data ?? []) as Row[]) {
      const k = match === 'customer_id' ? audTxt(c.id).toLowerCase() : match === 'email' ? audTxt(c.email).toLowerCase() : audTxt(c.mobile);
      if (k && !out.has(k)) out.set(k, audTxt(c.id));
    }
  }
  return out;
}

export async function runAudienceStep(
  ctx: Ctx,
  node: { id: string; label: string; config: Record<string, unknown> },
  input: { rows: Row[]; truncated: boolean },
) {
  const s = audienceSettings(node.config);

  // 1. Find (or create) the audience in this workspace.
  const q = ctx.supabase
    .from('audiences')
    .select('id, name, slug, cohort_type')
    .eq('tenant_id', ctx.tenantId)
    .eq('environment', ctx.environment);
  const { data: found, error: findErr } = await (AUD_UUID.test(s.ref) ? q.eq('id', s.ref) : q.eq('slug', audienceSlug(s.ref))).limit(1);
  if (findErr) throw new Error(`Audience lookup failed: ${findErr.message}`);
  let audience = (found?.[0] ?? null) as { id: string; name: string; slug: string; cohort_type?: string } | null;
  if (!audience) {
    if (!s.create || AUD_UUID.test(s.ref)) throw new Error(`Audience "${s.ref}" was not found in this workspace`);
    const { data: made, error: mkErr } = await ctx.supabase.from('audiences').insert({
      tenant_id: ctx.tenantId,
      environment: ctx.environment,
      name: s.ref.slice(0, 120),
      slug: audienceSlug(s.ref),
      description: `Created by workflow step "${node.label}"`,
      schema_slug: 'customer',
      cohort_type: 'static',
      creation_mode: 'diy',
      member_count: 0,
      status: 'active',
    }).select('id, name, slug, cohort_type').single();
    if (mkErr || !made) throw new Error(`Audience "${s.ref}" could not be created: ${mkErr?.message ?? 'no row returned'}`);
    audience = made as typeof audience;
    await ctx.log('info', `Created static audience "${audience!.name}"`, node.id);
  }
  if ((audience!.cohort_type ?? 'dynamic') !== 'static') {
    throw new Error(`Audience "${audience!.name}" is rule-based: its members come from its rules. Pick a static audience, or create one with this step.`);
  }
  const aud = audience!;

  // 2. Who in the stream is a customer of this workspace.
  const keys = input.rows.map((r) => rowKey(r, s.match));
  const idByKey = await resolveCustomers(ctx, keys, s.match, s.match === 'email' ? input.rows.map((r) => audTxt(r.email)) : keys);
  const matched: Row[] = [];
  const unmatched: Row[] = [];
  const people: string[] = [];
  input.rows.forEach((r, i) => {
    const id = idByKey.get(keys[i]);
    if (id) { matched.push(r); people.push(id); } else unmatched.push(r);
  });
  if (s.op === 'replace' && !people.length) {
    throw new Error(`Audience: Replace with nobody would empty "${aud.name}", so nothing was changed (${input.rows.length} row(s) in, none matched a customer by ${s.match})`);
  }

  // 3. Current members (latest snapshot) → new list.
  const { data: snap, error: snapErr } = await ctx.supabase
    .from('cohort_snapshots')
    .select('member_ids')
    .eq('cohort_id', aud.id)
    .order('captured_at', { ascending: false })
    .limit(1);
  if (snapErr) throw new Error(`Audience: could not read current members: ${snapErr.message}`);
  const current = ((snap?.[0] as Row | undefined)?.member_ids as string[] | undefined) ?? [];
  const next = applyAudienceOp(current, people, s.op);
  if (next.members.length > AUDIENCE_MAX_MEMBERS) {
    throw new Error(`Audience "${aud.name}" would have ${next.members.length.toLocaleString()} members; the limit is ${AUDIENCE_MAX_MEMBERS.toLocaleString()}`);
  }

  // 4. Write: snapshot (what the studio shows), cohort_members (what rules read), count.
  const now = new Date().toISOString();
  const { error: insErr } = await ctx.supabase.from('cohort_snapshots').insert({
    cohort_id: aud.id, tenant_id: ctx.tenantId, environment: ctx.environment,
    member_ids: next.members, member_count: next.members.length, captured_at: now,
  });
  if (insErr) throw new Error(`Audience: could not save members: ${insErr.message}`);
  const base = { cohort_id: aud.id, cohort_slug: aud.slug, tenant_id: ctx.tenantId, environment: ctx.environment };
  const write = async (what: string, p: PromiseLike<{ error: { message: string } | null }>) => {
    const { error } = await p;
    if (error) throw new Error(`Audience: ${what} failed: ${error.message}`);
  };
  const currentSet = new Set(current);
  const nextSet = new Set(next.members);
  const toAdd = next.members.filter((id) => !currentSet.has(id));
  const toDrop = current.filter((id) => !nextSet.has(id));
  for (let i = 0; i < toDrop.length; i += 500) {
    await write('removing members', ctx.supabase.from('cohort_members').delete().eq('cohort_id', aud.id).in('customer_id', toDrop.slice(i, i + 500)));
  }
  for (let i = 0; i < toAdd.length; i += 500) {
    await write('adding members', ctx.supabase.from('cohort_members').upsert(
      toAdd.slice(i, i + 500).map((customer_id) => ({ ...base, customer_id, matched_at: now })),
      { onConflict: 'cohort_id,customer_id', ignoreDuplicates: true },
    ));
  }
  await write('updating the count', ctx.supabase.from('audiences')
    .update({ member_count: next.members.length, snapshot_at: now, updated_at: now })
    .eq('id', aud.id).eq('tenant_id', ctx.tenantId));

  const verb = s.op === 'add' ? 'Added' : s.op === 'remove' ? 'Removed' : 'Replaced with';
  await ctx.log(unmatched.length ? 'warn' : 'info',
    `${verb} ${people.length.toLocaleString()} → "${aud.name}": +${next.added} −${next.removed}, now ${next.members.length.toLocaleString()} member(s)`
      + (unmatched.length ? `; ${unmatched.length} row(s) matched no customer by ${s.match}` : ''), node.id);
  return {
    out: { rows: matched, truncated: input.truncated },
    branches: { matched: { rows: matched, truncated: input.truncated }, unmatched: { rows: unmatched, truncated: input.truncated } },
    recordsIn: input.rows.length,
    recordsOut: matched.length,
    recordsFailed: 0,
    checkpoint: { audience_id: aud.id, added: next.added, removed: next.removed, members: next.members.length, unmatched: unmatched.length },
  };
}
