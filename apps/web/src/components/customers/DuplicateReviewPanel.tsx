import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Check, ExternalLink, GitMerge, RefreshCw, Search, Undo2, UserCheck } from 'lucide-react';
import { Badge, Button, Card, EmptyState } from '@/components/ui';
import { ConfirmDialog } from '@/components/audiences/ConfirmDialog';
import { useAuth, useTenantScope } from '@/contexts/AuthContext';
import { mergeCustomerProfiles } from '@/lib/customer-data-cleaner';
import { logAudit } from '@/lib/audit';
import { PERMISSIONS } from '@/lib/permissions';
import { cn } from '@/lib/utils';
import {
  COMPARE_FIELDS, REVIEW_PAGE, decideReview, fetchReviews, mergeOutcome, movedText, plural, profileName, reasonLabel, scanDuplicates, suggestKeep,
  type MergedRow, type ReviewPair, type ReviewProfile, type ReviewStatus,
} from '@/lib/identity-reviews';

const TABS: { id: ReviewStatus; label: string }[] = [
  { id: 'open', label: 'To review' }, { id: 'not_same', label: 'Not the same person' }, { id: 'merged', label: 'Merged' },
];
const day = (v: string) => new Date(v).toLocaleDateString();

/** Possible duplicate customers: two profiles side by side, for a person to merge or keep apart (D-070). */
export function DuplicateReviewPanel() {
  const { tenantId, environment } = useTenantScope();
  const { hasPermission } = useAuth();
  const canWrite = hasPermission(PERMISSIONS.CUSTOMERS_WRITE);
  const qc = useQueryClient();
  const [tab, setTab] = useState<ReviewStatus>('open');
  const [page, setPage] = useState(0);
  const { data, error, isLoading, refetch } = useQuery({
    queryKey: ['identity-reviews', tenantId, environment, tab, page],
    queryFn: () => fetchReviews<ReviewPair | MergedRow>(tenantId, environment, tab, page),
    placeholderData: (prev, q) => (q?.queryKey[3] === tab ? prev : undefined),
    retry: false,
  });
  const reload = () => {
    void qc.invalidateQueries({ queryKey: ['identity-reviews'] });
    void qc.invalidateQueries({ queryKey: ['customers'] });
    void qc.invalidateQueries({ queryKey: ['customers-summary'] });
    void qc.invalidateQueries({ queryKey: ['push-audiences'] });
  };
  const scan = useMutation({ mutationFn: () => scanDuplicates(tenantId, environment), onSuccess: () => { setTab('open'); setPage(0); reload(); } });
  const total = data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / REVIEW_PAGE));
  // Deciding the last pair of the last page: step back.
  if (data && page > 0 && page >= pages) setPage(pages - 1);

  const scanButton = canWrite && (
    <Button variant={tab === 'open' && !total ? 'primary' : 'secondary'} disabled={scan.isPending} onClick={() => scan.mutate()}>
      {scan.isPending ? <RefreshCw className="mr-2 h-4 w-4 animate-spin" /> : <Search className="mr-2 h-4 w-4" />}
      {scan.isPending ? 'Looking…' : 'Look for duplicates'}
    </Button>
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-1 rounded-xl border border-slate-200 bg-white p-1" role="tablist" aria-label="Duplicate lists">
          {TABS.map((t) => (
            <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => { setTab(t.id); setPage(0); }}
              className={cn('rounded-lg px-3 py-1.5 text-xs font-semibold', tab === t.id ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-50')}>
              {t.label}{tab === t.id && data ? ` (${total.toLocaleString()})` : ''}
            </button>
          ))}
        </div>
        {(total > 0 || tab !== 'open') && scanButton}
      </div>
      <p className="text-sm text-slate-600">
        Customers who may be the same person. Marbee looks for the same email, the same mobile, or the same name and date of birth. It never merges by itself.
      </p>

      {scan.error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{(scan.error as Error).message}</p>}
      {scan.data && (
        <p role="status" className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          {scan.data.added ? `${scan.data.added.toLocaleString()} new ${scan.data.added === 1 ? 'pair' : 'pairs'} to review.` : 'No new duplicates found.'}
          {scan.data.added >= 5000 && ' That is the most one search adds: decide on these, then look again for more.'}
          {scan.data.skipped_groups > 0 && ` ${scan.data.skipped_groups} ${scan.data.skipped_groups === 1 ? 'value is' : 'values are'} shared by more than 50 customers and left out, for example a shop's own number.`}
        </p>
      )}

      {isLoading ? (
        <div className="space-y-3" aria-label="Loading">{[0, 1].map((i) => <div key={i} className="h-56 animate-pulse rounded-xl bg-slate-100" />)}</div>
      ) : error ? (
        <Card className="p-6 text-center text-sm text-red-700">
          <p role="alert">{(error as Error).message}</p>
          <Button variant="secondary" size="sm" className="mt-3" onClick={() => void refetch()}>Try again</Button>
        </Card>
      ) : !total ? (
        <Card>
          <EmptyState
            icon={UserCheck}
            title={tab === 'open' ? 'Nothing to review' : tab === 'merged' ? 'No merges yet' : 'No pairs kept apart'}
            description={tab === 'open' ? 'Look through your customers for possible duplicates. Unclear logins also appear here.' : tab === 'merged' ? 'Profiles you merge are listed here.' : 'Pairs you mark as different people are kept here, and are not suggested again.'}
            action={tab === 'open' ? scanButton : undefined}
          />
        </Card>
      ) : tab === 'merged' ? (
        <MergedTable rows={data!.rows as MergedRow[]} />
      ) : (
        (data!.rows as ReviewPair[]).map((p) => <PairCard key={p.id} pair={p} dismissed={tab === 'not_same'} canWrite={canWrite} tenantId={tenantId} environment={environment} onDone={reload} />)
      )}

      {pages > 1 && (
        <div className="flex items-center justify-end gap-2 text-xs text-slate-600">
          <Button size="sm" variant="secondary" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</Button>
          Page {page + 1} of {pages}
          <Button size="sm" variant="secondary" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>Next</Button>
        </div>
      )}
    </div>
  );
}

