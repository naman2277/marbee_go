import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Card, EmptyState } from '@/components/ui';
import { DecisionCard } from '@/components/loyalty/DecisionCard';
import { DecisionList } from '@/components/loyalty/DecisionList';
import { ErrorState, Field, Loading, inputClass } from '@/components/loyalty/kit';
import { useTenantScope } from '@/contexts/AuthContext';
import type { Customer360 } from '@/lib/customers';
import { fetchDecisions, fetchPolicies, previewDecision } from '@/lib/decisions';

/** Customer 360 → the best next action for this customer, from the same engine that campaigns use. */
export function CustomerOffersPanel({ profile }: { profile: Customer360 }) {
  const { tenantId, environment } = useTenantScope(); const customerId = String(profile.customer.id); const [chosen, setChosen] = useState('');
  const policies = useQuery({ queryKey: ['decision-policies', tenantId, environment], queryFn: () => fetchPolicies(tenantId, environment), enabled: Boolean(tenantId) });
  const live = (policies.data ?? []).filter((p) => p.status === 'active'); const slug = chosen || live[0]?.slug;
  const best = useQuery({ queryKey: ['decision-try', tenantId, environment, slug, customerId, 'any', ''], queryFn: () => previewDecision(tenantId, environment, slug!, customerId, 'any', null), enabled: Boolean(slug) });
  const past = useQuery({ queryKey: ['decisions', tenantId, environment, 'customer', customerId], queryFn: () => fetchDecisions(tenantId, environment, customerId, null), enabled: Boolean(tenantId) });
  if (policies.isPending) return <Loading />;
  if (policies.isError) return <ErrorState error={policies.error} onRetry={() => void policies.refetch()} />;
  return (
    <div className="space-y-6">
      {live.length > 1 && <Field label="Decision policy" className="max-w-xs">{(id) => <select id={id} className={inputClass} value={slug} onChange={(e) => setChosen(e.target.value)}>{live.map((p) => <option key={p.id} value={p.slug}>{p.name}</option>)}</select>}</Field>}
      {!slug ? <Card><EmptyState title="No live decision policy" description="Create a policy and Marbee shows the best next action for every customer here." action={<Link to="/loyalty/decision-engine" className="text-sm font-medium text-brand-600 hover:underline">Open the decision engine</Link>} /></Card>
        : best.isPending ? <Loading rows={3} /> : best.isError ? <ErrorState error={best.error} onRetry={() => void best.refetch()} /> : <DecisionCard decision={best.data} footer={<p className="text-xs text-slate-500">This is what the engine would do now. Nothing was sent or reserved.</p>} />}
      <section><h3 className="mb-3 text-base font-semibold text-slate-900">Earlier decisions</h3>{past.isPending ? <Loading rows={2} /> : past.isError ? <ErrorState error={past.error} /> : <DecisionList rows={past.data} />}</section>
    </div>
  );
}
