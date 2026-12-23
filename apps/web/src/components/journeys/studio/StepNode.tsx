import { createContext, memo, useContext, type ReactNode } from 'react';
import { BaseEdge, EdgeLabelRenderer, Handle, Position, getBezierPath, type EdgeProps, type NodeProps } from 'reactflow';
import { AlertTriangle, CircleAlert, Unplug, X } from 'lucide-react';
import { stepDef, stepOuts, stepSummary, type JourneyNode, type StepCounts } from '@/lib/journey-engine';
import { compactNumber } from '@/lib/campaigns';
import { cn } from '@/lib/utils';

export const NODE_W = 240;
export const isCircle = (type: string) => type === 'entry' || type === 'exit';
export const nodeHeight = (n: Pick<JourneyNode, 'data'>) => (isCircle(n.data.stepType) ? 72 : Math.max(80, 26 + stepOuts(n.data.stepType, n.data.config).length * 22));

type Ctx = { counts: Record<string, StepCounts> | null; problems: Record<string, 'error' | 'warning'>; audiences: Record<string, string>; onPeople?: (nodeId: string) => void; /** Take the end of a link off a step (or start a new link: false). */ onGrab?: (nodeId: string, out: string | null, e: React.MouseEvent) => boolean; onCut?: (edgeId: string) => void };
export const StudioContext = createContext<Ctx>({ counts: null, problems: {}, audiences: {} });

const HANDLE = '!h-3 !w-3 !border-2 !border-white !bg-slate-400 hover:!bg-indigo-500';

function Counts({ id, type }: { id: string; type: string }) {
  const { counts, onPeople } = useContext(StudioContext);
  if (!counts) return null;
  const c = counts[id];
  const items: [string, number, string][] = !c ? [] : [
    ['entered', c.entered, 'text-slate-600'], ['here now', c.waiting, 'text-amber-700'],
    ...(type === 'send_web_push' ? [['delivered', c.delivered, 'text-emerald-700'], ['not sent', c.skipped + c.not_delivered, 'text-slate-500']] as [string, number, string][]
      : [[type === 'exit' ? 'finished' : 'passed', c.passed, 'text-emerald-700']] as [string, number, string][]),
    ['left early', c.exited, 'text-slate-500'], ['failed', c.failed, 'text-red-700'],
  ];
  const shown = items.filter(([k, n]) => n > 0 || k === 'entered');
  return (
    <button type="button" onClick={(e) => { e.stopPropagation(); onPeople?.(id); }} aria-label={`People at this step: ${shown.map(([k, n]) => `${n} ${k}`).join(', ') || 'nobody yet'}`}
      className="nodrag absolute left-1/2 top-full mt-1.5 flex -translate-x-1/2 items-center gap-1.5 whitespace-nowrap rounded-full border border-slate-200 bg-white px-2 py-0.5 text-[10px] shadow-sm hover:border-indigo-300">
      {shown.length ? shown.map(([k, n, tone]) => <span key={k} className={tone}><b className="tabular-nums">{compactNumber(n)}</b> {k}</span>) : <span className="text-slate-500">Nobody yet</span>}
    </button>
  );
}

/** The dot of a step. As in campaigns: dragging a dot that has a link takes that link off. */
function Dot({ id, out, children }: { id: string; out: string | null; children: ReactNode }) {
  const { onGrab } = useContext(StudioContext);
  return <div className="contents" onMouseDownCapture={(e) => { if (e.button === 0 && onGrab?.(id, out, e)) { e.preventDefault(); e.stopPropagation(); } }}>{children}</div>;
}

