// Journeys (D-072): the step catalog, the drawing the canvas saves and the calls to the engine in SQL 181.
// The server decides what is valid and moves people; the browser only draws, asks and shows.
import {
  Bell, Bot, ClipboardList, Clock, DoorOpen, FlaskConical, Gift, GitBranch, Mail, Merge, MessageCircle, MessageSquare, Play,
  Shuffle, Smartphone, Sparkles, Tags, UserCog, UserMinus, UserPlus, Users, Webhook, Zap, type LucideIcon,
} from 'lucide-react';
import { fetchPushAudiences, type PushAudience } from './push-audiences';
import { supabase } from './supabase';

export type StepConfig = Record<string, unknown>;
export type JourneyNode = { id: string; type?: string; position: { x: number; y: number }; data: { label: string; stepType: string; config: StepConfig } };
export type JourneyEdge = { id: string; source: string; target: string; sourceHandle?: string | null };
export type JourneySettings = {
  timezone?: string;
  quiet_hours?: { enabled?: boolean; start?: string; end?: string };
  frequency_cap?: { enabled?: boolean; count?: number | string; days?: number | string };
  timeout_days?: number | string;
  exit_events?: string[];
  exit_audience_id?: string;
  goal?: { event_type?: string; exit?: boolean };
  starts_at?: string;
  ends_at?: string;
};
export type JourneyCanvasJson = { v: 2; nodes: JourneyNode[]; edges: JourneyEdge[]; settings: JourneySettings };

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------
export type StepDef = { type: string; label: string; description: string; category: string; icon: LucideIcon; tint: string; defaults: StepConfig; /** No provider: drawn and explained, blocks publishing. */ off?: boolean; /** The campaign step whose settings it shares. */ twin?: string };
const pushDefaults = { title: '', body: '', url: '', ttl_hours: 24 };
/** The four ways to start a journey. In the drawing each is the one step of type 'entry'; its settings say which one it is.
 *  A form or chatbot is an event with a name of its own (SQL 183), so the engine treats both like any event. */
export type StartKey = 'audience' | 'event' | 'form' | 'chatbot';
export const STARTS: (StepDef & { key: StartKey })[] = [
  { key: 'audience', type: 'entry', label: 'Audience Entry', description: 'When someone joins an audience', category: 'Start', icon: Users, tint: '#16a34a', defaults: { kind: 'audience', schedule: { repeat: 'hourly', joins: true }, reentry: 'never' } },
  { key: 'event', type: 'entry', label: 'Event Trigger', description: 'When an event happens', category: 'Start', icon: Zap, tint: '#16a34a', defaults: { kind: 'event', event_type: '', rules: [], reentry: 'never' } },
  { key: 'form', type: 'entry', label: 'Form Lead', description: 'When someone submits a live form', category: 'Start', icon: ClipboardList, tint: '#16a34a', defaults: { kind: 'event', source: 'form', event_type: 'marbee.form:', rules: [], reentry: 'never' } },
  { key: 'chatbot', type: 'entry', label: 'Chatbot Lead', description: 'Details given to a chatbot', category: 'Start', icon: Bot, tint: '#16a34a', defaults: { kind: 'event', source: 'chatbot', event_type: 'marbee.chatbot:', rules: [], reentry: 'never' } },
];
export const startKey = (c: StepConfig): StartKey => (c.kind !== 'event' ? 'audience' : c.source === 'form' || c.source === 'chatbot' ? c.source : 'event');
/** Another way in: its own settings, but the rules for entering again and the maximum stay. */
export const startConfig = (key: StartKey, old: StepConfig = {}): StepConfig => {
  const c: StepConfig = structuredClone(STARTS.find((s) => s.key === key)!.defaults);
  for (const k of ['reentry', 'reentry_days', 'max_entries']) if (old[k]) c[k] = old[k];
  if (key === 'audience' && c.reentry === 'always') c.reentry = 'never';
  return c;
};
export const STEPS: StepDef[] = [
  { type: 'entry', label: 'Entry', description: 'Who enters, and when', category: 'Start', icon: Play, tint: '#16a34a', defaults: { kind: 'audience', schedule: { repeat: 'once' }, reentry: 'never' } },
  { type: 'send_web_push', label: 'Web push', description: 'Send a browser notification', category: 'Messages', icon: Bell, tint: '#4f46e5', defaults: pushDefaults },
  { type: 'send_email', label: 'Email', description: 'Draft only, cannot send yet', category: 'Messages', icon: Mail, tint: '#94a3b8', defaults: {}, off: true, twin: 'action_email' },
  { type: 'send_whatsapp', label: 'WhatsApp', description: 'Draft only, cannot send yet', category: 'Messages', icon: MessageCircle, tint: '#94a3b8', defaults: {}, off: true, twin: 'action_whatsapp' },
  { type: 'send_sms', label: 'SMS', description: 'Draft only, cannot send yet', category: 'Messages', icon: MessageSquare, tint: '#94a3b8', defaults: {}, off: true, twin: 'action_sms' },
  { type: 'send_rcs', label: 'RCS', description: 'Not connected yet', category: 'Messages', icon: MessageSquare, tint: '#94a3b8', defaults: {}, off: true },
  { type: 'send_in_app', label: 'In-app message', description: 'Not connected yet', category: 'Messages', icon: Smartphone, tint: '#94a3b8', defaults: {}, off: true },
  { type: 'send_app_push', label: 'App push', description: 'Not connected yet', category: 'Messages', icon: Smartphone, tint: '#94a3b8', defaults: {}, off: true },
  { type: 'wait', label: 'Wait', description: 'For a time, or until a time or date', category: 'Waits', icon: Clock, tint: '#d97706', defaults: { value: 1, unit: 'days' } },
  // Offered as part of Wait; the engine keeps it as a type of its own.
  { type: 'wait_until', label: 'Wait', description: 'For a time, or until a time or date', category: 'Waits', icon: Clock, tint: '#d97706', defaults: { mode: 'time', time: '10:00', days: [] } },
  { type: 'wait_event', label: 'Wait for event', description: 'Until something happens, or time runs out', category: 'Waits', icon: Zap, tint: '#d97706', defaults: { source: 'event', event_type: '', rules: [], timeout_value: 3, timeout_unit: 'days' } },
  { type: 'condition', label: 'Condition', description: 'Yes or No for each person', category: 'Paths', icon: GitBranch, tint: '#0891b2', defaults: { check: 'profile', root: { kind: 'group', operator: 'and', children: [] } } },
  { type: 'split_ab', label: 'A/B test', description: 'Test two messages, see which one works', category: 'Paths', icon: FlaskConical, tint: '#0891b2', defaults: { paths: [{ id: 'a', label: 'A', weight: 50 }, { id: 'b', label: 'B', weight: 50 }] } },
  { type: 'split_random', label: 'Random split', description: 'Send a share down each path', category: 'Paths', icon: Shuffle, tint: '#0891b2', defaults: { paths: [{ id: 'p1', label: 'Path 1', weight: 50 }, { id: 'p2', label: 'Path 2', weight: 50 }] } },
  { type: 'merge', label: 'Merge', description: 'Bring paths back together', category: 'Paths', icon: Merge, tint: '#0891b2', defaults: {} },
  { type: 'ai_generate', label: 'AI Generate', description: 'Write text for each person', category: 'AI and offers', icon: Sparkles, tint: '#c026d3', defaults: { prompt: '', output_field: 'ai_text' } },
  { type: 'ai_classify', label: 'AI Classify', description: 'Choose a label, one path per label', category: 'AI and offers', icon: Tags, tint: '#c026d3', defaults: { input_field: '', categories: '', output_field: 'category' } },
  { type: 'best_offer', label: 'Best offer', description: 'Pick the best offer for each person', category: 'AI and offers', icon: Gift, tint: '#c026d3', defaults: { mode: 'engine', policy_slug: '', offer_id: '', channel: 'web_push', cart_value_field: '', output_prefix: 'offer_' } },
  { type: 'update_profile', label: 'Update profile', description: 'Change fields on the profile', category: 'Actions', icon: UserCog, tint: '#059669', defaults: { fields: [{ field: '', value: '' }] } },
  { type: 'audience_add', label: 'Add to audience', description: 'Put the person on a fixed list', category: 'Actions', icon: UserPlus, tint: '#059669', defaults: { audience_id: '' } },
  { type: 'audience_remove', label: 'Remove from audience', description: 'Take the person off a fixed list', category: 'Actions', icon: UserMinus, tint: '#059669', defaults: { audience_id: '' } },
  { type: 'webhook', label: 'Webhook', description: 'Call another system', category: 'Actions', icon: Webhook, tint: '#059669', defaults: { url: '', method: 'POST', headers: '', query_params: '', payload_template: '', signing_secret: '', retry: 3, timeout: 10, save_response: true, save_as: 'webhook', details: [] } },
  { type: 'exit', label: 'Exit', description: 'The person leaves the journey', category: 'End', icon: DoorOpen, tint: '#dc2626', defaults: {} },
];
/** What the canvas offers. A drawing has one start, so choosing a start changes the one that is there. */
/** What can be added. Wait until is part of Wait; Random split and Merge are only kept for journeys drawn before D-085. */
export const PALETTE: (StepDef & { key: string })[] = [...STARTS.map((s) => ({ ...s, key: `entry:${s.key}` })), ...STEPS.filter((s) => !['entry', 'wait_until', 'split_random', 'merge'].includes(s.type)).map((s) => ({ ...s, key: s.type }))];
export const STEP_CATEGORIES = ['Start', 'Messages', 'Waits', 'Paths', 'AI and offers', 'Actions', 'End'];
const STEP_BY_TYPE = new Map(STEPS.map((s) => [s.type, s]));
/** With the settings of a start step: which of the four it is. */
export const stepDef = (type: string, c?: StepConfig): StepDef => (type === 'entry' && c ? STARTS.find((s) => s.key === startKey(c)) : STEP_BY_TYPE.get(type))
  ?? { type, label: 'Old step', description: 'Not a journey step any more', category: 'Messages', icon: Zap, tint: '#94a3b8', defaults: {}, off: true };

