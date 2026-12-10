// Real-Time Messaging console shell (D-045): 5 screens over one RtmApi. Used by /real-time (live) and
// /dev/rtm-console (in-memory demo).
import { useMemo, useState } from 'react';
import { Activity, LayoutDashboard, LayoutTemplate, Settings, Zap } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { EventFilters, RtmApi } from '@/lib/rtm-console';
import { RtmDashboard } from './RtmDashboard';
import { RtmEvents } from './RtmEvents';
import { RtmTemplates } from './RtmTemplates';
import { RtmActivity } from './RtmActivity';
import { RtmSettings } from './RtmSettings';
import type { Can } from './RtmUi';

export type RtmTab = 'overview' | 'activity' | 'events' | 'templates' | 'settings';

export const RTM_TABS: { key: RtmTab; label: string; icon: typeof Activity; hint: string }[] = [
  { key: 'overview', label: 'Overview', icon: LayoutDashboard, hint: 'How it’s going, and setup steps' },
  { key: 'activity', label: 'Activity', icon: Activity, hint: 'Every event and what happened to it' },
  { key: 'events', label: 'Events', icon: Zap, hint: 'What your systems send, and the messages each one triggers' },
  { key: 'templates', label: 'Templates', icon: LayoutTemplate, hint: 'The messages customers receive' },
  { key: 'settings', label: 'Settings', icon: Settings, hint: 'API keys, channels and approvals' },
];

/** Old tab names (bookmarks, links) → the screen that now holds them. */
export const RTM_LEGACY_TABS: Record<string, { tab: RtmTab; problems?: boolean }> = {
  dashboard: { tab: 'overview' }, failed: { tab: 'activity', problems: true }, deliveries: { tab: 'activity' },
  mappings: { tab: 'events' }, triggers: { tab: 'events' }, channels: { tab: 'settings' }, api: { tab: 'settings' },
};

export function RtmConsole({ api, scope, can, tab, onTab, eventId, onEvent, samples, banner, initialProblems = false }: {
  api: RtmApi; scope: string; can: Can; tab: RtmTab; onTab: (t: RtmTab) => void; eventId: string | null; onEvent: (id: string | null) => void;
  samples?: Record<string, Record<string, unknown>>; banner?: React.ReactNode; initialProblems?: boolean;
}) {
  const qk = useMemo(() => ['rtm', scope] as const, [scope]);
  const [activityFilters, setActivityFilters] = useState<EventFilters | undefined>(undefined);
  const [problems, setProblems] = useState(initialProblems);
  const [startTest, setStartTest] = useState(false);
  const props = { api, qk, can };
  const go = (t: RtmTab, opts: { problems?: boolean; event_name?: string; test?: boolean } = {}) => {
    setActivityFilters(opts.event_name ? { event_name: opts.event_name } : undefined);
    setProblems(Boolean(opts.problems));
    setStartTest(Boolean(opts.test));
    onTab(t);
  };

  return (
    <div className="space-y-6">
      {banner}
      <nav className="flex gap-1 overflow-x-auto border-b border-slate-200 [scrollbar-width:none]" aria-label="Real-time messaging">
        {RTM_TABS.map((t) => (
          <button key={t.key} type="button" onClick={() => go(t.key)} aria-label={t.label} title={t.hint} aria-current={tab === t.key ? 'page' : undefined}
            className={cn('-mb-px flex shrink-0 items-center gap-2 border-b-2 px-4 py-2.5 text-sm font-medium transition-colors',
              tab === t.key ? 'border-brand-600 text-brand-700' : 'border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-800')}>
            <t.icon className="h-4 w-4" />{t.label}
          </button>
        ))}
      </nav>
      {tab === 'overview' && <RtmDashboard {...props} onGo={go} />}
      {tab === 'activity' && <RtmActivity key={startTest ? 'test' : 'list'} {...props} initialFilters={activityFilters} openEventId={eventId} onOpenEvent={onEvent}
        samples={samples} problems={problems} onProblems={setProblems} startTest={startTest} />}
      {tab === 'events' && <RtmEvents {...props} />}
      {tab === 'templates' && <RtmTemplates {...props} />}
      {tab === 'settings' && <RtmSettings {...props} />}
    </div>
  );
}
