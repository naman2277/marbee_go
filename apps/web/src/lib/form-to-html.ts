// The HTML of a form made in the builder, so that it can be changed in code (D-098). No DOM here: the tests run this file as it is.
import { CONSENT_BOX, isLayoutType } from '../../../../supabase/functions/_shared/form-rules.ts';
import { DEFAULT_FORM_THEME, FORM_THEME_PRESETS } from './form-design.ts';
import type { FormField, FormSettings } from './forms';

export const escapeHtml = (t: unknown) => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const TYPES: Record<string, string> = { email: 'email', phone: 'tel', number: 'number', date: 'date' };
const on = (v?: string) => ['true', 'yes', '1', 'on'].includes((v ?? '').toLowerCase());

/** The permission for messages. Marbee fills in the {{…}}, so the words and the saved proof are always the same. */
export const CONSENT_BLOCK = `<div class="consent" data-marbee-consent>
      <label class="tick"><input type="checkbox" name="${CONSENT_BOX}" value="true"> <span>{{consent_text}}</span></label>
      <details><summary>Read more</summary><p>{{consent_details}}</p><p>{{privacy_policy}}</p></details>
    </div>`;

/** Puts the consent box in front of the send button, or at the end of the form. */
export function addConsentBlock(html: string): string {
  const all = [...html.matchAll(/<button\b(?![^>]*type=["']?(?:button|reset))[^>]*>|<input\b[^>]*type=["']?submit[^>]*>/gi)], at = all.length ? all[all.length - 1].index : html.search(/<\/form>|<\/body>/i);
  return at < 0 ? `${html}\n${CONSENT_BLOCK}\n` : `${html.slice(0, at)}${CONSENT_BLOCK}\n    ${html.slice(at)}`;
}

function question(f: FormField, i: number): string {
  const e = escapeHtml, id = `q${i + 1}`, name = e(f.name), star = f.required ? ' <b class="star">*</b>' : '', must = f.required ? ' required' : '', hint = f.placeholder ? ` placeholder="${e(f.placeholder)}"` : '';
  if (f.field_type === 'hidden') return `<input type="hidden" name="${name}" value="${e(f.default_value)}">`;
  if (f.field_type === 'file') return `<!-- "${e(f.label).replace(/--/g, '- -')}": file upload works only in the visual editor -->`;
  const when = f.condition?.field ? ` data-show-if="${e(JSON.stringify({ field: f.condition.field, operator: f.condition.operator, ...(f.condition.value ? { value: f.condition.value } : {}) }))}"` : '';
  const wrap = (tag: string, inner: string) => `<${tag} class="field${f.width === 'half' ? ' half' : ''}"${when}>\n      ${inner}${f.help_text && f.field_type !== 'heading' ? `\n      <small>${e(f.help_text)}</small>` : ''}\n    </${tag}>`;
  const text = (type: string, extra = '') => wrap('div', `<label for="${id}">${e(f.label)}${star}</label>\n      <input id="${id}" type="${type}" name="${name}"${f.default_value ? ` value="${e(f.default_value)}"` : ''}${hint}${extra}${must}>`);
  switch (f.field_type) {
    case 'heading': return wrap('div', `<h2>${e(f.label)}</h2>${f.content ? `\n      <p>${e(f.content)}</p>` : ''}`);
    case 'page_break': return wrap('div', `<h2>${e(f.label)}</h2>`);
    case 'divider': return wrap('div', '<hr>');
    case 'textarea': return wrap('div', `<label for="${id}">${e(f.label)}${star}</label>\n      <textarea id="${id}" name="${name}" rows="4"${hint}${must}>${e(f.default_value)}</textarea>`);
    case 'select': return wrap('div', `<label for="${id}">${e(f.label)}${star}</label>\n      <select id="${id}" name="${name}"${must}>\n        <option value="">${e(f.placeholder || 'Please choose')}</option>${(f.options ?? []).map((o) => `\n        <option value="${e(o)}"${o === f.default_value ? ' selected' : ''}>${e(o)}</option>`).join('')}\n      </select>`);
    case 'radio': case 'multiselect': case 'rating': {
      const many = f.field_type === 'multiselect', picked = many ? (f.default_value ?? '').split(',').map((x) => x.trim()) : [f.default_value ?? ''];
      const options = f.field_type === 'rating' ? Array.from({ length: f.max_value ?? 5 }, (_, n) => String(n + 1)) : f.options ?? [];
      // "required" on tick boxes would ask for every one of them; aria-required tells Marbee, which checks for at least one.
      return wrap('fieldset', `<legend>${e(f.label)}${star}</legend>${options.map((o) => `\n      <label class="tick"><input type="${many ? 'checkbox' : 'radio'}" name="${name}" value="${e(o)}"${picked.includes(o) ? ' checked' : ''}${many ? (f.required ? ' aria-required="true"' : '') : must}> <span>${e(o)}</span></label>`).join('')}`);
    }
    case 'checkbox': case 'consent': return wrap('div', `<label class="tick"><input type="checkbox" name="${name}" value="true"${f.field_type === 'checkbox' && on(f.default_value) ? ' checked' : ''}${must}> <span>${e(f.placeholder || f.label)}${star}</span></label>`);
    case 'number': return text('number', ` step="any"${f.min_value !== undefined ? ` min="${f.min_value}"` : ''}${f.max_value !== undefined ? ` max="${f.max_value}"` : ''}`);
    case 'url': return text('text', ' inputmode="url"');
    default: return text(TYPES[f.field_type] ?? 'text', f.max_length ? ` maxlength="${f.max_length}"` : '');
  }
}

export function formToHtml(fields: FormField[], settings: FormSettings): string {
  const theme = { ...DEFAULT_FORM_THEME, ...settings.theme }, look = FORM_THEME_PRESETS[theme.preset] ?? FORM_THEME_PRESETS.indigo, radius = { md: 8, lg: 12, xl: 16 }[theme.radius] ?? 16;
  const b = settings.banner, image = b?.enabled && b.image_url ? b.image_url.replace(/["'()\\\s<>]/g, (c) => encodeURIComponent(c).replace(/['()]/g, (x) => `%${x.charCodeAt(0).toString(16)}`)) : '', shade = b?.overlay_opacity ?? 0.45;
  const sorted = [...fields].filter((f) => f.name !== CONSENT_BOX).sort((x, y) => x.sort_order - y.sort_order);
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; font-size: 15px; line-height: 1.5; color: #0f172a; background: transparent; }
    .card { max-width: 672px; margin: 0 auto; overflow: hidden; background: #fff; border: 1px solid #e2e8f0; border-radius: ${radius}px; }
    .banner { padding: 40px 32px; color: #fff; background: ${image ? `linear-gradient(to top, rgba(0,0,0,${shade}), transparent), url("${image}") center / cover` : look.gradient}; }
    .banner p { margin: 8px 0 0; }
    h1 { margin: 0; font-size: 24px; line-height: 1.25; }
    h2 { margin: 8px 0 0; font-size: 18px; }
    form { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; padding: 32px; }
    form > * { grid-column: 1 / -1; min-width: 0; }
    form > .half { grid-column: span 1; }
    fieldset { margin: 0; padding: 0; border: 0; }
    label, legend { display: block; margin-bottom: 6px; padding: 0; font-size: 14px; font-weight: 500; }
    input:not([type=checkbox]):not([type=radio]), select, textarea { width: 100%; padding: 10px 12px; font: inherit; color: inherit; background: #fff; border: 1px solid #cbd5e1; border-radius: 8px; }
    input:focus-visible, select:focus-visible, textarea:focus-visible, button:focus-visible { outline: 2px solid ${look.accent}; outline-offset: 1px; }
    .tick { display: flex; gap: 10px; align-items: flex-start; font-weight: 400; }
    .tick input { flex: none; width: 18px; height: 18px; margin: 2px 0 0; accent-color: ${look.accent}; }
    small { display: block; margin-top: 6px; color: #475569; }
    .star { color: #dc2626; }
    .consent details { font-size: 13px; color: #475569; white-space: pre-line; }
    .consent summary { cursor: pointer; text-decoration: underline; }
    button { padding: 12px 20px; font: inherit; font-weight: 600; color: #fff; background: ${look.accent}; border: 0; border-radius: 8px; cursor: pointer; }
    [hidden] { display: none !important; }
    @media (max-width: 520px) { form { padding: 20px; } form > .half { grid-column: 1 / -1; } }
  </style>
</head>
<body>
  <div class="card">
${b?.enabled ? `    <div class="banner">\n      <h1>${b.headline ? escapeHtml(b.headline) : '{{form_title}}'}</h1>${b.subheadline ? `\n      <p>${escapeHtml(b.subheadline)}</p>` : ''}\n    </div>\n` : ''}  <form>
    ${b?.enabled ? '' : '<h1>{{form_title}}</h1>\n    '}${settings.description ? '<p style="margin: 0">{{form_description}}</p>\n    ' : ''}${sorted.map(question).join('\n    ')}
    <small data-marbee-privacy>{{privacy_text}} <a href="{{privacy_url}}" target="_blank" rel="noreferrer">Privacy notice</a></small>
    ${CONSENT_BLOCK}
    <button type="submit">${escapeHtml(settings.submit_label || 'Submit')}</button>
  </form>
  </div>
</body>
</html>
`;
}

/** What the visual form has and code cannot do. */
export const lostInHtml = (fields: FormField[]): string[] => fields.filter((f) => f.field_type === 'file').map((f) => f.label);
/** What the code has no question for, so it goes when the form becomes visual again. */
export const layoutLabels = (fields: FormField[]): FormField[] => fields.filter((f) => isLayoutType(f.field_type));

/**
 * Hides what has data-show-if while its rule is not met, and switches those inputs off, so they are neither asked for nor sent.
 * The same rules as conditionHolds and applicableFields on the server; the test compares them.
 */
export const SHOW_IF_SCRIPT = `
(function() {
  function text(v) { return Array.isArray(v) ? v.join(', ') : v === true ? 'true' : v === undefined || v === null || v === false ? '' : String(v).trim(); }
  function same(x, want) { return String(x).trim().toLowerCase() === want; }
  window.__marbeeHolds = function(c, values) {
    if (!c || !c.field) return true;
    var raw = values[c.field], now = text(raw).toLowerCase(), want = String(c.value || '').trim().toLowerCase();
    if (c.operator === 'is_empty') return now === '';
    if (c.operator === 'is_not_empty') return now !== '';
    if (c.operator === 'not_equals') return Array.isArray(raw) ? !raw.some(function(x) { return same(x, want); }) : now !== want;
    if (c.operator === 'contains') return now.indexOf(want) >= 0;
    return now === want || (raw === true && ['yes', 'on', '1', 'checked'].indexOf(want) >= 0) || (Array.isArray(raw) && raw.some(function(x) { return same(x, want); }));
  };
  function rule(el) { try { return JSON.parse(el.getAttribute('data-show-if')); } catch (e) { return null; } }
  function apply() {
    var boxes = Array.prototype.slice.call(document.querySelectorAll('[data-show-if]'));
    for (var round = 0; round <= boxes.length; round += 1) {
      var values = window.__marbeeCollect(document), changed = false;
      boxes.forEach(function(el) {
        var hide = !window.__marbeeHolds(rule(el), values);
        if (hide === el.hidden) return;
        // One way only within a round, as on the server: hidden answers count as empty.
        if (!hide && round > 0) return;
        changed = true; el.hidden = hide;
        el.querySelectorAll('input, select, textarea').forEach(function(i) { i.disabled = hide; });
      });
      if (!changed) break;
    }
  }
  function all() {
    document.querySelectorAll('[data-show-if]').forEach(function(el) { el.hidden = false; el.querySelectorAll('input, select, textarea').forEach(function(i) { i.disabled = false; }); });
    apply();
  }
  document.addEventListener('input', all); document.addEventListener('change', all); all();
})();
`;