function PairCard({ pair, dismissed, canWrite, tenantId, environment, onDone }: {
  pair: ReviewPair; dismissed: boolean; canWrite: boolean; tenantId: string; environment: string; onDone: () => void;
}) {
  const [keepId, setKeepId] = useState(() => suggestKeep(pair.a, pair.b));
  const [confirm, setConfirm] = useState(false);
  const keep = keepId === pair.a.id ? pair.a : pair.b;
  const drop = keepId === pair.a.id ? pair.b : pair.a;
  const { filled, lost } = mergeOutcome(keep, drop);

  const merge = useMutation({
    mutationFn: () => mergeCustomerProfiles(tenantId, environment, keep.id, [drop.id]),
    onSuccess: onDone,
    onSettled: () => setConfirm(false),
  });
  const decide = useMutation({
    mutationFn: () => decideReview(tenantId, environment, pair.id, dismissed ? 'open' : 'not_same'),
    onSuccess: () => {
      void logAudit({ tenantId, environment, action: 'update', resourceType: 'customer', resourceId: pair.a.id, resourceName: dismissed ? 'Put a possible duplicate back for review' : 'Marked two profiles as different people' });
      onDone();
    },
  });
  const busy = merge.isPending || decide.isPending;
  const err = (merge.error ?? decide.error) as Error | null;

  const value = (p: ReviewProfile, key: keyof ReviewProfile) => {
    const v = p[key];
    if (v === null || v === '') return <span className="text-slate-500">{p.id === keep.id && filled.includes(key) && !dismissed ? 'Empty, will be filled' : '—'}</span>;
    const dropped = !dismissed && p.id === drop.id && lost.includes(key);
    const fills = !dismissed && p.id === drop.id && filled.includes(key);
    return <span className={cn(dropped && 'text-slate-500 line-through', fills && 'font-semibold text-emerald-700')} title={dropped ? 'Not kept' : undefined}>{String(v)}{fills && ' (added)'}</span>;
  };
  const behind = (p: ReviewProfile) => [
    plural(p.orders, 'order'), plural(p.devices, 'push device'), p.events >= 1000 ? '1,000+ events' : plural(p.events, 'event'),
    Number(p.loyalty_points_balance ?? 0) > 0 && plural(Number(p.loyalty_points_balance), 'point'), p.opt_outs > 0 && plural(p.opt_outs, 'opt-out'),
  ].filter(Boolean).join(' · ');

  return (
    <Card className="overflow-hidden">
      <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3">
        <Badge variant="warning">{reasonLabel(pair.reason)}</Badge>
        <span className="text-xs text-slate-500">{dismissed && pair.decided_at ? `Kept apart ${day(pair.decided_at)}` : `Found ${day(pair.created_at)}`}</span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] table-fixed text-sm">
          <colgroup><col className="w-36" /><col /><col /></colgroup>
          <thead>
            <tr className="border-b border-slate-100 text-left align-top">
              <th className="px-5 py-3 text-xs font-medium text-slate-500">{dismissed ? 'Profile' : 'Keep'}</th>
              {[pair.a, pair.b].map((p) => (
                <th key={p.id} className={cn('px-4 py-3 font-normal', !dismissed && p.id === keep.id && 'bg-brand-50/60')}>
                  <label className="flex items-start gap-2">
                    {!dismissed && <input type="radio" name={`keep-${pair.id}`} className="mt-1" checked={p.id === keep.id} disabled={!canWrite || busy} onChange={() => setKeepId(p.id)} aria-label={`Keep ${profileName(p)}`} />}
                    <span className="min-w-0">
                      <span className="block truncate font-semibold text-slate-900">{profileName(p)}</span>
                      <span className="block text-xs text-slate-600">Customer since {day(p.created_at)}</span>
                    </span>
                  </label>
                  <Link to={`/customers/${p.id}`} className="mt-1 inline-flex items-center gap-1 text-xs font-semibold text-brand-700 hover:underline">View profile <ExternalLink className="h-3 w-3" /></Link>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {COMPARE_FIELDS.filter((f) => pair.a[f.key] || pair.b[f.key]).map((f) => (
              <tr key={f.key} className="border-b border-slate-50">
                <td className="px-5 py-2 text-xs text-slate-500">{f.label}</td>
                {[pair.a, pair.b].map((p) => (
                  <td key={p.id} className={cn('break-words px-4 py-2 text-slate-800', !dismissed && p.id === keep.id && 'bg-brand-50/60')}>
                    {value(p, f.key)}
                    {p.id === pair.b.id && pair.a[f.key] && pair.a[f.key] === pair.b[f.key] ? <Check className="ml-1 inline h-3.5 w-3.5 text-emerald-600" aria-label="Same on both" /> : null}
                  </td>
                ))}
              </tr>
            ))}
            <tr>
              <td className="px-5 py-2 text-xs text-slate-500">Activity</td>
              {[pair.a, pair.b].map((p) => <td key={p.id} className={cn('px-4 py-2 text-xs text-slate-600', !dismissed && p.id === keep.id && 'bg-brand-50/60')}>{behind(p)}</td>)}
            </tr>
          </tbody>
        </table>
      </div>
      {err && <p role="alert" className="border-t border-red-100 bg-red-50 px-5 py-2 text-sm text-red-700">{err.message}</p>}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 px-5 py-3">
        <p className="text-xs text-slate-600">
          {!canWrite ? 'You can view duplicates. Ask an admin for permission to change customers to decide.'
            : dismissed ? 'Marked as different people. Marbee does not suggest this pair again.'
            : 'Devices, events and opt-outs of both are kept.'}
        </p>
        {canWrite && (
          <div className="flex gap-2">
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => decide.mutate()}>
              {dismissed ? <><Undo2 className="mr-1.5 h-3.5 w-3.5" />Review again</> : 'Not the same person'}
            </Button>
            {!dismissed && <Button size="sm" disabled={busy} onClick={() => setConfirm(true)}><GitMerge className="mr-1.5 h-3.5 w-3.5" />Merge</Button>}
          </div>
        )}
      </div>
      <ConfirmDialog
        open={confirm}
        title={`Merge into ${profileName(keep)}?`}
        message={`${profileName(drop)} (${drop.email ?? drop.mobile ?? 'no contact details'}) is removed, and its devices, events and opt-outs move to ${profileName(keep)}.${lost.length ? ` Not kept: its ${lost.map((k) => COMPARE_FIELDS.find((f) => f.key === k)!.label.toLowerCase()).join(', ')}.` : ''}${drop.email || drop.mobile ? ` A later login with its email or mobile still finds ${profileName(keep)}.` : ''} This can't be undone in Marbee.`}
        confirmLabel="Merge profiles"
        loadingLabel="Merging…"
        loading={merge.isPending}
        onCancel={() => setConfirm(false)}
        onConfirm={() => merge.mutate()}
      />
    </Card>
  );
}

function MergedTable({ rows }: { rows: MergedRow[] }) {
  return (
    <Card className="overflow-x-auto">
      <table className="w-full min-w-[640px] text-sm">
        <thead><tr className="border-b border-slate-100 text-left text-xs text-slate-500"><th className="px-5 py-2.5 font-medium">Removed profile</th><th className="px-5 py-2.5 font-medium">Merged into</th><th className="px-5 py-2.5 font-medium">Moved</th><th className="px-5 py-2.5 font-medium">Date</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="border-b border-slate-50">
              <td className="px-5 py-2.5 text-slate-800">{profileName(r.removed)}<span className="block text-xs text-slate-500">{r.removed.email ?? r.removed.mobile}</span></td>
              <td className="px-5 py-2.5">{r.kept ? <Link to={`/customers/${r.kept.id}`} className="inline-flex items-center gap-1 font-semibold text-brand-700 hover:underline"><ArrowRight className="h-3.5 w-3.5" />{profileName(r.kept)}</Link> : <span className="text-slate-500">No longer exists</span>}</td>
              <td className="px-5 py-2.5 text-xs text-slate-600">{movedText(r.moved)}</td>
              <td className="px-5 py-2.5 text-xs text-slate-600">{day(r.created_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}
