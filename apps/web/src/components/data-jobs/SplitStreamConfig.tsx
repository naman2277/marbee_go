// Split Stream: every inbound row is copied to each named stream (2-6). Each stream is its own output on the canvas.
import { GitFork, Plus, Trash2 } from 'lucide-react';
import { MAX_SPLIT_STREAMS, splitStreamOutputs } from '@/lib/row-steps';

type Props = { config: Record<string, unknown>; onPatch: (patch: Record<string, unknown>) => void; inboundCount?: number };

export function SplitStreamConfig({ config, onPatch, inboundCount }: Props) {
  const streams = splitStreamOutputs(config) ?? [];
  const save = (list: { id: string; label: string }[]) => onPatch({ streams: list.map((s) => ({ id: s.id, name: s.label })), field: '' });
  const add = () => {
    const used = new Set(streams.map((s) => s.id));
    const n = [1, 2, 3, 4, 5, 6].find((i) => !used.has(`stream_${i}`));
    if (n) save([...streams, { id: `stream_${n}`, label: `Stream ${n}` }]);
  };

  return (
    <div className="space-y-3">
      <div className="flex items-start gap-2 rounded-lg bg-indigo-50/60 px-3 py-2 text-[11px] leading-relaxed text-indigo-900">
        <GitFork className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span>Every row coming in{typeof inboundCount === 'number' ? ` (${inboundCount.toLocaleString('en-IN')} in the last run)` : ''} goes to <b>every</b> stream, so each branch can do its own thing with the same data.</span>
      </div>
      <div className="space-y-2">
        {streams.map((s, i) => (
          <div key={s.id} className="flex items-center gap-2">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-gray-100 text-[10px] font-semibold text-gray-600">{i + 1}</span>
            <input value={s.label} maxLength={40} aria-label={`Name of stream ${i + 1}`}
              onChange={(e) => save(streams.map((x) => (x.id === s.id ? { ...x, label: e.target.value } : x)))}
              onBlur={(e) => { if (!e.target.value.trim()) save(streams.map((x) => (x.id === s.id ? { ...x, label: `Stream ${s.id.slice(7)}` } : x))); }}
              className="h-8 min-w-0 flex-1 rounded-lg border border-gray-200 bg-white px-2.5 text-xs focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20" />
            <button type="button" aria-label={`Remove ${s.label}`} disabled={streams.length <= 2} onClick={() => save(streams.filter((x) => x.id !== s.id))}
              title={streams.length <= 2 ? 'A split needs at least two streams' : 'Remove this stream and its link'}
              className="rounded-md p-1.5 text-gray-400 hover:bg-red-50 hover:text-red-600 disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-gray-400">
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </div>
      <button type="button" onClick={add} disabled={streams.length >= MAX_SPLIT_STREAMS}
        className="inline-flex w-full items-center justify-center gap-1 rounded-lg border border-dashed border-gray-300 px-3 py-1.5 text-[11px] font-medium text-gray-600 hover:border-indigo-300 hover:text-indigo-700 disabled:opacity-40">
        <Plus className="h-3 w-3" /> {streams.length >= MAX_SPLIT_STREAMS ? `Up to ${MAX_SPLIT_STREAMS} streams` : 'Add stream'}
      </button>
    </div>
  );
}