export const txt = (v: unknown) => (v === null || v === undefined ? '' : String(v));
export const list = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
export type SplitPath = { id: string; label: string; weight: number };

/** The exits of a step, in drawing order. Same rules as journey__outs in SQL 181. */
export function stepOuts(type: string, c: StepConfig): { id: string; label: string }[] {
  switch (type) {
    case 'exit': return [];
    case 'condition': return [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }];
    case 'wait_event': return [{ id: 'happened', label: 'Happened' }, { id: 'timeout', label: 'Timed out' }];
    case 'webhook': case 'ai_generate': return [{ id: 'done', label: 'Done' }, { id: 'failed', label: 'Failed' }];
    case 'best_offer': return [{ id: 'offer', label: 'Offer' }, { id: 'no_offer', label: 'No offer' }, { id: 'holdout', label: 'Control group' }];
    case 'ai_classify':
      return [...[...new Set(txt(c.categories).split(/\r?\n/).map((l) => l.trim()).filter(Boolean))].map((l) => ({ id: `cat:${l}`, label: l })), { id: 'unsure', label: 'Unsure' }, { id: 'failed', label: 'Failed' }];
    case 'split_ab': case 'split_random': return list<SplitPath>(c.paths).map((p) => ({ id: p.id, label: `${p.label || p.id} ${p.weight || 0}%` }));
    default: return [{ id: 'next', label: '' }];
  }
}

const REACTION: Record<string, string> = { opened: 'opens', clicked: 'clicks' };
const ENTRY_REPEAT: Record<string, string> = { joins: 'as people join', once: 'once', hourly: 'every hour', daily: 'every day', weekly: 'every week', monthly: 'every month' };
/** How often an audience is read: joins, once, hourly, daily, weekly or monthly. */
export const entryRepeat = (c: StepConfig): string => { const s = (c.schedule ?? {}) as StepConfig; return s.repeat === 'hourly' && s.joins === true ? 'joins' : txt(s.repeat) || 'once'; };
/** One line under the step's name. `names` maps audience ids to names. */
export function stepSummary(type: string, c: StepConfig, names: Record<string, string> = {}): string {
  const aud = names[txt(c.audience_id)] ?? (c.audience_id ? 'Chosen audience' : '');
  const span = (v: unknown, u: unknown) => (v ? `${txt(v)} ${Number(v) === 1 ? txt(u).replace(/s$/, '') : txt(u)}` : '');
  if (stepDef(type).off) return 'Not connected yet';
  switch (type) {
    case 'entry': switch (startKey(c)) {
      case 'form': return c.source_name ? `"${txt(c.source_name)}" is submitted` : 'Choose the form';
      case 'chatbot': return c.source_name ? `Details given to "${txt(c.source_name)}"` : 'Choose the chatbot';
      case 'event': return c.event_type ? `When "${txt(c.event_type)}" happens` : 'Choose the event';
      default: return aud ? `${aud}, ${ENTRY_REPEAT[entryRepeat(c)]}` : c.people === 'devices' ? 'Choose the push audience' : 'Choose the audience';
    }
    case 'send_web_push': return txt(c.title) || 'Write the message';
    case 'wait': return span(c.value, c.unit) || 'Choose how long';
    case 'wait_until': return c.mode === 'date' ? (c.at ? txt(c.at).replace('T', ' ') : 'Choose a date') : `Next ${txt(c.time) || 'time of day'}`;
    case 'wait_event': return `${c.source === 'message' ? `Person ${REACTION[txt(c.reaction) || 'opened']} a message` : txt(c.event_type) || 'Choose an event'}, at most ${span(c.timeout_value, c.timeout_unit)}`;
    case 'condition': switch (txt(c.check) || 'profile') {
      case 'audience': return aud ? `In "${aud}"` : 'Choose an audience';
      case 'event': return c.event_type ? `Did "${txt(c.event_type)}"` : 'Choose an event';
      case 'message': return `${c.reaction === 'clicked' ? 'Clicked' : 'Opened'} a message`;
      case 'value': return c.field ? `${txt(c.field)} ${txt(c.operator).replace(/_/g, ' ')} ${txt(c.value)}` : 'Choose a value';
      case 'reachable': return 'Can get web push';
      default: { const n = list((c.root as StepConfig)?.children).length; return n ? `${n} profile rule${n === 1 ? '' : 's'}` : 'Add rules'; }
    }
    case 'split_ab': case 'split_random': return list<SplitPath>(c.paths).map((p) => `${p.weight}%`).join(' / ');
    case 'merge': return 'Paths come together';
    case 'ai_generate': return txt(c.prompt) ? 'Instructions written' : 'Write the instructions';
    case 'ai_classify': return c.input_field ? `Reads ${txt(c.input_field)}` : 'Choose the field to read';
    case 'best_offer': return c.mode === 'fixed' ? (c.offer_id ? 'One fixed offer' : 'Choose the offer') : txt(c.policy_slug) || 'Choose a policy';
    case 'update_profile': return list<StepConfig>(c.fields).map((f) => txt(f.field)).filter(Boolean).join(', ') || 'Choose fields';
    case 'audience_add': case 'audience_remove': return aud || 'Choose an audience';
    case 'webhook': return txt(c.url) || 'Set the address';
    case 'exit': return 'Leaves the journey';
    default: return '';
  }
}

