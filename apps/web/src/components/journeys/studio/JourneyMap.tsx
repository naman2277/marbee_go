import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import ReactFlow, { Background, BackgroundVariant, Controls, getRectOfNodes, getViewportForBounds, ReactFlowProvider, useReactFlow, type Node } from 'reactflow';
import 'reactflow/dist/style.css';
import { Download, Loader2, Maximize2, Minimize2 } from 'lucide-react';
import { flowToJpeg } from '@/lib/flow-image';
import { fetchAudiencesForJourney, fetchPublishedCanvas, readCanvas, when, type JourneyCanvasJson, type JourneyStats } from '@/lib/journey-engine';
import { isCircle, NODE_W, nodeHeight, StepEdge, StepNode, StudioContext } from './StepNode';

const nodeTypes = { journeyStep: StepNode };
const edgeTypes = { default: StepEdge };

/** The published drawing: the one people are travelling on. The draft may already look different. */
export function usePublishedCanvas(id: string, version: number | undefined) {
  return useQuery({ queryKey: ['journey-published-canvas', id, version], queryFn: () => fetchPublishedCanvas(id), enabled: Boolean(id && version), staleTime: 5 * 60_000, retry: false });
}

type MapProps = { journeyId: string; name: string; stats: JourneyStats; draft: JourneyCanvasJson; tenantId: string; environment: string; onPeople: (nodeId: string) => void };

/** The journey exactly as drawn, with how many people are at each step. Read only. */
export function JourneyMap({ journeyId, name, stats, draft, tenantId, environment, onPeople }: MapProps) {
  const q = usePublishedCanvas(journeyId, stats.version_no);
  const names = useQuery({ queryKey: ['journey-audiences', tenantId, environment], queryFn: () => fetchAudiencesForJourney(tenantId, environment), staleTime: 60_000 });
  const canvas = useMemo(() => (q.data ? readCanvas(q.data) : draft), [q.data, draft]);
  const audiences = useMemo(() => Object.fromEntries((names.data ?? []).map((a) => [a.id, a.name])), [names.data]);
  const ctx = useMemo(() => ({ counts: stats.nodes ?? {}, problems: {}, audiences, onPeople }), [stats.nodes, audiences, onPeople]);
  if (q.isLoading) return <p className="py-24 text-center text-sm text-slate-500">Loading the canvas…</p>;
  return (
    <StudioContext.Provider value={ctx}>
      <ReactFlowProvider><Drawing canvas={canvas} name={name} stats={stats} onPeople={onPeople} /></ReactFlowProvider>
      {q.error && <p role="alert" className="border-t border-amber-200 bg-amber-50 px-5 py-2 text-xs text-amber-900">The published drawing could not be loaded, so this is the draft.</p>}
    </StudioContext.Provider>
  );
}

function Drawing({ canvas, name, stats, onPeople }: { canvas: JourneyCanvasJson; name: string; stats: JourneyStats; onPeople: (nodeId: string) => void }) {
  const flow = useReactFlow();
  const box = useRef<HTMLDivElement>(null);
  const [full, setFull] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const nodes = useMemo(() => canvas.nodes.map((n) => ({ ...n, selected: false, width: isCircle(n.data.stepType) ? 72 : NODE_W, height: nodeHeight(n) })), [canvas.nodes]);
  // The names above the circles and the counts below the steps belong to the picture too.
  const area = useMemo(() => { const r = getRectOfNodes(nodes.map((n) => ({ ...n, positionAbsolute: n.position })) as Node[]); return { x: r.x - 90, y: r.y - 64, width: r.width + 180, height: r.height + 120 }; }, [nodes]);
  const fit = useCallback(() => { const el = box.current; if (el?.clientWidth) flow.setViewport(getViewportForBounds(area, el.clientWidth, el.clientHeight, 0.15, el.dataset.full ? 1.5 : 0.95, 0)); }, [flow, area]);
  const open = useCallback((_: unknown, n: { id: string }) => { if (document.fullscreenElement) void document.exitFullscreen(); onPeople(n.id); }, [onPeople]);

  const fitRef = useRef(fit); fitRef.current = fit;
  useEffect(() => {
    const el = box.current; if (!el) return;
    const changed = () => { if (!document.fullscreenElement) setFull(false); };
    // Fits again when the size changes: full screen, a turned tablet, a narrower window.
    const size = new ResizeObserver(() => fitRef.current()); size.observe(el);
    document.addEventListener('fullscreenchange', changed);
    return () => { size.disconnect(); document.removeEventListener('fullscreenchange', changed); };
  }, []);
  useEffect(() => fit(), [fit]);
  useEffect(() => {
    if (!full) return;
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setFull(false); };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [full]);

  // Fills the window by itself; real full screen comes on top where the browser allows it (an iPhone does not).
  const toggle = () => {
    setError(''); setFull(!full);
    if (document.fullscreenElement) void document.exitFullscreen(); else if (!full) box.current?.requestFullscreen?.().catch(() => undefined);
  };
  const download = async () => {
    setBusy(true); setError('');
    try {
      const t = stats.totals;
      const blob = await flowToJpeg(box.current!, area, name, `Version ${stats.version_no}, ${when(new Date().toISOString())}. ${(t?.entered ?? 0).toLocaleString()} entered, ${(t?.inside ?? 0).toLocaleString()} inside now, ${(t?.completed ?? 0).toLocaleString()} completed.`);
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
      a.download = `${name.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').toLowerCase() || 'journey'}-canvas.jpg`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    } catch (e) { setError(e instanceof Error && e.message ? e.message : 'The image could not be made.'); }
    setBusy(false);
  };
  const btn = 'inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 shadow-sm hover:bg-slate-50 disabled:opacity-60';
  return (
    <div ref={box} role="region" aria-label="Journey canvas with people at each step" data-full={full || undefined} className={`bg-gray-100 ${full ? 'fixed inset-0 z-[100]' : 'relative h-[420px]'}`}>
      <ReactFlow nodes={nodes} edges={canvas.edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} onNodeClick={open} nodesDraggable={false} nodesConnectable={false} edgesFocusable={false} elementsSelectable={false} deleteKeyCode={null}
        zoomOnScroll={full} preventScrolling={full} onInit={fit} minZoom={0.15} maxZoom={2} proOptions={{ hideAttribution: true }}>
        <Background variant={BackgroundVariant.Dots} gap={20} size={1.5} color="#d1d5db" />
        <Controls showInteractive={false} onFitView={fit} />
      </ReactFlow>
      <div className="absolute right-3 top-3 z-10 flex flex-col items-end gap-2">
        <div className="flex gap-2">
          <button type="button" onClick={() => void download()} disabled={busy} title="Download the whole canvas as a JPEG image" className={btn}>{busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}Download JPEG</button>
          <button type="button" onClick={toggle} title={full ? 'Exit full screen (Esc)' : undefined} className={btn}>{full ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}{full ? 'Exit full screen' : 'Full screen'}</button>
        </div>
        {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 text-xs text-red-700">{error}</p>}
      </div>
    </div>
  );
}
