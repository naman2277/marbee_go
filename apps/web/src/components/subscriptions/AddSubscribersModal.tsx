import { useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ClipboardList, Search, Users, UsersRound, X } from 'lucide-react';
import { Button } from '@/components/ui';
import { fetchCustomers, getCustomerDisplayName } from '@/lib/customers';
import { fetchAudiences } from '@/lib/audiences';
import {
  describeSubscribeResult,
  guessMatchKind,
  parsePastedValues,
  subscribeAudience,
  subscribeContacts,
  subscribeCustomers,
  type InformationService,
  type MatchKind,
  type SubscribeResult,
} from '@/lib/subscriptions';
import { cn } from '@/lib/utils';

type Mode = 'profiles' | 'paste' | 'audience';

type Props = {
  open: boolean;
  service: InformationService;
  onClose: () => void;
  onDone: () => void;
};

const MODES: { id: Mode; label: string; icon: typeof Users }[] = [
  { id: 'profiles', label: 'Pick profiles', icon: Users },
  { id: 'paste', label: 'Paste a list', icon: ClipboardList },
  { id: 'audience', label: 'An audience', icon: UsersRound },
];

const KIND_LABELS: Record<MatchKind, string> = { email: 'Emails', mobile: 'Mobile numbers', customer_id: 'Customer IDs' };

