import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import ReactFlow, { applyEdgeChanges, applyNodeChanges, Background, BackgroundVariant, Controls, MiniMap, ReactFlowProvider, useReactFlow, type Connection, type EdgeChange, type NodeChange } from 'reactflow';
import 'reactflow/dist/style.css';
import { ArrowLeft, BarChart3, FlaskConical, Loader2, MoreHorizontal, Pause, Play, Plus, Redo2, Rocket, Search, Settings, ShieldCheck, Square, Undo2, X } from 'lucide-react';
import { engineProblem, entryRepeat, fetchAudiencesForJourney, journeyValues, makesLoop, newNode, PALETTE, startConfig, startKey, STARTS, stepDef, stepOuts, STATE_META, STEP_CATEGORIES, txt, when, writeCanvas, type CheckResult, type JourneyCanvasJson, type JourneyEdge, type JourneyNode, type JourneyStats, type StateAction, type StartKey, type TestResult } from '@/lib/journey-engine';
import { cn } from '@/lib/utils';
import { StepInspector } from './StepInspector';
import { ProblemsPanel, SettingsPanel, TestPanel } from './SidePanels';
import { isCircle, NODE_W, nodeHeight, StepEdge, StepNode, StudioContext } from './StepNode';

const nodeTypes = { journeyStep: StepNode };
const edgeTypes = { default: StepEdge };
const DRAG = 'application/x-marbee-journey-step';
/** The canvas opens with everything on screen, at 95% when it fits. */
const FIT = { padding: 0.1, maxZoom: 0.95 };
type Doc = Pick<JourneyCanvasJson, 'nodes' | 'edges' | 'settings'>;

export type StudioProps = {
  name: string; journeyId: string; tenantId: string; environment: string; initial: JourneyCanvasJson; stats: JourneyStats | null; statsError?: string;
  canEdit: boolean; canPublish: boolean;
  onSave: (c: JourneyCanvasJson) => Promise<void>;
  onCheck: () => Promise<CheckResult>;
  onPublish: () => Promise<CheckResult & { version?: number }>;
  onState: (a: StateAction) => Promise<void>;
  onTest: (ids: string[], choices: Record<string, unknown>) => Promise<TestResult>;
  onPeople: (nodeId: string) => void;
};

export function StateBadge({ state, size = 'md' }: { state: JourneyStats['state']; size?: 'sm' | 'md' }) {
  const m = STATE_META[state];
  return <span title={m.hint} className={cn('inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-current/15 font-semibold', m.bg, m.text, size === 'sm' ? 'px-2 py-0.5 text-[10px]' : 'px-2.5 py-0.5 text-xs')}><span className={cn('h-1.5 w-1.5 rounded-full', m.dot, state === 'live' && 'animate-pulse')} />{m.label}</span>;
}
export const STATE_ACTIONS: Record<StateAction, { label: string; icon: typeof Pause; from: JourneyStats['state'][]; confirm?: string }> = {
  pause: { label: 'Pause', icon: Pause, from: ['live', 'closed'] },
  resume: { label: 'Resume', icon: Play, from: ['paused'] },
  close: { label: 'Close to new people', icon: Square, from: ['live'], confirm: 'Close this journey to new people? People inside carry on to the end.' },
  reopen: { label: 'Open to new people', icon: Play, from: ['closed'] },
  stop: { label: 'Stop', icon: X, from: ['live', 'paused', 'closed'], confirm: 'Stop this journey? Everybody inside leaves within a minute, and messages that are still waiting are cancelled. This cannot be undone.' },
};

export function JourneyStudio(p: StudioProps) { return <ReactFlowProvider><Studio {...p} /></ReactFlowProvider>; }

