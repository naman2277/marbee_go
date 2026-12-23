import { useState } from 'react';
import { Brain } from 'lucide-react';
import { Badge, Card, EmptyState } from '@/components/ui';
import { STAGES, channelLabel, type Decision } from '@/lib/decisions';
import { DecisionCard } from './DecisionCard';
import { Dialog, day, money, td, th } from './kit';
import { Face, IconTile, actionLook } from './visuals';

const LOOK: Record<string, string> = { redeemed: 'bg-emerald-100 text-emerald-800', confirmed: 'bg-sky-100 text-sky-800', reserved: 'bg-violet-100 text-violet-800' };

const STATE: Record<string, string> = { reserved: 'Chosen', confirmed: 'Sent', redeemed: 'Used', released: 'Taken back', expired: 'Not used', replaced: 'Replaced', void: 'Undone', done: '—' };

export function DecisionList({ rows, showCustomer }: { rows: Decision[]; showCustomer?: boolean }) {
  const [open, setOpen] = useState<Decision | null>(null);
  if (!rows.length) return <Card className="rounded-2xl"><EmptyState icon={Brain} title="No decisions yet" description="Decisions appear here when a campaign, broadcast or journey asks the engine." /></Card>;
  return (
    <Card className="overflow-x-auto rounded-2xl">
      <table className="w-full min-w-[640px]">
        <thead className="border-b border-slate-200 bg-slate-50"><tr>{showCustomer && <th className={th}>Customer</th>}<th className={th}>Decision</th><th className={th}>Channel</th><th className={th}>Result</th><th className={th}>Date</th></tr></thead>
        <tbody className="divide-y divide-slate-100">{rows.map((d) => (
          <tr key={d.decision_id} className="hover:bg-slate-50">
            {showCustomer && <td className={td}><div className="flex items-center gap-3"><Face name={d.customer ?? '?'} /><div><span className="font-medium text-slate-900">{d.customer}</span><span className="block text-xs text-slate-600">{STAGES[d.stage] ?? d.stage}</span></div></div></td>}
            <td className={td}><div className="flex items-center gap-2.5"><IconTile {...actionLook(d.action)} className="h-8 w-8" /><button type="button" className="text-left font-medium text-brand-700 hover:underline" onClick={() => setOpen(d)}>{d.title}</button>{d.is_control && <Badge className="ml-2">Control group</Badge>}</div></td>
            <td className={td}>{d.action === 'none' ? '—' : channelLabel(d.channel)}</td><td className={td}>{STATE[d.status] === '—' ? '—' : <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ${LOOK[d.status] ?? 'bg-slate-100 text-slate-700'}`}>{STATE[d.status] ?? d.status}</span>}{d.revenue !== null && <span className="block text-xs text-slate-500">Order of {money(d.revenue)}</span>}</td><td className={td}>{day(d.decided_at)}</td>
          </tr>))}</tbody>
      </table>
      {open && <Dialog wide title={open.customer ?? 'Decision'} description={day(open.decided_at)} onClose={() => setOpen(null)}><DecisionCard decision={open} /></Dialog>}
    </Card>
  );
}
