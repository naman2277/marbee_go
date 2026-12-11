// Read Audience source (source_audience): D-053, phase A.
//
// Starts a workflow with the members of a Marbee audience (Customer → Audience):
//   • Static audiences: the latest saved member list (cohort_snapshots), the same list the audience screen shows.
//   • Rule-based audiences: their rules are evaluated here, over every record (not the browser's 5,000-row sample),
//     with the app's own rule evaluator (apps/web/src/lib/schema-filters.ts), so a run picks who the screen picks.
// Customer audiences go through the server audience engine first (sql/142, audience_members_for), which runs
// every rule kind. The rest of this file is the fallback (other schemas, or the engine not installed).
// Refused, never half-run, in that fallback:
//   • behaviour rules (events, counts, retention…) and rules the plain-filter form cannot express;
//   • rules on calculated fields the browser adds (events in the last 7 days, reachability, linked deliveries…);
//   • quick search, which also searches those calculated fields.
// Every read is scoped to the run's workspace and environment.

import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import {
  applyFilterRoot, buildFilterFields, countActiveFilterRules, type FilterNode, type FilterRoot,
} from '../../../apps/web/src/lib/schema-filters.ts';
import type { ExprNode } from '../../../apps/web/src/lib/schema-expressions.ts';

type Row = Record<string, unknown>;
type Ctx = {
  supabase: SupabaseClient;
  tenantId: string;
  environment: string;
  rowCap: number;
  log: (level: 'debug' | 'info' | 'warn' | 'error', message: string, nodeId?: string) => Promise<void>;
};

export const RA_PAGE = 1000;
export const RA_SCAN_CAP = 250_000;
const RA_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const raTxt = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim());

export type AudienceRow = {
  id: string; name: string; schema_slug: string; cohort_type?: string | null; status?: string | null;
  filter_json?: unknown; ir_json?: unknown; quick_search?: string | null;
};

/** Every condition in a cohort IR tree: { kind } of each non-group node (account roll-ups included). */
export function irConditionKinds(ir: unknown): string[] {
  const out: string[] = [];
  const walk = (n: unknown) => {
    if (!n || typeof n !== 'object') return;
    const node = n as { kind?: string; children?: unknown[]; inner?: unknown };
    if (node.kind === 'group') { (node.children ?? []).forEach(walk); return; }
    out.push(String(node.kind ?? 'unknown'));
    if (node.inner) walk(node.inner);
  };
  walk((ir as { root?: unknown } | null)?.root);
  return out;
}

/** A filter tree as the app stores it, or null when it is not one. */
export function filterRootOf(v: unknown): FilterRoot | null {
  const r = (typeof v === 'string' ? (() => { try { return JSON.parse(v); } catch { return null; } })() : v) as FilterRoot | null;
  return r && typeof r === 'object' && r.type === 'group' && Array.isArray(r.children) ? r : null;
}

/** Columns a filter tree reads (fields inside functions included). */
export function filterFieldsUsed(root: FilterRoot): string[] {
  const out = new Set<string>();
  const expr = (e: ExprNode | undefined) => {
    if (!e) return;
    if (e.kind === 'field' && e.field) out.add(e.field);
    if (e.kind === 'func') e.args.forEach(expr);
  };
  const walk = (n: FilterNode) => {
    if (n.type === 'group') n.children.forEach(walk);
    else { expr(n.left); expr(n.right); }
  };
  root.children.forEach(walk);
  return [...out];
}

/**
 * How the audience can be read on the server, or why it cannot. `plainColumns` = the table's real columns
 * (a sample row's keys plus the schema's fields); anything else a rule names is a calculated field.
 */
export function audiencePlan(a: AudienceRow, plainColumns: Set<string>):
  { kind: 'static' } | { kind: 'rules'; root: FilterRoot } | { kind: 'refused'; reason: string } {
  if ((a.cohort_type ?? 'dynamic') === 'static') return { kind: 'static' };
  if (raTxt(a.quick_search)) {
    return { kind: 'refused', reason: 'it uses quick search, which cannot run in a workflow yet. Turn the search into a rule, or make the audience static' };
  }
  const kinds = irConditionKinds(a.ir_json);
  const behaviour = kinds.filter((k) => k !== 'property');
  if (behaviour.length) {
    return { kind: 'refused', reason: `it has behaviour rules (${[...new Set(behaviour)].join(', ')}), which cannot run in a workflow yet. Make it static (snapshot) to use it` };
  }
  const root = filterRootOf(a.filter_json) ?? { type: 'group', id: 'root', logic: 'and', children: [] } as FilterRoot;
  if (JSON.stringify(root).includes('"kind":"rule"')) {
    return { kind: 'refused', reason: 'it has activity rules (events, other audiences, reachability), which need the audience engine (database script 143)' };
  }
  const active = countActiveFilterRules(root);
  if (a.ir_json && kinds.length !== active) {
    return { kind: 'refused', reason: `${kinds.length - active > 0 ? kinds.length - active : 'some'} of its rules use a form a workflow cannot run yet (for example "between" or "is one of", or an incomplete rule). Make it static (snapshot) to use it` };
  }
  const calculated = filterFieldsUsed(root).filter((f) => !plainColumns.has(f));
  if (calculated.length) {
    return { kind: 'refused', reason: `its rules use calculated fields (${calculated.join(', ')}), which cannot run in a workflow yet. Make it static (snapshot) to use it` };
  }
  return { kind: 'rules', root };
}

