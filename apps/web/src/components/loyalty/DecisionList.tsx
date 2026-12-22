import { useState } from 'react';
import { Badge, Card, EmptyState } from '@/components/ui';
import { STAGES, channelLabel, type Decision } from '@/lib/decisions';
import { DecisionCard } from './DecisionCard';
import { Dialog, day, money, td, th } from './kit';

const STATE: Record<string, string> = { reserved: 'Chosen', confirmed: 'Sent', redeemed: 'Used', released: 'Taken back', expired: 'Not used', replaced: 'Replaced', void: 'Undone', done: '—' };

export function DecisionList({ rows, showCustomer }: { rows: Decision[]; showCustomer?: boolean }) {
  const [open, setOpen] = useState<Decision | null>(null);
  if (!rows.length) return <Card><EmptyState title="No decisions yet" description="Decisions appear here when a campaign, broadcast or journey asks the engine." /></Card>;
  return (
    <Card className="overflow-x-auto">
      <table className="w-full min-w-[640px]">
        <thead className="border-b border-slate-200 bg-slate-50"><tr>{showCustomer && <th className={th}>Customer</th>}<th className={th}>Decision</th><th className={th}>Channel</th><th className={th}>Result</th><th className={th}>Date</th></tr></thead>
        <tbody className="divide-y divide-slate-100">{rows.map((d) => (
          <tr key={d.decision_id} className="hover:bg-slate-50">
            {showCustomer && <td className={td}>{d.customer}<span className="block text-xs text-slate-500">{STAGES[d.stage] ?? d.stage}</span></td>}
            <td className={td}><button type="button" className="text-left font-medium text-brand-700 hover:underline" onClick={() => setOpen(d)}>{d.title}</button>{d.is_control && <Badge className="ml-2">Control group</Badge>}</td>
            <td className={td}>{d.action === 'none' ? '—' : channelLabel(d.channel)}</td><td className={td}>{STATE[d.status] ?? d.status}{d.revenue !== null && <span className="block text-xs text-slate-500">Order of {money(d.revenue)}</span>}</td><td className={td}>{day(d.decided_at)}</td>
          </tr>))}</tbody>
      </table>
      {open && <Dialog wide title={open.customer ?? 'Decision'} description={day(open.decided_at)} onClose={() => setOpen(null)}><DecisionCard decision={open} /></Dialog>}
    </Card>
  );
}