/** What a step adds for the steps after it: names for {{name}}, events whose details are looked up, and names that hold a whole JSON object. */
export type StepValues = { names: string[]; events: { as: string; type: string }[]; objects: string[] };
const SAVE_AS: Record<string, string> = { wait_event: 'waited', condition: 'found', webhook: 'webhook', split_ab: 'split', split_random: 'split' };
/** The name a step keeps its values under. Same rule as journey__save_as in SQL 181. */
export const saveAs = (type: string, c: StepConfig) => txt(c.save_as).trim() || SAVE_AS[type] || '';
export const keepsValues = (type: string, c: StepConfig) => (type === 'wait_event' ? c.source !== 'message' : type === 'condition' ? c.check === 'event' : type === 'webhook' ? c.save_response === true : type in SAVE_AS);
/** A web push journey: every push device of the audience travels by itself, known or anonymous (D-086). */
export const forDevices = (type: string, c: StepConfig) => type === 'entry' && c.kind !== 'event' && c.people === 'devices';
export function stepValues(t: string, c: StepConfig): StepValues {
  const v: StepValues = { names: [], events: [], objects: [] };
  const fromEvent = (as: string) => {
    v.names.push(...[...list<string>(c.details), ...list<StepConfig>(c.rules).map((r) => txt(r.property))].filter(Boolean).map((d) => `${as}.${d}`));
    if (c.event_type && !txt(c.event_type).startsWith('marbee.')) v.events.push({ as, type: txt(c.event_type) });
    v.objects.push(as);
  };
  const as = saveAs(t, c);
  if (forDevices(t, c)) v.names.push('push.browser', 'push.os', 'push.device', 'push.site_id', 'subscriber_id');
  if (t === 'entry' && c.kind === 'event') { if (startKey(c) === 'event') v.names.push('event.name'); fromEvent('event'); }
  else if ((t === 'wait_event' || t === 'condition') && keepsValues(t, c)) fromEvent(as);
  else if (t === 'webhook' && keepsValues(t, c)) { v.names.push(...list<string>(c.details).map((d) => `${as}.${d}`), `${as}.http_status`); v.objects.push(as); }
  else if (t === 'split_ab' || t === 'split_random') v.names.push(`${as}.path`);
  else if (t === 'ai_generate') { const o = list<StepConfig>(c.outputs); v.names.push(...(o.length ? o.map((x) => txt(x.name)) : [txt(c.output_field) || 'ai_text'])); }
  else if (t === 'ai_classify') { const o = txt(c.output_field) || 'category'; v.names.push(o, txt(c.confidence_field) || `${o}_confidence`); }
  else if (t === 'best_offer') v.names.push(...['name', 'text', 'value', 'type', 'reason'].map((k) => `${txt(c.output_prefix) || 'offer_'}${k}`), 'voucher_code', 'voucher_expires');
  else if (t === 'update_profile') v.names.push(...list<StepConfig>(c.fields).map((f) => txt(f.field)));
  v.names = [...new Set(v.names.filter(Boolean))];
  return v;
}
/** What the steps on the way to this one add. */
export function valuesBefore(nodes: JourneyNode[], edges: JourneyEdge[], id: string): StepValues {
  const before = new Set<string>(), todo = [id];
  while (todo.length) { const cur = todo.pop()!; for (const e of edges) if (e.target === cur && !before.has(e.source)) { before.add(e.source); todo.push(e.source); } }
  const all = nodes.filter((n) => before.has(n.id) && n.id !== id).map((n) => stepValues(n.data.stepType, n.data.config));
  return { names: [...new Set(all.flatMap((v) => v.names))], events: [...new Map(all.flatMap((v) => v.events).map((e) => [`${e.as}:${e.type}`, e])).values()], objects: [...new Set(all.flatMap((v) => v.objects))] };
}
/** The names inside a JSON object: {"order":{"id":1}} → order.id. Same rules as journey__flat in SQL 181 (5 levels, 10 of a list, 100 names). */
export function flatKeys(value: unknown, room = 64): string[] {
  const out: string[] = [];
  let level: [string, unknown][] = [['', value]];
  for (let depth = 0; depth <= 5 && level.length; depth++) {
    const next: [string, unknown][] = [];
    for (const [path, v] of level) {
      if (v === null || v === undefined) continue;
      if (typeof v !== 'object') { if (path) out.push(path); continue; }
      for (const [k, x] of Array.isArray(v) ? v.slice(0, 10).map((y, i) => [String(i), y] as [string, unknown]) : Object.entries(v)) {
        const p = path ? `${path}.${k}` : k;
        if (/^[A-Za-z0-9_]{1,50}$/.test(k) && p.length <= room) next.push([p, x]);
      }
    }
    level = next;
  }
  return out.slice(0, 100);
}
/** A new step keeps its values under a name no other step uses: webhook, webhook2 ... */
export function ownName(node: JourneyNode, nodes: JourneyNode[]): JourneyNode {
  const base = SAVE_AS[node.data.stepType];
  if (!base) return node;
  const used = new Set(nodes.map((n) => saveAs(n.data.stepType, n.data.config)));
  let name = base;
  for (let i = 2; used.has(name); i++) name = `${base}${i}`;
  return { ...node, data: { ...node.data, config: { ...node.data.config, save_as: name } } };
}

