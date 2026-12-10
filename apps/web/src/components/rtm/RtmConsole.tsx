// Real-Time Messaging console shell (D-045): 8 screens over one RtmApi. Used by /real-time (live) and
// /dev/rtm-console (in-memory demo).
import { useMemo, useState } from 'react';
import { Activity, AlertOctagon, BarChart3, BookOpen, GitBranch, KeyRound, LayoutTemplate, RadioTower } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { EventFilters, RtmApi } from '@/lib/rtm-console';
import { RtmDashboard } from './RtmDashboard';
import { RtmRegistry } from './RtmRegistry';
import { RtmMappings } from './RtmMappings';
import { RtmTemplates } from './RtmTemplates';
import { EventDetails, RtmActivity } from './RtmActivity';
import { RtmFailed } from './RtmFailed';
import { RtmChannels } from './RtmChannels';
import { RtmApiSources } from './RtmApiSources';
import type { Can } from './RtmUi';

export type RtmTab = 'dashboard' | 'events' | 'mappings' | 'templates' | 'activity' | 'failed' | 'channels' | 'api';

export const RTM_TABS: { key: RtmTab; label: string; icon: typeof Activity; hint: string }[] = [
  { key: 'dashboard', label: 'Dashboard', icon: BarChart3, hint: 'Live volumes and delivery' },
  { key: 'activity', label: 'Activity Log', icon: Activity, hint: 'Every event and its journey' },
  { key: 'failed', label: 'Failed & Retry', icon: AlertOctagon, hint: 'What went wrong and why' },
  { key: 'events', label: 'Event Registry', icon: BookOpen, hint: 'Events Marbee accepts' },
  { key: 'templates', label: 'Templates', icon: LayoutTemplate, hint: 'Messages, versions, approval' },
  { key: 'mappings', label: 'Mapping', icon: GitBranch, hint: 'Event → templates' },
  { key: 'channels', label: 'Channels', icon: RadioTower, hint: 'What can send, settings, audit' },
  { key: 'api', label: 'API & Sources', icon: KeyRound, hint: 'Keys and API docs' },
];

export function RtmConsole({ api, scope, can, tab, onTab, eventId, onEvent, samples, banner }: {
  api: RtmApi; scope: string; can: Can; tab: RtmTab; onTab: (t: RtmTab) => void; eventId: string | null; onEvent: (id: string | null) => void;
  samples?: Record<string, Record<string, unknown>>; banner?: React.ReactNode;
}) {
  const qk = useMemo(() => ['rtm', scope] as const, [scope]);
  const [activityFilters, setActivityFilters] = useState<EventFilters | undefined>(undefined);
  const props = { api, qk, can };
  const openEvents = (f: Record<string, string>) => { setActivityFilters(f as EventFilters); onTab('activity'); };

  return (
    <div className="space-y-5">
      {banner}
      <nav className="flex gap-1 overflow-x-auto rounded-xl border border-slate-200 bg-white p-1" aria-label="Real-time messaging">
        {RTM_TABS.map((t) => (
          <button key={t.key} type="button" onClick={() => { setActivityFilters(undefined); onTab(t.key); }} aria-label={t.label} title={t.hint} aria-current={tab === t.key ? 'page' : undefined}
            className={cn('flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium', tab === t.key ? 'bg-brand-600 text-white' : 'text-slate-600 hover:bg-slate-50')}>
            <t.icon className="h-4 w-4" />{t.label}
          </button>
        ))}
      </nav>
      {tab === 'dashboard' && <RtmDashboard {...props} onOpenEvents={openEvents} />}
      {tab === 'activity' && <RtmActivity {...props} initialFilters={activityFilters} openEventId={eventId} onOpenEvent={onEvent} samples={samples} />}
      {tab === 'failed' && <><RtmFailed {...props} onOpenEvent={(id) => onEvent(id)} />{eventId && <EventDetails {...props} id={eventId} onClose={() => onEvent(null)} />}</>}
      {tab === 'events' && <RtmRegistry {...props} />}
      {tab === 'templates' && <RtmTemplates {...props} />}
      {tab === 'mappings' && <RtmMappings {...props} />}
      {tab === 'channels' && <RtmChannels {...props} />}
      {tab === 'api' && <RtmApiSources {...props} />}
    </div>
  );
}

