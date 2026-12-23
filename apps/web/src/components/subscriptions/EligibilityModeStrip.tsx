import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Eye, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui';
import { ConfirmDialog } from '@/components/audiences/ConfirmDialog';
import { useAuth } from '@/contexts/AuthContext';
import { fetchEligibilityMode, fetchEligibilitySummary, setEligibilityMode, wouldSkipText } from '@/lib/preferences';

/** Recording only or Blocking, for campaigns and journeys together (D-088). Real-time messages always block. */
export function EligibilityModeStrip() {
  const { tenantId, environment, hasPermission } = useAuth();
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const mode = useQuery({ queryKey: ['eligibility-mode', tenantId], queryFn: () => fetchEligibilityMode(tenantId), enabled: Boolean(tenantId), retry: false });
  const blocking = mode.data === 'enforce';
  // How many people blocking would leave out today, asked only when the confirmation is open.
  const today = useQuery({
    queryKey: ['eligibility-would-skip', tenantId, environment],
    queryFn: async () => {
      const [push, email] = await Promise.all(['web_push', 'email'].map((ch) => fetchEligibilitySummary(tenantId, environment, ch, 'marketing')));
      return `${wouldSkipText('web push', push)} ${wouldSkipText('email', email)}`;
    },
    enabled: Boolean(tenantId) && asking && !blocking,
    retry: false,
  });
  const change = useMutation({
    mutationFn: () => setEligibilityMode(tenantId, blocking ? 'shadow' : 'enforce'),
    onSuccess: (m) => { setErr(null); queryClient.setQueryData(['eligibility-mode', tenantId], m); },
    onError: (e) => setErr((e as Error).message),
    onSettled: () => setAsking(false),
  });

  if (mode.isLoading) return null;
  if (mode.error) return <p role="alert" className="mb-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">Couldn't see whether suppressed people are blocked: {(mode.error as Error).message}</p>;
  const Icon = blocking ? ShieldCheck : Eye;
  return (
    <div className={`mb-6 flex flex-col gap-3 rounded-xl border px-4 py-3 sm:flex-row sm:items-center ${blocking ? 'border-emerald-200 bg-emerald-50' : 'border-amber-200 bg-amber-50'}`}>
      <Icon className={`h-5 w-5 shrink-0 ${blocking ? 'text-emerald-700' : 'text-amber-700'}`} />
      <div className="min-w-0 flex-1 text-sm">
        <p className="font-semibold text-gray-900">{blocking ? 'Blocking' : 'Recording only'}</p>
        <p className="text-gray-700">
          {blocking ? 'Campaigns and journeys skip people on the suppression list or matched by a rule.' : 'Campaigns and journeys note who would be skipped, but still send to them. People on the exclusion list are always skipped.'}
          {' '}Real-time messages always block.
        </p>
        {err && <p role="alert" className="mt-1 text-red-700">{err}</p>}
      </div>
      {hasPermission('settings.manage') && <Button variant="secondary" size="sm" onClick={() => setAsking(true)}>{blocking ? 'Switch to Recording only' : 'Switch to Blocking'}</Button>}
      <ConfirmDialog
        open={asking}
        title={blocking ? 'Stop blocking?' : 'Start blocking?'}
        message={blocking
          ? 'Campaigns and journeys will again send to people on the suppression list or matched by a rule, and only note it. People on the exclusion list are still skipped. This applies to the whole workspace, in every environment.'
          : `Campaigns and journeys will skip people on the suppression list, matched by a rule, or whose profile is inactive. ${today.isLoading ? 'Counting who that is today…' : today.error ? `Today's number could not be counted: ${(today.error as Error).message}.` : today.data ?? ''} This applies to the whole workspace, in every environment.`}
        confirmLabel={blocking ? 'Switch to Recording only' : 'Switch to Blocking'}
        loadingLabel="Switching…"
        loading={change.isPending}
        onConfirm={() => change.mutate()}
        onCancel={() => setAsking(false)}
      />
    </div>
  );
}
