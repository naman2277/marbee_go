import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2, X } from 'lucide-react';
import { SendPushActivityConfigurator } from '@/components/channels/SendPushActivityConfigurator';
import { AiStepConfig } from '@/components/data-jobs/AiStepConfig';
import { Conditions } from '@/components/campaigns/broadcast/TargetingCard';
import { fetchCustomerFields, newCondition, type ConditionGroup } from '@/lib/broadcast-targeting';
import { entryRepeat, fetchAudiencesForJourney, fetchEventTypes, fetchLeadSources, flatKeys, forDevices, keepsValues, list, saveAs, startKey, stepDef, stepOuts, txt, type JourneyEdge, type JourneyNode, type Problem, type SplitPath, type StepConfig } from '@/lib/journey-engine';
import { createEmptyList } from '@/lib/audience-list';
import { PUSH_FIELDS } from '@/lib/push-audiences';
import { DecisionPickerField } from '@/components/data-jobs/DecisionPickerField';
import { ChannelDraft } from './ChannelDraft';
import { AREA, Check, COMPARE, DayPicker, EventRules, Field, INPUT, noValue, Pick, Span, TokenField } from './fields';
import { PassesOn, useValuesBefore } from './StepValues';

type Props = {
  timezone?: string;
  node: JourneyNode; nodes: JourneyNode[]; edges: JourneyEdge[]; problems: (Problem & { level: 'error' | 'warning' })[];
  tenantId: string; environment: string; readOnly: boolean;
  onChange: (config: StepConfig, type?: string) => void; onLabel: (label: string) => void; onDelete: () => void; onClose: () => void; onLink: (out: string, target: string) => void;
};
const STALE = { staleTime: 60_000, retry: false };

export function StepInspector(p: Props) {
  const { node, nodes, edges } = p;
  const { stepType: type, config: c, label } = node.data;
  const def = stepDef(type, c);
  const outs = stepOuts(type, c);
  const targets = nodes.filter((n) => n.id !== node.id && n.data.stepType !== 'entry');
  return (
    <aside aria-label="Step settings" className="z-10 flex w-[340px] shrink-0 flex-col border-l border-gray-200 bg-white shadow-lg">
      <header className="flex items-center gap-2.5 border-b border-gray-100 px-4 py-3">
        <span className="flex h-7 w-7 items-center justify-center rounded-md" style={{ background: `${def.tint}1a`, color: def.tint }}><def.icon className="h-4 w-4" /></span>
        <div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold text-gray-900">{label}</p><p className="truncate text-[11px] text-gray-500">{def.description}</p></div>
        <button type="button" onClick={p.onClose} aria-label="Close step settings" className="rounded p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-700"><X className="h-4 w-4" /></button>
      </header>
      <fieldset disabled={p.readOnly} className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
        {p.problems.map((x, i) => (
          <p key={i} role={x.level === 'error' ? 'alert' : undefined} className={`rounded-lg px-3 py-2 text-[11px] ${x.level === 'error' ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-800'}`}>{x.message}</p>
        ))}
        {type !== 'send_web_push' && type !== 'send_email' && <Field label="Step name"><input value={label} maxLength={120} onChange={(e) => p.onLabel(e.target.value)} className={INPUT} /></Field>}
        <Settings key={node.id} {...p} />
        {!def.off && <PassesOn key={`v-${node.id}`} type={type} config={c} tenantId={p.tenantId} environment={p.environment} />}
        {outs.length > 0 && (
          <section className="space-y-2 border-t border-gray-100 pt-3">
            <h3 className="text-[11px] font-semibold text-gray-700">What comes next</h3>
            {outs.map((o) => (
              <Field key={o.id} label={o.label || 'Then'}>
                <Pick label={`Next step for ${o.label || 'this step'}`} empty="End of the path" value={edges.find((e) => e.source === node.id && (e.sourceHandle ?? outs[0].id) === o.id)?.target ?? ''}
                  onChange={(t) => p.onLink(o.id, t)} options={targets.map((n) => [n.id, n.data.label] as [string, string])} />
              </Field>
            ))}
          </section>
        )}
        {!p.readOnly && (
          <button type="button" onClick={p.onDelete} className="inline-flex items-center gap-1.5 text-xs font-medium text-red-600 hover:text-red-800"><Trash2 className="h-3.5 w-3.5" /> Delete step</button>
        )}
      </fieldset>
    </aside>
  );
}

