import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, Plus, UserMinus } from 'lucide-react';
import { Badge, Button } from '@/components/ui';
import { useAuth } from '@/contexts/AuthContext';
import {
  channelLabel,
  fetchCustomerSubscriptions,
  fetchInformationServices,
  formatRelativeTime,
  sourceLabel,
  subscribeCustomers,
  unsubscribeSubscriptions,
} from '@/lib/subscriptions';
import { consentActionLabel, fetchConsentLog } from '@/lib/preferences';
import type { ServiceChannel } from '@/lib/subscriptions';

const VARIANT = { active: 'success', pending: 'warning', expired: 'error', unsubscribed: 'default' } as const;

export function CustomerSubscriptionsPanel({ customerId }: { customerId: string }) {
  const { tenantId, environment } = useAuth();
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState('');
  const [error, setError] = useState<string | null>(null);

  const { data: subscriptions, isLoading } = useQuery({
    queryKey: ['customer-subscriptions', customerId],
    queryFn: () => fetchCustomerSubscriptions(customerId),
  });
  const { data: services } = useQuery({
    queryKey: ['information-services-plain', tenantId, environment],
    queryFn: () => fetchInformationServices(tenantId, environment),
    enabled: Boolean(tenantId),
  });

  const [showLog, setShowLog] = useState(false);
  const consentLog = useQuery({
    queryKey: ['consent-log', customerId],
    queryFn: () => fetchConsentLog(customerId),
    enabled: showLog,
  });

  const refresh = () => {
    setError(null);
    queryClient.invalidateQueries({ queryKey: ['customer-subscriptions', customerId] });
    queryClient.invalidateQueries({ queryKey: ['consent-log', customerId] });
    queryClient.invalidateQueries({ queryKey: ['services-overview'] });
  };
  const subscribe = useMutation({
    mutationFn: (serviceId: string) => {
      const svc = services!.find((s) => s.id === serviceId)!;
      return subscribeCustomers({ service: svc, customerIds: [customerId] });
    },
    onSuccess: () => { setAdding(''); refresh(); },
    onError: (e: Error) => setError(e.message),
  });
  const unsubscribe = useMutation({
    mutationFn: (sub: { id: string; serviceId: string }) => {
      const svc = services?.find((s) => s.id === sub.serviceId);
      if (!svc) throw new Error('Service not found');
      return unsubscribeSubscriptions({ service: svc, subscriptionIds: [sub.id] });
    },
    onSuccess: refresh,
    onError: (e: Error) => setError(e.message),
  });

  const live = new Set((subscriptions ?? []).filter((s) => s.status === 'active' || s.status === 'pending').map((s) => s.service_id));
  const addable = (services ?? []).filter((s) => s.status === 'active' && !live.has(s.id));

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="mb-4 flex items-center justify-between">
        <h3 className="font-semibold text-slate-900">Information services</h3>
        <Link to="/subscriptions" className="text-xs font-medium text-blue-600 hover:underline">All services</Link>
      </div>

      {isLoading ? (
        <p className="text-sm text-slate-500">Loading subscriptions…</p>
      ) : !subscriptions?.length ? (
        <p className="text-sm text-slate-500">This profile is not subscribed to any information services.</p>
      ) : (
        <div className="space-y-3">
          {subscriptions.map((sub) => {
            const service = sub.information_services;
            const canUnsub = sub.status === 'active' || sub.status === 'pending';
            return (
              <div key={sub.id} className="flex items-start justify-between gap-3 rounded-lg border border-slate-100 p-3">
                <div className="flex gap-3">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-blue-50 text-blue-600">
                    <Bell className="h-4 w-4" />
                  </div>
                  <div>
                    {service ? (
                      <Link to={`/subscriptions/${service.id}`} className="text-sm font-medium text-blue-600 hover:underline">{service.name}</Link>
                    ) : (
                      <p className="text-sm font-medium text-slate-900">Unknown service</p>
                    )}
                    <p className="text-xs text-slate-500">
                      {service ? channelLabel(service.channel) : ''}{sub.source ? ` · ${sourceLabel(sub.source)}` : ''}
                    </p>
                    <p className="mt-1 text-[10px] text-slate-400">
                      Subscribed {formatRelativeTime(sub.subscribed_at)}
                      {sub.expires_at && ` · Expires ${new Date(sub.expires_at).toLocaleDateString()}`}
                    </p>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <Badge variant={VARIANT[sub.status]}>{sub.status}</Badge>
                  {canUnsub && (
                    <button
                      type="button"
                      title="Unsubscribe"
                      disabled={unsubscribe.isPending}
                      onClick={() => unsubscribe.mutate({ id: sub.id, serviceId: sub.service_id })}
                      className="rounded-md p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
                    >
                      <UserMinus className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {addable.length > 0 && (
        <div className="mt-4 flex items-center gap-2 border-t border-slate-100 pt-4">
          <select
            value={adding}
            onChange={(e) => setAdding(e.target.value)}
            className="min-w-0 flex-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-sm"
            aria-label="Service to subscribe to"
          >
            <option value="">Subscribe to a service…</option>
            {addable.map((s) => <option key={s.id} value={s.id}>{s.name} · {channelLabel(s.channel)}</option>)}
          </select>
          <Button size="sm" disabled={!adding || subscribe.isPending} onClick={() => subscribe.mutate(adding)}>
            <Plus className="mr-1 h-3.5 w-3.5" />Add
          </Button>
        </div>
      )}
      {error && <p className="mt-2 text-xs text-red-600">{error}</p>}

      <div className="mt-4 border-t border-slate-100 pt-3">
        <button type="button" onClick={() => setShowLog((v) => !v)} className="text-xs font-medium text-indigo-600 hover:underline">
          {showLog ? 'Hide consent history' : 'Show consent history'}
        </button>
        {showLog && (
          consentLog.isLoading ? <p className="mt-2 text-xs text-slate-400">Loading…</p>
          : consentLog.error ? <p className="mt-2 text-xs text-red-600">{(consentLog.error as Error).message}</p>
          : !consentLog.data?.length ? <p className="mt-2 text-xs text-slate-400">No consent changes recorded yet.</p>
          : (
            <ol className="mt-2 space-y-1.5">
              {consentLog.data.map((e) => (
                <li key={e.id} className="text-xs text-slate-600">
                  <span className="font-medium text-slate-800">{consentActionLabel(e.action)}</span>
                  {e.service ? ` · ${e.service}` : e.contact ? ` · ${e.contact}` : ''}
                  {e.channel ? ` · ${e.channel === '*' ? 'All channels' : channelLabel(e.channel as ServiceChannel)}` : ''}
                  {e.consent_version ? ` · consent v${e.consent_version}` : ''}
                  <span className="text-slate-400"> · {sourceLabel(e.source)} · {formatRelativeTime(e.created_at)}</span>
                </li>
              ))}
            </ol>
          )
        )}
      </div>
    </div>
  );
}
