import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@/contexts/AuthContext';
import { fetchDecisions, type Policy } from '@/lib/decisions';
import { DecisionList } from './DecisionList';
import { ErrorState, Field, Loading, inputClass } from './kit';

export function DecisionResults({ policies }: { policies: Policy[] }) {
  const { tenantId, environment } = useAuth(); const [policy, setPolicy] = useState('');
  const recent = useQuery({ queryKey: ['decisions', tenantId, environment, policy], queryFn: () => fetchDecisions(tenantId, environment, null, policy || null, 50) });
  return (
    <div className="space-y-5">
      <Field label="Policy" className="max-w-xs">{(id) => <select id={id} className={inputClass} value={policy} onChange={(e) => setPolicy(e.target.value)}><option value="">All policies</option>{policies.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}</Field>
      <h2 className="text-base font-semibold text-slate-900">Latest decisions</h2>
      {recent.isPending ? <Loading /> : recent.isError ? <ErrorState error={recent.error} onRetry={() => void recent.refetch()} /> : <DecisionList rows={recent.data} showCustomer />}
    </div>
  );
}
