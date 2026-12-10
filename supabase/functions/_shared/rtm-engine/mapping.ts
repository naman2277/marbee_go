// Event → template mapping resolution and per-template rendering (D-045, spec §4/§5). Pure TypeScript.
// Given an event, its registry entry, its mappings and the mapped templates, decide what to send and render it.
// No I/O: process.ts loads the inputs and stores the outputs.
import { CHANNEL_SPECS, LIVE_CHANNELS, applyVisibility, isChannel, type Channel } from './channels.ts';
import type { ErrorCode } from './errors.ts';
import { renderContent, type RenderContext, type RenderIssue } from './personalize.ts';
import { evaluateCondition, type Condition } from './validate.ts';

export type TemplateVersion = {
  id: string;
  version: number;
  content: Record<string, unknown>;
  settings?: { timezone?: string; locale?: string; enrich_profile?: boolean } | null;
};

export type TemplateRow = {
  id: string;
  name: string;
  channel: string;
  category: 'transactional' | 'marketing';
  status: 'active' | 'inactive';
  approved_version: TemplateVersion | null;
};

export type MappingRow = {
  id: string;
  template_id: string;
  priority: number;
  status: 'active' | 'inactive';
  condition: Condition | null;
};

export type PlanItem =
  | { kind: 'send'; mapping: MappingRow; template: TemplateRow; version: TemplateVersion; channel: Channel }
  | { kind: 'skip'; mapping: MappingRow; template: TemplateRow | null; code: ErrorCode; detail: string };

/**
 * Decide which mapped templates apply. Order: priority ascending, then mapping id (stable).
 * Returns NO_MAPPING when no ACTIVE mapping exists at all.
 */
export function planDispatches(
  mappings: MappingRow[],
  templates: Record<string, TemplateRow>,
  ctx: Pick<RenderContext, 'payload' | 'event' | 'profile'>,
  liveChannels: readonly string[] = LIVE_CHANNELS,
): { ok: true; items: PlanItem[] } | { ok: false; code: 'NO_MAPPING' } {
  const active = mappings
    .filter((m) => m.status === 'active')
    .sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));
  if (active.length === 0) return { ok: false, code: 'NO_MAPPING' };

  const items: PlanItem[] = active.map((mapping): PlanItem => {
    const template = templates[mapping.template_id] ?? null;
    if (!template || template.status !== 'active') {
      return { kind: 'skip', mapping, template, code: 'TEMPLATE_INACTIVE', detail: template ? `"${template.name}" is inactive` : 'Template was deleted' };
    }
    if (!template.approved_version) {
      return { kind: 'skip', mapping, template, code: 'TEMPLATE_NOT_APPROVED', detail: `"${template.name}" has no approved version` };
    }
    if (!evaluateCondition(mapping.condition, ctx)) {
      return { kind: 'skip', mapping, template, code: 'CONDITION_NOT_MET', detail: 'Mapping condition did not match' };
    }
    if (!isChannel(template.channel) || !liveChannels.includes(template.channel)) {
      return { kind: 'skip', mapping, template, code: 'CHANNEL_NOT_CONFIGURED', detail: `${template.channel} sending is not available yet` };
    }
    return { kind: 'send', mapping, template, version: template.approved_version, channel: template.channel };
  });
  return { ok: true, items };
}

export type RenderOutcome =
  | { ok: true; rendered: Record<string, unknown> }
  | { ok: false; code: 'MISSING_VARIABLE' | 'INVALID_VARIABLE' | 'TEMPLATE_SYNTAX' | 'CONTENT_INVALID'; detail: string; issues: RenderIssue[];
      /** What could be rendered (for the console preview only — never sent). */ partial?: Record<string, unknown> };

/** Personalise one template version for one event (strict) and check the result for its channel. */
export function renderForChannel(channel: Channel, version: TemplateVersion, ctx: RenderContext): RenderOutcome {
  const spec = CHANNEL_SPECS[channel];
  // Blocks hidden by their show_if condition are dropped first: their fields are then not required.
  const shaped = applyVisibility(spec.shape(version.content ?? {}), ctx);
  const r = renderContent(shaped, {
    ...ctx,
    timezone: version.settings?.timezone || ctx.timezone,
    locale: version.settings?.locale || ctx.locale,
  }, spec.modes);
  if (!r.ok) {
    const first = r.issues[0];
    const code = r.issues.some((i) => i.code === 'TEMPLATE_SYNTAX') ? 'TEMPLATE_SYNTAX'
      : r.issues.some((i) => i.code === 'MISSING_VARIABLE') ? 'MISSING_VARIABLE' : 'INVALID_VARIABLE';
    const names = [...new Set(r.issues.map((i) => i.path ?? i.field))].join(', ');
    return { ok: false, code, detail: code === 'MISSING_VARIABLE' ? `Missing: ${names}` : first.message, issues: r.issues, partial: r.partial };
  }
  const problems = spec.check(r.rendered);
  if (problems.length) {
    return {
      ok: false, code: 'CONTENT_INVALID', detail: problems.map((p) => p.message).join('; '),
      issues: problems.map((p) => ({ code: 'INVALID_VARIABLE' as const, field: p.field, message: p.message })),
      partial: r.rendered,
    };
  }
  return { ok: true, rendered: r.rendered };
}
