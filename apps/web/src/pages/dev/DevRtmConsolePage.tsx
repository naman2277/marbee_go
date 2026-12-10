// Dev harness (D-045): the Real-Time Messaging console on an in-memory demo engine — no sign-in, no database.
// Same screens as /real-time; sending is simulated. Route: /dev/rtm-console (dev builds only).
import { useMemo, useState } from 'react';
import { Zap } from 'lucide-react';
import { demoRtmApi, DEMO_SAMPLES } from '@/lib/rtm-console-demo';
import { RtmConsole, type RtmTab } from '@/components/rtm/RtmConsole';
import { Notice } from '@/components/rtm/RtmUi';

export function DevRtmConsolePage() {
  const api = useMemo(() => demoRtmApi(), []);
  const [tab, setTab] = useState<RtmTab>('overview');
  const [eventId, setEventId] = useState<string | null>(null);
  return (
    <div className="min-h-screen bg-slate-50 p-6">
      <div className="mx-auto max-w-7xl space-y-5">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-extrabold tracking-tight text-slate-900"><Zap className="h-6 w-6 text-brand-600" />Real-Time Messaging</h1>
          <p className="text-sm text-slate-500">When something happens in your systems — a booking, a payment — Marbee sends the right message to that customer instantly.</p>
        </div>
        <RtmConsole api={api} scope="demo" can={() => true} tab={tab} onTab={setTab} eventId={eventId} onEvent={setEventId} samples={DEMO_SAMPLES}
          banner={<Notice tone="info">Demo mode: nothing is saved or sent. Validation, mapping and personalisation run the real engine code; delivery is simulated.</Notice>} />
      </div>
    </div>
  );
}
