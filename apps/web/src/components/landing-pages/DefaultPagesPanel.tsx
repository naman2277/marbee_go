import { Link } from 'react-router-dom';
import { MailX, ShieldCheck, SlidersHorizontal } from 'lucide-react';
import { Badge, Card } from '@/components/ui';

const PAGES = [
  { to: '/content/default-pages/unsubscribe', icon: MailX, name: 'Unsubscribe page', text: 'Opens from the Unsubscribe link in your emails. The customer confirms, and their consent is updated at once.', tag: '{{unsubscribe_url}}' },
  { to: '/content/default-pages/preferences', icon: SlidersHorizontal, name: 'Preference centre', text: 'Customers choose channels and subscriptions and correct their details. You decide which subscriptions each customer sees.', tag: '{{preferences_url}}' },
];

/** Landing Pages → Marbee Default Pages: the two pages every workspace has. */
export function DefaultPagesPanel() {
  return (
    <Card className="p-5">
      <h2 className="font-semibold text-slate-900">Marbee Default Pages</h2>
      <p className="mt-1 text-sm text-slate-500">Ready to use and always live. Change the texts and the look; Marbee does the rest.</p>
      <div className="mt-4 grid gap-4 lg:grid-cols-2">{PAGES.map(({ to, icon: Icon, name, text, tag }) => (
        <Link key={to} to={to} className="flex gap-4 rounded-xl border border-slate-200 p-5 transition hover:border-brand-500 hover:shadow-sm">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-brand-700"><Icon className="h-5 w-5" /></span>
          <span className="min-w-0"><span className="flex items-center gap-2 font-semibold text-slate-900">{name}<Badge variant="success">Live</Badge></span><span className="mt-1 block text-sm text-slate-600">{text}</span><span className="mt-2 block text-xs text-slate-500">In emails: <code>{tag}</code></span></span>
        </Link>))}</div>
      <p className="mt-4 flex items-start gap-2 text-sm text-slate-500"><ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />Every link is made and signed for one customer. It holds no name or email address, and a changed link does not open.</p>
    </Card>
  );
}
