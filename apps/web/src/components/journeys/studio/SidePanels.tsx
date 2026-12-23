import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CircleAlert, CircleCheck, Loader2, Search, TriangleAlert, X } from 'lucide-react';
import { forDevices, searchProfiles, searchSubscribers, stepOuts, txt, type CheckResult, type JourneyNode, type JourneySettings, type Problem, type TestResult } from '@/lib/journey-engine';
import { AudiencePick, EventPick } from './StepInspector';
import { Check, Field, INPUT, Pick } from './fields';
import { PathTimeline } from './VisitPath';

export function Panel({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <aside aria-label={title} className="z-10 flex w-[340px] shrink-0 flex-col border-l border-gray-200 bg-white shadow-lg">
      <header className="flex items-center border-b border-gray-100 px-4 py-3"><h2 className="flex-1 text-sm font-semibold text-gray-900">{title}</h2><button type="button" onClick={onClose} aria-label={`Close ${title}`} className="rounded p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-700"><X className="h-4 w-4" /></button></header>
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-4">{children}</div>
    </aside>
  );
}
const Group = ({ title, children }: { title: string; children: ReactNode }) => <section className="space-y-2.5"><h3 className="text-[10px] font-semibold uppercase tracking-wide text-gray-500">{title}</h3>{children}</section>;
const ZONES: [string, string][] = [['Asia/Kolkata', 'India (Kolkata)'], ['Asia/Dubai', 'Dubai'], ['Asia/Singapore', 'Singapore'], ['Europe/London', 'London'], ['Europe/Berlin', 'Berlin'], ['America/New_York', 'New York'], ['America/Los_Angeles', 'Los Angeles'], ['Australia/Sydney', 'Sydney'], ['UTC', 'UTC']];

