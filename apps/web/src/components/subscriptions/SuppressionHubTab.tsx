import { useEffect, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Lock, Plus, Search, ShieldOff, Trash2, X } from 'lucide-react';
import { Badge, Button, EmptyState } from '@/components/ui';
import { ConfirmDialog } from '@/components/audiences/ConfirmDialog';
import { useAuth } from '@/contexts/AuthContext';
import {
  SUPPRESSION_CHANNELS, addSuppressions, channelName, exportSuppressions, fetchSuppressionHub, hubRowsToCsv,
  removeSuppression, suppressionReasonLabel, type AddSuppressionResult, type AddressType, type HubRow, type SuppressionChannel,
} from '@/lib/preferences';
import { parsePastedValues, formatRelativeTime } from '@/lib/subscriptions-model';

const PAGE = 50;

/** One list of everyone who must not be messaged, and why (D-056). Legal opt-outs are locked. */
export function SuppressionHubTab() {
  const { tenantId, environment, hasPermission } = useAuth();
  const queryClient = useQueryClient();
  const canWrite = hasPermission('customers.write');
  const canExport = hasPermission('suppressions.export');
  const [channel, setChannel] = useState('');
  const [reason, setReason] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<HubRow | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => { setSearch(searchInput); setOffset(0); }, 300);
    return () => clearTimeout(t);
  }, [searchInput]);

  const { data, isLoading, error } = useQuery({
    queryKey: ['suppression-hub', tenantId, environment, channel, reason, search, offset],
    queryFn: () => fetchSuppressionHub(tenantId, environment, { channel, reason, search, limit: PAGE, offset }),
    enabled: Boolean(tenantId),
    placeholderData: keepPreviousData,
  });

  const remove = useMutation({
    mutationFn: (row: HubRow) => removeSuppression(tenantId, environment, row),
    onSuccess: () => { setRemoving(null); queryClient.invalidateQueries({ queryKey: ['suppression-hub'] }); },
    onError: (e) => { setRemoving(null); setActionError((e as Error).message); },
  });

  const doExport = async () => {
    setExporting(true);
    setActionError(null);
    try {
      const rows = await exportSuppressions(tenantId, environment, { channel, reason, search });
      const url = URL.createObjectURL(new Blob([hubRowsToCsv(rows)], { type: 'text/csv;charset=utf-8' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `suppressions-${environment}-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setExporting(false);
    }
  };

  const summary = Object.entries(data?.summary ?? {}).sort((a, b) => b[1] - a[1]);
  const total = data?.total ?? 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-gray-900">Suppression hub</h2>
          <p className="text-sm text-gray-500">Everyone who will not be messaged, and why. Every campaign, journey and API send checks this list.</p>
        </div>
        <div className="flex gap-2">
          {canExport && (
            <Button variant="secondary" size="sm" onClick={doExport} disabled={exporting}>
              <Download className="mr-1.5 h-4 w-4" />{exporting ? 'Exporting…' : 'Export CSV'}
            </Button>
          )}
          {canWrite && (
            <Button size="sm" onClick={() => setAdding(true)}><Plus className="mr-1.5 h-4 w-4" />Add addresses</Button>
          )}
        </div>
      </div>

      {summary.length > 0 && (
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => { setReason(''); setOffset(0); }}
            className={`rounded-full border px-3 py-1 text-xs ${!reason ? 'border-indigo-300 bg-indigo-50 text-indigo-700' : 'border-gray-200 bg-white text-gray-600'}`}>
            All reasons
          </button>
          {summary.map(([code, n]) => (
            <button key={code} type="button" onClick={() => { setReason(code); setOffset(0); }}
              className={`rounded-full border px-3 py-1 text-xs ${reason === code ? 'border-indigo-300 bg-indigo-50 text-indigo-700' : 'border-gray-200 bg-white text-gray-600'}`}>
              {suppressionReasonLabel(code)} <span className="tabular-nums text-gray-400">{n.toLocaleString()}</span>
            </button>
          ))}
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <div className="relative min-w-[220px] flex-1">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-gray-400" />
          <input value={searchInput} onChange={(e) => setSearchInput(e.target.value)} placeholder="Search address or detail"
            className="w-full rounded-lg border border-gray-200 py-2 pl-8 pr-3 text-sm" aria-label="Search suppressions" />
        </div>
        <select value={channel} onChange={(e) => { setChannel(e.target.value); setOffset(0); }} className="rounded-lg border border-gray-200 px-3 py-2 text-sm" aria-label="Channel">
          <option value="">Any channel</option>
          {SUPPRESSION_CHANNELS.filter((c) => c.value !== '*').map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
        </select>
      </div>

      {actionError && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{actionError}</p>}

      {isLoading ? (
        <div className="py-12 text-center text-sm text-gray-400">Loading…</div>
      ) : error ? (
        <EmptyState title="Couldn't load the suppression hub" description={(error as Error).message} />
      ) : !data?.rows.length ? (
        <EmptyState title="Nobody is suppressed" description="Unsubscribes, bounces, invalid push tokens and lists you add will show here." />
      ) : (
        <div className="overflow-hidden rounded-xl border border-gray-200 bg-white">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-left text-xs uppercase tracking-wide text-gray-500">
              <tr><th className="px-4 py-2.5">Contact</th><th className="px-4 py-2.5">Channel</th><th className="px-4 py-2.5">Reason</th><th className="px-4 py-2.5">Source</th><th className="px-4 py-2.5">Since</th><th className="w-10" /></tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {data.rows.map((r) => (
                <tr key={`${r.kind}-${r.id}`} className="hover:bg-gray-50/60">
                  <td className="px-4 py-2.5">
                    <div className="flex items-center gap-1.5 font-medium text-gray-900">
                      {r.legal && <Lock className="h-3.5 w-3.5 text-amber-500" aria-label="Legal opt-out" />}
                      <span className="truncate">{r.contact}</span>
                    </div>
                    {r.detail && <div className="truncate text-xs text-gray-400">{r.detail}</div>}
                  </td>
                  <td className="px-4 py-2.5 text-gray-600">{channelName(r.channel)}</td>
                  <td className="px-4 py-2.5"><Badge variant={r.legal ? 'warning' : 'default'}>{suppressionReasonLabel(r.reason)}</Badge></td>
                  <td className="px-4 py-2.5 text-gray-500">{r.source ?? '—'}</td>
                  <td className="px-4 py-2.5 text-gray-500">{formatRelativeTime(r.since)}</td>
                  <td className="px-2">
                    {canWrite && r.removable && (
                      <button type="button" title="Remove" onClick={() => setRemoving(r)} className="rounded-md p-1.5 text-gray-400 hover:bg-red-50 hover:text-red-600">
                        <Trash2 className="h-4 w-4" />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="flex items-center justify-between border-t border-gray-100 px-4 py-2.5 text-xs text-gray-500">
            <span>{offset + 1}–{Math.min(offset + PAGE, total)} of {total.toLocaleString()}</span>
            <div className="flex gap-2">
              <Button variant="secondary" size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>Previous</Button>
              <Button variant="secondary" size="sm" disabled={offset + PAGE >= total} onClick={() => setOffset(offset + PAGE)}>Next</Button>
            </div>
          </div>
        </div>
      )}

      <p className="flex items-center gap-1.5 text-xs text-gray-400">
        <Lock className="h-3.5 w-3.5" />Unsubscribes, bounces, complaints and STOP replies are legal opt-outs: they block every message, including transactional, and cannot be removed here.
      </p>

      {adding && (
        <AddSuppressionsModal
          onClose={() => setAdding(false)}
          onDone={() => queryClient.invalidateQueries({ queryKey: ['suppression-hub'] })}
          tenantId={tenantId}
          environment={environment}
        />
      )}
      <ConfirmDialog
        open={Boolean(removing)}
        title="Remove this suppression?"
        message={removing ? `${removing.contact} can be messaged again on ${channelName(removing.channel)} (if they have consent).` : ''}
        confirmLabel="Remove"
        loadingLabel="Removing…"
        loading={remove.isPending}
        onConfirm={() => removing && remove.mutate(removing)}
        onCancel={() => setRemoving(null)}
      />
    </div>
  );
}

function AddSuppressionsModal({ tenantId, environment, onClose, onDone }: { tenantId: string; environment: string; onClose: () => void; onDone: () => void }) {
  const [text, setText] = useState('');
  const [type, setType] = useState<AddressType>('email');
  const [channel, setChannel] = useState<SuppressionChannel>('email');
  const [note, setNote] = useState('');
  const [result, setResult] = useState<AddSuppressionResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const { values, truncated } = parsePastedValues(text, 50000);

  const add = useMutation({
    mutationFn: () => addSuppressions({ tenantId, environment, channel, addressType: type, values, reason: values.length > 20 ? 'import' : 'manual', note }),
    onSuccess: (r) => { setResult(r); onDone(); },
    onError: (e) => setErr((e as Error).message),
  });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button type="button" className="absolute inset-0 bg-slate-900/50" aria-label="Close" onClick={onClose} />
      <div className="relative w-full max-w-lg rounded-2xl bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4">
          <h2 className="flex items-center gap-2 text-lg font-bold text-slate-900"><ShieldOff className="h-5 w-5 text-slate-500" />Add to suppression list</h2>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"><X className="h-5 w-5" /></button>
        </div>
        {result ? (
          <div className="space-y-3 p-6 text-sm">
            <p className="font-medium text-slate-900">{result.added.toLocaleString()} added.</p>
            <p className="text-slate-500">
              {result.duplicates > 0 && `${result.duplicates} already on the list. `}
              {result.invalid > 0 && `${result.invalid} not valid. `}
              {result.repeated > 0 && `${result.repeated} repeated in the paste.`}
            </p>
            <div className="flex justify-end"><Button onClick={onClose}>Done</Button></div>
          </div>
        ) : (
          <div className="space-y-4 p-6">
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-sm">
                <span className="font-medium text-slate-700">Type</span>
                <select value={type} onChange={(e) => setType(e.target.value as AddressType)} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2">
                  <option value="email">Email addresses</option><option value="phone">Phone numbers</option><option value="domain">Email domains</option>
                </select>
              </label>
              <label className="block text-sm">
                <span className="font-medium text-slate-700">Channel</span>
                <select value={channel} onChange={(e) => setChannel(e.target.value as SuppressionChannel)} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2">
                  {SUPPRESSION_CHANNELS.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
                </select>
              </label>
            </div>
            <label className="block text-sm">
              <span className="font-medium text-slate-700">Paste one per line (up to 50,000)</span>
              <textarea value={text} onChange={(e) => setText(e.target.value)} rows={6} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-xs"
                placeholder={type === 'domain' ? 'competitor.com\nexample.org' : type === 'phone' ? '+91 98000 00001' : 'name@example.com'} />
              <span className="text-xs text-slate-400">{values.length.toLocaleString()} value{values.length === 1 ? '' : 's'}{truncated ? ' (first 50,000 kept)' : ''}</span>
            </label>
            <label className="block text-sm">
              <span className="font-medium text-slate-700">Note (optional)</span>
              <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2" placeholder="e.g. Partner opt-out list, Dec 2026" />
            </label>
            {err && <p className="text-sm text-red-600">{err}</p>}
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={onClose}>Cancel</Button>
              <Button disabled={!values.length || values.length > 50000 || add.isPending} onClick={() => { setErr(null); add.mutate(); }}>
                {add.isPending ? 'Adding…' : 'Add to list'}
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
