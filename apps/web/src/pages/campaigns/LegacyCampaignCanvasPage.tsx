import { useState } from 'react';
import { useParams, Link, useSearchParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { CampaignEditorShell } from '@/components/journeys/campaign/CampaignEditorShell';
import type { CampaignView } from '@/components/journeys/campaign/CampaignViewTabs';
import { isoFromDateInput, type CampaignGeneralForm } from '@/components/journeys/campaign/CampaignGeneralPanel';
import { CanvasErrorBoundary } from '@/components/journeys/CanvasErrorBoundary';
import { RenameModal } from '@/components/journeys/RenameModal';
import { fetchJourneyDetail, isCampaignJourney, renameJourney, resolveJourneyVersion, updateCampaignDetails } from '@/lib/journeys';
import { workflowBlastTemplate } from '@/lib/campaign-templates';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/contexts/AuthContext';
import { createNotification } from '@/lib/notifications';

/** The older campaign canvas, reached from a campaign's "Open legacy canvas". */
export function LegacyCampaignCanvasPage() {
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const { tenantId, environment, user, displayName } = useAuth();
  const queryClient = useQueryClient();
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameName, setRenameName] = useState('');
  const [renameError, setRenameError] = useState('');

  const { data: journey, isLoading, error: journeyError, isFetched } = useQuery({
    queryKey: ['journey', id, tenantId, environment],
    queryFn: () => fetchJourneyDetail(id!, tenantId, environment),
    enabled: Boolean(id && tenantId),
  });

  const version = resolveJourneyVersion(journey);

  const saveMutation = useMutation({
    mutationFn: async (canvasJson: unknown) => {
      if (!version) return;
      const { error } = await supabase
        .from('journey_versions')
        .update({ canvas_json: canvasJson })
        .eq('id', version.id);
      if (error) throw error;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['journey', id] }),
  });


  const loadTemplateMutation = useMutation({
    mutationFn: async () => {
      if (!version) return;
      const template = workflowBlastTemplate();
      const { error } = await supabase
        .from('journey_versions')
        .update({ canvas_json: { nodes: template.nodes, edges: template.edges } })
        .eq('id', version.id);
      if (error) throw error;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['journey', id] }),
  });

  const renameMutation = useMutation({
    mutationFn: (name: string) => renameJourney(id!, tenantId, environment, name),
    onSuccess: (result) => {
      if (result.error) {
        setRenameError(result.error);
        return;
      }
      setRenameError('');
      setRenameOpen(false);
      queryClient.invalidateQueries({ queryKey: ['journey', id] });
      queryClient.invalidateQueries({ queryKey: ['journeys'] });
    },
    onError: (err: Error) => setRenameError(err.message),
  });

  const tabParam = searchParams.get('tab');
  const initialCampaignView: CampaignView =
    tabParam === 'general' ? 'general'
    : tabParam === 'canvas' || tabParam === 'workflow' ? 'canvas'
    : 'dashboard';

  const handleSaveGeneral = async (form: CampaignGeneralForm) => {
    if (!journey) return { error: 'Campaign not loaded' };
    const result = await updateCampaignDetails(
      journey.id,
      tenantId,
      environment,
      {
        name: form.name,
        description: form.description.trim() || null,
        startsAt: isoFromDateInput(form.startsAt, false),
        endsAt: isoFromDateInput(form.endsAt, true),
        settings: {
          campaign_owner: form.campaignOwner.trim() || undefined,
          campaign_owner_id: form.campaignOwnerId || undefined,
          campaign_developer: form.campaignDeveloper.trim() || undefined,
          campaign_developer_id: form.campaignDeveloperId || undefined,
          approval_status: form.approvalStatus ?? 'none',
          approval_notes: form.approvalNotes.trim() || undefined,
        },
      },
      journey.settings,
    );
    if (!result.error) {
      queryClient.invalidateQueries({ queryKey: ['journey', id] });
      queryClient.invalidateQueries({ queryKey: ['journeys'] });

      // Notify anyone newly assigned as owner / developer of this campaign
      const prev = (journey.settings ?? {}) as Record<string, unknown>;
      const roleAssignments: Array<{ id?: string; wasId?: unknown; role: string }> = [
        { id: form.campaignOwnerId, wasId: prev.campaign_owner_id, role: 'owner' },
        { id: form.campaignDeveloperId, wasId: prev.campaign_developer_id, role: 'developer' },
      ];
      for (const a of roleAssignments) {
        if (a.id && a.id !== a.wasId && a.id !== user?.id) {
          void createNotification(
            {
              title: `You were assigned to campaign "${form.name}"`,
              message: `${displayName || 'A teammate'} set you as ${a.role} of "${form.name}".`,
              type: 'campaign_assigned',
              recipientUserId: a.id,
              entityType: 'campaign',
              entityId: journey.id,
              actorName: displayName || undefined,
              actionUrl: `/campaigns/${journey.id}`,
              actionLabel: 'View campaign',
            },
            tenantId,
            environment,
          ).catch(() => {});
        }
      }
    }
    return result;
  };

  if (isLoading) {
    return (
      <div className="py-16 text-center text-sm text-slate-500">Loading campaign…</div>
    );
  }

  if (journeyError || !journey || !isCampaignJourney(journey)) {
    return (
      <div className="py-16 text-center">
        <p className="text-sm font-medium text-slate-900">Campaign not found</p>
        <p className="mt-2 text-sm text-slate-500">
          {journeyError instanceof Error ? journeyError.message : 'This campaign does not exist or you do not have access.'}
        </p>
        <Link to="/campaigns" className="mt-4 inline-block text-sm text-blue-600 hover:underline">
          Back to Campaigns
        </Link>
      </div>
    );
  }

  if (isFetched && !version) {
    return (
      <div className="py-16 text-center">
        <p className="text-sm font-medium text-slate-900">Campaign canvas missing</p>
        <p className="mt-2 text-sm text-slate-500">No canvas version was found for this campaign.</p>
        <Link to="/campaigns" className="mt-4 inline-block text-sm text-blue-600 hover:underline">
          Back to Campaigns
        </Link>
      </div>
    );
  }

  return (
    <div className="flex h-[calc(100vh-5rem)] flex-col">
        <CanvasErrorBoundary>
          <CampaignEditorShell
            key={version?.id}
            campaignId={id!}
            versionNumber={version?.version_number ?? 1}
            journeyStatus={journey.status}
            startsAt={journey.starts_at}
            endsAt={journey.ends_at}
            description={journey.description}
            settings={journey.settings}
            initialView={initialCampaignView}
            canvasJson={version?.canvas_json}
            tenantId={tenantId}
            environment={environment}
            journeyId={id}
            versionId={version?.id}
            journeyName={journey.name}
            savePending={saveMutation.isPending}
            onSave={(json) => saveMutation.mutate(json)}
            onLoadTemplate={() => loadTemplateMutation.mutate()}
            templatePending={loadTemplateMutation.isPending}
            onSaveGeneral={handleSaveGeneral}
            onRename={() => {
                    setRenameName(journey.name);
                    setRenameError('');
                    setRenameOpen(true);
                  }}
          />
        </CanvasErrorBoundary>

      {renameOpen && journey && (
        <RenameModal
          title="Rename campaign"
          subtitle={journey.name}
          name={renameName}
          onNameChange={setRenameName}
          onSubmit={() => renameMutation.mutate(renameName)}
          onClose={() => setRenameOpen(false)}
          loading={renameMutation.isPending}
          error={renameError}
          placeholder="Campaign name"
        />
      )}
    </div>
  );
}
