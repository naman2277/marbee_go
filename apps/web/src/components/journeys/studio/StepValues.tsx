// What a step can use from the steps before it, and what it passes on (D-084).
import { useMemo, useState } from 'react';
import { useQueries } from '@tanstack/react-query';
import { fetchEventDetails, stepValues, valuesBefore, type JourneyEdge, type JourneyNode, type StepConfig, type StepValues } from '@/lib/journey-engine';

/** Values with the details of events filled in from events this workspace received. */
function useNames(v: StepValues, tenantId: string, environment: string): string[] {
  const seen = useQueries({ queries: v.events.map((e) => ({ queryKey: ['journey-event-details', tenantId, environment, e.type], queryFn: () => fetchEventDetails(tenantId, environment, e.type), staleTime: 60_000, retry: false })) });
  return [...new Set([...v.names, ...v.events.flatMap((e, i) => (seen[i]?.data ?? []).map((d) => `${e.as}.${d}`))])];
}
export function useValuesBefore(nodes: JourneyNode[], edges: JourneyEdge[], id: string, tenantId: string, environment: string) {
  const v = useMemo(() => valuesBefore(nodes, edges, id), [nodes, edges, id]);
  return { names: useNames(v, tenantId, environment), objects: v.objects };
}

const SHOWN = 12;
export function PassesOn({ type, config, tenantId, environment }: { type: string; config: StepConfig; tenantId: string; environment: string }) {
  const v = useMemo(() => stepValues(type, config), [type, config]);
  const names = useNames(v, tenantId, environment);
  const [copied, setCopied] = useState('');
  const [all, setAll] = useState(false);
  const copy = (n: string) => void navigator.clipboard?.writeText(`{{${n}}}`).then(() => setCopied(n), () => undefined);
  const chip = (n: string) => (
    <button key={n} type="button" onClick={() => copy(n)} title="Copy" className="max-w-full truncate rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-700 hover:bg-indigo-50 hover:text-indigo-700">{copied === n ? 'Copied' : `{{${n}}}`}</button>
  );
  if (type === 'exit') return null;
  return (
    <section className="space-y-1.5 border-t border-gray-100 pt-3" aria-label="Values for later steps">
      <h3 className="text-[11px] font-semibold text-gray-700">Values for later steps</h3>
      {names.length > 0 && <div className="flex flex-wrap gap-1">{(all ? names : names.slice(0, SHOWN)).map(chip)}{names.length > SHOWN && <button type="button" onClick={() => setAll(!all)} className="px-1 text-[10px] font-semibold text-indigo-600">{all ? 'Show fewer' : `${names.length - SHOWN} more`}</button>}</div>}
      {v.objects.length > 0 && <p className="flex flex-wrap items-center gap-1 text-[10.5px] text-gray-500">Everything as one JSON object: {v.objects.map(chip)}</p>}
      <p className="text-[10.5px] leading-snug text-gray-500">{names.length || v.objects.length ? 'Use them in messages, webhooks, AI instructions and conditions after this step. ' : 'This step adds none. '}The profile and the values of earlier steps stay available.</p>
    </section>
  );
}
