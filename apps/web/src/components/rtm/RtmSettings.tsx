// RTM console → Settings: connecting your systems (sources, API keys, API docs) and channels, approval rules, history.
import { useState } from 'react';
import { RtmApiSources } from './RtmApiSources';
import { RtmChannels } from './RtmChannels';
import type { ScreenProps } from './RtmUi';

const VIEWS = [
  { key: 'connect', label: 'Connect your systems' },
  { key: 'channels', label: 'Channels & approvals' },
] as const;

export function RtmSettings(props: ScreenProps) {
  const [view, setView] = useState<(typeof VIEWS)[number]['key']>('connect');
  return (
    <div className="space-y-4">
      <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1" role="tablist" aria-label="Settings">
        {VIEWS.map((v) => (
          <button key={v.key} type="button" role="tab" aria-selected={view === v.key} onClick={() => setView(v.key)}
            className={`rounded-lg px-3 py-1.5 text-sm font-medium ${view === v.key ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-50'}`}>{v.label}</button>
        ))}
      </div>
      {view === 'connect' ? <RtmApiSources {...props} /> : <RtmChannels {...props} />}
    </div>
  );
}
