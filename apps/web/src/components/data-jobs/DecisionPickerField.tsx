import { useQuery } from '@tanstack/react-query';
import { fetchPolicies } from '@/lib/decisions';
import { fetchOffers } from '@/lib/offers';

/** Workflow step setting: a live decision policy (saved by slug) or a live offer (saved by id). */
export function DecisionPickerField({ source, value, tenantId, environment, onChange }: { source: 'policy' | 'offer'; value: string; tenantId?: string; environment: string; onChange: (v: string) => void }) {
  const list = useQuery({
    queryKey: ['decision-picker', source, tenantId, environment], enabled: Boolean(tenantId), staleTime: 30_000,
    queryFn: async () => source === 'policy' ? (await fetchPolicies(tenantId!, environment)).map((p) => ({ v: p.slug, name: p.name, live: p.status === 'active' })) : (await fetchOffers(tenantId!, environment)).map((o) => ({ v: o.id, name: o.name, live: o.status === 'active' })),
  });
  const what = source === 'policy' ? 'policy' : 'offer'; const rows = (list.data ?? []).filter((x) => x.live || x.v === value);
  return (
    <select aria-label={source === 'policy' ? 'Decision policy' : 'Offer'} value={value} onChange={(e) => onChange(e.target.value)}
      className="w-full rounded-md border border-gray-200 px-2 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-brand-600/40">
      <option value="">{list.isLoading ? 'Loading…' : list.isError ? `Could not load. Close and open this step again.` : rows.length ? `Choose ${source === 'policy' ? 'a policy' : 'an offer'}…` : `No live ${what} yet`}</option>
      {value && !list.isLoading && !rows.some((x) => x.v === value) && <option value={value}>{value} (not found)</option>}
      {rows.map((x) => <option key={x.v} value={x.v}>{x.name}{x.live ? '' : ' (not live)'}</option>)}
    </select>
  );
}