function Studio(p: StudioProps) {
  const flow = useReactFlow();
  const [doc, setDocRaw] = useState<Doc>(() => ({ nodes: p.initial.nodes, edges: p.initial.edges, settings: p.initial.settings }));
  const docRef = useRef(doc); docRef.current = doc;
  const history = useRef<{ past: Doc[]; future: Doc[]; at: number }>({ past: [], future: [], at: 0 });
  const [selected, setSelected] = useState<string | null>(null);
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null);
  const [panel, setPanel] = useState<'settings' | 'problems' | 'test' | null>(null);
  const [palette, setPalette] = useState(p.canEdit);
  const [search, setSearch] = useState('');
  const [menu, setMenu] = useState(false);
  const [check, setCheck] = useState<CheckResult | null>(null);
  const [busy, setBusy] = useState<'check' | 'publish' | 'state' | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [testPath, setTestPath] = useState<string[]>([]);
  const ro = !p.canEdit;
  const state = p.stats?.state ?? 'draft';
  const trouble = p.statsError || engineProblem(p.stats);

  // ---- one way in for every edit; quick edits of the same kind share one undo step
  const edit = useCallback((fn: (d: Doc) => Doc) => {
    if (ro) return;
    const h = history.current, now = Date.now();
    if (now - h.at > 600) { h.past = [...h.past.slice(-49), docRef.current]; h.future = []; }
    h.at = now;
    const next = fn(docRef.current);
    docRef.current = next; setDocRaw(next); setNotice('');
  }, [ro]);
  const travel = (from: 'past' | 'future', to: 'past' | 'future') => {
    const h = history.current, d = h[from][h[from].length - 1];
    if (!d) return;
    h[from] = h[from].slice(0, -1); h[to] = [...h[to], docRef.current]; h.at = 0;
    docRef.current = d; setDocRaw(d); setSelected(null);
  };

  // ---- saving: 1 s after the last edit, and always before check, test and publish
  const json = useMemo(() => writeCanvas(doc.nodes, doc.edges, doc.settings), [doc]);
  const key = useMemo(() => JSON.stringify(json), [json]);
  const savedKey = useRef(JSON.stringify(writeCanvas(p.initial.nodes, p.initial.edges, p.initial.settings)));
  const [saveState, setSaveState] = useState<'saved' | 'saving' | 'failed'>('saved');
  const chain = useRef<Promise<void>>(Promise.resolve());
  const latest = useRef({ json, key }); latest.current = { json, key };
  const { onSave } = p;
  const save = useCallback((): Promise<void> => {
    chain.current = chain.current.catch(() => {}).then(async () => {
      const { json: j, key: k } = latest.current;
      if (k === savedKey.current) return;
      setSaveState('saving');
      try { await onSave(j); savedKey.current = k; setSaveState('saved'); }
      catch (e) { setSaveState('failed'); setError(`Not saved: ${e instanceof Error ? e.message : e}`); throw e; }
    });
    return chain.current;
  }, [onSave]);
  const dirty = key !== savedKey.current;
  useEffect(() => {
    if (ro || !dirty) return;
    const t = setTimeout(() => { save().catch(() => {}); }, 1000);
    return () => clearTimeout(t);
  }, [key, dirty, ro, save]);
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (latest.current.key !== savedKey.current) e.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => { window.removeEventListener('beforeunload', warn); if (!ro) save().catch(() => {}); };
  }, [ro, save]);

  // ---- checking
  const runCheck = useCallback(async () => {
    setBusy('check'); setError('');
    try { await save(); setCheck(await p.onCheck()); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(null); }
  }, [p, save]);
  /** Who gets in, and when: real people get real messages from here on. */
  const goLiveText = () => {
    const { nodes, settings } = docRef.current;
    const c = nodes.find((n) => n.data.stepType === 'entry')?.data.config ?? {};
    const a = (audQ.data ?? []).find((x) => x.id === c.audience_id);
    const repeat = entryRepeat(c), from = startKey(c);
    const start = txt(settings.starts_at);
    const does = from === 'form' ? `submits the form "${txt(c.source_name)}"` : from === 'chatbot' ? `gives their details to the chatbot "${txt(c.source_name)}"` : `does "${txt(c.event_type)}"`;
    const who = from !== 'audience' ? `From ${start ? when(start) : 'now'} on, everybody who ${does} enters`
      : repeat === 'joins' ? `${a ? `"${a.name}" (about ${a.members.toLocaleString()} people)` : 'The audience'} enters ${start ? `on ${when(start)}` : 'now'}, people who join it later enter within 15 minutes,`
      : `${a ? `"${a.name}" (about ${a.members.toLocaleString()} people)` : 'The audience'} enters ${repeat === 'once' ? (start ? `on ${when(start)}` : 'now') : `${repeat}${start ? `, from ${when(start)}` : ''}`}`;
    return `Publish "${p.name}"?\n\n${who} and gets the messages of this journey.${state === 'paused' ? ' The journey is paused now: publishing starts it again.' : ''}${state === 'draft' ? '' : ' People already inside finish on the version they entered on. People who were in it before only enter again if the entry step allows it.'}`;
  };
  const publish = async () => {
    setBusy('publish'); setError(''); setNotice('');
    try {
      await save();
      const ready = await p.onCheck();
      setCheck(ready);
      if (!ready.ok) { setSelected(null); setPanel('problems'); return; }
      if (!window.confirm(goLiveText())) return;
      const r = await p.onPublish();
      setCheck(r);
      if (r.ok) { setPanel(null); setSelected(null); setNotice(`Version ${r.version} is live.${(r.version ?? 1) > 1 ? ' People already inside finish on the version they entered on.' : ''}`); } else { setSelected(null); setPanel('problems'); }
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(null); }
  };
  const doState = async (a: StateAction) => {
    setMenu(false);
    const c = STATE_ACTIONS[a].confirm;
    if (c && !window.confirm(c)) return;
    setBusy('state'); setError('');
    try { await p.onState(a); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(null); }
  };

  // ---- steps and links
  /** A journey has one start. Choosing another way in changes that step; its place and its link stay. */
  const setStart = (key: StartKey, at?: { x: number; y: number }) => {
    const { nodes } = docRef.current;
    const old = nodes.find((n) => n.data.stepType === 'entry');
    setPanel(null);
    if (!old) { const node = newNode('entry', at ?? { x: Math.min(400, ...nodes.map((n) => n.position.x)) - 320, y: nodes[0]?.position.y ?? 200 }, startConfig(key)); edit((d) => ({ ...d, nodes: [node, ...d.nodes] })); setSelected(node.id); return; }
    setSelected(old.id);
    if (startKey(old.data.config) === key) return;
    const named = old.data.label !== 'Entry' && !STARTS.some((s) => s.label === old.data.label);
    const def = STARTS.find((s) => s.key === key)!;
    setNode(old.id, { config: startConfig(key, old.data.config), ...(named ? {} : { label: def.label }) });
    setNotice(`The journey now starts with "${def.label}". Undo brings the old start back.`);
  };
  const addStep = (type: string, at?: { x: number; y: number }) => {
    if (type.startsWith('entry:')) { setStart(type.slice(6) as StartKey, at); return; }
    const { nodes, edges } = docRef.current;
    const from = !at ? nodes.find((n) => n.id === selected) ?? null : null;
    const free = from ? stepOuts(from.data.stepType, from.data.config).find((o) => !edges.some((e) => e.source === from.id && (e.sourceHandle ?? 'next') === o.id)) : undefined;
    const lastX = Math.max(0, ...nodes.map((n) => n.position.x));
    const pos = at ?? (from ? { x: from.position.x + 320, y: from.position.y } : { x: lastX + 320, y: 200 });
    while (nodes.some((n) => Math.abs(n.position.x - pos.x) < 200 && Math.abs(n.position.y - pos.y) < 100)) pos.y += 130;
    const node = newNode(type, pos);
    edit((d) => ({ ...d, nodes: [...d.nodes, node], edges: from && free ? [...d.edges, { id: `e-${from.id}-${free.id}-${node.id}`, source: from.id, target: node.id, sourceHandle: free.id }] : d.edges }));
    setPanel(null); setSelected(node.id);
  };
  const link = (source: string, out: string, target: string) => {
    if (target && (source === target || makesLoop(docRef.current.edges.filter((e) => !(e.source === source && (e.sourceHandle ?? 'next') === out)), source, target))) { setError('A path cannot lead back to an earlier step. Journeys only move forward.'); return; }
    setError('');
    edit((d) => ({ ...d, edges: [...d.edges.filter((e) => !(e.source === source && (e.sourceHandle ?? 'next') === out)), ...(target ? [{ id: `e-${source}-${out}-${target}`, source, target, sourceHandle: out }] : [])] }));
  };
  const remove = (id: string) => {
    if (docRef.current.nodes.find((n) => n.id === id)?.data.stepType === 'entry') return;
    edit((d) => {
      // Close the gap when one step led straight on.
      const into = d.edges.filter((e) => e.target === id), out = d.edges.filter((e) => e.source === id);
      const rest = d.edges.filter((e) => e.source !== id && e.target !== id);
      return { ...d, nodes: d.nodes.filter((n) => n.id !== id), edges: out.length === 1 ? [...rest, ...into.map((e) => ({ ...e, id: `e-${e.source}-${e.sourceHandle ?? 'next'}-${out[0].target}`, target: out[0].target }))] : rest };
    });
    setSelected(null);
  };
  const setNode = (id: string, data: Partial<JourneyNode['data']>) => edit((d) => {
    const nodes = d.nodes.map((n) => (n.id === id ? { ...n, data: { ...n.data, ...data } } : n));
    const outs = new Set(stepOuts(nodes.find((n) => n.id === id)!.data.stepType, nodes.find((n) => n.id === id)!.data.config).map((o) => o.id));
    return { ...d, nodes, edges: d.edges.filter((e) => e.source !== id || outs.has(e.sourceHandle ?? 'next')) };
  });
  const onNodesChange = (ch: NodeChange[]) => {
    const own = ch.filter((c) => c.type !== 'remove');
    if (own.some((c) => c.type === 'position' && c.position)) edit((d) => ({ ...d, nodes: applyNodeChanges(own, d.nodes as never) as unknown as JourneyNode[] }));
    else if (own.length) setDocRaw((d) => ({ ...d, nodes: applyNodeChanges(own, d.nodes as never) as unknown as JourneyNode[] }));
  };
  const onEdgesChange = (ch: EdgeChange[]) => { const own = ch.filter((c) => c.type === 'select'); if (own.length) setDocRaw((d) => ({ ...d, edges: applyEdgeChanges(own, d.edges as never) as unknown as JourneyEdge[] })); };

  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest('input, textarea, select, [contenteditable], [role="dialog"]')) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) travel('future', 'past'); else travel('past', 'future'); }
      else if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); travel('future', 'past'); }
      else if ((e.key === 'Delete' || e.key === 'Backspace') && !ro) { if (selectedEdge) { edit((d) => ({ ...d, edges: d.edges.filter((x) => x.id !== selectedEdge) })); setSelectedEdge(null); } else if (selected) remove(selected); }
      else if (e.key === 'Escape') { setSelected(null); setPanel(null); setMenu(false); }
      else if (e.key === 'Enter') { const id = el.closest<HTMLElement>('.react-flow__node')?.dataset.id; if (id) { setPanel(null); setSelected(id); } }
    };
    document.addEventListener('keydown', f);
    return () => document.removeEventListener('keydown', f);
  });

  const audQ = useQuery({ queryKey: ['journey-audiences', p.tenantId, p.environment], queryFn: () => fetchAudiencesForJourney(p.tenantId, p.environment), staleTime: 60_000, retry: false });
  const audiences = useMemo(() => Object.fromEntries((audQ.data ?? []).map((a) => [a.id, a.name])), [audQ.data]);
  const problems = useMemo(() => {
    const out: Record<string, 'error' | 'warning'> = {};
    check?.warnings.forEach((x) => x.node_id && (out[x.node_id] = 'warning'));
    check?.errors.forEach((x) => x.node_id && (out[x.node_id] = 'error'));
    return out;
  }, [check]);
  const counts = state === 'draft' ? null : p.stats?.nodes ?? {};
  const ctx = useMemo(() => ({ counts, problems, audiences, onPeople: p.onPeople }), [counts, problems, audiences, p.onPeople]);
  const node = doc.nodes.find((n) => n.id === selected) ?? null;
  const shownNodes = useMemo(() => doc.nodes.map((n) => ({ ...n, selected: n.id === selected || testPath.includes(n.id), ariaLabel: `${n.data.label}, ${stepDef(n.data.stepType, n.data.config).label}. Press Enter to open its settings`, width: isCircle(n.data.stepType) ? 72 : NODE_W, height: nodeHeight(n) })), [doc.nodes, selected, testPath]);
  const go = (id: string) => { setPanel(null); setSelected(id); const n = docRef.current.nodes.find((x) => x.id === id); if (n) flow.setCenter(n.position.x + 160, n.position.y + 40, { zoom: 0.95, duration: 300 }); };
  const openPanel = (x: typeof panel) => { setSelected(null); setPanel((v) => (v === x ? null : x)); };
  const q = search.trim().toLowerCase();
  const first = doc.nodes.find((n) => n.data.stepType === 'entry');
  const startItem = first && `entry:${startKey(first.data.config)}`;
  const running = ['live', 'paused', 'closed'].includes(state);
  const unpublished = running && (p.stats?.draft_changed || dirty);
  const icon = 'rounded p-1.5 text-gray-500 hover:bg-gray-100 disabled:opacity-30';
  const btn = 'inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-gray-200 bg-white px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50';

  return (
    <StudioContext.Provider value={ctx}>
      <div className="flex h-full min-h-0 flex-col bg-white">
        <div className="flex h-12 shrink-0 items-center gap-2 border-b border-gray-200 bg-white px-3">
          <Link to={`/journeys/${p.journeyId}`} aria-label="Back to the journey" className={icon}><ArrowLeft className="h-4 w-4" /></Link>
          <h1 className="max-w-[240px] truncate text-sm font-medium text-gray-900">{p.name}</h1>
          <StateBadge state={state} size="sm" />
          {unpublished && <span className="whitespace-nowrap rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800" title="People enter on the published version until you publish again">Changes not published</span>}
          <span className="flex-1" />
          <span aria-live="polite" className={cn('whitespace-nowrap text-[11px]', saveState === 'failed' ? 'text-red-600' : 'text-gray-500')}>{ro ? 'View only' : saveState === 'saving' ? 'Saving…' : saveState === 'failed' ? 'Not saved' : dirty ? 'Unsaved changes' : 'All changes saved'}</span>
          {!ro && <><button type="button" aria-label="Undo" title="Undo (Ctrl+Z)" disabled={!history.current.past.length} onClick={() => travel('past', 'future')} className={icon}><Undo2 className="h-4 w-4" /></button><button type="button" aria-label="Redo" title="Redo (Ctrl+Y)" disabled={!history.current.future.length} onClick={() => travel('future', 'past')} className={icon}><Redo2 className="h-4 w-4" /></button></>}
          <div className="h-6 w-px bg-gray-200" />
          <Link to={`/journeys/${p.journeyId}`} aria-label="Results" title="Results" className={btn}><BarChart3 className="h-3.5 w-3.5" /> <span className="hidden xl:inline">Results</span></Link>
          <button type="button" aria-pressed={panel === 'settings'} onClick={() => openPanel('settings')} aria-label="Settings" title="Settings" className={btn}><Settings className="h-3.5 w-3.5" /> <span className="hidden xl:inline">Settings</span></button>
          <button type="button" disabled={busy !== null} onClick={() => { setSelected(null); setPanel('problems'); void runCheck(); }} aria-label="Check" title="Check" className={btn}><ShieldCheck className="h-3.5 w-3.5" /> <span className="hidden xl:inline">Check</span>{check && !check.ok && <span className="rounded-full bg-red-100 px-1.5 text-[10px] font-semibold text-red-700">{check.errors.length}</span>}</button>
          {!ro && <button type="button" aria-pressed={panel === 'test'} onClick={() => openPanel('test')} aria-label="Test" title="Test" className={btn}><FlaskConical className="h-3.5 w-3.5" /> <span className="hidden xl:inline">Test</span></button>}
          {p.canPublish && running && (
            <div className="relative">
              <button type="button" aria-haspopup="menu" aria-expanded={menu} aria-label="Pause, close or stop" disabled={busy !== null} onClick={() => setMenu((v) => !v)} className={btn}>{busy === 'state' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <MoreHorizontal className="h-3.5 w-3.5" />}</button>
              {menu && <><div className="fixed inset-0 z-30" onClick={() => setMenu(false)} /><div role="menu" className="absolute right-0 top-9 z-40 w-52 rounded-xl border border-gray-200 bg-white p-1.5 shadow-xl">{(Object.keys(STATE_ACTIONS) as StateAction[]).filter((a) => STATE_ACTIONS[a].from.includes(state)).map((a) => { const A = STATE_ACTIONS[a]; return <button key={a} role="menuitem" type="button" onClick={() => void doState(a)} className={cn('flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs hover:bg-gray-50', a === 'stop' ? 'text-red-600' : 'text-gray-700')}><A.icon className="h-3.5 w-3.5" />{A.label}</button>; })}</div></>}
            </div>
          )}
          {p.canPublish && <button type="button" disabled={busy !== null || (state === 'live' && !unpublished)} onClick={() => void publish()} title={state === 'live' && !unpublished ? 'The live version is up to date' : undefined} className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50">{busy === 'publish' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Rocket className="h-3.5 w-3.5" />} {running ? 'Publish changes' : 'Publish'}</button>}
        </div>
        {(error || notice || trouble) && (
          <div role={error || trouble ? 'alert' : 'status'} className={cn('flex shrink-0 items-center gap-2 border-b px-4 py-1.5 text-xs', error ? 'border-red-200 bg-red-50 text-red-700' : notice ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-amber-200 bg-amber-50 text-amber-800')}>
            <span className="flex-1">{error || notice || trouble}</span>
            {(error || notice) && <button type="button" aria-label="Dismiss" onClick={() => { setError(''); setNotice(''); }}><X className="h-3.5 w-3.5" /></button>}
          </div>
        )}
        <div className="relative flex min-h-0 flex-1">
          {palette && (
            <aside aria-label="Steps" className="z-10 flex w-64 shrink-0 flex-col border-r border-gray-200 bg-white shadow-lg">
              <div className="space-y-2 border-b border-gray-100 p-3">
                <div className="flex items-center"><h2 className="flex-1 text-sm font-medium text-gray-700">Add step</h2><button type="button" aria-label="Hide steps" onClick={() => setPalette(false)} className="rounded p-1 text-gray-400 hover:bg-gray-100"><X className="h-4 w-4" /></button></div>
                <span className="relative block"><Search className="absolute left-2.5 top-2 h-3.5 w-3.5 text-gray-400" /><input aria-label="Search steps" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search steps" className="h-8 w-full rounded-md border border-gray-200 pl-8 pr-2 text-xs focus:border-indigo-400 focus:outline-none" /></span>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto p-2">
                {STEP_CATEGORIES.map((cat) => {
                  const items = PALETTE.filter((s) => s.category === cat && (!q || `${s.label} ${s.description}`.toLowerCase().includes(q)));
                  return items.length > 0 && (
                    <div key={cat} className="mb-2">
                      <h3 className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-gray-500">{cat}</h3>
                      {items.map((s) => (
                        <button key={s.key} type="button" draggable aria-current={s.key === startItem || undefined} onDragStart={(e) => { e.dataTransfer.setData(DRAG, s.key); e.dataTransfer.effectAllowed = 'move'; }} onClick={() => addStep(s.key)} title={s.type === 'entry' ? 'A journey has one start: this changes how people enter' : s.off ? 'You can draw it, but a journey with it cannot be published yet' : 'Click to add after the selected step, or drag onto the canvas'}
                          className={cn('flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left hover:bg-gray-50', s.key === startItem && 'bg-emerald-50 ring-1 ring-inset ring-emerald-200')}>
                          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md" style={{ background: `${s.tint}1a`, color: s.tint }}><s.icon className="h-3.5 w-3.5" /></span>
                          <span className="min-w-0"><span className={cn('block truncate text-xs font-medium', s.off ? 'text-gray-500' : 'text-gray-800')}>{s.label}</span><span className={cn('block truncate text-[10px]', s.off ? 'text-amber-700' : 'text-gray-500')}>{s.description}</span></span>
                        </button>
                      ))}
                    </div>
                  );
                })}
              </div>
            </aside>
          )}
          <div className="relative min-w-0 flex-1 bg-gray-100" onDragOver={(e) => { if (!ro) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; } }}
            onDrop={(e) => { const t = e.dataTransfer.getData(DRAG); if (t && !ro) { e.preventDefault(); const at = flow.screenToFlowPosition({ x: e.clientX, y: e.clientY }); addStep(t, { x: at.x - 40, y: at.y - 40 }); } }}>
            {!palette && !ro && <button type="button" aria-label="Add step" onClick={() => setPalette(true)} className="absolute left-3 top-3 z-10 flex h-9 w-9 items-center justify-center rounded-full bg-indigo-600 text-white shadow-lg hover:bg-indigo-700"><Plus className="h-5 w-5" /></button>}
            <ReactFlow nodes={shownNodes} edges={doc.edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} onNodesChange={onNodesChange} onEdgesChange={onEdgesChange}
              onConnect={(c: Connection) => c.source && c.target && link(c.source, c.sourceHandle ?? 'next', c.target)} isValidConnection={(c) => c.source !== c.target}
              onNodeClick={(_, n) => { setPanel(null); setTestPath([]); setSelectedEdge(null); setSelected(n.id); }} onEdgeClick={(_, e) => { setSelected(null); setSelectedEdge(e.id); }} onPaneClick={() => { setSelected(null); setSelectedEdge(null); setTestPath([]); }}
              nodesDraggable={!ro} nodesConnectable={!ro} deleteKeyCode={null} fitView fitViewOptions={FIT} minZoom={0.2} maxZoom={2} proOptions={{ hideAttribution: true }}>
              <Background variant={BackgroundVariant.Dots} gap={20} size={1.5} color="#d1d5db" />
              <Controls showInteractive={false} fitViewOptions={FIT} />
              <MiniMap pannable zoomable nodeColor={(n) => stepDef(n.data?.stepType).tint} />
            </ReactFlow>
            {state !== 'draft' && p.stats?.totals && <p className="pointer-events-none absolute right-3 top-3 rounded-lg border border-gray-200 bg-white/95 px-3 py-1.5 text-[11px] text-gray-600 shadow-sm"><b className="text-gray-900">{p.stats.totals.inside.toLocaleString()}</b> inside, <b className="text-gray-900">{p.stats.totals.entered.toLocaleString()}</b> entered in total{p.stats.next_entry_at && state === 'live' ? `. Next entry ${when(p.stats.next_entry_at)}` : ''}</p>}
          </div>
          {node ? <StepInspector timezone={txt(doc.settings.timezone)} node={node} nodes={doc.nodes} edges={doc.edges} values={journeyValues(doc.nodes)} tenantId={p.tenantId} environment={p.environment} readOnly={ro}
              problems={[...(check?.errors ?? []).map((x) => ({ ...x, level: 'error' as const })), ...(check?.warnings ?? []).map((x) => ({ ...x, level: 'warning' as const }))].filter((x) => x.node_id === node.id)}
              onChange={(config, stepType) => setNode(node.id, { config, ...(stepType ? { stepType } : {}) })} onLabel={(label) => setNode(node.id, { label })} onDelete={() => remove(node.id)} onClose={() => setSelected(null)} onLink={(out, t) => link(node.id, out, t)} />
            : panel === 'settings' ? <SettingsPanel s={doc.settings} onChange={(settings) => edit((d) => ({ ...d, settings }))} onClose={() => setPanel(null)} tenantId={p.tenantId} environment={p.environment} readOnly={ro} />
            : panel === 'problems' ? <ProblemsPanel check={check} busy={busy === 'check'} error={error} onClose={() => setPanel(null)} onGo={go} />
            : panel === 'test' ? <TestPanel nodes={doc.nodes} tenantId={p.tenantId} environment={p.environment} onClose={() => { setPanel(null); setTestPath([]); }} onPath={setTestPath} onRun={async (ids, choices) => { await save(); return p.onTest(ids, choices); }} />
            : null}
        </div>
      </div>
    </StudioContext.Provider>
  );
}