export function AddSubscribersModal({ open, service, onClose, onDone }: Props) {
  const [mode, setMode] = useState<Mode>('profiles');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pasted, setPasted] = useState('');
  const [kind, setKind] = useState<MatchKind | null>(null);
  const [audienceId, setAudienceId] = useState('');
  const [result, setResult] = useState<SubscribeResult | null>(null);

  const { data: customers, isLoading: loadingCustomers } = useQuery({
    queryKey: ['subscriber-picker-customers', service.tenant_id, service.environment, search],
    queryFn: () => fetchCustomers(service.tenant_id, service.environment, search, 200),
    enabled: open && mode === 'profiles',
  });
  const { data: audiences, isLoading: loadingAudiences } = useQuery({
    queryKey: ['audiences', service.tenant_id, service.environment],
    queryFn: () => fetchAudiences(service.tenant_id, service.environment),
    enabled: open && mode === 'audience',
  });

  const parsed = useMemo(() => parsePastedValues(pasted), [pasted]);
  const effectiveKind = kind ?? guessMatchKind(parsed.values);

  const run = useMutation({
    mutationFn: (): Promise<SubscribeResult> => {
      if (mode === 'profiles') return subscribeCustomers({ service, customerIds: [...selected] });
      if (mode === 'paste') return subscribeContacts({ service, values: parsed.values, kind: effectiveKind });
      return subscribeAudience({ service, audienceId });
    },
    onSuccess: (r) => { setResult(r); onDone(); },
  });

  if (!open) return null;

  const close = () => {
    setSelected(new Set()); setSearch(''); setPasted(''); setKind(null); setAudienceId(''); setResult(null);
    run.reset();
    onClose();
  };
  const toggle = (id: string) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const canSubmit = !run.isPending && (
    mode === 'profiles' ? selected.size > 0 : mode === 'paste' ? parsed.values.length > 0 : Boolean(audienceId));
  const doi = service.confirmation_mode === 'double_opt_in';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button type="button" className="absolute inset-0 bg-slate-900/50 backdrop-blur-sm" aria-label="Close" onClick={close} />
      <div role="dialog" aria-modal="true" aria-label="Add subscribers"
        className="relative flex max-h-[85vh] w-full max-w-lg flex-col rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4">
          <div>
            <h2 className="text-lg font-bold text-slate-900">Add subscribers</h2>
            <p className="text-xs text-slate-500">to {service.name}{doi ? ' · double opt-in: new people start as pending' : ''}</p>
          </div>
          <button type="button" onClick={close} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100" aria-label="Close">
            <X className="h-5 w-5" />
          </button>
        </div>

        {result ? (
          <div className="space-y-4 px-6 py-8 text-center">
            <p className="text-3xl font-bold tabular-nums text-slate-900">{(result.added + result.resubscribed).toLocaleString()}</p>
            <p className="text-sm text-slate-600">{describeSubscribeResult(result)}</p>
            <Button onClick={close}>Done</Button>
          </div>
        ) : (
          <>
            <div className="flex gap-1 border-b border-slate-100 px-4 pt-3">
              {MODES.map(({ id, label, icon: Icon }) => (
                <button key={id} type="button" onClick={() => setMode(id)}
                  className={cn('flex items-center gap-1.5 rounded-t-lg border-b-2 px-3 py-2 text-xs font-medium',
                    mode === id ? 'border-blue-600 text-blue-600' : 'border-transparent text-slate-500 hover:text-slate-800')}>
                  <Icon className="h-3.5 w-3.5" />{label}
                </button>
              ))}
            </div>

            <div className="min-h-[260px] flex-1 overflow-y-auto">
              {mode === 'profiles' && (
                <>
                  <div className="border-b border-slate-100 px-6 py-3">
                    <div className="relative">
                      <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                      <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by name or email…"
                        className="w-full rounded-lg border border-slate-200 py-2 pl-9 pr-3 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500" />
                    </div>
                    <div className="mt-2 flex items-center justify-between text-xs text-slate-500">
                      <span>{selected.size} selected · people already subscribed are skipped</span>
                      <button type="button" className="text-blue-600 hover:underline"
                        onClick={() => setSelected(new Set((customers ?? []).map((c) => c.id)))}>Select all visible</button>
                    </div>
                  </div>
                  <div className="px-2 py-2">
                    {loadingCustomers ? (
                      <p className="py-8 text-center text-sm text-slate-500">Loading profiles…</p>
                    ) : !customers?.length ? (
                      <p className="py-8 text-center text-sm text-slate-500">No profiles found.</p>
                    ) : (
                      <ul className="space-y-0.5">
                        {customers.map((c) => (
                          <li key={c.id}>
                            <label className="flex cursor-pointer items-center gap-3 rounded-lg px-4 py-2.5 hover:bg-slate-50">
                              <input type="checkbox" checked={selected.has(c.id)} onChange={() => toggle(c.id)} className="rounded border-slate-300" />
                              <div className="min-w-0 flex-1">
                                <p className="truncate text-sm font-medium text-slate-900">{getCustomerDisplayName(c)}</p>
                                {c.email && <p className="truncate text-xs text-slate-500">{c.email}</p>}
                              </div>
                            </label>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </>
              )}

              {mode === 'paste' && (
                <div className="space-y-3 px-6 py-4">
                  <textarea value={pasted} onChange={(e) => setPasted(e.target.value)} rows={8}
                    placeholder={'One per line, or comma-separated\nasha@example.com\n+91 98000 00001'}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-xs focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500" />
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                    <span>
                      {parsed.values.length.toLocaleString()} distinct value{parsed.values.length === 1 ? '' : 's'}
                      {parsed.truncated ? ' (first 50,000 only)' : ''}
                    </span>
                    <label className="flex items-center gap-1.5">
                      Match by
                      <select value={effectiveKind} onChange={(e) => setKind(e.target.value as MatchKind)}
                        className="rounded-md border border-slate-200 px-2 py-1 text-xs">
                        {(Object.keys(KIND_LABELS) as MatchKind[]).map((k) => <option key={k} value={k}>{KIND_LABELS[k]}</option>)}
                      </select>
                    </label>
                  </div>
                  <p className="text-xs text-slate-400">Values are matched only against profiles in this workspace. Mobiles match on the last 10 digits.</p>
                </div>
              )}

              {mode === 'audience' && (
                <div className="space-y-2 px-4 py-3">
                  {loadingAudiences ? (
                    <p className="py-8 text-center text-sm text-slate-500">Loading audiences…</p>
                  ) : !audiences?.length ? (
                    <p className="py-8 text-center text-sm text-slate-500">No audiences in this workspace yet.</p>
                  ) : audiences.map((a) => (
                    <label key={a.id} className={cn('flex cursor-pointer items-center gap-3 rounded-lg border px-4 py-2.5',
                      audienceId === a.id ? 'border-blue-300 bg-blue-50/50' : 'border-slate-100 hover:bg-slate-50')}>
                      <input type="radio" name="audience" checked={audienceId === a.id} onChange={() => setAudienceId(a.id)} />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-slate-900">{a.name}</p>
                        <p className="text-xs text-slate-500">{(a.member_count ?? 0).toLocaleString()} members (current members are added)</p>
                      </div>
                    </label>
                  ))}
                </div>
              )}
            </div>

            {run.error && <p className="px-6 pb-2 text-xs text-red-600">{(run.error as Error).message}</p>}
            <div className="flex gap-3 border-t border-slate-100 px-6 py-4">
              <Button type="button" variant="secondary" className="flex-1" onClick={close} disabled={run.isPending}>Cancel</Button>
              <Button type="button" className="flex-1" disabled={!canSubmit} onClick={() => run.mutate()}>
                {run.isPending ? 'Adding…' : mode === 'profiles' ? `Add ${selected.size || ''} subscriber${selected.size === 1 ? '' : 's'}`
                  : mode === 'paste' ? 'Match & add' : 'Add audience'}
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