/** Keep only the chosen columns (all when none are chosen). */
function raPick(rows: Row[], fields: unknown): Row[] {
  const keys = Array.isArray(fields) ? fields.map(raTxt).filter(Boolean) : raTxt(fields).split(',').map((s) => s.trim()).filter(Boolean);
  if (!keys.length) return rows;
  return rows.map((r) => Object.fromEntries(keys.map((k) => [k, r[k] ?? null])));
}

export async function runReadAudience(
  ctx: Ctx, node: { id: string; config: Row }, resolveTable: (ref: string) => Promise<string>,
) {
  const c = node.config ?? {};
  const ref = raTxt(c.audience_id);
  if (!ref) throw new Error('Read Audience: pick an audience');
  const wanted = Math.min(Math.max(1, Math.trunc(Number(c.limit)) || ctx.rowCap), ctx.rowCap);

  // 1. The audience, in this workspace only (by id, else by exact name).
  const base = () => ctx.supabase.from('audiences')
    .select('id, name, schema_slug, cohort_type, status, filter_json, ir_json, quick_search')
    .eq('tenant_id', ctx.tenantId).eq('environment', ctx.environment);
  const { data: found, error } = await (RA_UUID.test(ref) ? base().eq('id', ref) : base().eq('name', ref)).limit(2);
  if (error) throw new Error(`Read Audience: could not load the audience (${error.message})`);
  const list = (found ?? []) as AudienceRow[];
  if (!list.length) throw new Error(`Read Audience: audience "${ref}" was not found in this workspace (${ctx.environment})`);
  if (list.length > 1) throw new Error(`Read Audience: more than one audience is called "${ref}"; pick it from the list instead`);
  const aud = list[0];
  if (aud.status && !['active', 'ready', 'published'].includes(String(aud.status))) {
    await ctx.log('warn', `Audience "${aud.name}" has status "${aud.status}"; reading it anyway`, node.id);
  }
  const table = await resolveTable(aud.schema_slug || 'customers');

  const finish = async (rows: Row[], truncated: boolean, scanned: number, how: string) => {
    const out = raPick(rows, c.selected_fields);
    await ctx.log('info', `Read Audience "${aud.name}" (${how}): ${out.length.toLocaleString()} member(s)${truncated ? ` · stopped at the max of ${wanted.toLocaleString()}` : ''}${scanned ? ` · ${scanned.toLocaleString()} record(s) checked` : ''}`, node.id);
    const endPath = !out.length && raTxt(c.on_empty) === 'end';
    if (!out.length) await ctx.log('warn', endPath ? `Audience "${aud.name}" has no members: the workflow ends here on this path.` : `Audience "${aud.name}" has no members, so the steps after this one get nobody.`, node.id);
    return { out: { rows: out, truncated }, recordsIn: scanned || out.length, recordsOut: out.length, recordsFailed: 0, checkpoint: { audience_id: aud.id, ...(endPath ? { end_path: true } : {}) } };
  };

  // 2a. Customer audiences: the server engine's member list (sql/142, audience_members_for) —
  //     every rule kind, every profile, refreshed first when older than max_age_minutes. Falls
  //     back to the evaluation below when the engine is not installed or can't run these rules.
  if (table === 'customers') {
    const ageCfg = raTxt(c.max_age_minutes) === '' ? NaN : Number(c.max_age_minutes);
    const maxAge = Number.isFinite(ageCfg) && ageCfg >= 0 ? Math.trunc(ageCfg) : 60;
    const ids: string[] = [];
    let serverOk = true;
    for (let from = 0; ids.length <= wanted; from += RA_PAGE) {
      const { data, error: mErr } = await ctx.supabase
        .rpc('audience_members_for', {
          p_tenant_id: ctx.tenantId, p_environment: ctx.environment, p_audience_id: aud.id,
          p_max_age_minutes: maxAge, p_limit: wanted + 1,
        })
        .range(from, from + RA_PAGE - 1);
      if (mErr) {
        serverOk = false;
        await ctx.log('debug', `Audience engine unavailable for "${aud.name}" (${mErr.message}); evaluating the rules here`, node.id);
        break;
      }
      const page = ((data ?? []) as unknown[]).map(raTxt).filter((x) => RA_UUID.test(x));
      ids.push(...page);
      if (page.length < RA_PAGE) break;
    }
    if (serverOk) {
      const take = ids.slice(0, wanted);
      const rows: Row[] = [];
      for (let i = 0; i < take.length; i += 200) {
        const { data, error: rErr } = await ctx.supabase.from(table).select('*')
          .eq('tenant_id', ctx.tenantId).eq('environment', ctx.environment).in('id', take.slice(i, i + 200));
        if (rErr) throw new Error(`Read Audience: could not load members (${rErr.message})`);
        rows.push(...((data ?? []) as Row[]));
      }
      const order = new Map(take.map((id, i) => [id, i]));
      rows.sort((a, b) => (order.get(String(a.id)) ?? 0) - (order.get(String(b.id)) ?? 0));
      return finish(rows, ids.length > wanted, 0, aud.cohort_type === 'static' ? 'static list' : 'audience engine');
    }
  }

  // 2. Columns the table really has: one row's keys + the schema's declared fields.
  const { data: sample } = await ctx.supabase.from(table).select('*').eq('tenant_id', ctx.tenantId).eq('environment', ctx.environment).limit(1);
  const { data: def } = await ctx.supabase.from('schema_definitions').select('id')
    .eq('tenant_id', ctx.tenantId).eq('environment', ctx.environment).eq('table_name', table).limit(1);
  const defId = (def?.[0] as { id?: string } | undefined)?.id;
  const schemaFields = defId
    ? (((await ctx.supabase.from('schema_fields').select('name, field_type').eq('schema_id', defId)).data ?? []) as { name: string; field_type: string }[])
    : [];
  const plain = new Set<string>([...Object.keys((sample?.[0] as Row | undefined) ?? {}), ...schemaFields.map((f) => f.name)]);

  const plan = audiencePlan(aud, plain);
  if (plan.kind === 'refused') throw new Error(`Read Audience: "${aud.name}" cannot be read in a workflow: ${plan.reason}.`);

  // 3a. Static: the latest saved member list, looked up in this workspace's table.
  if (plan.kind === 'static') {
    const { data: snap, error: sErr } = await ctx.supabase.from('cohort_snapshots').select('member_ids')
      .eq('cohort_id', aud.id).eq('tenant_id', ctx.tenantId).order('captured_at', { ascending: false }).limit(1);
    if (sErr) throw new Error(`Read Audience: could not load the member list (${sErr.message})`);
    const ids = ((snap?.[0] as { member_ids?: string[] } | undefined)?.member_ids ?? []).filter((x) => RA_UUID.test(String(x)));
    const take = ids.slice(0, wanted);
    const rows: Row[] = [];
    for (let i = 0; i < take.length; i += 200) {
      const { data, error: rErr } = await ctx.supabase.from(table).select('*')
        .eq('tenant_id', ctx.tenantId).eq('environment', ctx.environment).in('id', take.slice(i, i + 200));
      if (rErr) throw new Error(`Read Audience: could not load members (${rErr.message})`);
      rows.push(...((data ?? []) as Row[]));
    }
    const order = new Map(take.map((id, i) => [id, i]));
    rows.sort((a, b) => (order.get(String(a.id)) ?? 0) - (order.get(String(b.id)) ?? 0));
    if (rows.length < take.length) await ctx.log('warn', `${take.length - rows.length} saved member(s) no longer exist and were skipped`, node.id);
    return finish(rows, ids.length > wanted, 0, 'static list');
  }

  // 3b. Rules: page through every record, keep the matches.
  const fields = buildFilterFields([...plain], schemaFields);
  const kept: Row[] = [];
  let scanned = 0;
  let exhausted = false;
  for (let from = 0; kept.length < wanted && scanned < RA_SCAN_CAP; from += RA_PAGE) {
    const { data, error: pErr } = await ctx.supabase.from(table).select('*')
      .eq('tenant_id', ctx.tenantId).eq('environment', ctx.environment)
      .order('id', { ascending: true }).range(from, from + RA_PAGE - 1);
    if (pErr) throw new Error(`Read Audience: reading ${table} failed (${pErr.message})`);
    const page = (data ?? []) as Row[];
    scanned += page.length;
    for (const r of applyFilterRoot(page, plan.root, fields)) {
      kept.push(r);
      if (kept.length >= wanted) break;
    }
    if (page.length < RA_PAGE) { exhausted = true; break; }
  }
  if (!exhausted && kept.length < wanted && scanned >= RA_SCAN_CAP) {
    await ctx.log('warn', `Stopped after checking ${RA_SCAN_CAP.toLocaleString()} records; later records were not checked.`, node.id);
  }
  return finish(kept, !exhausted && kept.length >= wanted, scanned, 'rules');
}
