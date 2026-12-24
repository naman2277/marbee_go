// What to look at before a form goes live. `stop` = it would not work; the rest is advice.
import { captchaSetup, HOSTED_CAPTCHAS, isLayoutType, patternUsable, safeRedirect } from '../../../../supabase/functions/_shared/form-rules';
import type { FormField, FormSettings } from './forms';

export type FormProblem = { text: string; stop?: boolean; fieldId?: string };

/** hasPolicy: the workspace has a privacy policy that forms without their own link use. */
export function formProblems(fields: FormField[], settings: FormSettings, hasPolicy = false): FormProblem[] {
  const out: FormProblem[] = [], ask = fields.filter((f) => !isLayoutType(f.field_type)), names = new Map<string, number>();
  if (!ask.length) out.push({ stop: true, text: settings.build_mode === 'html' ? 'No questions found in the HTML. Every input needs a name.' : 'The form has no questions yet.' });
  for (const f of ask) names.set(f.name, (names.get(f.name) ?? 0) + 1);
  for (const f of fields) {
    const at = { fieldId: f.id }, label = f.label || 'A question without a name';
    if (!isLayoutType(f.field_type) && !f.name) out.push({ ...at, stop: true, text: `“${label}” has no key.` });
    if ((names.get(f.name) ?? 0) > 1 && !isLayoutType(f.field_type)) { out.push({ ...at, stop: true, text: `Two questions use the key “${f.name}”. Only one answer would be kept.` }); names.set(f.name, 0); }
    if (settings.build_mode !== 'html' && ['select', 'radio', 'multiselect'].includes(f.field_type)) {
      const o = (f.options ?? []).map((x) => x.trim());
      if (!o.filter(Boolean).length) out.push({ ...at, stop: true, text: `“${label}” has no choices.` }); else if (o.some((x) => !x) || new Set(o).size < o.length || o.some((x, i) => x !== f.options![i])) out.push({ ...at, stop: true, text: `“${label}” has an empty choice, the same choice twice, or a space around a choice.` });
    }
    if (f.condition?.field && !fields.some((x) => x.name === f.condition!.field)) out.push({ ...at, stop: true, text: `“${label}” depends on a question that does not exist any more.` });
    if (f.pattern) { try { new RegExp(f.pattern); if (!patternUsable(f.pattern)) out.push({ ...at, stop: true, text: `The format rule of “${label}” is too complicated to check safely. Please use a simpler one.` }); } catch { out.push({ ...at, stop: true, text: `The format rule of “${label}” is not valid.` }); } }
    if ((f.min_length ?? 0) > (f.max_length ?? Infinity) || (f.min_value ?? -Infinity) > (f.max_value ?? Infinity)) out.push({ ...at, stop: true, text: `“${label}”: the smallest allowed value is above the largest.` });
    if (f.field_type === 'consent' && f.consent_purpose === 'marketing' && f.required) out.push({ ...at, text: `“${label}”: a permission for marketing should be optional. Forced consent is not valid under Indian (DPDP) and EU (GDPR) law.` });
    if (f.field_type === 'consent' && f.consent_purpose === 'marketing' && !f.consent_channels?.length) out.push({ ...at, text: `“${label}”: choose for which channels (email, SMS…) people give permission.` });
  }
  const c = captchaSetup(settings as Record<string, unknown>);
  if (HOSTED_CAPTCHAS.includes(c.provider) && (!c.site_key || !c.secret_variable)) out.push({ text: 'The human check has no keys yet. Until then the free invisible check is used, so the form works.' });
  if (settings.redirect_url && settings.submit_action !== 'thank_you' && !safeRedirect(settings.redirect_url)) out.push({ stop: true, text: 'The address after sending must start with https://.' });
  if (settings.closes_at && Date.parse(settings.closes_at) < Date.now()) out.push({ text: 'The closing date has passed, so nobody can answer.' });
  if (settings.accepting_responses === false) out.push({ text: '“Accepting responses” is off, so nobody can answer.' });
  if (settings.encryption?.enabled && !settings.encryption.key_variable) out.push({ stop: true, text: 'Encryption is on but no key is chosen.' });
  if (ask.some((f) => ['email', 'phone', 'file'].includes(f.field_type)) && !settings.privacy?.notice_url && !hasPolicy) out.push({ text: 'This form asks for personal data. Add your privacy policy (Settings, Consent and lists).' });
  return out;
}
