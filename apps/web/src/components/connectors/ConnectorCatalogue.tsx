// Catalogue tab of the Connectors module (D-060): every connector type with Pull/Push marks, category filter,
// search and the Certified badge. Replaces the separate Marketplace page.
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowDownToLine, ArrowUpFromLine, Search, Loader2 } from 'lucide-react';
import { useConnectorTypes } from '@/lib/connectors-api';
import { CertifiedBadge } from './ConnectionStatus';

// Types the server worker can run today (mirror of supabase/functions/_shared/connectors/registry.ts). SFTP and
// Postgres/MySQL stay off until the Deno driver spike passes (D-060 ruling c).
const RUNTIME_READY = new Set(['webhook_in', 'webhook_out', 'rest_pull', 'rest_push', 'csv_upload', 'google_sheets', 'shopify',
  'woocommerce', 'razorpay', 'zoho_crm', 'meta_leads', 's3', 'google_drive']);
// Catalogue key -> the wizard's connector type value (older names kept for existing rows).
const WIZARD_TYPE: Record<string, string> = { webhook_in: 'webhook', rest_pull: 'rest_api', rest_push: 'api_push' };

export function ConnectorCatalogue({ connectedCounts }: { connectedCounts: Record<string, number> }) {
  const { data: types, isLoading, error } = useConnectorTypes();
  const [q, setQ] = useState('');
  const [cat, setCat] = useState('All');
  const [dir, setDir] = useState<'all' | 'pull' | 'push'>('all');
  const cats = useMemo(() => ['All', ...new Set((types ?? []).map((t) => t.category))], [types]);
  const list = (types ?? []).filter((t) => t.enabled
    && (cat === 'All' || t.category === cat)
    && (dir === 'all' || t.directions.includes(dir))
    && (!q || `${t.name} ${t.category}`.toLowerCase().includes(q.toLowerCase())));

  if (isLoading) return <div className="flex items-center gap-2 py-10 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" /> Loading catalogue…</div>;
  if (error) return <p className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">Could not load the catalogue. If this is a new environment, run SQL 161 first.</p>;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative">
          <span className="sr-only">Search connectors</span>
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search connectors"
            className="h-9 w-64 rounded-xl border border-slate-200 bg-white pl-8 pr-3 text-sm focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-100" />
        </label>
        <div className="flex flex-wrap gap-1" role="tablist" aria-label="Category">
          {cats.map((c) => (
            <button key={c} type="button" role="tab" aria-selected={cat === c} onClick={() => setCat(c)}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${cat === c ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'}`}>{c}</button>
          ))}
        </div>
        <select value={dir} onChange={(e) => setDir(e.target.value as 'all' | 'pull' | 'push')} aria-label="Direction"
          className="h-9 rounded-xl border border-slate-200 bg-white px-2 text-xs font-semibold text-slate-700">
          <option value="all">Pull and push</option><option value="pull">Pulls data in</option><option value="push">Pushes data out</option>
        </select>
      </div>

      {!list.length ? (
        <p className="rounded-xl border border-dashed border-slate-200 p-8 text-center text-sm text-slate-500">No connectors match. Try another search or category.</p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {list.map((t) => (
            <div key={t.key} className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
              <div className="space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-sm font-semibold text-slate-900">{t.name}</p>
                    <p className="text-[11px] text-slate-500">{t.category}</p>
                  </div>
                  <CertifiedBadge type={t} />
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {t.directions.includes('pull') && <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800"><ArrowDownToLine className="h-3 w-3" aria-hidden />Pull</span>}
                  {t.directions.includes('push') && <span className="inline-flex items-center gap-1 rounded-md bg-violet-50 px-1.5 py-0.5 text-[10px] font-semibold text-violet-800"><ArrowUpFromLine className="h-3 w-3" aria-hidden />Push</span>}
                  {t.last_suite_counts?.automated ? (
                    <span className="text-[10px] text-slate-500">Tests: {t.last_suite_counts.passed ?? 0}/{t.last_suite_counts.automated} passed</span>
                  ) : null}
                </div>
              </div>
              <div className="mt-3 flex items-center justify-between">
                <span className="text-[11px] text-slate-500">{connectedCounts[t.key] ? `${connectedCounts[t.key]} in this workspace` : !RUNTIME_READY.has(t.key) ? 'Waiting on driver check' : ''}</span>
                {RUNTIME_READY.has(t.key) ? (
                  <Link to={`/data/connectors/new?type=${WIZARD_TYPE[t.key] ?? t.key}`} className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700">Connect</Link>
                ) : (
                  <span className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-400" aria-disabled>Not yet available</span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
