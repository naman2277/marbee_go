import { CONSENT_BOX } from '../../../../supabase/functions/_shared/form-rules.ts';
import { SHOW_IF_SCRIPT, escapeHtml } from './form-to-html.ts';
import type { FormField, FormFieldType, FormSchemaMapping } from './forms';

/** What Marbee writes into the code of a form, all as plain text. */
export type HtmlTexts = { /** missing: the consent box is off and stays hidden */ consentText?: string; consentDetails?: string; policy?: string; privacyText?: string; privacyUrl?: string | null };

export function applyFormHtmlTokens(
  html: string,
  tokens: { formTitle: string; formDescription: string } & HtmlTexts,
): string {
  return html
    .replace(/\{\{(consent_text|consent_details|privacy_policy|privacy_text|privacy_url)\}\}/g, (_, k: string) => escapeHtml(k === 'privacy_url' ? tokens.privacyUrl ?? '#' : { consent_text: tokens.consentText, consent_details: tokens.consentDetails, privacy_policy: tokens.policy, privacy_text: tokens.privacyText }[k] ?? ''))
    .replace(/\{\{form_title\}\}/g, () => escapeHtml(tokens.formTitle))
    .replace(/\{\{form_description\}\}/g, () => escapeHtml(tokens.formDescription));
}

export function isFullHtmlDocument(html: string): boolean {
  const t = html.trim();
  return /<!doctype/i.test(t) || /<html[\s>]/i.test(t);
}

const SKIP_INPUT_TYPES = new Set(['submit', 'button', 'reset', 'image', 'file', 'password']);

