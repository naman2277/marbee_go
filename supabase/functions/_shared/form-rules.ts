// The rules of a form: which questions apply, which answers are right, what a visitor may see, what goes where.
// One copy for the browser (apps/web imports this file) and the server (form-submit). The server decides.
// No imports and no Deno here, so both can use it.

export type RuleField = {
  id?: string; name: string; label: string; field_type: string; required?: boolean; placeholder?: string; help_text?: string; options?: string[]; sort_order?: number;
  default_value?: string; min_length?: number; max_length?: number; min_value?: number; max_value?: number; pattern?: string; pattern_error?: string;
  condition?: { field: string; operator: string; value?: string } | null;
  accept?: string[]; max_files?: number; max_size_mb?: number;
  consent_purpose?: string; consent_channels?: string[]; consent_service_id?: string; consent_service_ids?: string[]; consent_version?: number;
};
export type RuleMapping = {
  storage_target?: string; target_schema_slug?: string; upsert_customer?: boolean; customer_match_key?: string; customer_email_field?: string; customer_mobile_field?: string;
  field_mappings?: Array<{ form_field: string; schema_field: string; transform?: string; type_cast?: string }>;
};
export type FieldProblem = { field: string; message: string };
export type ConsentGiven = { field: string; purpose: string | null; channels: string[]; text: string; version: number; given: boolean; notice_url?: string; service_id?: string; service_ids?: string[] };

/** Only shown, never answered. */
export const LAYOUT_TYPES = ['heading', 'divider', 'page_break'];
export const isLayoutType = (t: string): boolean => LAYOUT_TYPES.includes(t);

// ---- which questions apply -------------------------------------------------------------------
const asText = (v: unknown): string => (Array.isArray(v) ? v.join(', ') : v === true ? 'true' : v === false ? '' : String(v ?? '').trim());

export function conditionHolds(condition: RuleField['condition'], values: Record<string, unknown>): boolean {
  if (!condition || !condition.field) return true;
  const raw = values[condition.field];
  const now = asText(raw).toLowerCase(), want = (condition.value ?? '').trim().toLowerCase();
  switch (condition.operator) {
    case 'is_empty': return now === '';
    case 'is_not_empty': return now !== '';
    case 'not_equals': return Array.isArray(raw) ? !raw.some((x) => String(x).trim().toLowerCase() === want) : now !== want;
    case 'contains': return now.includes(want);
    // A tick box counts as "true"/"yes"; one choice of a group counts as chosen.
    default: return now === want || (raw === true && ['yes', 'on', '1', 'checked'].includes(want)) || (Array.isArray(raw) && raw.some((x) => String(x).trim().toLowerCase() === want));
  }
}

/** Fields that apply for these answers. A question that is hidden counts as not answered for the ones that depend on it. */
export function applicableFields<T extends RuleField>(fields: T[], values: Record<string, unknown>): T[] {
  const gone = new Set<string>();
  for (let round = 0; round <= fields.length; round += 1) {
    const seen: Record<string, unknown> = Object.create(null); // a plain list: a key such as __proto__ is only a key
    for (const [k, v] of Object.entries(values)) if (!gone.has(k)) seen[k] = v;
    const before = gone.size;
    for (const f of fields) if (!gone.has(f.name) && !conditionHolds(f.condition, seen)) gone.add(f.name);
    if (gone.size === before) break;
  }
  return fields.filter((f) => !gone.has(f.name));
}

// ---- cleaning --------------------------------------------------------------------------------
/** No control characters, no characters that turn the reading direction around. */
export function plainText(value: string, stripTags: boolean): string {
  // eslint-disable-next-line no-control-regex
  let out = value.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\u202A-\u202E\u2066-\u2069]/g, '');
  if (stripTags) {
    // Again until nothing changes: "<<b>script>" would leave a tag behind after one pass. "a < b" stays.
    for (let i = 0; i < 20; i += 1) { const next = out.replace(/<\/?[a-z!][^<>]*>/gi, ''); if (next === out) break; out = next; }
    out = out.replace(/<(?=[a-z!/])/gi, '');
  }
  return out.trim();
}

