import { useCallback, useEffect, useMemo } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { JourneyStudio } from '@/components/journeys/studio/JourneyStudio';
import { CanvasErrorBoundary } from '@/components/journeys/CanvasErrorBoundary';
import { useAuth } from '@/contexts/AuthContext';
import { setBreadcrumbOverride } from '@/lib/breadcrumb-override';
import { fetchJourneyDetail, journeyType, resolveJourneyVersion } from '@/lib/journeys';
import { checkJourney, fetchJourneyStats, publishJourney, readCanvas, saveJourneyCanvas, setJourneyState, testJourney, type JourneyCanvasJson, type StateAction } from '@/lib/journey-engine';

export function JourneyCanvasPage() {
  const { id = '' } = useParams();
  const { tenantId, environment, hasPermission } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  // Read once per visit: after that the canvas itself is the newest version.
  const q = useQuery({ queryKey: ['journey-canvas', id, tenantId, environment], queryFn: () => fetchJourneyDetail(id, tenantId, environment), enabled: Boolean(id && tenantId), refetchOnWindowFocus: false, staleTime: Infinity, gcTime: 0 });
  const statsQ = useQuery({ queryKey: ['journey-stats', id], queryFn: () => fetchJourneyStats(id), refetchInterval: 15_000, retry: false, enabled: Boolean(q.data) });
  const version = resolveJourneyVersion(q.data);
  const initial = useMemo(() => (version ? readCanvas(version.canvas_json) : null), [version?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const versionId = version?.id;
  const name = q.data?.name;
  useEffect(() => {
    if (name) setBreadcrumbOverride({ path: `/journeys/${id}/canvas`, crumbs: [{ label: 'Journeys', path: '/journeys' }, { label: name, path: `/journeys/${id}` }, { label: 'Canvas' }] });
    return () => setBreadcrumbOverride(null);
  }, [id, name]);
  const onSave = useCallback(async (c: JourneyCanvasJson) => { if (versionId) await saveJourneyCanvas(versionId, c); void qc.invalidateQueries({ queryKey: ['journey-stats', id] }); }, [versionId, qc, id]);
  const onPeople = useCallback((node: string) => navigate(`/journeys/${id}?tab=customers&step=${encodeURIComponent(node)}`), [navigate, id]);

  if (q.isLoading) return <div className="flex h-full items-center justify-center gap-2 text-sm text-gray-500"><Loader2 className="h-5 w-5 animate-spin" /> Loading the journey…</div>;
  if (q.error || !q.data || !initial || journeyType(q.data) !== 'flow') {
    return <div className="flex h-full flex-col items-center justify-center gap-2 text-sm text-gray-600"><p role="alert">{q.error ? q.error.message : 'This journey does not exist or you do not have access.'}</p><Link to="/journeys" className="font-medium text-indigo-600 hover:underline">Back to Journeys</Link></div>;
  }
  const after = () => ['journey-stats', 'journey-list-stats', 'journeys'].forEach((k) => void qc.invalidateQueries({ queryKey: [k] }));
  return (
    <CanvasErrorBoundary>
      <JourneyStudio key={version!.id} name={q.data.name} journeyId={id} tenantId={tenantId} environment={environment} initial={initial} stats={statsQ.data ?? null} statsError={statsQ.error?.message}
        canEdit={hasPermission('journeys.write')} canPublish={hasPermission('journeys.publish')} onSave={onSave} onCheck={() => checkJourney(id)}
        onPublish={async () => { const r = await publishJourney(id); after(); return r; }} onState={async (a: StateAction) => { await setJourneyState(id, a); after(); }} onTest={(ids, choices) => testJourney(id, ids, choices)} onPeople={onPeople} />
    </CanvasErrorBoundary>
  );
}
