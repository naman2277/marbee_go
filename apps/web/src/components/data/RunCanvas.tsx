import { useEffect, useMemo } from 'react';
import ReactFlow, {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  type Edge,
  type Node,
} from 'reactflow';
import 'reactflow/dist/style.css';
import { parseWorkflowGraph, type WorkflowNodeData, type PipelineNodeRunState } from '@/lib/data-jobs';
import { memo } from 'react';
import { Handle, Position, type NodeProps } from 'reactflow';
import { CheckCircle2, Loader2, XCircle, CircleSlash } from 'lucide-react';
import { NODE_ICONS, categoryAccent, configSummary, paletteItem } from '@/lib/data-jobs';
import { cn } from '@/lib/utils';

/** Read-only step card in the same style as the workflow editor's canvas (white card, icon tile, label, summary). */
const RunActivityNode = memo(function RunActivityNode({ data, selected }: NodeProps<WorkflowNodeData>) {
  const meta = paletteItem(data.stepType);
  const Icon = NODE_ICONS[meta?.icon ?? 'database'];
  const accent = meta ? categoryAccent(meta.category) : '#64748b';
  const st = data.runState ?? 'idle';
  const ok = st === 'succeeded', bad = st === 'failed', busy = st === 'running' || st === 'retrying', skipped = st === 'skipped' || st === 'canceled';
  const outputs = meta?.outputs;
  const c = data.runCounts;
  return (
    <div className={cn('relative w-[240px] rounded-xl border-2 bg-white transition-all',
      selected ? 'border-blue-500 shadow-lg shadow-blue-500/30 ring-2 ring-blue-500'
        : bad ? 'border-red-400 shadow-md shadow-red-100'
        : ok ? 'border-emerald-500 shadow-md shadow-emerald-500/20'
        : busy ? 'border-emerald-400 shadow-md shadow-emerald-100'
        : 'border-slate-300 shadow-sm', data.disabled && 'opacity-50')}>
      <Handle type="target" position={Position.Left} className="!h-2.5 !w-2.5 !border-2 !border-white !bg-slate-400" />
      <div className="flex min-h-[76px] items-center gap-2.5 px-3 py-2">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg"
          style={{ backgroundColor: ok ? '#10b981' : bad ? '#ef4444' : busy ? '#6366f1' : `${accent}18` }}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin text-white" /> : <Icon className={cn('h-4 w-4', (ok || bad) && 'text-white')} style={ok || bad ? undefined : { color: accent }} />}
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs font-semibold text-gray-900">{data.label}</p>
          <p className="truncate text-[10px] text-gray-400">{configSummary(data.stepType, data.config ?? {}) || meta?.description || data.stepType}</p>
          {c && (ok || bad || busy) && (
            <p className="text-[10px] text-gray-500">{c.in.toLocaleString()} in · {c.out.toLocaleString()} out{c.failed ? <span className="text-red-600"> · {c.failed.toLocaleString()} failed</span> : null}</p>
          )}
        </div>
        {ok && <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />}
        {bad && <XCircle className="h-4 w-4 shrink-0 text-red-500" />}
        {skipped && <CircleSlash className="h-4 w-4 shrink-0 text-slate-400" />}
      </div>
      {outputs?.length ? outputs.map((o, i) => (
        <Handle key={o.id} type="source" position={Position.Right} id={o.id}
          style={{ top: `${((i + 1) / (outputs.length + 1)) * 100}%`, background: accent }} className="!h-2.5 !w-2.5 !border-2 !border-white" />
      )) : <Handle type="source" position={Position.Right} style={{ background: accent }} className="!h-2.5 !w-2.5 !border-2 !border-white" />}
    </div>
  );
});
const runNodeTypes = { dataJobStep: RunActivityNode };

export type RunNodeOverlay = { state: PipelineNodeRunState; in: number; out: number; failed: number };

/**
 * Read-only pipeline canvas for run replay / live view. No palette, no toolbar,
 * no editing — it renders the pinned graph with per-node run state overlaid.
 */
function RunCanvasInner({
  workflowJson,
  overlay,
  selectedNodeId,
  onSelectNode,
}: {
  workflowJson: unknown;
  overlay: Map<string, RunNodeOverlay>;
  selectedNodeId?: string | null;
  onSelectNode?: (nodeId: string | null) => void;
}) {
  const graph = useMemo(() => parseWorkflowGraph(workflowJson), [workflowJson]);
  const [nodes, setNodes, onNodesChange] = useNodesState<WorkflowNodeData>(graph.nodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState(graph.edges);

  useEffect(() => {
    setNodes(graph.nodes);
    setEdges(graph.edges);
  }, [graph.nodes, graph.edges, setNodes, setEdges]);

  const decorated = useMemo(
    () =>
      nodes.map((n) => {
        const o = overlay.get(n.id);
        return {
          ...n,
          selected: n.id === selectedNodeId,
          draggable: false,
          connectable: false,
          data: {
            ...n.data,
            runState: o?.state ?? 'idle',
            runCounts: o ? { in: o.in, out: o.out, failed: o.failed } : undefined,
          },
        } as Node<WorkflowNodeData>;
      }),
    [nodes, overlay, selectedNodeId],
  );

  const litEdges = useMemo<Edge[]>(
    () =>
      edges.map((e) => {
        const src = overlay.get(e.source)?.state;
        const active = src === 'running' || src === 'retrying';
        const done = src === 'succeeded';
        return {
          ...e,
          animated: active,
          style: {
            stroke: active ? '#3b82f6' : done ? '#10b981' : '#94a3b8',
            strokeWidth: 2,
          },
        };
      }),
    [edges, overlay],
  );

  return (
    <div className="h-[520px] overflow-hidden rounded-2xl border border-slate-200 bg-gray-50">
      <ReactFlow
        nodes={decorated}
        edges={litEdges}
        nodeTypes={runNodeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onNodeClick={(_, node) => onSelectNode?.(node.id)}
        onPaneClick={() => onSelectNode?.(null)}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable
        fitView
        fitViewOptions={{ padding: 0.25 }}
        proOptions={{ hideAttribution: true }}
        deleteKeyCode={null}
        className="bg-gray-50"
      >
        <Background variant={BackgroundVariant.Dots} gap={20} size={1} color="#cbd5e1" />
        <Controls showInteractive={false} className="!border-slate-200 !bg-white !shadow-sm" />
        <MiniMap pannable zoomable className="!bg-white" maskColor="rgba(241,245,249,0.7)" />
      </ReactFlow>
    </div>
  );
}

export function RunCanvas(props: Parameters<typeof RunCanvasInner>[0]) {
  return (
    <ReactFlowProvider>
      <RunCanvasInner {...props} />
    </ReactFlowProvider>
  );
}
