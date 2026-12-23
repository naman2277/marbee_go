import type { FormField, FormFieldType, FormSchemaMapping } from './forms';

const escapeHtml = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function applyFormHtmlTokens(
  html: string,
  tokens: { formTitle: string; formDescription: string },
): string {
  return html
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
    if (!name || seen.has(name)) return;
    seen.add(name);

    const own = findLabelFor(el, doc);
    // The label next to one radio button is that choice, not the question.
    const label = (el.getAttribute('type') === 'radio' ? el.closest('fieldset')?.querySelector('legend')?.textContent?.trim() : own) || humanizeFieldName(name);
    const fieldType = inferFieldType(el, label);
    const required = el.hasAttribute('required') || el.getAttribute('aria-required') === 'true';

    let options: string[] | undefined;
    if (fieldType === 'select') {
      options = Array.from(el.querySelectorAll('option'))
        // The value is what arrives; the text is only what people see.
        .map((o) => (o.getAttribute('value') ?? o.textContent ?? '').trim())
        .filter(Boolean);
    } else if (fieldType === 'radio') {
      options = Array.from(doc.querySelectorAll('input[type="radio"]'))
        .filter((o) => o.getAttribute('name') === name)
        .map((o) => (o.getAttribute('value') ?? 'on').trim());
    }

    fields.push({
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

/** Re-parse HTML fields while preserving ids for unchanged names (keeps mappings stable). */
export function syncFieldsFromHtml(html: string, existing: FormField[]): FormField[] {
  const parsed = parseHtmlFormFields(html);
  return parsed.map((field, index) => {
    const prev = existing.find((f) => f.name === field.name);
    if (prev) {
      return {
        ...prev,
        label: field.label,
        field_type: field.field_type,
        required: field.required,
        placeholder: field.placeholder,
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
const SUBMIT_CAPTURE_SCRIPT = `
(function() {
  function collect(root) {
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
        if (type === 'checkbox' || type === 'radio') { if (el.checked) add(name, el.value || 'on'); return; }
        if (['submit','button','reset','file','image','password'].indexOf(type) >= 0) return;
      }
      if (tag === 'select' && el.multiple) { Array.from(el.selectedOptions).forEach(function(o) { add(name, o.value); }); return; }
      if (el.value !== '') add(name, el.value);
    });
    return data;
  }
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

/** Render pasted HTML as-is — no injected Marbee field blocks. */
export function buildHtmlFormDocument(html: string, options: HtmlFormDocumentOptions = {}): string {
  const tokenized = applyFormHtmlTokens(html, {
    formTitle: options.formTitle ?? '',
    formDescription: options.formDescription ?? '',
  });

  let doc = isFullHtmlDocument(tokenized) ? tokenized : wrapHtmlFragment(tokenized);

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