const ATTACKS: Array<[string, RegExp]> = [
  ['sql_union', /\bunion\b[\s\S]{0,40}\bselect\b/i], ['sql_tautology', /(['"]\s*(or|and)\s*['"]?\d+['"]?\s*=\s*['"]?\d+)/i], ['sql_stacked', /;\s*(drop|delete|update|insert|alter|truncate)\s+/i],
  ['script_tag', /<\s*script\b/i], ['event_handler', /\bon(error|load|click|mouseover)\s*=/i], ['js_uri', /javascript\s*:/i],
  ['template_injection', /\{\{[\s\S]{0,200}?\}\}|\$\{[\s\S]{0,200}?\}/], ['path_traversal', /\.\.[/\\]{1,2}(etc|windows|proc)\b/i], ['command_chain', /[;|&]{1,2}\s*(cat|curl|wget|nc|bash|sh|powershell)\s/i],
];
export type AttackFinding = { field: string; signature: string };
export function findAttacks(data: Record<string, unknown>): AttackFinding[] {
  const out: AttackFinding[] = [];
  for (const [field, value] of Object.entries(data)) {
    const text = typeof value === 'string' ? value : JSON.stringify(value ?? '');
    for (const [signature, pattern] of ATTACKS) if (pattern.test(text)) out.push({ field, signature });
  }
  return out;
}

// ---- checking one answer ---------------------------------------------------------------------
export const EMAIL_PATTERN = /^[^\s@<>()",;:\\]+@[^\s@<>()",;:\\]+\.[^\s@<>()",;:\\.]{2,}$/;
const isEmpty = (v: unknown): boolean => v === undefined || v === null || v === '' || v === false || (Array.isArray(v) && v.length === 0);

/**
 * How many ways the pattern could try to read a text of this length, at worst. Patterns come from any workspace and run in a
 * function that all share, so one that could take minutes must never start. Infinity: grows without end, or not understood.
 */
export function patternCost(p: string, len: number): number {
  let i = 0, aside = 0;
  const group = (): { f: number; look: boolean } => {
    let total = 0, seq = 1, look = false;
    while (i < p.length && p[i] !== ')') {
      if (p[i] === '|') { total += seq; seq = 1; i += 1; continue; }
      let f = 1, ahead = false, inner = false;
      if (p[i] === '\\') { if (/[1-9k]/.test(p[i + 1] ?? '')) f = Infinity; i += 2; }
      else if (p[i] === '[') { i += 1; while (i < p.length && p[i] !== ']') i += p[i] === '\\' ? 2 : 1; i += 1; }
      else if (p[i] === '(') {
        const m = /^\((\?(:|<?[=!]|<\w+>))?/.exec(p.slice(i))!; ahead = /[=!]$/.test(m[0]); i += m[0].length;
        const g = group(); i += 1; f = g.f; look ||= g.look || ahead; inner = g.look;
        if (ahead) { aside += seq * f; f = 1; }
      } else i += 1;
      const q = /^(?:[*+?]|\{(\d+)(,(\d*))?\})\??/.exec(p.slice(i));
      if (q) {
        i += q[0].length;
        const low = q[1] ? Number(q[1]) : 0, high = q[0][0] === '?' ? 1 : !q[1] || (q[2] && !q[3]) ? Infinity : Number(q[3] || q[1]), ways = Math.min(high - low, len) + 1;
        f = (ahead || inner) && high > 1 ? Infinity : f === 1 ? ways : high === Infinity ? Infinity : ways * f ** high;
      }
      seq *= f;
    }
    return { f: total + seq, look };
  };
  let ways = 0, top = 0;
  while (i < p.length && top < 50) { ways += group().f; i += 1; top += 1; }
  return (ways + aside) * (p.startsWith('^') && !/\|/.test(p) ? 1 : len + 1);
}
const HEAVY = 2e7;
/** Can this pattern be used? The builder says so before publishing; a pattern that cannot is not applied. */
export const patternUsable = (p: string): boolean => p.length <= 500 && patternCost(p, 50) <= HEAVY;

/** A pattern written by the form's author, tested on a visitor's text. */
function patternFails(pattern: string, value: string): boolean {
  if (!patternUsable(pattern)) return false;
  if (patternCost(pattern, value.length) > HEAVY) return true; // far longer than anything this pattern is made for
  try { return !new RegExp(pattern).test(value); } catch { return false; }
}

/** The answer as it will be stored, or what is wrong with it. `loose` is for pasted HTML, where the author's own code decides. */
export function checkAnswer(field: RuleField, raw: unknown, opts: { loose?: boolean; stripTags?: boolean; maxLength?: number } = {}): { value?: unknown; error?: string } {
  const label = field.label || 'This field', strip = opts.stripTags !== false, max = opts.maxLength ?? 5000, t = field.field_type;
  const need = () => (field.required ? { error: t === 'consent' ? 'Please tick this box to continue' : `${label} is required` } : {});
  if (isLayoutType(t)) return {};
  if (typeof raw === 'string') { raw = plainText(raw, strip); }

  if (t === 'consent' || (t === 'checkbox' && !opts.loose)) {
    const yes = raw === true || (typeof raw === 'string' && ['true', 'on', 'yes', '1'].includes(raw.toLowerCase()));
    return yes ? { value: true } : { ...need(), ...(field.required ? {} : { value: false }) };
  }
  if (isEmpty(raw)) return need();

  if (t === 'file') {
    const ids = Array.isArray(raw) ? raw : [raw];
    if (ids.some((x) => typeof x !== 'string' || !/^[0-9a-f-]{36}$/i.test(x))) return { error: `Please choose the file for ${label} again` };
    if (new Set(ids).size > (field.max_files ?? 1)) return { error: `${label}: at most ${field.max_files ?? 1} file${(field.max_files ?? 1) === 1 ? '' : 's'}` };
    return { value: [...new Set(ids)] };
  }
  if (t === 'multiselect' || Array.isArray(raw)) {
    if (!opts.loose && t !== 'multiselect') return { error: `${label} has an answer that is not possible` };
    const list = [...new Set((Array.isArray(raw) ? raw : [raw]).slice(0, 200).filter((x) => typeof x !== 'object').map((x) => plainText(String(x), strip)).filter(Boolean))];
    if (!list.length) return need();
    if (!opts.loose && list.some((x) => !(field.options ?? []).includes(x))) return { error: `${label} has a choice that is not in the list` };
    if (list.join('').length > max) return { error: `${label} is too long` };
    return { value: list };
  }
  if (typeof raw === 'object') return { error: `${label} has an answer that is not possible` };
  if (opts.loose && typeof raw === 'boolean') return { value: raw };

  if (t === 'number' || t === 'rating') {
    const n = typeof raw === 'number' ? raw : Number(String(raw).replace(/\s/g, ''));
    if (!Number.isFinite(n)) return { error: `${label} must be a number` };
    const low = field.min_value ?? (t === 'rating' ? 1 : undefined), high = field.max_value ?? (t === 'rating' ? 5 : undefined);
    if (t === 'rating' && !Number.isInteger(n)) return { error: `${label} must be a whole number of stars` };
    if (typeof low === 'number' && n < low) return { error: `${label} must be at least ${low}` };
    if (typeof high === 'number' && n > high) return { error: `${label} must be at most ${high}` };
    return { value: n };
  }

  const text = String(raw);
  if (t === 'select' || t === 'radio') {
    return !opts.loose && !(field.options ?? []).includes(text) ? { error: `${label} has a choice that is not in the list` } : { value: text.slice(0, max) };
  }
  if (typeof field.min_length === 'number' && text.length < field.min_length) return { error: `${label} must be at least ${field.min_length} characters` };
  const cap = Math.min(typeof field.max_length === 'number' ? field.max_length : max, max);
  if (text.length > cap) return { error: `${label} must be at most ${cap} characters` };
  if (t === 'email') {
    if (text.length > 254 || !EMAIL_PATTERN.test(text)) return { error: `${label} must be a valid email address` };
  } else if (t === 'phone') {
    const digits = text.replace(/\D/g, '').length;
    if (!/^\+?[\d\s().\-/]+$/.test(text) || digits < 6 || digits > 15) return { error: `${label} must be a valid phone number` };
  } else if (t === 'url') {
    let u: URL | null = null;
    try { u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) && !/^[^/:]+:\d+/.test(text) ? text : `https://${text}`); } catch { /* not an address */ }
    if (!u || !/^https?:$/.test(u.protocol) || !u.hostname.includes('.')) return { error: `${label} must be a valid web address` };
  } else if (t === 'date') {
    const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
    const real = d && new Date(`${text}T00:00:00Z`);
    if (!opts.loose && (!real || Number.isNaN(real.getTime()) || real.toISOString().slice(0, 10) !== text)) return { error: `${label} must be a real date` };
  }
  if (field.pattern && patternFails(field.pattern, text)) return { error: field.pattern_error || `${label} is not in the expected format` };
  return { value: text };
}

/** Checks a whole form. Only answers to questions that apply are kept; anything the form does not ask for is dropped. */
export function checkForm(fields: RuleField[], values: Record<string, unknown>, opts: { loose?: boolean; stripTags?: boolean; maxLength?: number; keepUnknown?: boolean } = {}): { data: Record<string, unknown>; problems: FieldProblem[] } {
  const data: Record<string, unknown> = {}, problems: FieldProblem[] = [], names = new Set(fields.map((f) => f.name));
  for (const f of applicableFields(fields, values)) {
    if (isLayoutType(f.field_type) || !f.name) continue;
    const r = checkAnswer(f, Object.prototype.hasOwnProperty.call(values, f.name) ? values[f.name] : undefined, opts);
    if (r.error) problems.push({ field: f.name, message: r.error }); else if (r.value !== undefined) data[f.name] = r.value;
  }
  if (opts.keepUnknown) {
    for (const [k, v] of Object.entries(values).slice(0, 100)) {
      if (names.has(k) || !/^[\w .-]{1,80}$/.test(k) || k === '__proto__' || (typeof v === 'object' && v !== null)) continue;
      const kept = typeof v === 'string' ? plainText(v, opts.stripTags !== false).slice(0, opts.maxLength ?? 5000) : v;
      if (kept !== '' && kept !== undefined && kept !== null) data[k] = kept;
    }
  }
  return { data, problems };
}

/** Responses a minute from one address when the form says nothing; with a human check there is more room. An hour or day limit only when the author set one: an empty box always meant "no limit", and a whole college or event can share one address. */
export const visitorLimit = (provider: string): number => (provider === 'none' ? 20 : 60);

// ---- settings --------------------------------------------------------------------------------
export type CaptchaSetup = { provider: string; trigger: 'always' | 'suspicious'; difficulty: 'easy' | 'medium' | 'hard'; ttl: number; site_key?: string; secret_variable?: string; score: number; label?: string; align?: string };
export const HOSTED_CAPTCHAS = ['turnstile', 'hcaptcha', 'recaptcha_v3'];

/** One answer to "which human check does this form use?". Forms saved with the old builder switch keep a check, now a real one. */
export function captchaSetup(settings: Record<string, unknown>): CaptchaSetup {
  const c = ((settings.security as Record<string, unknown> | undefined)?.captcha ?? {}) as Record<string, unknown>;
  let provider = typeof c.provider === 'string' ? c.provider : 'none';
  // The old "smart" box was only a tick box and never had keys: the invisible check takes its place.
  if (provider === 'none' && c.off !== true && settings.captcha_enabled === true) provider = settings.captcha_type === 'turnstile' ? 'proof_of_work' : 'smart_math';
  if (!['smart_math', 'proof_of_work', ...HOSTED_CAPTCHAS].includes(provider)) provider = 'none';
  const n = (v: unknown, low: number, high: number, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(Math.max(v, low), high) : d);
  return {
    provider, trigger: c.trigger === 'suspicious' ? 'suspicious' : 'always', difficulty: c.difficulty === 'easy' || c.difficulty === 'hard' ? c.difficulty : 'medium', ttl: n(c.ttl_seconds, 60, 3600, 600),
    site_key: typeof c.site_key === 'string' && c.site_key.trim() ? c.site_key.trim() : undefined, secret_variable: typeof c.secret_variable === 'string' && c.secret_variable ? c.secret_variable : undefined,
    score: n(c.score_threshold, 0, 1, 0.5), label: (c.label ?? settings.captcha_label) as string | undefined, align: (c.align ?? settings.captcha_align) as string | undefined,
  };
}

/** Where to go after sending. Only a web address or a page on the same site; never a script. */
export function safeRedirect(url: unknown): string | null {
  if (typeof url !== 'string' || !url.trim()) return null;
  const u = url.trim();
  // Browsers drop tabs and line breaks, which could turn a page on this site into another website.
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(u)) return null;
  if (/^\/(?![/\\])/.test(u)) return u;
  try { const x = new URL(u); return /^https?:$/.test(x.protocol) ? x.href : null; } catch { return null; }
}
export const safeLink = (url: unknown): string | null => { const u = safeRedirect(url); return u && !u.startsWith('/') ? u : null; };

export function privacyNotice(settings: Record<string, unknown>): { url: string | null; text: string } {
  const p = (settings.privacy ?? {}) as Record<string, unknown>;
  // The page of a visitor holds what publicForm() sent: { url, text }.
  const text = p.notice_text ?? p.text;
  return { url: safeLink(p.notice_url ?? p.url), text: typeof text === 'string' ? text.slice(0, 1000) : '' };
}

const PUBLIC_SETTINGS = ['submit_label', 'success_message', 'submit_action', 'error_message', 'description', 'build_mode', 'html_content', 'theme', 'banner', 'show_progress_bar', 'save_and_resume', 'confirm_before_leaving', 'require_auth', 'live_version'];

/** What a visitor's browser gets: the questions and the look. No mapping, notice addresses, limits, blocked addresses or names of secrets. */
export function publicForm(form: { id: string; name: string; slug: string; fields: unknown; settings: unknown; schema_mapping?: RuleMapping | null; brand?: FormBrand | null }): Record<string, unknown> {
  const s = (form.settings ?? {}) as Record<string, unknown>, out: Record<string, unknown> = {}, c = captchaSetup(s);
  for (const k of PUBLIC_SETTINGS) if (s[k] !== undefined) out[k] = s[k];
  out.redirect_url = s.submit_action === 'thank_you' ? null : safeRedirect(s.redirect_url);
  const own = (Array.isArray(form.fields) ? form.fields : []) as RuleField[], all = withConsentBox(own, s, form.schema_mapping ?? {}, form.brand), notice = privacyNotice(s);
  out.privacy = { ...notice, url: notice.url ?? safeLink(form.brand?.policy_url), ...(all.length > own.length ? { brand: form.brand!.name, policy: form.brand!.policy_text ?? '' } : {}) };
  out.captcha = { provider: c.provider, site_key: c.site_key, label: c.label, align: c.align, trigger: c.trigger };
  const fields = all.map((f) => { const { consent_service_id: _s, consent_service_ids: _t, ...rest } = f; return rest; });
  return { id: form.id, name: form.name, slug: form.slug, status: 'published', fields, settings: out };
}

// ---- where answers go ------------------------------------------------------------------------
export function mapAnswer(raw: unknown, m: { transform?: string; type_cast?: string }): unknown {
  let v = Array.isArray(raw) ? raw.join(', ') : raw;
  if (typeof v === 'string') { if (m.transform === 'trim') v = v.trim(); else if (m.transform === 'lowercase') v = v.toLowerCase(); else if (m.transform === 'uppercase') v = v.toUpperCase(); }
  if (v === null || v === undefined || v === '') return v;
  switch (m.type_cast) {
    case 'string': return String(v);
    case 'number': return Number.isNaN(Number(v)) ? v : Number(v);
    case 'boolean': return typeof v === 'boolean' ? v : !['false', '0', 'off', 'no'].includes(String(v).toLowerCase());
    case 'date': { const d = new Date(String(v)); return Number.isNaN(d.getTime()) ? v : d.toISOString().slice(0, 10); }
    default: return v;
  }
}

const byType = (fields: RuleField[], type: string, words: RegExp) => fields.find((f) => f.field_type === type)?.name ?? fields.find((f) => !['email', 'phone', 'consent', 'checkbox', 'file'].includes(f.field_type) && words.test(`${f.name} ${f.label}`.toLowerCase()))?.name;
export const emailField = (fields: RuleField[], m: RuleMapping): string | undefined => m.customer_email_field || byType(fields, 'email', /\be-?mail\b|email/);
export const mobileField = (fields: RuleField[], m: RuleMapping): string | undefined => m.customer_mobile_field || byType(fields, 'phone', /mobile|phone/);
const CONSENT_COLUMNS: Record<string, string> = { consent_email: 'email', consent_sms: 'sms', consent_whatsapp: 'whatsapp', consent_web_push: 'web_push' };

/** Every tick that is a permission, with the exact text the visitor saw. Boxes mapped to a consent column count too. */
export function consentsOf(fields: RuleField[], data: Record<string, unknown>, mapping: RuleMapping, noticeUrl: string | null): ConsentGiven[] {
  return fields.filter((f) => f.name in data && !isLayoutType(f.field_type)).flatMap((f) => {
    const mapped = (mapping.field_mappings ?? []).filter((m) => m.form_field === f.name && CONSENT_COLUMNS[m.schema_field]).map((m) => CONSENT_COLUMNS[m.schema_field]);
    if (f.field_type !== 'consent' && !mapped.length) return [];
    const channels = [...new Set([...(f.consent_channels ?? []), ...mapped])];
    const purpose = f.consent_purpose === 'marketing' || f.consent_purpose === 'transactional' ? f.consent_purpose : mapped.length || channels.length ? 'marketing' : null;
    return [{ field: f.name, purpose, channels, text: (f.name === CONSENT_BOX ? `${f.placeholder}\n\n${f.help_text}` : f.placeholder || f.label || '').slice(0, 2000), version: f.consent_version ?? 1, given: !isEmpty(data[f.name]) && !['false', 'no', '0', 'off'].includes(String(data[f.name]).toLowerCase()), ...(noticeUrl ? { notice_url: noticeUrl } : {}), ...(f.consent_service_id ? { service_id: f.consent_service_id } : {}), ...(f.consent_service_ids?.length ? { service_ids: f.consent_service_ids } : {}) }];
  });
}

/** Everything this form asks permission for: names, words, channels, subscriptions, policy link. The same text = the same permission. */
export function permissionsShown(asked: RuleField[], mapping: RuleMapping, noticeUrl: string | null): { names: string[]; key: string } {
  const all = consentsOf(asked, Object.fromEntries(asked.map((f) => [f.name, true])), mapping, noticeUrl);
  // The box takes its number from each new version of the form, also when its words stay the same.
  return { names: all.map((c) => c.field), key: JSON.stringify(all.map((c) => [c.field, c.purpose, c.channels, c.text, c.notice_url ?? '', c.service_id ?? '', c.service_ids ?? [], c.field === CONSENT_BOX ? 0 : c.version])) };
}

// ---- the consent box that Marbee adds above the button ----------------------------------------
export type FormBrand = { name: string; policy_text?: string | null; policy_url?: string | null; services?: Array<{ id: string; name: string }> };
export type ConsentBox = { enabled?: boolean; channels?: string[]; text?: string; service_ids?: string[] };
/** Key of the box. It is never a question of the form itself. */
export const CONSENT_BOX = 'mb_message_consent';
export const CONSENT_TEXT = 'I authorise {brand} to send me offers and updates by {channels}.';
export const BOX_CHANNELS: Array<[string, string]> = [['email', 'email'], ['sms', 'SMS'], ['whatsapp', 'WhatsApp'], ['rcs', 'RCS'], ['web_push', 'notifications']];
const listed = (x: string[]): string => (x.length < 2 ? x.join('') : `${x.slice(0, -1).join(', ')} and ${x[x.length - 1]}`);

/** A form in HTML has the box when its code holds both the input and Marbee's words. With other words the saved proof would be wrong. */
export const htmlHasBox = (settings: Record<string, unknown>): boolean => { const h = String(settings.html_content ?? ''); return new RegExp(`name=["']?${CONSENT_BOX}\\b`).test(h) && /\{\{consent_text\}\}/.test(h); };

/** What the box can be about: a channel needs the email address or phone number that this form asks for. */
export function consentBox(fields: RuleField[], settings: Record<string, unknown>, mapping: RuleMapping): { on: boolean; possible: string[]; channels: string[]; own: boolean } {
  const box = (settings.consent_box ?? {}) as ConsentBox, mail = emailField(fields, mapping), phone = mobileField(fields, mapping);
  const possible = [...(mail ? ['email'] : []), ...(phone ? ['sms', 'whatsapp', 'rcs'] : []), ...(mail || phone ? ['web_push'] : [])];
  const usual = [...(mail ? ['email'] : []), ...(phone ? ['sms', 'whatsapp'] : []), ...(mail && phone ? ['web_push'] : [])];
  const channels = Array.isArray(box.channels) ? possible.filter((c) => box.channels!.includes(c)) : usual;
  // The author made such a box already: do not ask twice, unless told so.
  const own = fields.some((f) => (f.field_type === 'consent' && f.consent_purpose === 'marketing') || (mapping.field_mappings ?? []).some((m) => m.form_field === f.name && CONSENT_COLUMNS[m.schema_field]));
  return { on: (settings.build_mode !== 'html' || htmlHasBox(settings)) && channels.length > 0 && (box.enabled ?? !own), possible, channels, own };
}

const channelNames = (channels: string[]): string => listed(BOX_CHANNELS.filter(([c]) => channels.includes(c)).map(([, l]) => l));
/** The one short line next to the box. */
export function consentBoxText(settings: Record<string, unknown>, channels: string[], brand: FormBrand): string {
  const box = (settings.consent_box ?? {}) as ConsentBox;
  return (typeof box.text === 'string' && box.text.trim() ? box.text.trim() : CONSENT_TEXT).slice(0, 1000)
    .replace(/\{brand\}/gi, () => brand.name).replace(/\{channels\}/gi, () => channelNames(channels));
}
/** The full statement, behind "Read more". It is kept with the consent, after the short line. */
export function consentBoxDetails(settings: Record<string, unknown>, channels: string[], brand: FormBrand): string {
  const ids = ((settings.consent_box ?? {}) as ConsentBox).service_ids, names = (brand.services ?? []).filter((s) => ids?.includes(s.id)).map((s) => s.name);
  return `By ticking this box, you authorise ${brand.name} to send you promotional and informational messages by ${channelNames(channels)}.${names.length ? ` This includes: ${listed(names)}.` : ''} You can withdraw this permission at any time.`;
}

/** The questions of a form plus the box, when it is on. The server and the page build it with this same code. */
export function withConsentBox(fields: RuleField[], settings: Record<string, unknown>, mapping: RuleMapping, brand?: FormBrand | null): RuleField[] {
  const rest = fields.filter((f) => f.name !== CONSENT_BOX), b = brand?.name ? consentBox(rest, settings, mapping) : null;
  if (!b?.on) return rest;
  return [...rest, { id: CONSENT_BOX, name: CONSENT_BOX, label: 'Permission for messages', field_type: 'consent', required: false, sort_order: 100_000, width: 'full', placeholder: consentBoxText(settings, b.channels, brand!), help_text: consentBoxDetails(settings, b.channels, brand!),
    consent_purpose: 'marketing', consent_channels: b.channels, consent_service_ids: ((settings.consent_box as ConsentBox | undefined)?.service_ids ?? []).filter((x) => brand!.services?.some((s) => s.id === x)), consent_version: Number(settings.live_version) || 1 } as RuleField];
}

/** One way to write a phone number, so the same number typed with spaces is the same person. */
export function phoneKey(v: string): string {
  const digits = v.replace(/\D/g, '');
  return digits.length < 7 ? v.trim() : v.trim().startsWith('+') ? `+${digits}` : digits.startsWith('00') ? `+${digits.slice(2)}` : digits;
}

/** Customer details, the brand's own table row and the lead, from checked answers. */
export function destinations(fields: RuleField[], data: Record<string, unknown>, mapping: RuleMapping, settings: Record<string, unknown>, consents: ConsentGiven[]) {
  const target = mapping.storage_target || (mapping.target_schema_slug ? 'schema' : 'customer'), maps = mapping.field_mappings ?? [];
  const from: Record<string, string> = {};     // customer column -> the field it came from
  const customer: Record<string, unknown> = {};
  const put = (col: string, field: string | undefined, value?: unknown) => { const v = value ?? (field ? data[field] : undefined); if (field && v !== undefined && v !== null && v !== '' && typeof v !== 'object') { customer[col] = v; from[col] = field; } };
  const eField = emailField(fields, mapping), mField = mobileField(fields, mapping);
  put('email', eField, eField && data[eField] ? String(data[eField]).trim().toLowerCase() : undefined);
  put('mobile', mField, mField && data[mField] ? phoneKey(String(data[mField])) : undefined);
  if (target === 'customer') {
    for (const m of maps) if (!['email', 'mobile'].includes(m.schema_field) && !CONSENT_COLUMNS[m.schema_field] && data[m.form_field] !== undefined) put(m.schema_field, m.form_field, mapAnswer(data[m.form_field], m));
    if (!customer.first_name) put('first_name', ['first_name', 'name', 'full_name'].find((k) => data[k]));
  }
  const record: Record<string, unknown> = {};
  if (target === 'schema') for (const m of maps) if (data[m.form_field] !== undefined) record[m.schema_field] = mapAnswer(data[m.form_field], m);

  const nameField = ['name', 'full_name', 'your_name'].find((k) => data[k]) ?? fields.find((f) => ['text'].includes(f.field_type) && /^(full |your )?name$/i.test(f.label.trim()) && data[f.name])?.name;
  const first = data.first_name ?? customer.first_name, last = data.last_name ?? customer.last_name;
  const companyField = fields.find((f) => ['text', 'select'].includes(f.field_type) && /\b(company|organi[sz]ation|business)\b/i.test(`${f.name.replace(/_/g, ' ')} ${f.label}`) && data[f.name])?.name;
  const wanted = (settings.lead as { enabled?: boolean } | undefined)?.enabled;
  const lead = {
    // Without a choice in the settings: a response with an email or phone number is a lead, an anonymous survey is not.
    enabled: wanted ?? Boolean(customer.email || customer.mobile),
    name: [first, last].filter(Boolean).join(' ') || (nameField ? String(data[nameField]) : undefined), email: customer.email, phone: customer.mobile, company: companyField ? String(data[companyField]) : undefined,
    marketing_ok: consents.some((c) => c.given && c.purpose === 'marketing'),
  };
  const leadFrom: Record<string, Array<string | undefined>> = { name: ['first_name', 'last_name', nameField, from.first_name, from.last_name], email: [eField], phone: [mField], company: [companyField] };
  // A permission and an audience belong to a customer, so these need the profile as well.
  const needed = consents.some((c) => c.given && c.field === CONSENT_BOX) || Boolean((settings.audiences as { ids?: string[] } | undefined)?.ids?.length);
  return { customer: target === 'customer' || mapping.upsert_customer || needed ? customer : null, from, own_table: target === 'schema' && mapping.target_schema_slug ? { slug: mapping.target_schema_slug, record } : null, lead, leadFrom };
}

// ---- files -----------------------------------------------------------------------------------
export const FILE_KINDS: Record<string, { label: string; mimes: string[]; exts: string[] }> = {
  image: { label: 'Images (JPG, PNG, WebP, GIF)', mimes: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'], exts: ['jpg', 'jpeg', 'png', 'webp', 'gif'] },
  pdf: { label: 'PDF', mimes: ['application/pdf'], exts: ['pdf'] },
  document: { label: 'Word (DOCX)', mimes: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'], exts: ['docx'] },
  spreadsheet: { label: 'Excel (XLSX), CSV', mimes: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'text/csv'], exts: ['xlsx', 'csv'] },
};
export const MAX_FILE_MB = 10;

/** The real type, from the first bytes and the name. NULL when it is not allowed or pretends to be something else. */
export function fileType(name: string, bytes: Uint8Array, accept: string[] | undefined): { mime: string; ext: string } | null {
  const ext = (/\.([a-z0-9]{1,5})$/i.exec(name)?.[1] ?? '').toLowerCase();
  const kinds = (accept?.length ? accept : ['image', 'pdf']).map((k) => FILE_KINDS[k]).filter(Boolean);
  if (!kinds.some((k) => k.exts.includes(ext))) return null;
  const starts = (...b: number[]) => b.every((x, i) => bytes[i] === x), ascii = (from: number, s: string) => [...s].every((ch, i) => bytes[from + i] === ch.charCodeAt(0));
  if ((ext === 'jpg' || ext === 'jpeg') && starts(0xff, 0xd8, 0xff)) return { mime: 'image/jpeg', ext: 'jpg' };
  if (ext === 'png' && starts(0x89, 0x50, 0x4e, 0x47)) return { mime: 'image/png', ext };
  if (ext === 'gif' && ascii(0, 'GIF8')) return { mime: 'image/gif', ext };
  if (ext === 'webp' && ascii(0, 'RIFF') && ascii(8, 'WEBP')) return { mime: 'image/webp', ext };
  if (ext === 'pdf' && ascii(0, '%PDF-')) return { mime: 'application/pdf', ext };
  if ((ext === 'docx' || ext === 'xlsx') && starts(0x50, 0x4b, 0x03, 0x04)) return { mime: (ext === 'docx' ? FILE_KINDS.document : FILE_KINDS.spreadsheet).mimes[0], ext };
  if (ext === 'csv' && !bytes.subarray(0, 4096).includes(0) && !ascii(0, 'MZ')) return { mime: 'text/csv', ext };
  return null;
}

// ---- proof of work (the invisible check) -----------------------------------------------------
export function zeroBits(bytes: Uint8Array): number {
  let n = 0;
  for (const b of bytes) { if (b === 0) { n += 8; continue; } return n + Math.clz32(b) - 24; }
  return n;
}

// ---- small lists -----------------------------------------------------------------------------
const THROWAWAY = new Set(['mailinator.com', 'guerrillamail.com', '10minutemail.com', 'tempmail.com', 'throwawaymail.com', 'yopmail.com', 'trashmail.com', 'sharklasers.com', 'getnada.com', 'temp-mail.org', 'fakeinbox.com', 'dispostable.com']);
export const isThrowawayEmail = (email: string): boolean => THROWAWAY.has((email.split('@')[1] ?? '').toLowerCase().trim());

export function hostAllowed(origin: string | null | undefined, allowed: string[]): boolean {
  if (!origin) return false;
  let host: string;
  try { host = new URL(origin).hostname.toLowerCase(); } catch { return false; }
  return allowed.some((entry) => {
    const e = entry.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/[/:].*$/, '');
    return e.startsWith('*.') ? host === e.slice(2) || host.endsWith(e.slice(1)) : e !== '' && host === e;
  });
}