/** The same cards and circles as the campaign canvas. */
export const StepNode = memo(function StepNode({ id, data, selected, isConnectable }: NodeProps<JourneyNode['data']>) {
  const { counts, problems, audiences } = useContext(StudioContext);
  const def = stepDef(data.stepType, data.config);
  const Icon = def.icon;
  const outs = stepOuts(data.stepType, data.config);
  const problem = problems[id];
  const badge = problem && (
    <span title={problem === 'error' ? 'This step needs attention' : 'Check this step'} className={cn('absolute -right-2 -top-2 rounded-full bg-white p-0.5 shadow', problem === 'error' ? 'text-red-600' : 'text-amber-600')}>
      {problem === 'error' ? <CircleAlert className="h-4 w-4" /> : <AlertTriangle className="h-4 w-4" />}
    </span>
  );
  const ring = selected ? 'ring-2 ring-indigo-500 ring-offset-2' : problem === 'error' ? 'ring-1 ring-red-400' : '';

  if (isCircle(data.stepType)) {
    return (
      <div className="relative" style={{ width: 72, height: 72 }}>
        <div className={cn('flex h-full w-full items-center justify-center rounded-full text-white shadow-md', ring)} style={{ background: def.tint }}>
          <Icon className="h-7 w-7" strokeWidth={2.25} />
        </div>
        {badge}
        <div className="pointer-events-none absolute bottom-full left-1/2 mb-1.5 w-48 -translate-x-1/2 text-center">
          <p className="truncate text-xs font-semibold text-gray-900">{data.label}</p>
          <p className="truncate text-[10px] text-gray-500">{stepSummary(data.stepType, data.config, audiences)}</p>
        </div>
        <Counts id={id} type={data.stepType} />
        {data.stepType === 'entry' ? <Dot id={id} out="next"><Handle type="source" id="next" position={Position.Right} isConnectable={isConnectable} className={HANDLE} /></Dot>
          : <Dot id={id} out={null}><Handle type="target" position={Position.Left} isConnectable={isConnectable} className={HANDLE} /></Dot>}
      </div>
    );
  }
  const h = nodeHeight({ data });
  return (
    <div className={cn('relative rounded-xl border bg-white shadow-sm', def.off ? 'border-dashed border-slate-300 bg-slate-50' : 'border-gray-200', ring)} style={{ width: NODE_W, height: h }}>
      <Dot id={id} out={null}><Handle type="target" position={Position.Left} isConnectable={isConnectable} className={HANDLE} /></Dot>
      <div className="flex h-full items-center gap-2.5 px-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg" style={{ background: `${def.tint}1a`, color: def.tint }}>{def.off ? <Unplug className="h-4 w-4" /> : <Icon className="h-4 w-4" />}</span>
        <div className={cn('min-w-0 flex-1', outs.length > 1 && 'pr-14')}>
          <p className="truncate text-xs font-semibold text-gray-900">{data.label}</p>
          <p className={cn('line-clamp-2 text-[10.5px] leading-tight', def.off ? 'font-medium text-amber-700' : 'text-gray-500')}>{stepSummary(data.stepType, data.config, audiences)}</p>
        </div>
      </div>
      {outs.map((o, i) => {
        const top = outs.length === 1 ? '50%' : `${((i + 0.5) / outs.length) * 100}%`;
        return (
          <div key={o.id}>
            {o.label && <span className="pointer-events-none absolute right-3 max-w-[72px] -translate-y-1/2 truncate rounded bg-slate-100 px-1.5 py-0.5 text-[9.5px] font-medium text-slate-600" style={{ top }}>{o.label}</span>}
            <Dot id={id} out={o.id}><Handle type="source" id={o.id} position={Position.Right} isConnectable={isConnectable} style={{ top }} className={HANDLE} /></Dot>
          </div>
        );
      })}
      {badge}
      <Counts id={id} type={data.stepType} />
      {!counts && def.off && <span className="absolute left-1/2 top-full mt-1.5 -translate-x-1/2 whitespace-nowrap rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-800">Blocks publishing</span>}
    </div>
  );
});

export const StepEdge = memo(function StepEdge({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, source, sourceHandleId, selected, markerEnd }: EdgeProps) {
  const { counts, onCut } = useContext(StudioContext);
  const [path, x, y] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  const n = counts?.[source]?.outs?.[sourceHandleId ?? 'next'] ?? 0;
  const failed = sourceHandleId === 'failed';
  return (
    <>
      <BaseEdge path={path} interactionWidth={24} markerEnd={markerEnd} style={{ stroke: selected ? '#4f46e5' : n ? (failed ? '#ef4444' : '#22c55e') : '#cbd5e1', strokeWidth: selected ? 2.5 : 2, strokeDasharray: failed ? '5 4' : undefined }} />
      {selected && onCut && (
        <EdgeLabelRenderer>
          <button type="button" aria-label="Remove this link" title="Remove this link (Delete)" onClick={() => onCut(id)} style={{ position: 'absolute', transform: `translate(-50%,-50%) translate(${x}px,${y - (n > 0 ? 22 : 0)}px)`, pointerEvents: 'all' }}
            className="nodrag nopan flex h-5 w-5 items-center justify-center rounded-full border border-red-200 bg-white text-red-600 shadow hover:bg-red-50"><X className="h-3 w-3" /></button>
        </EdgeLabelRenderer>
      )}
      {n > 0 && (
        <EdgeLabelRenderer>
          <span style={{ position: 'absolute', transform: `translate(-50%,-50%) translate(${x}px,${y}px)` }} className={cn('rounded-full px-2 py-0.5 text-[10px] font-semibold tabular-nums text-white', failed ? 'bg-red-600' : 'bg-green-600')}>{compactNumber(n)}</span>
        </EdgeLabelRenderer>
      )}
    </>
  );
});
