import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui';
import { DeliveryDetailView, SendNowDialog, type ContentApproval, type DeliveryTab, type SendStep } from '@/components/campaigns/DeliveryLifecycle';
import { pipelineHref } from '@/components/campaigns/CampaignTabs';
import { useAuth } from '@/contexts/AuthContext';
import {
  cancelCampaignDelivery,
  deleteCampaignDelivery,
  exportRecipientsCsv,
  fetchDelivery,
  fetchDeliveryCounts,
  fetchRecipients,
  fetchDeliveryEngagement,
  sendCampaignDelivery,
  configureCampaignSendStep,
  type RecipientQuery,
} from '@/lib/campaign-deliveries-api';
import { ACTIVE_STAGES, deliveryStage, emptyCounts } from '@/lib/campaign-delivery-lifecycle';
import { snapshotsEqual } from '@/lib/campaign-approval-snapshot';
import { campaignCode, fetchCampaignApprovals, fetchCampaignPipelines } from '@/lib/campaigns';
import { fetchJourneyDetail } from '@/lib/journeys';
import { PERMISSIONS } from '@/lib/permissions';
import { getWorkflowGraph } from '@/lib/data-jobs';
import { upstreamSources } from '@/lib/push-columns';
import { fetchStepSamples, inboundSampleRows } from '@/lib/step-samples';

