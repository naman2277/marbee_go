// Campaigns → 1-Click Campaign (D-061): quick campaigns on any channel. Web Push sends (D-026, one
// report per campaign); the other channels save drafts until their sending is built.
import { Navigate, useParams } from 'react-router-dom';
import { Megaphone } from 'lucide-react';
import { Breadcrumbs } from '@/components/campaigns/CampaignUi';
import { WebPushBroadcasts } from '@/components/web-push/WebPushBroadcasts';
import { WebPushCampaignReport } from '@/components/web-push/WebPushCampaignReport';
import { useAuth } from '@/contexts/AuthContext';

export function OneClickCampaignsPage() {
  const { tenantId, environment } = useAuth();
  return (
    <div className="space-y-5">
      <div>
        <Breadcrumbs items={[{ label: 'Campaigns', to: '/campaigns' }, { label: '1-Click Campaign' }]} />
        <h1 className="mt-1 flex items-center gap-2 text-2xl font-extrabold tracking-tight text-slate-900">
          <Megaphone className="h-6 w-6 text-brand-600" /> 1-Click Campaign
        </h1>
        <p className="text-sm text-slate-500">Pick a channel, choose a template, select who gets it, then send or schedule.</p>
      </div>
      {tenantId ? <WebPushBroadcasts tenantId={tenantId} environment={environment} /> : null}
    </div>
  );
}

export function WebPushCampaignReportPage() {
  const { id } = useParams<{ id: string }>();
  return (
    <div className="space-y-3">
      <Breadcrumbs items={[{ label: 'Campaigns', to: '/campaigns' }, { label: '1-Click Campaign', to: '/campaigns/1-click' }, { label: 'Report' }]} />
      {id ? <WebPushCampaignReport broadcastId={id} /> : null}
    </div>
  );
}

/** Old report addresses (/campaigns/web-push/:id) keep working. */
export function WebPushReportRedirect() {
  const { id } = useParams<{ id: string }>();
  return <Navigate to={`/campaigns/1-click/${id ?? ''}`} replace />;
}