// ---------------------------------------------------------------------------
// Drawing: new, copies, older canvases
// ---------------------------------------------------------------------------
export const newId = (type: string) => `${type.replace(/^(send|audience|split)_/, '')}-${crypto.randomUUID().slice(0, 6)}`;
export const newNode = (type: string, position: { x: number; y: number }, extra: StepConfig = {}): JourneyNode =>
  ({ id: newId(type), type: 'journeyStep', position, data: { label: type === 'entry' ? stepDef(type, extra).label : stepDef(type).label, stepType: type, config: { ...structuredClone(stepDef(type).defaults), ...extra } } });

export function starterJourney(): JourneyCanvasJson {
  const at = (type: string, x: number, id: string) => ({ ...newNode(type, { x, y: 200 }), id });
  return {
    v: 2, settings: { timezone: 'Asia/Kolkata' },
    nodes: [{ ...newNode('entry', { x: 80, y: 200 }, startConfig('audience')), id: 'entry' }, at('send_web_push', 400, 'message'), at('exit', 720, 'exit')],
    edges: [{ id: 'e-entry', source: 'entry', target: 'message', sourceHandle: 'next' }, { id: 'e-message', source: 'message', target: 'exit', sourceHandle: 'next' }],
  };
}

const OLD_TYPE: Record<string, string> = {
  segment_entry: 'entry', event_trigger: 'entry', schedule_blast: 'entry', subscription_entry: 'entry', flow_start: 'entry', query: 'entry', wait_duration: 'wait', delay: 'wait', wait_until_event: 'wait_event',
  wait_until_date: 'wait_until', merge_paths: 'merge', join: 'merge', add_to_audience: 'audience_add', add_to_list: 'audience_add', remove_from_audience: 'audience_remove', remove_from_list: 'audience_remove',
  update_attribute: 'update_profile', update_attributes: 'update_profile', push: 'send_web_push', send_push: 'send_web_push', web_push: 'send_web_push', email: 'send_email', sms: 'send_sms', whatsapp: 'send_whatsapp',
  rcs: 'send_rcs', in_app: 'send_in_app', http_request: 'webhook', call_webhook: 'webhook', ab_test: 'split_ab', ab_split: 'split_ab', random_split: 'split_random', decision: 'best_offer', offer_decision: 'best_offer', end: 'exit', flow_end: 'exit',
};
/** Any saved canvas as this version's drawing. Steps of the older builder keep their name and place; settings that no longer fit are left to fill in. */
export function readCanvas(raw: unknown): JourneyCanvasJson {
  const g = (raw && typeof raw === 'object' ? raw : {}) as Partial<JourneyCanvasJson>;
  const nodes = list<JourneyNode>(g.nodes);
  if (g.v === 2) return { v: 2, nodes: nodes.map((n) => ({ ...n, type: 'journeyStep' })), edges: list(g.edges), settings: g.settings ?? {} };
  if (!nodes.length) return starterJourney();
  let entry = false;
  const kept: JourneyNode[] = nodes.flatMap((n) => {
    const d = (n.data ?? {}) as Partial<JourneyNode['data']>;
    const old = txt(d.stepType) || txt(n.type);
    const type = OLD_TYPE[old] ?? (old.startsWith('condition') ? 'condition' : old);
    if (type === 'entry' && entry) return [];
    if (type === 'entry') entry = true;
    const c = (d.config ?? {}) as StepConfig;
    const base = structuredClone(stepDef(type).defaults);
    const config: StepConfig = type === 'entry' ? { ...base, kind: old === 'event_trigger' ? 'event' : 'audience', event_type: txt(c.event_type ?? c.event_name), audience_id: txt(c.audience_id) }
      : type === 'wait' ? { value: Number(c.value ?? c.duration ?? c.amount) || 1, unit: ['minutes', 'hours', 'days', 'weeks'].includes(txt(c.unit)) ? c.unit : 'days' }
      : type === 'wait_event' ? { ...base, event_type: txt(c.event_type ?? c.event_name) }
      : type === 'send_web_push' ? { ...base, title: txt(c.title), body: txt(c.body ?? c.message), url: txt(c.url ?? c.click_url) }
      : type === 'webhook' ? { ...base, url: txt(c.url) } : base;
    return [{ id: n.id, type: 'journeyStep', position: n.position ?? { x: 0, y: 0 }, data: { label: txt(d.label) || stepDef(type).label, stepType: type, config } }];
  });
  if (!entry) kept.unshift({ ...newNode('entry', { x: Math.min(...kept.map((n) => n.position.x)) - 320, y: kept[0].position.y }), id: 'entry' });
  const outsOf = new Map(kept.map((n) => [n.id, stepOuts(n.data.stepType, n.data.config).map((o) => o.id)]));
  const used = new Set<string>();
  const edges = list<JourneyEdge>(g.edges).flatMap((e, i) => {
    const outs = outsOf.get(e.source);
    if (!outs?.length || !outsOf.has(e.target)) return [];
    const h = txt(e.sourceHandle).toLowerCase();
    const wanted = ({ true: 'yes', false: 'no', event: 'happened', a: 'a', b: 'b' } as Record<string, string>)[h] ?? h;
    const out = outs.includes(wanted) ? wanted : outs.find((o) => !used.has(`${e.source}:${o}`));
    if (!out || used.has(`${e.source}:${out}`)) return [];
    used.add(`${e.source}:${out}`);
    return [{ id: txt(e.id) || `e${i}`, source: e.source, target: e.target, sourceHandle: out }];
  });
  return { v: 2, nodes: kept, edges, settings: { timezone: 'Asia/Kolkata' } };
}

/** Only what the engine and the drawing need (React Flow adds sizes and selection). */
export const writeCanvas = (nodes: JourneyNode[], edges: JourneyEdge[], settings: JourneySettings): JourneyCanvasJson => ({
  v: 2, settings,
  nodes: nodes.map((n) => ({ id: n.id, type: 'journeyStep', position: { x: Math.round(n.position.x), y: Math.round(n.position.y) }, data: { label: n.data.label, stepType: n.data.stepType, config: n.data.config } })),
  edges: edges.map((e) => ({ id: e.id, source: e.source, target: e.target, sourceHandle: e.sourceHandle ?? null })),
});

