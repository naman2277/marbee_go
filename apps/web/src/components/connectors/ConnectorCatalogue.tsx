// Catalogue tab of Connectors (D-063): the 12 apps, grouped, with a Connect button each.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Search } from 'lucide-react';
import { CONNECTOR_APPS } from '@/lib/connector-apps';
import { AppLogo } from '@/pages/ConnectorSetupPage';

export function ConnectorCatalogue({ connectedCounts }: { connectedCounts: Record<string, number> }) {
  const [q, setQ] = useState('');
  const list = CONNECTOR_APPS.filter((a) => !q || `${a.name} ${a.group} ${a.blurb}`.toLowerCase().includes(q.toLowerCase()));
  const count = (id: string) => CONNECTOR_APPS.find((a) => a.id === id)?.modes.reduce((n, m) => n + (connectedCounts[m.type] ?? 0), 0) ?? 0;

  return (
    <div className="space-y-5">
      <label className="relative block w-72">
        <span className="sr-only">Search apps</span>
        <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search apps"
          className="h-9 w-full rounded-xl border border-slate-200 bg-white pl-8 pr-3 text-sm focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-100" />
      </label>
      {!list.length && <p className="rounded-xl border border-dashed border-slate-200 p-8 text-center text-sm text-slate-500">No app matches “{q}”.</p>}
      {(['Google', 'Ads & commerce', 'Team', 'Files & developer'] as const).map((g) => {
        const apps = list.filter((a) => a.group === g);
        if (!apps.length) return null;
        return (
          <section key={g}>
            <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{g}</h2>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {apps.map((a) => (
                <div key={a.id} className="flex flex-col justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
                  <div className="flex items-start gap-3">
                    <AppLogo app={a} />
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-slate-900">{a.name}</p>
                      <p className="text-xs text-slate-500">{a.blurb}</p>
                    </div>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] text-slate-500">{count(a.id) ? `${count(a.id)} connected` : a.note ?? ''}</span>
                    {a.status === 'ready' ? (
                      <Link to={`/data/connectors/new?app=${a.id}`} className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700">Connect</Link>
                    ) : (
                      <span className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-400">Coming soon</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}
