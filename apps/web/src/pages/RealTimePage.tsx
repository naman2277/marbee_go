// Real-Time Messaging (D-045): event-driven messaging console. External systems POST events to the
// rtm-events API; this page configures the registry, templates and mappings and monitors every event.
// URL: /real-time/:tab?event=<id>  (tab defaults to the dashboard)
import { useMemo } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Zap } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { liveRtmApi } from '@/lib/rtm-console';
import { RTM_TABS, RtmConsole, type RtmTab } from '@/components/rtm/RtmConsole';

const LEGACY: Record<string, RtmTab> = { templates: 'templates', events: 'events', deliveries: 'activity', triggers: 'mappings', settings: 'channels' };

export function RealTimePage() {
  const { tenantId, environment, hasPermission } = useAuth();
  const { tab: raw } = useParams<{ tab?: string }>();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const tab: RtmTab = (RTM_TABS.find((t) => t.key === raw)?.key ?? LEGACY[raw ?? ''] ?? 'dashboard');
  const api = useMemo(() => (tenantId ? liveRtmApi(tenantId, environment) : null), [tenantId, environment]);

  return (
    <div className="space-y-5">
      <div>
        <h1 className="flex items-center gap-2 text-2xl font-extrabold tracking-tight text-slate-900"><Zap className="h-6 w-6 text-brand-600" />Real-Time Messaging</h1>
        <p className="text-sm text-slate-500">Your systems send events; Marbee validates them, picks the mapped templates, personalises and sends — and shows every step here.</p>
      </div>
      {api ? (
        <RtmConsole api={api} scope={`${tenantId}:${environment}`} can={hasPermission} tab={tab}
          onTab={(t) => navigate(t === 'dashboard' ? '/real-time' : `/real-time/${t}`)}
          eventId={params.get('event')}
          onEvent={(id) => { const n = new URLSearchParams(params); if (id) n.set('event', id); else n.delete('event'); setParams(n, { replace: !id }); }} />
      ) : null}
    </div>
  );
}