/** Would this link lead back to an earlier step? */
export function makesLoop(edges: JourneyEdge[], source: string, target: string): boolean {
  const seen = new Set<string>(), todo = [target];
  while (todo.length) {
    const cur = todo.pop()!;
    if (cur === source) return true;
    if (!seen.has(cur)) { seen.add(cur); edges.forEach((e) => e.source === cur && todo.push(e.target)); }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------
export type JourneyState = 'draft' | 'live' | 'paused' | 'closed' | /** Stopped, people inside finish. */ 'stopping' | 'stopped' | 'finished';
export const STATE_META: Record<JourneyState, { label: string; hint: string; bg: string; text: string; dot: string }> = {
  draft: { label: 'Draft', hint: 'Not published yet', bg: 'bg-slate-100', text: 'text-slate-700', dot: 'bg-slate-400' },
  live: { label: 'Live', hint: 'People enter and move on their own', bg: 'bg-emerald-50', text: 'text-emerald-700', dot: 'bg-emerald-500' },
  paused: { label: 'Paused', hint: 'Nobody enters or moves', bg: 'bg-amber-50', text: 'text-amber-700', dot: 'bg-amber-500' },
  closed: { label: 'Closed to new people', hint: 'People inside carry on; nobody new enters', bg: 'bg-sky-50', text: 'text-sky-700', dot: 'bg-sky-500' },
  stopping: { label: 'Stopped, people finishing', hint: 'Nobody new enters; people inside go through the remaining steps', bg: 'bg-red-50', text: 'text-red-700', dot: 'bg-amber-500' },
  stopped: { label: 'Stopped', hint: 'Nobody enters and nobody is inside', bg: 'bg-red-50', text: 'text-red-700', dot: 'bg-red-500' },
  finished: { label: 'Finished', hint: 'Everybody is through', bg: 'bg-indigo-50', text: 'text-indigo-700', dot: 'bg-indigo-500' },
};
export type Problem = { node_id: string | null; message: string };
export type CheckResult = { ok: boolean; errors: Problem[]; warnings: Problem[] };
export type StepCounts = { entered: number; passed: number; queued: number; skipped: number; failed: number; exited: number; waiting: number; delivered: number; not_delivered: number; opened: number; clicked: number; outs: Record<string, number> };
export type JourneyStats = {
  state: JourneyState; version_no?: number; published_at?: string; starts_at?: string | null; ends_at?: string | null; next_entry_at?: string | null; last_entry_at?: string | null; last_error?: string | null;
  timezone?: string; entry?: StepConfig; draft_changed?: boolean; engine_seen_at?: string | null; engine_on?: boolean; worker_late_minutes?: number | null; nodes?: Record<string, StepCounts>;
  totals?: { entered: number; inside: number; completed: number; exited: number; failed: number; goal: number; retrying: number };
  reasons?: { reason: string; status: string; n: number }[]; versions?: { version_no: number; published_at: string; live: boolean; steps: number; by: string | null; inside: number }[];
};
export type JourneyListStat = { journey_id: string; state: JourneyState; version_no: number; entered: number; inside: number; messages: number; failed: number; last_error: string | null; next_entry_at: string | null; published_at: string | null };
export type JourneyVisitRow = {
  id: string; /** Null: an anonymous push device. */ customer_id: string | null; /** Web push journeys: the browser. */ device?: string | null; name: string; email: string | null; status: string; entered_at: string; completed_at: string | null; next_run_at: string | null; node_id: string; step: string | null; step_state: string;
  exit_reason: string | null; last_error: string | null; attempts: number; goal_reached_at: string | null; version_no: number;
};
export type PathEvent = { node_id: string | null; label: string | null; type: string | null; event: string; at: string; details: Record<string, unknown> | null; /** Names of what the step passes on (AI, webhook, offer). */ config?: StepConfig | null };
export type JourneyVisit = {
  id: string; journey_id: string; journey: string; customer_id: string | null; device?: Record<string, unknown> | null; /** Everything the visit collected. */ values?: Record<string, unknown>; status: string; version_no: number; entered_at: string; completed_at: string | null; next_run_at: string | null; step_state: string;
  exit_reason: string | null; last_error: string | null; goal_reached_at: string | null; state: JourneyState | null; node_id: string; step: string | null; history: PathEvent[]; messages: Record<string, string>;
};
export type TestStep = { n: string; e: string; d: Record<string, unknown> };
export type TestResult = CheckResult & { people?: { id?: string; customer_id: string | null; name: string; steps: TestStep[] }[] };

export class EngineMissingError extends Error {
  constructor() { super('The journey engine is not installed in this database yet. Run supabase/sql/181_journey_engine.sql and 183_journey_starts.sql once in the SQL editor.'); }
}
async function call<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) {
    if (error.code === 'PGRST202' || error.code === '42883') throw new EngineMissingError();
    if (error.code === '57014') throw new Error('This took too long. Try again in a moment.');
    throw new Error(error.message);
  }
  return data as T;
}
export const checkJourney = (id: string) => call<CheckResult>('journey_check', { p_journey_id: id });
export const publishJourney = (id: string) => call<CheckResult & { version?: number }>('journey_publish', { p_journey_id: id });
export type StateAction = 'pause' | 'resume' | 'close' | 'reopen' | /** Nobody new, people inside finish. */ 'finish' | /** Everybody out now. */ 'stop';
/** People can still be inside and move, or the journey can go on. */
export const isRunning = (s: JourneyState) => s === 'live' || s === 'paused' || s === 'closed' || s === 'stopping';
export const setJourneyState = (id: string, action: StateAction) => call<{ state: JourneyState }>('journey_set_state', { p_journey_id: id, p_action: action }).catch((e: Error) => {
  // An engine from before D-089 knows no "finish".
  if (action === 'finish' && /journey is (live|paused|closed)/.test(e.message)) throw new Error('This database cannot let people finish yet. Run supabase/sql/181_journey_engine.sql and then 183_journey_starts.sql once in the SQL editor.');
  throw e;
});
export const testJourney = (id: string, customers: string[], choices: Record<string, unknown> = {}) => call<TestResult>('journey_test', { p_journey_id: id, p_customer_ids: customers, p_choices: choices });
export const fetchJourneyStats = (id: string) => call<JourneyStats>('journey_stats', { p_journey_id: id });
/** What people travel on: the newest published drawing. */
export async function fetchPublishedCanvas(id: string): Promise<unknown> {
  const { data, error } = await supabase.from('journey_published_versions').select('canvas').eq('journey_id', id).order('version_no', { ascending: false }).limit(1);
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error('No published version');
  return data[0].canvas;
}

