import { useState } from 'react';
import { JourneyStudio } from '@/components/journeys/studio/JourneyStudio';
import { newNode, starterJourney, type JourneyState, type JourneyStats, type StateAction } from '@/lib/journey-engine';

const canvas = (() => {
  const c = starterJourney();
  const wait = { ...newNode('wait_event', { x: 720, y: 200 }), id: 'wait' };
  return {
    ...c, nodes: [...c.nodes.map((n) => (n.id === 'exit' ? { ...n, position: { x: 1040, y: 200 } } : n)), wait],
    edges: [c.edges[0], { id: 'e1', source: 'message', target: 'wait', sourceHandle: 'next' }, { id: 'e2', source: 'wait', target: 'exit', sourceHandle: 'happened' }],
  };
})();
const NEXT: Record<StateAction, JourneyState> = { pause: 'paused', resume: 'live', close: 'closed', reopen: 'live', finish: 'stopping', stop: 'stopped' };

/** The canvas on its own, with nothing behind it: for looking at the design. Nothing is saved. */
export function DevJourneyStudioPage() {
  const [stats, setStats] = useState<JourneyStats | null>(null);
  return (
    <div className="h-screen">
      <JourneyStudio name="Sample journey" journeyId="dev" tenantId="dev" environment="development" initial={canvas} stats={stats} canEdit canPublish onSave={async () => undefined}
        onCheck={async () => ({ ok: true, errors: [], warnings: [] })} onTest={async () => ({ ok: true, errors: [], warnings: [], people: [] })} onPeople={() => undefined}
        onPublish={async () => { setStats({ state: 'live', version_no: 1 } as JourneyStats); return { ok: true, version: 1, errors: [], warnings: [] }; }}
        onState={async (a) => setStats({ state: NEXT[a], version_no: 1 } as JourneyStats)} />
    </div>
  );
}
