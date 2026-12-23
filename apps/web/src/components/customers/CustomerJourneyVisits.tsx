import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown } from 'lucide-react';
import { PathTimeline, VisitSummary } from '@/components/journeys/studio/VisitPath';
import { fetchCustomerVisits } from '@/lib/journey-engine';
import { cn } from '@/lib/utils';

/** Customer 360: every journey this person was in, with their own path through it. */
export function CustomerJourneyVisits({ customerId }: { customerId: string }) {
  const [open, setOpen] = useState<string | null>(null);
  const q = useQuery({ queryKey: ['customer-visits', customerId], queryFn: () => fetchCustomerVisits(customerId), refetchInterval: 30_000, retry: false });
  const box = 'rounded-xl border border-slate-200 bg-white p-5 shadow-sm';
  if (q.isLoading) return <p className={cn(box, 'text-sm text-slate-500')}>Loading journeys…</p>;
  if (q.error) return <p role="alert" className={cn(box, 'text-sm text-red-700')}>{q.error.message}</p>;
  if (!q.data?.length) return <p className={cn(box, 'text-sm text-slate-500')}>This person has not been in a journey yet.</p>;
  return (
    <ul className="space-y-3">
      {q.data.map((v) => (
        <li key={v.id} className={box}>
          <Link to={`/journeys/${v.journey_id}`} className="mb-2 inline-block text-sm font-semibold text-slate-900 hover:text-indigo-700">{v.journey}</Link>
          <VisitSummary v={v} />
          <button type="button" aria-expanded={open === v.id} onClick={() => setOpen(open === v.id ? null : v.id)} className="flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:text-indigo-800">
            <ChevronDown className={cn('h-3.5 w-3.5 transition-transform', open === v.id && 'rotate-180')} />{open === v.id ? 'Hide the path' : 'Show the path'}
          </button>
          {open === v.id && <div className="mt-4"><PathTimeline history={v.history} messages={v.messages} values={v.values} /></div>}
        </li>
      ))}
    </ul>
  );
}