export type JourneyReport = {
  state: JourneyState; days: number; since: string; timezone: string; /** People the times, ways and reasons are based on. */ sample: number;
  people?: { entered: number; completed: number; inside: number; goal: number; exited: number; failed: number; anonymous: number };
  daily: { day: string; entered: number; completed: number; left: number; goal: number }[];
  versions: { version_no: number; entered: number; completed: number; left: number; inside: number; goal: number }[];
  steps: Record<string, { label: string | null; type: string; version_no: number }>;
  now: Record<string, { n: number; oldest: string; retrying: number; due: number; hour: number; day: number; later: number }>;
  duration: { median: number | null; p90: number | null; goal_median: number | null };
  times: Record<string, { median: number; p90: number }>;
  paths: { node: string; out: string; n: number; goal: number; completed: number }[];
  problems: { node: string; event: string; why: string; n: number }[];
  message_days: Record<string, { delivered: number; clicked: number; failed: number }>;
  click_hours: number[]; browsers: { name: string; delivered: number; clicked: number }[];
  calls: Record<string, { calls: number; done: number; failed: number; open: number; retried: number; seconds: number | null; last_error: string | null }>;
};
export async function fetchJourneyReport(id: string, days: number): Promise<JourneyReport> {
  try { return await call<JourneyReport>('journey_report', { p_journey_id: id, p_days: days }); }
  catch (e) { if (e instanceof EngineMissingError) throw new Error('The report is not installed in this database yet. Run supabase/sql/184_journey_report.sql once in the SQL editor.'); throw e; }
}
export type ReportStep = { id: string; label: string; type: string; /** Not in the published drawing any more. */ old: boolean; title: string; outs: Record<string, string>; c?: StepCounts };
/** The steps in the order they are drawn, then steps of older versions that people used. */
export function reportSteps(nodes: JourneyNode[], s?: JourneyStats, r?: JourneyReport): ReportStep[] {
  const drawn = [...nodes].sort((a, b) => a.position.x - b.position.x || a.position.y - b.position.y)
    .map((n) => ({ id: n.id, label: n.data.label, type: n.data.stepType, old: false, title: n.data.stepType === 'send_web_push' ? txt(n.data.config.title) : '', outs: Object.fromEntries(stepOuts(n.data.stepType, n.data.config).map((o) => [o.id, o.label || o.id])), c: s?.nodes?.[n.id] }));
  const known = new Set(drawn.map((n) => n.id));
  return [...drawn, ...Object.keys(s?.nodes ?? {}).filter((k) => !known.has(k)).map((k) => ({ id: k, label: r?.steps?.[k]?.label || 'Removed step', type: r?.steps?.[k]?.type ?? '', old: true, title: '', outs: {}, c: s?.nodes?.[k] }))];
}
/** 90 → "2 min". Empty: a dash. */
export function spanText(seconds?: number | null): string {
  if (seconds === null || seconds === undefined) return '—';
  if (seconds < 1) return 'under 1 s';
  if (seconds < 60) return `${Math.round(seconds)} s`;
  if (seconds < 3570) return `${Math.round(seconds / 60)} min`;
  if (seconds < 84600) return `${Math.round(seconds / 360) / 10} h`;
  return `${Math.round(seconds / 8640) / 10} days`;
}
/** One table for a spreadsheet: a section, then its rows. */
export function reportCsv(name: string, steps: ReportStep[], r: JourneyReport): string {
  // A cell that starts like a formula is written as text, so a spreadsheet does not run it.
  const cell = (v: unknown) => { const t = String(v ?? ''); return `"${(typeof v === 'string' && /^[=+\-@\t\r]/.test(t) ? `'${t}` : t).replace(/"/g, '""')}"`; };
  const of = (id: string) => steps.find((s) => s.id === id)?.label ?? id;
  const rows: unknown[][] = [['Journey', name], ['Period from', r.daily[0]?.day ?? '', 'days', r.days, 'time zone', r.timezone], [],
    ['Day', 'Entered', 'Completed', 'Left early or failed', 'Reached the goal', 'Messages delivered', 'Messages clicked'], ...r.daily.map((d) => [d.day, d.entered, d.completed, d.left, d.goal, r.message_days[d.day]?.delivered ?? 0, r.message_days[d.day]?.clicked ?? 0]), [],
    ['Step (since the first publish)', 'Entered', 'Passed', 'Here now', 'Left early', 'Failed', 'Sent to', 'Delivered', 'Not sent', 'Clicked', 'Usual seconds here'],
    ...steps.map((s) => [s.label, s.c?.entered ?? 0, s.c?.passed ?? 0, s.c?.waiting ?? 0, s.c?.exited ?? 0, s.c?.failed ?? 0, s.c?.queued ?? 0, s.c?.delivered ?? 0, s.c?.skipped ?? 0, s.c?.clicked ?? 0, r.times[s.id] ? Math.round(r.times[s.id].median) : '']), [],
    ['Way taken at', 'Exit', 'People', 'Reached the goal'], ...r.paths.map((p) => [of(p.node), steps.find((s) => s.id === p.node)?.outs[p.out] ?? p.out, p.n, p.goal]), [],
    ['Browser', 'Delivered', 'Clicked'], ...r.browsers.map((b) => [b.name, b.delivered, b.clicked]), [],
    ['Reason', 'What', 'Step', 'People'], ...r.problems.map((p) => [p.why, p.event, of(p.node), p.n])];
  return rows.map((x) => x.map(cell).join(',')).join('\r\n');
}
export const fetchJourneyListStats = (tenantId: string, environment: string) => call<JourneyListStat[]>('journey_list_stats', { p_tenant_id: tenantId, p_environment: environment });
export const fetchJourneyCustomers = (id: string, o: { status: string; node?: string | null; search?: string; limit?: number; offset?: number }) =>
  call<{ rows: JourneyVisitRow[]; more: boolean }>('journey_customers', { p_journey_id: id, p_status: o.status, p_node_id: o.node || null, p_search: o.search || null, p_limit: o.limit ?? 50, p_offset: o.offset ?? 0 });
export const fetchVisit = (instanceId: string) => call<JourneyVisit>('journey_customer_path', { p_instance_id: instanceId });
export const fetchCustomerVisits = (customerId: string) => call<JourneyVisit[]>('customer_journey_visits', { p_customer_id: customerId });
export const removeFromJourney = (instanceId: string) => call<boolean>('journey_remove_customer', { p_instance_id: instanceId });

/** People who failed carry on from the step that failed. No ids: everybody who failed. */
export const retryJourney = (id: string, instances?: string[]) => call<number>('journey_retry', { p_journey_id: id, p_instance_ids: instances ?? null });

/** Something the user should know about the engine itself, in plain words. */
export function engineProblem(s?: JourneyStats | null, now = Date.now()): string {
  if (!s || (!isRunning(s.state) && s.state !== 'stopped')) return '';
  if (s.engine_on === false) return 'All journeys are switched off by Marbee at the moment. Nobody enters or moves until they are switched on again.';
  const seen = s.engine_seen_at ? new Date(s.engine_seen_at).getTime() : 0;
  if (now - seen > 5 * 60_000 && now - new Date(s.published_at ?? 0).getTime() > 5 * 60_000) return `The journey engine has not run ${seen ? `since ${when(s.engine_seen_at)}` : 'yet'}. People wait where they are and nothing is lost. Tell Marbee support if this does not clear by itself.`;
  if (s.worker_late_minutes && s.worker_late_minutes >= 10) return `Webhook, AI and offer steps are ${s.worker_late_minutes} minutes behind. People at those steps wait; everybody else moves on.`;
  return s.last_error ?? '';
}

export async function saveJourneyCanvas(versionId: string, canvas: JourneyCanvasJson): Promise<void> {
  const { data, error } = await supabase.from('journey_versions').update({ canvas_json: canvas }).eq('id', versionId).select('id');
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error('Not saved: you do not have permission to edit journeys.');
}

/** Names of events this workspace received recently, for suggestions only. */
export async function fetchEventTypes(tenantId: string, environment: string): Promise<string[]> {
  const { data } = await supabase.from('events').select('event_type').eq('tenant_id', tenantId).eq('environment', environment).order('timestamp', { ascending: false }).limit(500);
  return [...new Set((data ?? []).map((r) => txt(r.event_type)))].filter(Boolean).sort();
}
/** The details recent events of this name carried. */
export async function fetchEventDetails(tenantId: string, environment: string, type: string): Promise<string[]> {
  const { data, error } = await supabase.from('events').select('properties').eq('tenant_id', tenantId).eq('environment', environment).eq('event_type', type).order('timestamp', { ascending: false }).limit(20);
  if (error) throw new Error(error.message);
  return [...new Set((data ?? []).flatMap((r) => flatKeys(r.properties, 50)))].slice(0, 100);
}
/** Live forms and chatbots a journey can start from, with the names of the details people give. */
export type LeadSource = { id: string; name: string; details: string[]; /** Something to know before choosing it. */ note: string };
export async function fetchLeadSources(kind: 'form' | 'chatbot', tenantId: string, environment: string): Promise<LeadSource[]> {
  if (kind === 'form') {
    const { data, error } = await supabase.from('forms').select('id, name, fields, schema_mapping').eq('tenant_id', tenantId).eq('environment', environment).eq('status', 'published').order('name');
    if (error) throw new Error(error.message);
    return (data ?? []).map((f) => ({ id: f.id, name: f.name, details: list<{ name?: string }>(f.fields).map((x) => txt(x.name)).filter((n) => DETAIL.test(n)), note: '' }));
  }
  const { data, error } = await supabase.from('mb_chatbots').select('id, name, target_schema_id').eq('tenant_id', tenantId).eq('environment', environment).eq('status', 'published').order('name');
  if (error) throw new Error(error.message);
  const f = data?.length ? await supabase.from('mb_chatbot_fields').select('chatbot_id, field_key').in('chatbot_id', data.map((b) => b.id)) : { data: [], error: null };
  if (f.error) throw new Error(f.error.message);
  return (data ?? []).map((b) => ({ id: b.id, name: b.name, details: (f.data ?? []).filter((x) => x.chatbot_id === b.id).map((x) => txt(x.field_key)).filter((n) => DETAIL.test(n)), note: b.target_schema_id ? '' : 'This chatbot does not save people as customers, so only people you already know can enter.' }));
}
/** Names the engine accepts as {{event.name}} (journey__event_vars, SQL 181). */
const DETAIL = /^[A-Za-z0-9_]{1,50}$/;
/** Fixed lists can be changed by hand; rule audiences are worked out again each time. */
/** `members` are customers. `push`: an audience of web push devices (SQL 176); only the known customers behind them can enter. */
export type JourneyAudience = { id: string; name: string; fixed: boolean; members: number; push?: PushAudience };
export async function fetchAudiencesForJourney(tenantId: string, environment: string): Promise<JourneyAudience[]> {
  const [{ data, error }, push] = await Promise.all([
    supabase.from('audiences').select('id, name, cohort_type, schema_slug, member_count').eq('tenant_id', tenantId).eq('environment', environment).order('name'),
    fetchPushAudiences(tenantId, environment).catch(() => null),
  ]);
  if (error) throw new Error(error.message);
  return (data ?? []).flatMap((a): JourneyAudience[] => {
    if (!a.schema_slug || ['customer', 'customers'].includes(a.schema_slug)) return [{ id: a.id, name: a.name, fixed: a.cohort_type === 'static', members: a.member_count ?? 0 }];
    const p = push?.find((x) => x.id === a.id);
    return p ? [{ id: a.id, name: a.name, fixed: false, members: p.customers ?? 0, push: p }] : [];
  });
}
/** Push devices to test a web push journey with, known and anonymous, the ones seen last first. */
export async function searchSubscribers(tenantId: string, environment: string, q: string): Promise<{ id: string; name: string; email: string | null }[]> {
  let query = supabase.from('web_push_subscribers').select('id, browser, os, customer_id').eq('tenant_id', tenantId).eq('environment', environment).eq('subscription_status', 'active');
  const term = q.replace(/[^\p{L}\p{N}._ -]/gu, '').trim();
  if (term) query = query.or(['browser', 'os'].map((c) => `${c}.ilike."%${term}%"`).join(','));
  const { data, error } = await query.order('last_seen', { ascending: false, nullsFirst: false }).limit(20);
  if (error) throw new Error(error.message);
  const ids = [...new Set((data ?? []).map((s) => s.customer_id).filter(Boolean))];
  const known = ids.length ? await supabase.from('customers').select('id, first_name, last_name, email').in('id', ids) : { data: [], error: null };
  if (known.error) throw new Error(known.error.message);
  const who = new Map((known.data ?? []).map((c) => [c.id, [c.first_name, c.last_name].filter(Boolean).join(' ') || c.email || 'Unnamed customer']));
  return (data ?? []).map((s) => { const on = [s.browser, s.os].filter(Boolean).join(' on ') || 'Web push subscriber'; const n = s.customer_id && who.get(s.customer_id); return n ? { id: s.id, name: n, email: on } : { id: s.id, name: 'Anonymous', email: on }; });
}
export async function searchProfiles(tenantId: string, environment: string, q: string): Promise<{ id: string; name: string; email: string | null }[]> {
  let query = supabase.from('customers').select('id, first_name, last_name, email, mobile').eq('tenant_id', tenantId).eq('environment', environment).is('deleted_at', null);
  const term = q.replace(/[^\p{L}\p{N}@._+ -]/gu, '').trim();
  if (term) query = query.or(['first_name', 'last_name', 'email', 'mobile'].map((c) => `${c}.ilike."%${term}%"`).join(','));
  const { data, error } = await query.order('updated_at', { ascending: false }).limit(8);
  if (error) throw new Error(error.message);
  return (data ?? []).map((c) => ({ id: c.id, name: [c.first_name, c.last_name].filter(Boolean).join(' ') || c.email || c.mobile || 'Unnamed customer', email: c.email }));
}

// ---------------------------------------------------------------------------
// One person's path as JSON
// ---------------------------------------------------------------------------
export type PathGroup = { node: string | null; label: string | null; type: string | null; events: PathEvent[] };
/** The history, step by step. */
export function pathGroups(history: PathEvent[]): PathGroup[] {
  const groups: PathGroup[] = [];
  for (const e of history) {
    const last = groups[groups.length - 1];
    if (last && last.node === e.node_id) last.events.push(e); else groups.push({ node: e.node_id, label: e.label, type: e.type, events: [e] });
  }
  return groups;
}
const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object';
/** Values without the copies: "webhook.code" is left out when "webhook" already holds it. */
function tidy(values: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(values).filter(([k]) => {
    const p = k.split('.');
    return !p.slice(1).some((_, i) => { let at = values[p.slice(0, i + 1).join('.')]; for (const x of p.slice(i + 1)) at = isObj(at) ? at[x] : undefined; return at !== undefined; });
  }));
}
/** What a step added. Visits from before D-086 did not write it down per step; there it is looked up in what the visit collected. */
export function stepResult(g: PathGroup, all: Record<string, unknown> = {}): Record<string, unknown> {
  const own = Object.assign({}, ...g.events.map((e) => (isObj(e.details?.values) ? e.details.values : {}))) as Record<string, unknown>;
  if (Object.keys(own).length || !g.type || !g.events.some((e) => e.event === 'passed') || !['ai_generate', 'ai_classify', 'webhook', 'best_offer'].includes(g.type)) return tidy(own);
  const c = g.events.find((e) => e.config)?.config ?? {};
  const names = stepValues(g.type, c).names, as = g.type === 'webhook' ? saveAs(g.type, c) : '';
  return tidy(Object.fromEntries(Object.entries(all).filter(([k]) => names.includes(k) || (as && (k === as || k.startsWith(`${as}.`))))));
}
/** One step of one person as JSON. */
export function stepJson(g: PathGroup, messages: Record<string, string> = {}, all: Record<string, unknown> = {}): Record<string, unknown> {
  const find = (...names: string[]) => [...g.events].reverse().find((e) => names.includes(e.event));
  const end = find('passed', 'completed', 'exited', 'failed'), msg = find('queued', 'skipped'), wait = find('waiting', 'held'), d = end?.details ?? {};
  const values = stepResult(g, all);
  const out: Record<string, unknown> = {
    step: g.label, type: g.type, id: g.node, status: end?.event ?? g.events[g.events.length - 1]?.event,
    entered_at: g.events[0]?.at || undefined, left_at: end?.at || undefined, waited_until: wait?.details?.until,
    exit: d.out && d.out !== 'next' ? d.out : undefined, path: d.path, reason: d.reason ?? d.why ?? d.error ?? (end ? undefined : find('retry')?.details?.error),
    message: msg && { sent: msg.event === 'queued', status: (g.node && messages[g.node]) || undefined, title: msg.details?.title, body: msg.details?.body, url: msg.details?.url ?? undefined, devices: msg.details?.devices, not_sent_because: msg.details?.why },
    changed: d.set, values: Object.keys(values).length ? values : undefined,
  };
  return JSON.parse(JSON.stringify(out)) as Record<string, unknown>;
}
export const visitJson = (v: JourneyVisit) => ({
  journey: v.journey, version: v.version_no, visit_id: v.id, customer_id: v.customer_id, ...(v.device ? { device: v.device } : {}), status: v.status, entered_at: v.entered_at, ended_at: v.completed_at,
  steps: pathGroups(v.history).map((g) => stepJson(g, v.messages, v.values)), values: tidy(v.values ?? {}),
});

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------
export const when = (iso?: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');
const OUT_WORDS: Record<string, string> = { yes: 'Yes', no: 'No', happened: 'Happened', timeout: 'Timed out', done: 'Done', failed: 'Failed', offer: 'Offer', no_offer: 'No offer', holdout: 'Control group', unsure: 'Unsure' };
/** One line of a person's path in plain words. Events and details as journey__walk (SQL 181) writes them. */
/** Suppression is on Recording only: sent, but Blocking would have skipped this person (D-088). */
const wouldSkip = (d: Record<string, unknown>) => (d.would_skip ? `. Would have been skipped with Blocking on: ${txt(d.would_skip)}` : '');
export function describeEvent(e: { event: string; details?: Record<string, unknown> | null }): { text: string; tone: 'ok' | 'wait' | 'bad' | 'skip' | 'plain' } {
  const d = e.details ?? {};
  const why = txt(d.why ?? d.reason ?? d.error);
  const until = d.until ? ` until ${when(txt(d.until))}` : '';
  switch (e.event) {
    case 'entered': return { text: txt(d.event).startsWith('marbee.form:') ? 'Entered the journey by submitting the form' : txt(d.event).startsWith('marbee.chatbot:') ? 'Entered the journey by giving their details to the chatbot' : d.event ? `Entered the journey because "${txt(d.event)}" happened` : d.version ? 'Entered the journey' : 'Reached this step', tone: 'plain' };
    case 'waiting': return { text: `Waiting${until}`, tone: 'wait' };
    case 'held': return { text: `Message held${until}${why ? `: ${why}` : ''}`, tone: 'wait' };
    case 'queued': return d.test
      ? { text: `Would send "${txt(d.title)}" to ${txt(d.devices)} device(s)${wouldSkip(d)}`, tone: 'ok' }
      : { text: `Message "${txt(d.title)}" queued for ${txt(d.devices)} device(s)${wouldSkip(d)}`, tone: 'ok' };
    case 'skipped': return { text: `${d.test ? 'Would not send' : 'Not sent'}${why ? `: ${why}` : ''}`, tone: 'skip' };
    case 'passed': {
      const o = txt(d.out);
      const way = d.path ? `Took path "${txt(d.path)}"` : o && o !== 'next' ? `Went to "${OUT_WORDS[o] ?? o.replace(/^cat:/, '')}"` : 'Moved on';
      const set = d.set && typeof d.set === 'object' ? `: ${Object.entries(d.set).map(([k, v]) => `${k.replace(/_/g, ' ')} = ${txt(v) || 'empty'}`).join(', ')}` : '';
      return { text: d.would_wait_until && !d.assumed ? `Would wait until ${when(txt(d.would_wait_until))}` : `${way}${set}${d.assumed ? ' (chosen for this test)' : ''}${d.not_run ? ' (not called in a test)' : ''}${why ? `: ${why}` : ''}`, tone: o === 'failed' ? 'bad' : 'ok' };
    }
    case 'retry': return { text: `Did not work, trying again at ${when(txt(d.next))}${why ? `: ${why}` : ''}`, tone: 'wait' };
    case 'retried': return { text: 'Tried again by hand', tone: 'plain' };
    case 'failed': return { text: `Failed${why ? `: ${why}` : ''}`, tone: 'bad' };
    case 'exited': return { text: `Left the journey${why ? `: ${why}` : ''}`, tone: 'skip' };
    case 'completed': return { text: `Finished the journey${why === 'Reached the end of the path' ? ': end of the path' : ''}`, tone: 'ok' };
    case 'goal': return { text: `Reached the goal: "${txt(d.event)}"`, tone: 'ok' };
    default: return { text: e.event.replace(/_/g, ' '), tone: 'plain' };
  }
}