/** Who travels: known customers, or every push device by itself, anonymous ones included. */
function Travellers({ tenantId, environment, c, set }: { tenantId: string; environment: string; c: StepConfig; set: (p: StepConfig) => void }) {
  const q = useQuery({ queryKey: ['journey-audiences', tenantId, environment], queryFn: () => fetchAudiencesForJourney(tenantId, environment), ...STALE });
  const now = c.people === 'devices' ? 'devices' : 'customers';
  const choose = (people: string) => {
    if (people === now) return;
    const push = (q.data ?? []).filter((a) => a.push);
    // A web push journey needs an audience of push devices: keep the chosen one if it is, take the only one there is, or ask.
    set({ people, ...(people === 'devices' && !push.some((a) => a.id === c.audience_id) ? { audience_id: push.length === 1 ? push[0].id : '' } : {}) });
  };
  return (
    <fieldset className="space-y-1.5">
      <legend className="mb-1.5 text-[11px] font-medium text-gray-700">Who is this journey for?</legend>
      {([['customers', 'Known customers', 'One path per customer. All steps work.'], ['devices', 'Web push subscribers', 'One path per browser, anonymous visitors included. For web push messages.']] as const).map(([k, title, text]) => (
        <label key={k} className={`flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 ${now === k ? 'border-indigo-400 bg-indigo-50/60' : 'border-gray-200 hover:border-gray-300'}`}>
          <input type="radio" name="journey-people" checked={now === k} onChange={() => choose(k)} className="mt-0.5" />
          <span><span className="block text-xs font-medium text-gray-900">{title}</span><span className="block text-[10.5px] leading-snug text-gray-500">{text}</span></span>
        </label>
      ))}
      {now === 'devices' && <p className="text-[10.5px] leading-snug text-gray-500">Anonymous subscribers skip steps that need a customer profile: Update profile, Add to or Remove from audience, and Best offer.</p>}
    </fieldset>
  );
}
/** Entering from an audience of devices: its rules also decide which devices get the messages. */
function PushNote({ tenantId, environment, id }: { tenantId: string; environment: string; id: string }) {
  const q = useQuery({ queryKey: ['journey-audiences', tenantId, environment], queryFn: () => fetchAudiencesForJourney(tenantId, environment), ...STALE });
  if (!q.data?.find((a) => a.id === id)?.push) return null;
  return <p className="rounded-lg bg-indigo-50 px-3 py-2 text-[11px] leading-relaxed text-indigo-900">Web push messages of this journey go only to the devices that match this audience, not to every device of the person.</p>;
}
/** Make the fixed list right here. It starts empty and fills as people reach the step. */
function NewList({ tenantId, environment, names, onCreated }: { tenantId: string; environment: string; names: string[]; onCreated: (id: string) => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (name === null) return <button type="button" onClick={() => setName('')} className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:text-indigo-800"><Plus className="h-3.5 w-3.5" /> Create a new audience</button>;
  const close = () => { setName(null); setError(''); };
  const create = async () => {
    const n = name.trim();
    if (!n || busy) return;
    if (names.some((x) => x.toLowerCase() === n.toLowerCase())) { setError('There is already an audience with this name. Choose it above or use another name.'); return; }
    setBusy(true); setError('');
    try {
      const id = await createEmptyList(tenantId, environment, n);
      void qc.invalidateQueries({ queryKey: ['audiences'] });
      await qc.invalidateQueries({ queryKey: ['journey-audiences', tenantId, environment] });
      onCreated(id);
      close();
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not create the audience'); }
    finally { setBusy(false); }
  };
  return (
    <div className="space-y-2 rounded-lg border border-gray-200 bg-gray-50 p-3">
      <Field label="Name of the new audience" hint="It starts empty. People are added when they reach this step.">
        <input autoFocus value={name} maxLength={120} placeholder="e.g. Finished the welcome journey" className={INPUT} onChange={(e) => { setName(e.target.value); setError(''); }}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void create(); } else if (e.key === 'Escape') { e.stopPropagation(); close(); } }} />
      </Field>
      {error && <p role="alert" className="text-[11px] leading-relaxed text-red-600">{error}</p>}
      <div className="flex gap-2">
        <button type="button" onClick={() => void create()} disabled={busy || !name.trim()} className="h-8 rounded-md bg-indigo-600 px-3 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50">{busy ? 'Creating…' : 'Create'}</button>
        <button type="button" onClick={close} disabled={busy} className="h-8 rounded-md border border-gray-200 bg-white px-3 text-xs font-medium text-gray-700 hover:bg-gray-50">Cancel</button>
      </div>
    </div>
  );
}
function AudiencePick({ tenantId, environment, value, onChange, fixedOnly, canCreate, devices, label = 'Audience' }: { /** Web push journey: audiences of push devices only. */ devices?: boolean; tenantId: string; environment: string; value: string; onChange: (v: string) => void; fixedOnly?: boolean; canCreate?: boolean; label?: string }) {
  const q = useQuery({ queryKey: ['journey-audiences', tenantId, environment], queryFn: () => fetchAudiencesForJourney(tenantId, environment), ...STALE });
  const rows = (q.data ?? []).filter((a) => (!fixedOnly || a.fixed) && (!devices || a.push));
  const push = rows.find((a) => a.id === value)?.push;
  const field = (
    <Field label={label} hint={q.error ? `Could not load audiences: ${q.error.message}` : q.isLoading ? 'Loading audiences…' : !rows.length ? (fixedOnly ? 'There is no fixed-list audience yet.' : devices ? 'There is no audience of web push subscribers yet. Create one under Audience with the Web Push Subscriber schema.' : 'There is no audience yet. Create one under Audiences.') : fixedOnly ? 'Only fixed lists can be changed by a journey.'
      : push?.error ? push.error : push && devices ? `${(push.active ?? 0).toLocaleString()} of ${(push.devices ?? 0).toLocaleString()} devices can receive web push now. Known and anonymous subscribers all enter.` : push ? `Web push subscribers: ${(push.devices ?? 0).toLocaleString()} devices, ${(push.customers ?? 0).toLocaleString()} known customers. Only the known customers enter; ${(push.active ?? 0).toLocaleString()} of the devices can receive web push now.` : undefined}>
      {q.isLoading ? <span className={`${INPUT} flex items-center text-gray-400`}>Loading…</span>
        : <Pick label={label} empty="Choose an audience" value={value} onChange={onChange} options={rows.map((a) => [a.id, `${a.name} (${a.push && devices ? `${(a.push.active ?? 0).toLocaleString()} devices` : `${a.members.toLocaleString()}${a.push ? ' known push subscribers' : ''}`})`] as [string, string])} />}
    </Field>
  );
  if (!canCreate) return field;
  return <div className="space-y-2">{field}{q.data && <NewList tenantId={tenantId} environment={environment} names={q.data.map((a) => a.name)} onCreated={onChange} />}</div>;
}
export function EventPick({ tenantId, environment, value, onChange, label }: { tenantId: string; environment: string; value: string; onChange: (v: string) => void; label: string }) {
  const q = useQuery({ queryKey: ['journey-event-types', tenantId, environment], queryFn: () => fetchEventTypes(tenantId, environment), ...STALE });
  return (
    <Field label={label} hint="Pick a recent event or type its exact name.">
      <input list="journey-events" value={value} onChange={(e) => onChange(e.target.value)} placeholder="e.g. order_placed" className={INPUT} />
      <datalist id="journey-events">{(q.data ?? []).map((t) => <option key={t} value={t} />)}</datalist>
    </Field>
  );
}
export { AudiencePick };
/** The live form or chatbot people come from. Its name and details are kept with the step for the canvas and for messages. */
function LeadPick({ kind, tenantId, environment, c, set }: { kind: 'form' | 'chatbot'; tenantId: string; environment: string; c: StepConfig; set: (p: StepConfig) => void }) {
  const q = useQuery({ queryKey: ['journey-lead-sources', kind, tenantId, environment], queryFn: () => fetchLeadSources(kind, tenantId, environment), ...STALE });
  const prefix = `marbee.${kind}:`;
  const id = txt(c.event_type).startsWith(prefix) ? txt(c.event_type).slice(prefix.length) : '';
  const now = q.data?.find((x) => x.id === id);
  const details = now?.details ?? list<string>(c.details);
  const label = kind === 'form' ? 'Form' : 'Chatbot';
  return (
    <>
      <Field label={label} hint={q.error ? `Could not load: ${q.error.message}` : !q.isLoading && !q.data?.length ? (kind === 'form' ? 'There is no live form yet. Publish one under Content, Forms.' : 'There is no live chatbot yet. Publish one under Content, Chat Bots.')
        : kind === 'form' ? 'A person enters when they submit it. They need to leave an email or mobile number.' : 'A person enters when the chat ends and they gave an email or mobile number.'}>
        {q.isLoading ? <span className={`${INPUT} flex items-center text-gray-400`}>Loading…</span>
          : <Pick label={label} empty={`Choose a live ${label.toLowerCase()}`} value={id} onChange={(v) => { const x = q.data?.find((y) => y.id === v); set({ event_type: prefix + v, source_name: x?.name ?? '', details: x?.details ?? [], rules: [] }); }} options={(q.data ?? []).map((x) => [x.id, x.name] as [string, string])} />}
      </Field>
      {now?.note && <p className="rounded-lg bg-amber-50 px-3 py-2 text-[11px] text-amber-800">{now.note}</p>}
      {id && <EventRules rules={list<StepConfig>(c.rules)} onChange={(rules) => set({ rules })} details={details} label="Only when their answers match" />}
    </>
  );
}