export function SettingsPanel({ s, onChange, onClose, tenantId, environment, readOnly }: { s: JourneySettings; onChange: (s: JourneySettings) => void; onClose: () => void; tenantId: string; environment: string; readOnly: boolean }) {
  const set = (p: Partial<JourneySettings>) => onChange({ ...s, ...p });
  const [ev, setEv] = useState('');
  const exits = s.exit_events ?? [];
  const add = () => { const e = ev.trim(); if (e && !exits.includes(e)) set({ exit_events: [...exits, e] }); setEv(''); };
  return (
    <Panel title="Journey settings" onClose={onClose}>
      <fieldset disabled={readOnly} className="space-y-5">
        <Group title="When it runs">
          <Field label="Time zone"><Pick label="Time zone" value={s.timezone || 'Asia/Kolkata'} onChange={(timezone) => set({ timezone })} options={ZONES.some(([z]) => z === s.timezone) || !s.timezone ? ZONES : [[s.timezone, s.timezone], ...ZONES]} /></Field>
          <Field label="Start" hint="Empty: as soon as it is published."><input type="datetime-local" value={txt(s.starts_at)} onChange={(e) => set({ starts_at: e.target.value })} className={INPUT} /></Field>
          <Field label="Stop letting people in" hint="Empty: stays open. People inside carry on."><input type="datetime-local" value={txt(s.ends_at)} onChange={(e) => set({ ends_at: e.target.value })} className={INPUT} /></Field>
        </Group>
        <Group title="Messages">
          <Check checked={s.quiet_hours?.enabled === true} onChange={(enabled) => set({ quiet_hours: { start: '21:00', end: '09:00', ...s.quiet_hours, enabled } })} label="Quiet hours" hint="Messages wait until quiet hours end." />
          {s.quiet_hours?.enabled && <div className="grid grid-cols-2 gap-2">{(['start', 'end'] as const).map((k) => <Field key={k} label={k === 'start' ? 'From' : 'Until'}><input type="time" value={txt(s.quiet_hours?.[k])} onChange={(e) => set({ quiet_hours: { ...s.quiet_hours, [k]: e.target.value } })} className={INPUT} /></Field>)}</div>}
          <Check checked={s.frequency_cap?.enabled === true} onChange={(enabled) => set({ frequency_cap: { count: 3, days: 7, ...s.frequency_cap, enabled } })} label="Message limit per person" hint="Counts web push from every campaign and journey. Over the limit, the message is skipped." />
          {s.frequency_cap?.enabled && <div className="grid grid-cols-2 gap-2"><Field label="Messages"><input type="number" min={1} value={txt(s.frequency_cap.count)} onChange={(e) => set({ frequency_cap: { ...s.frequency_cap, count: e.target.value } })} className={INPUT} /></Field><Field label="In days"><input type="number" min={1} max={30} value={txt(s.frequency_cap.days)} onChange={(e) => set({ frequency_cap: { ...s.frequency_cap, days: e.target.value } })} className={INPUT} /></Field></div>}
        </Group>
        <Group title="Goal">
          <EventPick tenantId={tenantId} environment={environment} label="Goal event" value={txt(s.goal?.event_type)} onChange={(event_type) => set({ goal: { ...s.goal, event_type } })} />
          {s.goal?.event_type && <Check checked={s.goal.exit === true} onChange={(exit) => set({ goal: { ...s.goal, exit } })} label="Leave the journey when the goal is reached" />}
        </Group>
        <Group title="Leave early">
          <Field label="When any of these events happens"><span className="flex gap-1.5"><input list="journey-events" value={ev} onChange={(e) => setEv(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} placeholder="Event name" className={INPUT} /><button type="button" onClick={add} className="rounded-md border border-gray-200 px-3 text-xs font-medium text-gray-700 hover:bg-gray-50">Add</button></span></Field>
          {exits.length > 0 && <ul className="flex flex-wrap gap-1.5">{exits.map((e) => <li key={e} className="inline-flex items-center gap-1 rounded-full bg-gray-100 px-2 py-0.5 text-[11px] text-gray-700">{e}<button type="button" aria-label={`Remove ${e}`} onClick={() => set({ exit_events: exits.filter((x) => x !== e) })}><X className="h-3 w-3" /></button></li>)}</ul>}
          <AudiencePick tenantId={tenantId} environment={environment} label="When they are in this audience" value={txt(s.exit_audience_id)} onChange={(exit_audience_id) => set({ exit_audience_id })} />
          <Field label="After at most this many days" hint="Empty: no limit."><input type="number" min={1} max={999} value={txt(s.timeout_days)} onChange={(e) => set({ timeout_days: e.target.value })} className={INPUT} /></Field>
        </Group>
      </fieldset>
    </Panel>
  );
}

export function ProblemsPanel({ check, busy, error, onClose, onGo }: { check: CheckResult | null; busy: boolean; error: string; onClose: () => void; onGo: (id: string) => void }) {
  const Row = ({ p, bad }: { p: Problem; bad: boolean }) => (
    <li><button type="button" disabled={!p.node_id} onClick={() => p.node_id && onGo(p.node_id)} className={`flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left text-xs ${bad ? 'bg-red-50 text-red-800' : 'bg-amber-50 text-amber-900'} enabled:hover:brightness-95`}>
      {bad ? <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />}<span>{p.message}</span></button></li>
  );
  return (
    <Panel title="Check" onClose={onClose}>
      {busy ? <p className="flex items-center gap-2 text-xs text-gray-500"><Loader2 className="h-4 w-4 animate-spin" /> Checking the journey…</p>
        : error ? <p role="alert" className="text-xs text-red-700">{error}</p>
        : check && (
          <>
            {check.ok && <p className="flex items-center gap-2 rounded-lg bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800"><CircleCheck className="h-4 w-4" /> Ready to publish</p>}
            {check.errors.length > 0 && <Group title={`Fix before publishing (${check.errors.length})`}><ul className="space-y-1.5">{check.errors.map((p, i) => <Row key={i} p={p} bad />)}</ul></Group>}
            {check.warnings.length > 0 && <Group title={`Good to know (${check.warnings.length})`}><ul className="space-y-1.5">{check.warnings.map((p, i) => <Row key={i} p={p} bad={false} />)}</ul></Group>}
          </>
        )}
    </Panel>
  );
}

/** Walks up to 10 profiles through the draft. Nothing is sent, called or saved. */
export function TestPanel({ nodes, tenantId, environment, onRun, onClose, onPath }: {
  nodes: JourneyNode[]; tenantId: string; environment: string; onRun: (ids: string[], choices: Record<string, unknown>) => Promise<TestResult>; onClose: () => void; onPath: (ids: string[]) => void;
}) {
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<{ id: string; name: string }[]>([]);
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [event, setEvent] = useState('');
  const [res, setRes] = useState<TestResult | null>(null);
  const [state, setState] = useState<{ busy: boolean; error: string }>({ busy: false, error: '' });
  const entry = nodes.find((n) => n.data.stepType === 'entry')?.data;
  const devices = entry ? forDevices('entry', entry.config) : false;
  const found = useQuery({ queryKey: ['journey-test-profiles', tenantId, environment, q, devices], queryFn: () => (devices ? searchSubscribers : searchProfiles)(tenantId, environment, q), staleTime: 30_000, retry: false });
  const forks = nodes.filter((n) => ['wait_event', 'webhook', 'ai_generate', 'ai_classify', 'best_offer', 'condition'].includes(n.data.stepType));
  const byEvent = nodes.find((n) => n.data.stepType === 'entry')?.data.config.kind === 'event';
  const label = new Map(nodes.map((n) => [n.id, n.data]));
  const run = async () => {
    let details: unknown;
    if (byEvent && event.trim()) { try { details = JSON.parse(event); if (!details || typeof details !== 'object' || Array.isArray(details)) throw new Error(); } catch { setState({ busy: false, error: 'Details must look like {"amount": 500}' }); return; } }
    setState({ busy: true, error: '' });
    try { setRes(await onRun(picked.map((x) => x.id), { ...Object.fromEntries(Object.entries(choices).filter(([, v]) => v)), ...(details ? { _event: details } : {}) })); setState({ busy: false, error: '' }); }
    catch (e) { setState({ busy: false, error: e instanceof Error ? e.message : String(e) }); }
  };
  return (
    <Panel title="Test with profiles" onClose={onClose}>
      <p className="rounded-lg bg-sky-50 px-3 py-2 text-[11px] leading-snug text-sky-900">Nothing is sent, called or saved. Waits are skipped and shown with the time they would end.</p>
      <Group title={devices ? 'Web push subscribers (up to 10)' : 'Profiles (up to 10)'}>
        <span className="relative block"><Search className="absolute left-2.5 top-2 h-3.5 w-3.5 text-gray-400" /><input aria-label={devices ? 'Search subscribers' : 'Search profiles'} value={q} onChange={(e) => setQ(e.target.value)} placeholder={devices ? 'Browser or operating system' : 'Name, email or mobile'} className={`${INPUT} pl-8`} /></span>
        {found.error ? <p role="alert" className="text-[11px] text-red-700">{found.error.message}</p> : found.isLoading ? <p className="text-[11px] text-gray-500">Loading…</p> : !found.data?.length ? <p className="text-[11px] text-gray-500">{devices ? 'No subscriber found.' : 'No profile found.'}</p> : (
          <ul className="max-h-40 space-y-0.5 overflow-y-auto">{found.data.map((c) => <li key={c.id}><label className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-xs hover:bg-gray-50"><input type="checkbox" checked={picked.some((x) => x.id === c.id)} disabled={picked.length >= 10 && !picked.some((x) => x.id === c.id)} onChange={(e) => setPicked((v) => (e.target.checked ? [...v, c] : v.filter((x) => x.id !== c.id)))} /><span className="truncate">{c.name}{c.email && c.email !== c.name && <span className="text-gray-400"> {c.email}</span>}</span></label></li>)}</ul>
        )}
        {picked.length > 0 && <p className="text-[11px] text-gray-600">Chosen: {picked.map((x) => x.name).join(', ')}</p>}
      </Group>
      {(forks.length > 0 || byEvent) && (
        <Group title="What happens in this test">
          {byEvent && <Field label="Details of the event, form or chat" hint="Optional"><input value={event} onChange={(e) => setEvent(e.target.value)} placeholder='{"amount": 500}' className={`${INPUT} font-mono`} /></Field>}
          {forks.map((n) => <Field key={n.id} label={n.data.label}><Pick label={`Exit of ${n.data.label}`} empty={n.data.stepType === 'condition' ? 'Decide from the profile' : `${stepOuts(n.data.stepType, n.data.config)[0]?.label ?? ''} (default)`} value={choices[n.id] ?? ''} onChange={(v) => setChoices((c) => ({ ...c, [n.id]: v }))} options={stepOuts(n.data.stepType, n.data.config).map((o) => [o.id, o.label] as [string, string])} /></Field>)}
        </Group>
      )}
      <button type="button" disabled={!picked.length || state.busy} onClick={run} className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50">{state.busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Run test</button>
      {state.error && <p role="alert" className="text-xs text-red-700">{state.error}</p>}
      {res && !res.ok && <ul className="space-y-1 text-xs text-red-700">{res.errors.map((e, i) => <li key={i}>{e.message}</li>)}</ul>}
      {res?.people?.map((p) => (
        <details key={p.id ?? p.customer_id} open={res.people!.length === 1} onToggle={(e) => e.currentTarget.open && onPath(p.steps.map((s) => s.n))} className="rounded-xl border border-gray-200 p-3">
          <summary className="cursor-pointer text-xs font-semibold text-gray-900">{p.name}</summary>
          <div className="mt-3"><PathTimeline history={p.steps.map((s) => ({ node_id: s.n, label: label.get(s.n)?.label ?? null, type: label.get(s.n)?.stepType ?? null, event: s.e, at: '', details: s.d }))} /></div>
        </details>
      ))}
    </Panel>
  );
}
