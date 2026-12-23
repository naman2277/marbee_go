import { useCallback, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import ReactFlow, { Background, BackgroundVariant, Controls, ReactFlowProvider } from 'reactflow';
import 'reactflow/dist/style.css';
import { fetchAudiencesForJourney, fetchPublishedCanvas, readCanvas, type JourneyCanvasJson, type JourneyStats } from '@/lib/journey-engine';
import { isCircle, NODE_W, nodeHeight, StepEdge, StepNode, StudioContext } from './StepNode';

const nodeTypes = { journeyStep: StepNode };
const edgeTypes = { default: StepEdge };
const FIT = { padding: 0.12, maxZoom: 0.95 };

/** The published drawing: the one people are travelling on. The draft may already look different. */
export function usePublishedCanvas(id: string, version: number | undefined) {
  return useQuery({ queryKey: ['journey-published-canvas', id, version], queryFn: () => fetchPublishedCanvas(id), enabled: Boolean(id && version), staleTime: 5 * 60_000, retry: false });
}

/** The journey exactly as drawn, with how many people are at each step. Read only. */
export function JourneyMap({ journeyId, stats, draft, tenantId, environment, onPeople }: { journeyId: string; stats: JourneyStats; draft: JourneyCanvasJson; tenantId: string; environment: string; onPeople: (nodeId: string) => void }) {
  const q = usePublishedCanvas(journeyId, stats.version_no);
  const names = useQuery({ queryKey: ['journey-audiences', tenantId, environment], queryFn: () => fetchAudiencesForJourney(tenantId, environment), staleTime: 60_000 });
  const canvas = useMemo(() => (q.data ? readCanvas(q.data) : draft), [q.data, draft]);
  const audiences = useMemo(() => Object.fromEntries((names.data ?? []).map((a) => [a.id, a.name])), [names.data]);
  const ctx = useMemo(() => ({ counts: stats.nodes ?? {}, problems: {}, audiences, onPeople }), [stats.nodes, audiences, onPeople]);
  const nodes = useMemo(() => canvas.nodes.map((n) => ({ ...n, selected: false, width: isCircle(n.data.stepType) ? 72 : NODE_W, height: nodeHeight(n) })), [canvas.nodes]);
  const open = useCallback((_: unknown, n: { id: string }) => onPeople(n.id), [onPeople]);
  if (q.isLoading) return <p className="py-24 text-center text-sm text-slate-500">Loading the canvas…</p>;
  return (
    <StudioContext.Provider value={ctx}>
      <ReactFlowProvider>
        <div role="region" aria-label="Journey canvas with people at each step" className="h-[420px] bg-gray-100">
          <ReactFlow nodes={nodes} edges={canvas.edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} onNodeClick={open} nodesDraggable={false} nodesConnectable={false} edgesFocusable={false} elementsSelectable={false} deleteKeyCode={null}
            zoomOnScroll={false} preventScrolling={false} fitView fitViewOptions={FIT} minZoom={0.15} maxZoom={1.5} proOptions={{ hideAttribution: true }}>
            <Background variant={BackgroundVariant.Dots} gap={20} size={1.5} color="#d1d5db" />
            <Controls showInteractive={false} fitViewOptions={FIT} />
          </ReactFlow>
        </div>
      </ReactFlowProvider>
      {q.error && <p role="alert" className="border-t border-amber-200 bg-amber-50 px-5 py-2 text-xs text-amber-900">The published drawing could not be loaded, so this is the draft.</p>}
    </StudioContext.Provider>
  );
}