/** /campaigns/:id/deliveries/:deliveryId — one prepared delivery, opened in full (D-030). */
export function CampaignDeliveryPage() {
  const { id, deliveryId } = useParams<{ id: string; deliveryId: string }>();
  const [params, setParams] = useSearchParams();
  const { tenantId, environment, hasPermission } = useAuth();
  const canSend = hasPermission(PERMISSIONS.JOURNEYS_PUBLISH);
  const canEdit = hasPermission(PERMISSIONS.JOURNEYS_WRITE);
  const queryClient = useQueryClient();
  const tabParam = params.get('tab');
  const tab: DeliveryTab = tabParam === 'audience' || tabParam === 'exclusions' || tabParam === 'engagement' ? tabParam : 'content';
  const [dialog, setDialog] = useState<null | 'send' | 'cancel' | 'delete'>(null);
  const navigate = useNavigate();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const journeyQ = useQuery({
    queryKey: ['journey', id, tenantId, environment],
    queryFn: () => fetchJourneyDetail(id!, tenantId, environment),
    enabled: Boolean(id && tenantId),
  });
  const deliveryQ = useQuery({
    queryKey: ['campaign-delivery', deliveryId],
    queryFn: () => fetchDelivery(deliveryId!),
    enabled: Boolean(deliveryId),
    refetchInterval: (q) => (q.state.data && ACTIVE_STAGES.has(deliveryStage(q.state.data.status)) ? 4000 : false),
  });
  const delivery = deliveryQ.data;
  const active = Boolean(delivery && ACTIVE_STAGES.has(deliveryStage(delivery.status)));
  const countsQ = useQuery({
    queryKey: ['campaign-delivery-counts', deliveryId],
    queryFn: () => fetchDeliveryCounts([deliveryId!]),
    enabled: Boolean(deliveryId),
    refetchInterval: active ? 4000 : false,
  });
  const approvalsQ = useQuery({ queryKey: ['campaign-approvals', id], queryFn: () => fetchCampaignApprovals(id!), enabled: Boolean(id) });
  const pipelinesQ = useQuery({ queryKey: ['campaign-pipelines', id], queryFn: () => fetchCampaignPipelines(id!), enabled: Boolean(id), retry: false });
  // Rows that reached the Send step in the workflow's last run: the message preview is filled in for them (D-037).
  const samplesQ = useQuery({
    queryKey: ['step-samples', tenantId, delivery?.job_id],
    queryFn: () => fetchStepSamples(tenantId ?? '', String(delivery?.job_id ?? '')),
    enabled: Boolean(tenantId && delivery?.job_id),
    staleTime: 60_000,
  });

  const refresh = () => {
    for (const key of [['campaign-delivery', deliveryId], ['campaign-delivery-counts', deliveryId], ['delivery-recipients', deliveryId], ['campaign-deliveries', id]]) {
      queryClient.invalidateQueries({ queryKey: key });
    }
  };

  const send = useMutation({
    mutationFn: () => sendCampaignDelivery(deliveryId!),
    onSuccess: (r) => {
      setDialog(null);
      setNotice(`Sending to ${r.targetable.toLocaleString()} ${r.targetable === 1 ? 'person' : 'people'}. Statuses update below as the push goes out.`);
      refresh();
    },
    onError: (e: Error) => setError(e.message),
  });
  const cancel = useMutation({
    mutationFn: () => cancelCampaignDelivery(deliveryId!),
    onSuccess: () => {
      setDialog(null);
      setNotice('Delivery cancelled. Nobody received it.');
      refresh();
    },
    onError: (e: Error) => setError(e.message),
  });

  const remove = useMutation({
    mutationFn: () => deleteCampaignDelivery(deliveryId!),
    onSuccess: () => {
      setDialog(null);
      queryClient.removeQueries({ queryKey: ['campaign-delivery', deliveryId] });
      queryClient.invalidateQueries({ queryKey: ['campaign-deliveries', id] });
      navigate(`/campaigns/${id}`, { replace: true });
    },
    onError: (e: Error) => setError(e.message),
  });

  if (deliveryQ.isLoading || journeyQ.isLoading) return <div className="py-16 text-center text-sm text-slate-500">Loading delivery…</div>;
  const journey = journeyQ.data;
  if (!delivery || !journey || delivery.campaign_id !== journey.id) {
    return (
      <div className="py-16 text-center">
        <p className="text-sm font-semibold text-slate-900">Delivery not found</p>
        <p className="mt-1 text-sm text-slate-500">{deliveryQ.error instanceof Error ? deliveryQ.error.message : 'It may belong to another campaign, or you do not have access.'}</p>
        <Link to={id ? `/campaigns/${id}` : '/campaigns'} className="mt-4 inline-block text-sm font-semibold text-indigo-600 hover:underline">Back to the campaign</Link>
      </div>
    );
  }

  const counts = countsQ.data?.get(delivery.id) ?? emptyCounts();
  const row = (approvalsQ.data ?? []).find((a) => a.delivery_key === delivery.delivery_key && a.kind === 'content');
  const approval: ContentApproval = !row
    ? { status: 'pending' }
    : row.status === 'rejected'
      ? { status: 'rejected', by: row.decided_by_name ?? undefined, at: row.decided_at }
      : snapshotsEqual(row.snapshot, delivery.content_snapshot)
        ? { status: 'approved', by: row.decided_by_name ?? undefined, at: row.decided_at }
        : { status: 'changed', by: row.decided_by_name ?? undefined, at: row.decided_at };
  const workflow = pipelinesQ.data?.find((p) => p.id === delivery.job_id);
  // The Send step as it is now in the workflow (undefined while loading, null if it was removed).
  const step: SendStep | null | undefined = !pipelinesQ.data
    ? undefined
    : (() => {
        const graph = workflow ? getWorkflowGraph({ id: workflow.id, workflow_json: workflow.workflow_json, updated_at: workflow.updated_at }) : undefined;
        const node = graph?.nodes.find((n) => n.id === delivery.node_id);
        if (!graph || !node) return null;
        // Personalise offers the columns of the steps feeding this one (saved when they last ran) and those the
        // delivery was prepared with.
        const cols = new Set<string>();
        for (const e of graph.edges.filter((x) => x.target === node.id)) {
          const parent = graph.nodes.find((n) => n.id === e.source);
          const out = (parent?.data as { outputColumns?: unknown } | undefined)?.outputColumns;
          if (Array.isArray(out)) out.forEach((c) => typeof c === 'string' && cols.add(c));
        }
        const prepared = (delivery.stats as { personalization_columns?: unknown } | null)?.personalization_columns;
        if (Array.isArray(prepared)) prepared.forEach((c) => typeof c === 'string' && cols.add(c));
        const sources = upstreamSources(
          node.id,
          graph.nodes.map((n) => ({ id: n.id, stepType: String((n.data as { stepType?: unknown })?.stepType ?? n.type ?? ''), config: ((n.data as { config?: Record<string, unknown> })?.config ?? {}) })),
          graph.edges.map((e) => ({ fromId: e.source, toId: e.target })),
        );
        const sampleRows = samplesQ.data
          ? inboundSampleRows(samplesQ.data, graph.edges.map((e) => ({ fromId: e.source, toId: e.target, fromHandle: e.sourceHandle ?? null })), node.id).slice(0, 50)
          : [];
        return { label: String(node.data?.label ?? 'Web Push'), config: { ...((node.data?.config ?? {}) as Record<string, unknown>) }, columns: [...cols], sources, sampleRows };
      })();

  const download = async (q: Omit<RecipientQuery, 'limit' | 'offset'>, columns: string[]) => {
    try {
      const csv = await exportRecipientsCsv(delivery.id, q, columns);
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `${(delivery.name || 'delivery').replace(/[^\w-]+/g, '-')}-${q.view}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="space-y-4">
      {notice && (
        <div role="status" className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-semibold text-emerald-800">
          {notice}
          <button onClick={() => setNotice('')} aria-label="Dismiss">✕</button>
        </div>
      )}
      {error && !dialog && (
        <div role="alert" className="flex items-center justify-between rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-xs font-semibold text-red-700">
          {error}
          <button onClick={() => setError('')} aria-label="Dismiss">✕</button>
        </div>
      )}
      <DeliveryDetailView
        delivery={delivery}
        counts={counts}
        campaignName={`${journey.name} · ${campaignCode(journey)}`}
        campaignHref={`/campaigns/${journey.id}`}
        workflowName={workflow?.name ?? 'Workflow'}
        runHref={delivery.run_id ? `/monitoring/runs/${delivery.run_id}` : undefined}
        builderHref={delivery.job_id ? pipelineHref(delivery.job_id, journey.id) : undefined}
        approval={approval}
        canSend={canSend}
        busy={send.isPending || cancel.isPending || remove.isPending}
        tab={tab}
        onTab={(t) => setParams(t === 'content' ? {} : { tab: t }, { replace: true })}
        onSend={() => { setError(''); setDialog('send'); }}
        onCancel={() => { setError(''); setDialog('cancel'); }}
        onDelete={() => { setError(''); setDialog('delete'); }}
        loadRecipients={(q) => fetchRecipients(delivery.id, q)}
        loadEngagement={(q) => fetchDeliveryEngagement(delivery.id, q)}
        exportCsv={download}
        canEdit={canEdit}
        step={step}
        tenantId={tenantId}
        environment={environment}
        onSaveStep={async (label, config) => {
          const r = await configureCampaignSendStep({ jobId: delivery.job_id!, nodeId: delivery.node_id!, label, config, deliveryId: delivery.id });
          setNotice(r.note ? `Message saved on the Send step. ${r.note} Approve it again before Send now.` : r.deliveryUpdated ? 'Message saved on this delivery and its workflow. Approve it again before Send now.' : 'Message saved on the Send step. The next run sends it; approve it again before Send now.');
          refresh();
          queryClient.invalidateQueries({ queryKey: ['campaign-approvals', id] });
          queryClient.invalidateQueries({ queryKey: ['campaign-pipelines', id] });
        }}
      />
      {dialog === 'send' && (
        <SendNowDialog delivery={delivery} counts={counts} busy={send.isPending} error={error} onClose={() => setDialog(null)} onConfirm={() => send.mutate()} />
      )}
      {dialog === 'cancel' && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-xs" role="dialog" aria-modal="true">
          <div className="w-full max-w-md space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
            <h3 className="text-base font-bold text-slate-900">Cancel this delivery?</h3>
            <p className="text-sm text-slate-600">Nobody receives it. The {counts.pending.toLocaleString()} people waiting are marked Cancelled. Run the workflow again to prepare a new one.</p>
            {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">{error}</p>}
            <div className="flex justify-end gap-2 border-t border-slate-100 pt-3">
              <Button variant="ghost" onClick={() => setDialog(null)} disabled={cancel.isPending} className="text-xs">Back</Button>
              <Button variant="danger" onClick={() => cancel.mutate()} disabled={cancel.isPending} className="text-xs font-semibold">
                {cancel.isPending ? 'Cancelling…' : 'Cancel delivery'}
              </Button>
            </div>
          </div>
        </div>
      )}
      {dialog === 'delete' && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-xs" role="dialog" aria-modal="true" aria-labelledby="delete-delivery-title">
          <div className="w-full max-w-md space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
            <h3 id="delete-delivery-title" className="text-base font-bold text-slate-900">Delete this delivery?</h3>
            <p className="text-sm text-slate-600">
              {delivery.status === 'ready' ? 'It has not been sent, so nobody receives it. ' : ''}
              This permanently removes the delivery and its {counts.targeted.toLocaleString()} {counts.targeted === 1 ? 'person' : 'people'} rows, including the exclusion list. It cannot be undone. The workflow and the step's approval stay; run the workflow again to prepare a new delivery.
            </p>
            {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">{error}</p>}
            <div className="flex justify-end gap-2 border-t border-slate-100 pt-3">
              <Button variant="ghost" onClick={() => setDialog(null)} disabled={remove.isPending} className="text-xs">Back</Button>
              <Button variant="danger" onClick={() => remove.mutate()} disabled={remove.isPending} className="text-xs font-semibold">
                {remove.isPending ? 'Deleting…' : 'Delete delivery'}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
