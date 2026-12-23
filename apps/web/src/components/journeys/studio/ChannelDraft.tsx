// Email, SMS and WhatsApp in a journey: the same settings as the campaign's own steps, so a message can be prepared here.
// Marbee cannot send them yet, in campaigns or journeys: the engine refuses to publish a journey with one of them (SQL 181).
import { SendEmailActivityConfigurator } from '@/components/channels/SendEmailActivityConfigurator';
import { defaultConfigForType, NODE_CONFIG_FIELDS } from '@/lib/data-job-nodes';
import { stepDef, txt, type StepConfig } from '@/lib/journey-engine';
import { Field, Pick, TokenField } from './fields';

export function ChannelDraft({ type, label, config, onLabel, onChange, tenantId, environment, names, columns }: {
  type: string; label: string; config: StepConfig; onLabel: (l: string) => void; onChange: (c: StepConfig) => void; tenantId: string; environment: string; names: string[]; columns: string[];
}) {
  const def = stepDef(type);
  const note = (
    <p className="rounded-lg bg-amber-50 px-3 py-2.5 text-xs leading-relaxed text-amber-800"><b>{def.label} cannot be sent yet</b>, in campaigns or journeys. {def.twin ? 'You can prepare the message, but the journey can only be published without this step.' : 'Use Web push, or remove the step.'}</p>
  );
  if (!def.twin) return note;
  const c: StepConfig = { ...defaultConfigForType(def.twin), ...config };
  if (def.twin === 'action_email') return <>{note}<SendEmailActivityConfigurator activityName={label} onActivityNameChange={onLabel} config={c} onChange={(x) => onChange(x as StepConfig)} tenantId={tenantId} environment={environment} /></>;
  const set = (k: string, v: string) => onChange({ ...c, [k]: v });
  return (
    <>
      {note}
      {(NODE_CONFIG_FIELDS[def.twin] ?? []).map((f) => {
        const hint = 'hint' in f ? f.hint : undefined;
        if (f.kind === 'select') return <Field key={f.key} label={f.label} hint={hint}><Pick label={f.label} value={txt(c[f.key])} onChange={(v) => set(f.key, v)} options={f.options.map((o) => [o.value, o.label] as [string, string])} /></Field>;
        if (f.kind === 'column_picker') return <Field key={f.key} label={f.label} hint={hint}><Pick label={f.label} value={txt(c[f.key])} onChange={(v) => set(f.key, v)} options={columns.map((x) => [x, x] as [string, string])} /></Field>;
        if (f.kind === 'text' || f.kind === 'textarea') return <TokenField key={f.key} label={f.label} hint={hint} value={txt(c[f.key])} onChange={(v) => set(f.key, v)} names={names} area={f.kind === 'textarea'} placeholder={f.placeholder} />;
        return null;
      })}
    </>
  );
}