function Settings(p: Props) {
  const { node, nodes, tenantId, environment } = p;
  const { names: values, objects } = useValuesBefore(nodes, p.edges, node.id, tenantId, environment);
  const { stepType: type, config: c } = node.data;
  const set = (patch: StepConfig) => p.onChange({ ...c, ...patch });
  const fieldsQ = useQuery({ queryKey: ['journey-customer-fields', tenantId, environment], queryFn: () => fetchCustomerFields(tenantId, environment), ...STALE });
  const columns = [...new Set(['first_name', 'last_name', 'email', 'city', 'customer_id', ...(fieldsQ.data ?? []).filter((f) => !f.calculated && !['status', 'global_consent'].includes(f.key)).map((f) => f.key), ...values])];
  const tokens = [...new Set([...values, ...objects, ...columns])];
  const nameField = keepsValues(type, c) && (
    <Field label="Name for its values" hint={`Later steps use them as {{${saveAs(type, c)}.…}}.`}><input value={txt(c.save_as)} maxLength={30} placeholder={saveAs(type, {})} onChange={(e) => set({ save_as: e.target.value.trim() })} className={`${INPUT} font-mono`} /></Field>
  );
  const pushes = nodes.filter((n) => n.data.stepType === 'send_web_push').map((n) => [n.id, n.data.label] as [string, string]);
  const rules = list<StepConfig>(c.rules);
  const aud = { tenantId, environment };
  const messagePick = (
    <>
      <Field label="Message"><Pick label="Message" empty={pushes.length ? 'Choose a message' : 'Add a Web push step first'} value={txt(c.message_node_id)} onChange={(message_node_id) => set({ message_node_id })} options={pushes} /></Field>
      <Field label="The person"><Pick label="Reaction" value={txt(c.reaction) || 'opened'} onChange={(reaction) => set({ reaction })} options={[['opened', 'opened it'], ['clicked', 'clicked it']]} /></Field>
    </>
  );
  if (stepDef(type).off) {
    return <ChannelDraft type={type} label={node.data.label} config={c} onLabel={p.onLabel} onChange={(x) => p.onChange(x)} tenantId={tenantId} environment={environment} names={tokens} columns={columns} />;
  }
  switch (type) {
    case 'entry': {
      const s = (c.schedule ?? {}) as StepConfig;
      const repeat = entryRepeat(c);
      const start = startKey(c);
      const sched = (patch: StepConfig) => set({ schedule: { ...s, ...patch } });
      return (
        <>
          {start === 'form' || start === 'chatbot' ? <LeadPick key={start} kind={start} {...aud} c={c} set={set} /> : start === 'event' ? (
            <><EventPick {...aud} label="Event" value={txt(c.event_type)} onChange={(event_type) => set({ event_type })} /><EventRules rules={rules} onChange={(r) => set({ rules: r })} /></>
          ) : (
            <>
              <AudiencePick {...aud} devices={forDevices(type, c)} value={txt(c.audience_id)} onChange={(audience_id) => set({ audience_id })} />
              <Travellers {...aud} c={c} set={set} />
              {!forDevices(type, c) && <PushNote tenantId={tenantId} environment={environment} id={txt(c.audience_id)} />}
              <Field label="People enter" hint={repeat === 'joins' ? 'Everybody in the audience enters at the start. After that, people who join it enter within 15 minutes.' : repeat === 'once' ? 'Everybody in it enters when the journey starts.' : 'Each time, people who are in the audience enter, following the re-entry rule below.'}>
                <Pick label="People enter" value={repeat} onChange={(r) => set({ schedule: { ...s, repeat: r === 'joins' ? 'hourly' : r, joins: r === 'joins', ...(r === 'weekly' && !list<number>(s.days).length ? { days: [1] } : {}) }, ...(r === 'joins' && c.reentry === 'always' ? { reentry: 'never' } : {}) })} options={[['joins', 'as they join the audience'], ['once', 'once, at the start'], ['hourly', 'every hour'], ['daily', 'every day'], ['weekly', 'every week'], ['monthly', 'every month']]} />
              </Field>
              {['daily', 'weekly', 'monthly'].includes(repeat) && <Field label="At"><input type="time" value={txt(s.time) || '09:00'} onChange={(e) => sched({ time: e.target.value })} className={INPUT} /></Field>}
              {repeat === 'weekly' && <DayPicker label="Days" value={list<number>(s.days)} onChange={(days) => sched({ days })} />}
              {repeat === 'monthly' && <Field label="Day of the month" hint="In shorter months, the last day is used."><input type="number" min={1} max={31} value={txt(s.day) || '1'} onChange={(e) => sched({ day: e.target.value })} className={INPUT} /></Field>}
            </>
          )}
          <Field label="Can a person enter again?"><Pick label="Re-entry" value={txt(c.reentry) || 'never'} onChange={(reentry) => set({ reentry, ...(reentry === 'days' && !c.reentry_days ? { reentry_days: 30 } : {}) })} options={([['never', 'Never'], ['always', 'Yes, whenever they are not inside'], ['days', 'Yes, after some days']] as [string, string][]).filter(([k]) => !(k === 'always' && start === 'audience' && repeat === 'joins'))} /></Field>
          {c.reentry === 'days' && <Field label="Days since they last entered"><input type="number" min={1} value={txt(c.reentry_days)} onChange={(e) => set({ reentry_days: e.target.value })} className={INPUT} /></Field>}
          <Field label="Most people who can enter" hint="Empty: no limit."><input type="number" min={1} value={txt(c.max_entries)} onChange={(e) => set({ max_entries: e.target.value })} className={INPUT} /></Field>
          {c.kind === 'event' && c.reentry && c.reentry !== 'never' && <Check checked={c.parallel === true} onChange={(parallel) => set({ parallel })} label="Allow the same person inside more than once" hint="For example one visit for each order." />}
          {!p.readOnly && <p className="text-[10.5px] text-gray-500">To start the journey another way, choose one of the four under Start in the steps list.</p>}
        </>
      );
    }
    case 'send_web_push':
      return (
        <>
          <SendPushActivityConfigurator activityName={node.data.label} onActivityNameChange={p.onLabel} config={c} onChange={p.onChange} tenantId={tenantId} environment={environment} columns={columns} journeyTz={p.timezone || 'Asia/Kolkata'} />
          <Field label="Type of message" hint={c.purpose === 'transactional' ? 'For order updates, codes and other service messages. When suppression is set to Blocking, marketing rules and exclusions do not stop it; a legal opt-out always does.' : 'Offers and news. Opt-outs, exclusions and suppression rules apply.'}>
            <Pick label="Type of message" value={c.purpose === 'transactional' ? 'transactional' : 'marketing'} onChange={(purpose) => set({ purpose })} options={[['marketing', 'Marketing'], ['transactional', 'Transactional']]} />
          </Field>
          <p className="text-[10.5px] leading-snug text-gray-500">Opt-outs, the suppression list and rules, exclusions, quiet hours and message limits are checked at the moment of sending. People without a device that accepts web push are counted as "not sent" and move on.</p>
        </>
      );
    case 'wait': case 'wait_until':
      return (
        <>
          <Field label="Wait"><Pick label="Wait" value={type === 'wait' ? 'for' : c.mode === 'date' ? 'date' : 'time'} onChange={(m) => (m === 'for' ? p.onChange({ ...stepDef('wait').defaults }, 'wait') : p.onChange({ ...stepDef('wait_until').defaults, mode: m }, 'wait_until'))}
            options={[['for', 'for some time'], ['time', 'until a time of day'], ['date', 'until a date and time']]} /></Field>
          {type === 'wait' ? <Span label="How long" value={c.value} unit={c.unit} onChange={(value, unit) => set({ value, unit })} />
            : c.mode === 'date'
            ? <Field label="Date and time" hint="People who get here later go straight on."><input type="datetime-local" value={txt(c.at)} onChange={(e) => set({ at: e.target.value })} className={INPUT} /></Field>
            : <><Field label="Time"><input type="time" value={txt(c.time)} onChange={(e) => set({ time: e.target.value })} className={INPUT} /></Field><div className="space-y-1"><span className="text-[11px] font-medium text-gray-600">On these days (none chosen: any day)</span><DayPicker label="Days" value={list<number>(c.days)} onChange={(days) => set({ days })} /></div></>}
        </>
      );
    case 'wait_event':
      return (
        <>
          <Field label="Wait for"><Pick label="Wait for" value={txt(c.source) || 'event'} onChange={(source) => set({ source })} options={[['event', 'an event'], ['message', 'a reaction to a message']]} /></Field>
          {c.source === 'message' ? messagePick : <><EventPick {...aud} label="Event" value={txt(c.event_type)} onChange={(event_type) => set({ event_type })} /><EventRules rules={rules} onChange={(r) => set({ rules: r })} /></>}
          {nameField}
          <Span label="At most" value={c.timeout_value} unit={c.timeout_unit} onChange={(timeout_value, timeout_unit) => set({ timeout_value, timeout_unit })} />
        </>
      );
    case 'condition': {
      const check = txt(c.check) || 'profile';
      const root = (c.root ?? { kind: 'group', operator: 'and', children: [] }) as ConditionGroup;
      return (
        <>
          <Field label="Check"><Pick label="Check" value={check} onChange={(k) => set({ check: k })} options={[['profile', 'the profile or push subscription'], ['audience', 'if they are in an audience'], ['event', 'if they did something'], ['message', 'if they reacted to a message'], ['value', 'a value from this journey'], ['reachable', 'if they can get web push']]} /></Field>
          {check === 'profile' && (root.children.length
            ? <Conditions tenantId={tenantId} environment={environment} group={root} onChange={(g) => set({ root: g })} who="People" extraFields={PUSH_FIELDS} />
            : <button type="button" onClick={() => set({ root: { ...root, children: [newCondition()] } })} className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:text-indigo-800"><Plus className="h-3.5 w-3.5" /> Add a rule</button>)}
          {check === 'audience' && <AudiencePick {...aud} value={txt(c.audience_id)} onChange={(audience_id) => set({ audience_id })} />}
          {check === 'event' && (
            <>
              <EventPick {...aud} label="Event" value={txt(c.event_type)} onChange={(event_type) => set({ event_type })} />
              <Field label="Since"><Pick label="Since" value={txt(c.since) || 'entry'} onChange={(since) => set({ since, ...(since === 'days' && !c.days ? { days: 7 } : {}) })} options={[['entry', 'they entered the journey'], ['days', 'a number of days ago']]} /></Field>
              {c.since === 'days' && <Field label="Days"><input type="number" min={1} max={365} value={txt(c.days)} onChange={(e) => set({ days: e.target.value })} className={INPUT} /></Field>}
              <EventRules rules={rules} onChange={(r) => set({ rules: r })} />
              {nameField}
            </>
          )}
          {check === 'message' && messagePick}
          {check === 'value' && (
            <>
              <Field label="Value" hint="Details of the entry event, AI answers and offers from earlier steps, or a profile field."><input list="journey-values" value={txt(c.field)} onChange={(e) => set({ field: e.target.value })} placeholder="e.g. event.amount" className={INPUT} /></Field>
              <datalist id="journey-values">{[...values, ...columns.filter((x) => !values.includes(x))].map((v) => <option key={v} value={v} />)}</datalist>
              <Field label="Rule"><Pick label="Comparison" value={txt(c.operator)} empty="Choose" onChange={(operator) => set({ operator })} options={COMPARE} /></Field>
              {!noValue(c.operator) && <Field label="Compared with"><input value={txt(c.value)} onChange={(e) => set({ value: e.target.value })} className={INPUT} /></Field>}
            </>
          )}
        </>
      );
    }
    case 'split_ab': case 'split_random': {
      const paths = list<SplitPath>(c.paths);
      const total = paths.reduce((n, x) => n + (Number(x.weight) || 0), 0);
      const edit = (i: number, patch: Partial<SplitPath>) => set({ paths: paths.map((x, k) => (k === i ? { ...x, ...patch } : x)) });
      return (
        <div className="space-y-2">
          <p className="text-[11px] text-gray-500">{type === 'split_ab' ? 'A person who comes back always gets the same path.' : 'Each visit is drawn again.'}</p>
          {paths.map((x, i) => (
            <div key={x.id} className="flex items-center gap-1.5">
              <input aria-label={`Name of path ${i + 1}`} value={x.label} onChange={(e) => edit(i, { label: e.target.value })} className={INPUT} />
              <input aria-label={`Share of path ${i + 1} in percent`} type="number" min={1} max={100} value={x.weight} onChange={(e) => edit(i, { weight: Math.trunc(Number(e.target.value)) })} className={`${INPUT} !w-16`} /><span className="text-xs text-gray-500">%</span>
              <button type="button" disabled={paths.length <= 2} aria-label={`Remove path ${x.label}`} onClick={() => set({ paths: paths.filter((_, k) => k !== i) })} className="rounded p-1 text-gray-400 hover:bg-gray-100 disabled:opacity-30"><X className="h-3.5 w-3.5" /></button>
            </div>
          ))}
          <div className="flex items-center justify-between text-[11px]">
            <button type="button" disabled={paths.length >= 5} onClick={() => set({ paths: [...paths, { id: `p${crypto.randomUUID().slice(0, 6)}`, label: type === 'split_ab' ? 'ABCDE'[paths.length] : `Path ${paths.length + 1}`, weight: Math.max(1, 100 - total) }] })} className="inline-flex items-center gap-1 font-semibold text-indigo-600 disabled:opacity-40"><Plus className="h-3 w-3" /> Add path</button>
            <span className={total === 100 ? 'text-gray-500' : 'font-semibold text-red-600'}>Total {total}%</span>
          </div>
          {nameField}
        </div>
      );
    }
    case 'ai_generate': case 'ai_classify':
      return (
        <>
          <AiStepConfig journey stepType={type} config={c} onPatch={set} tenantId={tenantId} environment={environment} inboundColumns={columns} inboundRows={[]} />
          <p className="text-[10.5px] leading-snug text-gray-500">{type === 'ai_generate' ? 'The text can be used in later messages as a personalised value.' : 'Each label becomes an exit of this step.'} Uses AI credits, or your own AI key if one is connected.</p>
        </>
      );
    case 'best_offer': return <OfferSettings {...aud} c={c} set={set} names={values} />;
    case 'update_profile': {
      const fields = list<StepConfig>(c.fields);
      const edit = (i: number, patch: StepConfig) => set({ fields: fields.map((x, k) => (k === i ? { ...x, ...patch } : x)) });
      return (
        <div className="space-y-2">
          {fields.map((x, i) => (
            <div key={i} className="space-y-1.5 rounded-lg border border-gray-200 bg-gray-50 p-2">
              <div className="flex gap-1.5">
                <Pick label="Profile field" empty="Choose a field" value={txt(x.field)} onChange={(field) => edit(i, { field })} options={[['title', 'Title'], ['first_name', 'First name'], ['middle_name', 'Middle name'], ['last_name', 'Last name'], ['gender', 'Gender'], ['city', 'City'], ['state', 'State'], ['country', 'Country'], ['pincode', 'Pincode']]} />
                <button type="button" aria-label="Remove field" disabled={fields.length < 2} onClick={() => set({ fields: fields.filter((_, k) => k !== i) })} className="rounded p-1.5 text-gray-400 hover:bg-gray-200 disabled:opacity-30"><X className="h-3.5 w-3.5" /></button>
              </div>
              <TokenField label="New value" value={txt(x.value)} onChange={(value) => edit(i, { value })} names={[...new Set([...values, ...columns])]} placeholder="Empty clears it" />
            </div>
          ))}
          <button type="button" onClick={() => set({ fields: [...fields, { field: '', value: '' }] })} className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-600"><Plus className="h-3 w-3" /> Add field</button>
          <p className="text-[10.5px] text-gray-500">Email, mobile and consent cannot be changed by a journey.</p>
        </div>
      );
    }
    case 'audience_add': case 'audience_remove': return <AudiencePick key={p.node.id} {...aud} fixedOnly canCreate={type === 'audience_add'} value={txt(c.audience_id)} onChange={(audience_id) => set({ audience_id })} />;
    case 'webhook':
      return (
        <>
          <TokenField label="Address" value={txt(c.url)} onChange={(url) => set({ url })} names={tokens} placeholder="https://api.example.com/hook" />
          <Field label="Method"><Pick label="Method" value={txt(c.method) || 'POST'} onChange={(method) => set({ method })} options={['POST', 'PUT', 'PATCH', 'GET', 'DELETE'].map((m) => [m, m] as [string, string])} /></Field>
          {c.method !== 'GET' && <TokenField label="Body" hint="Empty: the whole profile and all journey values as JSON. Put a value inside quotes; a whole JSON object goes without quotes." value={txt(c.payload_template)} onChange={(payload_template) => set({ payload_template })} names={tokens} placeholder={'{"id": "{{customer_id}}"}'} area mono />}
          <TokenField label="Query params (JSON)" value={txt(c.query_params)} onChange={(query_params) => set({ query_params })} names={tokens} placeholder={'{"source": "marbee"}'} area mono />
          <TokenField label="Headers (JSON)" hint="Keep keys in a Secret variable (Settings, API, Encryption & variables, scope Workflows) and write {{vars.NAME}} here. Secrets work in headers only." value={txt(c.headers)} onChange={(headers) => set({ headers })} names={tokens} placeholder={'{"Authorization": "Bearer {{vars.API_KEY}}"}'} area mono />
          <Field label="Signing key (optional)" hint="Name of a Secret variable. The receiver can then check that the call came from you."><input value={txt(c.signing_secret)} onChange={(e) => set({ signing_secret: e.target.value })} placeholder="WEBHOOK_SIGNING_KEY" className={INPUT} /></Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Tries again"><input type="number" min={0} max={5} value={txt(c.retry)} onChange={(e) => set({ retry: e.target.value })} className={INPUT} /></Field>
            <Field label="Longest answer (s)"><input type="number" min={1} max={30} value={txt(c.timeout)} onChange={(e) => set({ timeout: e.target.value })} className={INPUT} /></Field>
          </div>
          <Check checked={c.save_response === true} onChange={(save_response) => set({ save_response })} label="Use the answer in later steps" hint="For example a coupon or a score the other system sends back as JSON." />
          {c.save_response === true && <>{nameField}<AnswerSample details={list<string>(c.details)} onChange={(details) => set({ details })} /></>}
        </>
      );
    default: return null;
  }
}

/** Paste an example answer; only the names in it are kept, never the example itself. */
function AnswerSample({ details, onChange }: { details: string[]; onChange: (d: string[]) => void }) {
  const [text, setText] = useState('');
  const [bad, setBad] = useState(false);
  const read = (t: string) => {
    setText(t); setBad(false);
    if (!t.trim()) return;
    try { const v = JSON.parse(t); const d = flatKeys(Array.isArray(v) ? { items: v } : v, 33); setBad(!d.length); if (d.length) onChange(d); } catch { setBad(true); }
  };
  return (
    <Field label="Example answer (JSON)" hint={bad ? undefined : details.length ? `${details.length} value${details.length === 1 ? '' : 's'} found. They are listed below for later steps; the example itself is not saved.` : 'Paste one so its values can be picked in later steps. The example itself is not saved.'}>
      <textarea value={text} onChange={(e) => read(e.target.value)} placeholder={'{"coupon": {"code": "SAVE10"}}'} className={`${AREA} font-mono`} />
      {bad && <span role="alert" className="block text-[10.5px] text-red-600">This is not a JSON object with values.</span>}
    </Field>
  );
}

const OFFER_CHANNELS: [string, string][] = [['', 'Any'], ['web_push', 'Web Push'], ['email', 'Email'], ['sms', 'SMS'], ['whatsapp', 'WhatsApp']];
/** The same settings as Decisioning in campaigns. */
function OfferSettings({ tenantId, environment, c, set, names }: { tenantId: string; environment: string; c: StepConfig; set: (p: StepConfig) => void; names: string[] }) {
  const fixed = c.mode === 'fixed';
  return (
    <>
      <Field label="Who chooses the offer"><Pick label="Who chooses the offer" value={fixed ? 'fixed' : 'engine'} onChange={(mode) => set({ mode })} options={[['engine', 'Marbee: the best offer for each person'], ['fixed', 'Me: one offer for everyone who may have it']]} /></Field>
      {fixed ? <Field label="Offer" hint="The offer's own rules, limits and dates still apply."><DecisionPickerField source="offer" value={txt(c.offer_id)} tenantId={tenantId} environment={environment} onChange={(offer_id) => set({ offer_id })} /></Field>
        : <Field label="Decision policy" hint="Made in Loyalty, Decision engine."><DecisionPickerField source="policy" value={txt(c.policy_slug)} tenantId={tenantId} environment={environment} onChange={(policy_slug) => set({ policy_slug })} /></Field>}
      <Field label="Channel" hint="The channel of the message that follows. People who did not agree to it get no offer."><Pick label="Channel" value={txt(c.channel)} onChange={(channel) => set({ channel })} options={OFFER_CHANNELS} /></Field>
      <Field label="Cart value (optional)" hint="For offers with a minimum purchase."><Pick label="Cart value" empty="Not used" value={txt(c.cart_value_field)} onChange={(cart_value_field) => set({ cart_value_field })} options={names.map((n) => [n, n] as [string, string])} /></Field>
      <Field label="Prefix for its values"><input value={txt(c.output_prefix)} placeholder="offer_" onChange={(e) => set({ output_prefix: e.target.value.trim() })} className={`${INPUT} font-mono`} /></Field>
      <Field label="Placement" hint="Only if the policy uses placements."><input value={txt(c.placement)} onChange={(e) => set({ placement: e.target.value })} className={INPUT} /></Field>
    </>
  );
}
