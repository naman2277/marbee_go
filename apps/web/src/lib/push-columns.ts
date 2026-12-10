// Columns a Web Push Send step can personalise with (D-035), when the builder has no rows of the step before it
// (campaign runs happen on the server, so the browser rarely has them). Read from the step's upstream "Read"
// sources: their picked fields, else the schema registry, else the keys of one row of the table.
import { supabase } from '@/lib/supabase';

export type UpstreamSource = { table: string; fields: string[] };

/** Never offered: ids of the workspace and secrets. */
const HIDDEN = /tenant_id|^environment$|password|secret|token|api_key/i;

export function visibleColumns(cols: string[]): string[] {
  return [...new Set(cols)].filter((c) => c && !c.startsWith('_') && !HIDDEN.test(c));
}

/** Read sources upstream of a step: walks back through every step until it reaches Read steps. */
export function upstreamSources(
  stepId: string,
  nodes: { id: string; stepType: string; config: Record<string, unknown> }[],
  edges: { fromId: string; toId: string }[],
): UpstreamSource[] {
  const out: UpstreamSource[] = [];
  const seen = new Set<string>();
  const queue = edges.filter((e) => e.toId === stepId).map((e) => e.fromId);
  while (queue.length) {
    const id = queue.shift()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const n = nodes.find((x) => x.id === id);
    if (!n) continue;
    const table = typeof n.config.table_name === 'string' ? n.config.table_name : '';
    if (n.stepType === 'source' && table) {
      const fields = Array.isArray(n.config.selected_fields) ? (n.config.selected_fields as unknown[]).filter((f): f is string => typeof f === 'string') : [];
      out.push({ table, fields });
      continue;
    }
    edges.filter((e) => e.toId === id).forEach((e) => queue.push(e.fromId));
  }
  return out;
}

export async function fetchSourceColumns(tenantId: string, environment: string, sources: UpstreamSource[]): Promise<string[]> {
  const cols: string[] = [];
  for (const s of sources) {
    if (s.fields.length) {
      cols.push(...s.fields);
      continue;
    }
    const { data: defs } = await supabase
      .from('schema_definitions')
      .select('table_name, schema_fields(name, sort_order)')
      .eq('tenant_id', tenantId)
      .eq('environment', environment)
      .eq('table_name', s.table)
      .limit(1);
    const sf = ((defs?.[0]?.schema_fields ?? []) as { name: string; sort_order?: number }[]).slice().sort((a, b) => (a.sort_order ?? 999) - (b.sort_order ?? 999));
    if (sf.length) {
      cols.push(...sf.map((f) => f.name));
      continue;
    }
    // No registry entry: the keys of one row (RLS keeps it to this workspace).
    if (!/^[a-z_][a-z0-9_]{0,62}$/.test(s.table)) continue;
    const { data: rows } = await supabase.from(s.table).select('*').eq('tenant_id', tenantId).limit(1);
    if (rows?.[0]) cols.push(...Object.keys(rows[0] as Record<string, unknown>));
  }
  return visibleColumns(cols);
}