function humanizeFieldName(name: string): string {
  return name
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function findLabelFor(el: Element, doc: Document): string | null {
  const id = el.getAttribute('id');
  if (id) {
    const label = doc.querySelector(`label[for="${CSS.escape(id)}"]`);
    const text = label?.textContent?.trim();
    if (text) return text.replace(/\s*\*\s*$/, '').trim();
  }
  const parentLabel = el.closest('label');
  if (parentLabel) {
    const clone = parentLabel.cloneNode(true) as HTMLElement;
    clone.querySelectorAll('input, textarea, select').forEach((c) => c.remove());
    const text = clone.textContent?.trim();
    if (text) return text.replace(/\s*\*\s*$/, '').trim();
  }
  const prev = el.previousElementSibling;
  if (prev?.tagName === 'LABEL') {
    const text = prev.textContent?.trim();
    if (text) return text.replace(/\s*\*\s*$/, '').trim();
  }
  return null;
}

function inferFieldType(el: Element, label: string): FormFieldType {
  const tag = el.tagName.toLowerCase();
  if (tag === 'textarea') return 'textarea';
  if (tag === 'select') return 'select';
  const type = (el.getAttribute('type') || 'text').toLowerCase();
  if (type === 'hidden') return 'hidden';
  if (type === 'email') return 'email';
  if (type === 'tel') return 'phone';
  if (type === 'number' || type === 'range') return 'number';
  if (type === 'radio') return 'radio';
  if (type === 'checkbox') return 'checkbox';
  if (type === 'date') return 'date';

  const name = (el.getAttribute('name') || el.getAttribute('id') || '').toLowerCase();
  const hint = `${name} ${label.toLowerCase()}`;
  if (/\bmobile\b|\bphone\b|\btel\b/.test(hint)) return 'phone';
  if (/\bemail\b|\be-mail\b/.test(hint)) return 'email';

  return 'text';
}

function isFormControl(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  if (tag === 'textarea' || tag === 'select') return true;
  if (tag !== 'input') return false;
  const type = (el.getAttribute('type') || 'text').toLowerCase();
  return !SKIP_INPUT_TYPES.has(type);
}

/** Detect input/textarea/select fields from pasted HTML (requires `name` or `id`). */
export function parseHtmlFormFields(html: string): FormField[] {
  if (!html.trim()) return [];

  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');
  const elements = doc.querySelectorAll('input, textarea, select');
  const fields: FormField[] = [];
  const seen = new Set<string>();

  elements.forEach((el) => {
    if (!isFormControl(el)) return;

    const name = el.getAttribute('name')?.trim() || el.getAttribute('id')?.trim();
    if (!name || name === CONSENT_BOX || seen.has(name)) return;
    seen.add(name);

    const own = findLabelFor(el, doc);
    // The label next to one radio button is that choice, not the question.
    const group = el.getAttribute('type') === 'checkbox' && [...doc.querySelectorAll('input[type="checkbox"]')].filter((o) => o.getAttribute('name') === name).length > 1;
    const label = (el.getAttribute('type') === 'radio' || group ? el.closest('fieldset')?.querySelector('legend')?.textContent?.replace(/\s*\*\s*$/, '').trim() : own) || humanizeFieldName(name);
    const fieldType = group ? 'multiselect' : inferFieldType(el, label);
    const required = el.hasAttribute('required') || el.getAttribute('aria-required') === 'true';

    let options: string[] | undefined;
    if (fieldType === 'select') {
      options = Array.from(el.querySelectorAll('option'))
        // The value is what arrives; the text is only what people see.
        .map((o) => (o.getAttribute('value') ?? o.textContent ?? '').trim())
        .filter(Boolean);
    } else if (fieldType === 'radio' || fieldType === 'multiselect') {
      options = Array.from(doc.querySelectorAll(`input[type="${group ? 'checkbox' : 'radio'}"]`))
        .filter((o) => o.getAttribute('name') === name)
        .map((o) => (o.getAttribute('value') ?? 'on').trim());
    }

    let condition: FormField['condition'] = null;
    try { const c = JSON.parse(el.closest('[data-show-if]')?.getAttribute('data-show-if') ?? 'null'); if (c && typeof c.field === 'string' && typeof c.operator === 'string') condition = c; } catch { /* half-typed */ }

    fields.push({
      ...(condition ? { condition } : {}),
      ...(fieldType === 'hidden' && el.getAttribute('value') ? { default_value: el.getAttribute('value')! } : {}),
      id: crypto.randomUUID(),
      name,
      label,
      field_type: fieldType,
      required,
      placeholder: el.getAttribute('placeholder') ?? undefined,
      options,
      sort_order: fields.length,
      width: 'full',
    });
  });

  return fields;
}

/** Types that look the same in HTML: which one it was is still known from before. */
const LOOKS_LIKE: Partial<Record<FormFieldType, FormFieldType[]>> = { url: ['text'], phone: ['text'], consent: ['checkbox'], rating: ['radio'], multiselect: ['checkbox'] };

/** Re-parse HTML fields while preserving ids for unchanged names (keeps mappings stable). */
export function syncFieldsFromHtml(html: string, existing: FormField[]): FormField[] {
  const parsed = parseHtmlFormFields(html);
  return parsed.map((field, index) => {
    const prev = existing.find((f) => f.name === field.name);
    if (prev) {
      return {
        ...prev,
        label: field.label,
        field_type: LOOKS_LIKE[prev.field_type]?.includes(field.field_type) ? prev.field_type : field.field_type,
        required: field.required,
        // The text next to a tick box is its label in HTML; an empty first choice has no placeholder of its own.
        placeholder: field.placeholder ?? (field.field_type === 'select' ? prev.placeholder : undefined),
        condition: field.condition ?? null,
        options: field.options,
        sort_order: index,
      };
    }
    return { ...field, sort_order: index };
  });
}

export type HtmlFormDocumentOptions = {
  formTitle?: string;
  formDescription?: string;
  canvasMode?: boolean;
  submitMode?: boolean;
  selectedFieldName?: string;
  mapping?: FormSchemaMapping;
  texts?: HtmlTexts;
  /** answers to put back, when the page has to be loaded anew */
  values?: Record<string, unknown>;
};

function wrapHtmlFragment(body: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <style>
    body { margin: 0; padding: 16px; font-family: system-ui, -apple-system, sans-serif; background: #f8fafc; }
    .marbee-field-highlight { outline: 2px solid #3b82f6 !important; outline-offset: 2px; background: rgba(59,130,246,.06) !important; }
    .marbee-field-mapped { box-shadow: inset 0 0 0 1px #86efac; }
  </style>
</head>
<body>
${body}
</body>
</html>`;
}

function injectBeforeBodyEnd(html: string, snippet: string): string {
  if (/<\/body>/i.test(html)) return html.replace(/<\/body>/i, () => `${snippet}\n</body>`);
  return `${html}\n${snippet}`;
}

const CANVAS_INTERACTION_SCRIPT = `
(function() {
  function controls() {
    return Array.from(document.querySelectorAll('input, textarea, select')).filter(function(el) {
      var tag = el.tagName.toLowerCase();
      if (tag === 'textarea' || tag === 'select') return true;
      if (tag !== 'input') return false;
      var type = (el.getAttribute('type') || 'text').toLowerCase();
      return !['submit','button','reset','hidden','image','file'].includes(type);
    });
  }
  function fieldName(el) {
    return el.getAttribute('name') || el.getAttribute('id');
  }
  window.__marbeeApplyFieldStyles = function(selected, mapped) {
    controls().forEach(function(el) {
      el.classList.remove('marbee-field-highlight', 'marbee-field-mapped');
      var name = fieldName(el);
      if (!name) return;
      if (selected && name === selected) el.classList.add('marbee-field-highlight');
      else if (mapped && mapped.indexOf(name) >= 0) el.classList.add('marbee-field-mapped');
      el.style.cursor = 'pointer';
    });
  };
  controls().forEach(function(el) {
    el.addEventListener('click', function(e) {
      e.preventDefault();
      e.stopPropagation();
      var name = fieldName(el);
      if (!name) return;
      var rect = el.getBoundingClientRect();
      parent.postMessage({ type: 'marbee-select-field', field: name, x: rect.left, y: rect.bottom + 8 }, '*');
    });
  });
})();
`;

const RESIZE_SCRIPT = `
(function() {
  function postHeight() {
    var root = document.documentElement;
    var body = document.body;
    var h = Math.max(
      root.scrollHeight,
      body ? body.scrollHeight : 0,
      root.offsetHeight,
      body ? body.offsetHeight : 0
    );
    parent.postMessage({ type: 'marbee-form-resize', height: h }, '*');
  }
  window.addEventListener('load', postHeight);
  window.addEventListener('resize', postHeight);
  if (typeof ResizeObserver !== 'undefined' && document.body) {
    new ResizeObserver(postHeight).observe(document.body);
  }
  if (typeof MutationObserver !== 'undefined') {
    new MutationObserver(postHeight).observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      characterData: true,
    });
  }
  postHeight();
})();
`;

/**
 * Runs before anything in the pasted page. It takes every way of sending the form, so the page's own "Thank you"
 * can never appear before the answers are really saved.
 */
const COLLECT = `
window.__marbeeCollect = function(root) {
    var data = {};
    function add(name, value) {
      if (data[name] === undefined) data[name] = value;
      else data[name] = [].concat(data[name], value);
    }
    root.querySelectorAll('input, textarea, select').forEach(function(el) {
      var name = el.getAttribute('name') || el.getAttribute('id');
      if (!name || el.disabled) return;
      var tag = el.tagName.toLowerCase(), type = (el.getAttribute('type') || 'text').toLowerCase();
      if (tag === 'input') {
        if (type === 'checkbox' || type === 'radio') { if (el.checked) add(name, type === 'checkbox' && el.value === 'true' ? true : el.value || 'on'); return; }
        if (['submit','button','reset','file','image','password'].indexOf(type) >= 0) return;
      }
      if (tag === 'select' && el.multiple) { Array.from(el.selectedOptions).forEach(function(o) { add(name, o.value); }); return; }
      if (el.value !== '') add(name, el.value);
    });
    return data;
};
`;

const PUT_BACK_SCRIPT = `
(function(values) {
  document.querySelectorAll('input, textarea, select').forEach(function(el) {
    var name = el.getAttribute('name') || el.getAttribute('id'), type = (el.getAttribute('type') || 'text').toLowerCase();
    if (!name || ['submit','button','reset','file','image','password'].indexOf(type) >= 0) return;
    var has = Object.prototype.hasOwnProperty.call(values, name), all = has ? [].concat(values[name]).map(String) : [];
    if (type === 'checkbox' || type === 'radio') el.checked = all.indexOf(String(el.value || 'on')) >= 0;
    else if (el.tagName === 'SELECT' && el.multiple) Array.from(el.options).forEach(function(o) { o.selected = all.indexOf(o.value) >= 0; });
    else if (has) el.value = all.length > 1 ? all.shift() : all[0]; else return;
    el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
  });
})`;

const SUBMIT_CAPTURE_SCRIPT = `${COLLECT}
(function() {
  function collect(root) { return window.__marbeeCollect(root); }
  function send(root) { parent.postMessage({ type: 'marbee-form-submit', data: collect(root) }, '*'); }
  window.addEventListener('submit', function(e) { e.preventDefault(); e.stopImmediatePropagation(); send(e.target); }, true);
  HTMLFormElement.prototype.submit = function() { send(this); };
  window.addEventListener('click', function(e) {
    var b = e.target && e.target.closest ? e.target.closest('button, input[type="submit"]') : null;
    if (!b || b.closest('form') || (b.getAttribute('type') !== 'submit' && (b.hasAttribute('type') || document.querySelector('form')))) return;
    e.preventDefault(); e.stopImmediatePropagation(); send(document);
  }, true);
})();
`;

/**
 * Keeps a gap above the send button for what the page around draws there: the human check and messages.
 * An author can choose the place with <div data-marbee-captcha></div>.
 */
const SLOT_SCRIPT = `
(function() {
  var slot = document.querySelector('[data-marbee-captcha]');
  if (!slot) {
    slot = document.createElement('div'); slot.setAttribute('data-marbee-captcha', '');
    var buttons = Array.from(document.querySelectorAll('button[type="submit"], button:not([type]), input[type="submit"], input[type="image"]')), inForm = buttons.filter(function(b) { return b.closest('form'); });
    var at = (inForm.length ? inForm : buttons).pop(), form = at ? at.closest('form') : document.querySelector('form');
    // Buttons side by side: the gap goes above the whole row.
    while (at && at.parentElement && at.parentElement !== form && at.parentElement !== document.body && /flex/.test(getComputedStyle(at.parentElement).display) && !/^column/.test(getComputedStyle(at.parentElement).flexDirection)) at = at.parentElement;
    if (at) at.parentElement.insertBefore(slot, at); else (form || document.body).appendChild(slot);
  }
  slot.style.cssText += ';display:block;box-sizing:border-box;width:100%;min-width:0;flex:0 0 auto;grid-column:1/-1;padding:0;border:0;margin:0;height:0';
  var last = '';
  function tell() {
    var r = slot.getBoundingClientRect(), now = [Math.round(r.top + window.scrollY), Math.round(r.left), Math.round(r.width)];
    if (now.join() !== last) { last = now.join(); parent.postMessage({ type: 'marbee-slot', top: now[0], left: now[1], width: now[2] }, '*'); }
  }
  function soon() { requestAnimationFrame(tell); }
  window.addEventListener('message', function(e) {
    if (e.source !== parent || !e.data) return;
    if (e.data.type === 'marbee-slot-height') { slot.style.height = Math.min(Math.max(Number(e.data.height) || 0, 0), 2000) + 'px'; soon(); }
    if (e.data.type === 'marbee-slot-enter') { var f = slot.closest('form') || document.querySelector('form'); if (f && f.requestSubmit) f.requestSubmit(); }
  });
  if (window.ResizeObserver) { var o = new ResizeObserver(soon); o.observe(document.body); o.observe(slot); }
  ['load', 'resize', 'input', 'change', 'click'].forEach(function(n) { window.addEventListener(n, soon, true); });
  parent.postMessage({ type: 'marbee-slot-ready' }, '*'); tell();
})();
`;

/** Render pasted HTML as-is — no injected Marbee field blocks. */
export function buildHtmlFormDocument(html: string, options: HtmlFormDocumentOptions = {}): string {
  const tokenized = applyFormHtmlTokens(html, {
    formTitle: options.formTitle ?? '',
    formDescription: options.formDescription ?? '',
    ...options.texts,
  });

  let doc = isFullHtmlDocument(tokenized) ? tokenized : wrapHtmlFragment(tokenized);
  const off = [!options.texts?.consentText && '[data-marbee-consent]', !options.texts?.privacyUrl && '[data-marbee-privacy]'].filter(Boolean);
  if (off.length && html.includes('data-marbee-')) doc = injectBeforeBodyEnd(doc, `<style>${off.join(', ')} { display: none !important; }</style>`);
  if (html.includes('data-show-if') && !options.canvasMode) doc = injectBeforeBodyEnd(doc, `<script>${COLLECT}${SHOW_IF_SCRIPT}</script>`);

  // As data inside a script: no "<" may end it early.
  if (options.values && !options.canvasMode) doc = injectBeforeBodyEnd(doc, `<script>${PUT_BACK_SCRIPT}(${JSON.stringify(options.values).replace(/</g, '\\u003c').replace(/\u2028|\u2029/g, ' ')});</script>`);

  if (options.submitMode || options.canvasMode) doc = injectBeforeBodyEnd(doc, `<script>${SLOT_SCRIPT}</script>`);

  const scripts: string[] = [RESIZE_SCRIPT];
  if (options.canvasMode) scripts.push(CANVAS_INTERACTION_SCRIPT);

  if (scripts.length) {
    const mappedNames =
      options.mapping?.field_mappings
        ?.filter((m) => m.form_field && m.schema_field)
        .map((m) => m.form_field) ?? [];

    const boot = `
<script>
${scripts.join('\n')}
${options.canvasMode ? `window.__marbeeApplyFieldStyles(${JSON.stringify(options.selectedFieldName ?? null)}, ${JSON.stringify(mappedNames)});` : ''}
</script>`;
    doc = injectBeforeBodyEnd(doc, boot);
  }

  if (options.submitMode) {
    const first = `<script>${SUBMIT_CAPTURE_SCRIPT}</script>`;
    doc = /<head[^>]*>/i.test(doc) ? doc.replace(/<head[^>]*>/i, (m) => m + first) : /<html[^>]*>/i.test(doc) ? doc.replace(/<html[^>]*>/i, (m) => m + first) : first + doc;
  }

  return doc;
}

export function countDetectedHtmlFields(html: string): number {
  return parseHtmlFormFields(html).length;
}
