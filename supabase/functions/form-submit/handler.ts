// The only public door to forms (D-091). Four actions, all POST:
//   open       the questions and the look of a published form, a signed token for one response, and the human check if any
//   challenge  a new human check for the same opened form
//   upload     one file (multipart), kept private until the form is sent
//   submit     one response
// The link or the body only finds the form; workspace, environment and every rule come from the stored row.
// Everything from outside (database, storage, network, clock) comes in through Deps, so the tests run this same code.
import {
  captchaSetup, checkForm, CONSENT_BOX, consentsOf, destinations, fileType, findAttacks, hostAllowed, HOSTED_CAPTCHAS, isThrowawayEmail, isLayoutType, MAX_FILE_MB, plainText, privacyNotice, publicForm, safeLink, safeRedirect, withConsentBox, zeroBits, permissionsShown, visitorLimits,
  type CaptchaSetup, type FormBrand, type RuleField, type RuleMapping,
} from '../_shared/form-rules.ts';

type Row = Record<string, unknown>;
export type FormRow = { id: string; tenant_id: string; environment: string; name: string; slug: string; status: string; fields: RuleField[]; schema_mapping: RuleMapping | null; settings: Row | null; tenant_active: boolean; full: boolean; brand?: FormBrand | null };
export type Deps = {
  rpc: (name: string, args: Row) => Promise<{ data: unknown; error: { message: string } | null }>;
  /** Plain value of a workspace variable; null when missing or not readable. */
  variable: (tenantId: string, environment: string, name: string) => Promise<{ kind: string; plaintext: string } | null>;
  encrypt: (data: Row, fields: string[], key: string) => Promise<Row>;
  store: { put: (path: string, bytes: Uint8Array, mime: string) => Promise<string | null>; remove: (paths: string[]) => Promise<string | null> };
  /** Is the caller signed in and a member of this workspace? */
  isMember: (req: Request, tenantId: string) => Promise<boolean>;
  secret: string;
  fetch: typeof fetch;
  now: () => number;
  /** Work that may finish after the answer. */
  later: (p: Promise<unknown>) => void;
};

const MAX_BODY = 300 * 1024;
const HEADERS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
/** code tells the page what to do; error is a sentence for the visitor. */
const reply = (body: Row, status = 200) => new Response(JSON.stringify(body), { status, headers: HEADERS });
const refuse = (code: string, error: string, status: number, more: Row = {}) => reply({ code, error, ...more }, status);

// ---- signing
const utf8 = new TextEncoder();
const b64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const toHex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
async function hmac(secret: string, text: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', utf8.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, utf8.encode(text)));
}
const same = (a: string, b: string) => { let d = a.length ^ b.length; for (let i = 0; i < a.length; i += 1) d |= a.charCodeAt(i) ^ b.charCodeAt(i % (b.length || 1)); return d === 0; };
export async function sign(secret: string, payload: Row): Promise<string> { const body = b64url(utf8.encode(JSON.stringify(payload))); return `${body}.${b64url(await hmac(secret, body))}`; }
export async function unsign(secret: string, token: unknown): Promise<Row | null> {
  if (typeof token !== 'string' || token.length > 2000) return null;
  const [body, mark] = token.split('.');
  if (!body || !mark || !same(mark, b64url(await hmac(secret, body)))) return null;
  try { return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(body.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)))) as Row; } catch { return null; }
}

// ---- the human check
const LEVELS = { easy: { max: 9, bits: 12 }, medium: { max: 20, bits: 15 }, hard: { max: 60, bits: 17 } };
const pick = (n: number) => crypto.getRandomValues(new Uint32Array(1))[0] % n;

/** The token carries a code of the answer, never the answer. `fallback` marks a check the server itself chose instead of the hosted one. */
export async function newChallenge(d: Pick<Deps, 'secret' | 'now'>, formId: string, c: CaptchaSetup, kind: 'smart_math' | 'proof_of_work', fallback = false): Promise<Row> {
  const n = toHex(crypto.getRandomValues(new Uint8Array(16))), e = d.now() + c.ttl * 1000, level = LEVELS[c.difficulty];
  if (kind === 'proof_of_work') return { provider: kind, challenge: n, bits: level.bits, token: await sign(d.secret, { t: 'pow', f: formId, n, e, b: level.bits, ...(fallback ? { fb: 1 } : {}) }), ...(fallback ? { fallback: true } : {}) };
  const a = 2 + pick(level.max - 1), b = 1 + pick(level.max), minus = c.difficulty !== 'easy' && pick(2) === 1;
  const [x, y] = minus && b > a ? [b, a] : [a, b], answer = minus ? x - y : x + y;
  return { provider: kind, question: `What is ${x} ${minus ? 'minus' : 'plus'} ${y}?`, token: await sign(d.secret, { t: 'math', f: formId, n, e, h: toHex(await hmac(d.secret, `answer:${n}:${answer}`)) }) };
}

const VERIFY: Record<string, string> = { turnstile: 'https://challenges.cloudflare.com/turnstile/v0/siteverify', hcaptcha: 'https://api.hcaptcha.com/siteverify', recaptcha_v3: 'https://www.google.com/recaptcha/api/siteverify' };
type Verdict = { ok: true } | { ok: false; why: 'visitor' | 'expired' | 'setup' | 'down' };
async function askProvider(d: Deps, provider: string, token: string, secret: string, ip: string, score: number): Promise<Verdict> {
  try {
    const body = new URLSearchParams({ secret, response: token.slice(0, 4096) });
    if (ip !== 'unknown') body.set('remoteip', ip);
    const res = await d.fetch(VERIFY[provider], { method: 'POST', body, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(6000) });
    if (res.status >= 500) return { ok: false, why: 'down' };
    const r = await res.json() as { success?: boolean; score?: number; 'error-codes'?: string[] };
    const codes = r['error-codes'] ?? [];
    if (r.success) return provider === 'recaptcha_v3' && (r.score ?? 0) < score ? { ok: false, why: 'visitor' } : { ok: true };
    // Only a wrong key of ours. Anything a visitor could cause with an odd token (another website's key, a broken request) stays theirs.
    if (codes.some((x) => x === 'missing-input-secret' || x === 'invalid-input-secret')) return { ok: false, why: 'setup' };
    if (codes.some((x) => /sitekey|bad-request/.test(x))) console.error('hosted captcha refused', provider, codes.slice(0, 3));
    if (codes.includes('internal-error')) return { ok: false, why: 'down' };
    return { ok: false, why: codes.some((x) => /timeout|duplicate|expired|already-seen/.test(x)) ? 'expired' : 'visitor' };
  } catch { return { ok: false, why: 'down' }; }
}

/** Cloudflare (in front of Supabase) sets the first; the caller controls only the LEFT of the second, so take its last entry. */
export function visitorIp(h: Headers): string {
  const cf = h.get('cf-connecting-ip')?.trim();
  if (cf && /^[0-9a-f.:]{3,45}$/i.test(cf)) return cf;
  const last = h.get('x-forwarded-for')?.split(',').pop()?.trim() ?? '';
  return /^[0-9a-f.:]{3,45}$/i.test(last) ? last : 'unknown';
}

const recent = new Map<string, { at: number; n: number }>();
function tooMany(key: string, max: number, now: number): boolean {
  const w = recent.get(key);
  if (!w || now - w.at > 60_000) { if (recent.size > 10_000) recent.clear(); recent.set(key, { at: now, n: 1 }); return false; }
  w.n += 1; return w.n > max;
}

const num = (v: unknown, low: number, high: number, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(Math.max(v, low), high) : d);
const DAY = 86_400_000;

/** The body, or null as soon as it is longer than allowed. */
async function readUpTo(req: Request, max: number): Promise<Uint8Array | null> {
  const parts: Uint8Array[] = [], reader = req.body?.getReader();
  let n = 0;
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > max) { await reader.cancel().catch(() => {}); return null; }
    parts.push(value);
  }
  const all = new Uint8Array(n);
  let at = 0;
  for (const x of parts) { all.set(x, at); at += x.length; }
  return all;
}

export function createFormHandler(d: Deps) {
  const call = async <T>(name: string, args: Row): Promise<T> => { const { data, error } = await d.rpc(name, args); if (error) throw new Error(`${name}: ${error.message}`); return data as T; };
  const secretOf = async (f: FormRow, c: CaptchaSetup) => (c.secret_variable ? (await d.variable(f.tenant_id, f.environment, c.secret_variable))?.plaintext ?? null : null);

  /** Why this form takes no responses now, or null. */
  function closed(f: FormRow): Response | null {
    const s = f.settings ?? {}, now = d.now(), text = typeof s.closed_message === 'string' && s.closed_message ? s.closed_message : 'This form no longer accepts responses.';
    if (f.status !== 'published') return refuse('draft', 'This form is not published yet.', 403);
    if (!f.tenant_active) return refuse('unavailable', 'This form is not available at the moment.', 403);
    if (s.accepting_responses === false) return refuse('closed', text, 403);
    if (s.opens_at && now < Date.parse(String(s.opens_at))) return refuse('not_open', 'This form is not open yet.', 403, { opens_at: s.opens_at });
    if (s.closes_at && now > Date.parse(String(s.closes_at))) return refuse('expired', text, 403);
    if (f.full) return refuse('full', text, 403);
    return null;
  }

  async function findForm(b: Row): Promise<FormRow | Response> {
    const ref: Row = {};
    for (const k of ['form_id', 'tenant_id', 'slug', 'environment']) if (typeof b[k] === 'string' && (b[k] as string).length <= 200) ref[k] = b[k];
    const f = await call<FormRow | null>('form_find', { p_ref: ref });
    if (!f) return refuse('not_found', 'We could not find this form. Please check the link.', 404);
    f.fields = Array.isArray(f.fields) ? f.fields : []; f.settings = f.settings ?? {}; f.schema_mapping = f.schema_mapping ?? {};
    return f;
  }

  const ipCodeOf = async (ip: string) => (ip === 'unknown' ? ip : toHex(await hmac(d.secret, `ip:${ip}`)).slice(0, 32));
  const policyOf = (f: FormRow) => privacyNotice(f.settings!).url ?? safeLink(f.brand?.policy_url);
  const permissionsOf = (f: FormRow) => permissionsShown(withConsentBox(f.fields, f.settings!, f.schema_mapping!, f.brand), f.schema_mapping!, policyOf(f));
  const permissionCode = async (f: FormRow) => toHex(await hmac(d.secret, `permission:${f.id}:${permissionsOf(f).key}`)).slice(0, 32);
  /** c: which permission text the page shows. Whoever renews a token without showing the form again passes the old one on. */
  const openToken = async (f: FormRow, c?: string) => sign(d.secret, { t: 'open', f: f.id, n: toHex(crypto.getRandomValues(new Uint8Array(16))), i: d.now(), c: c ?? await permissionCode(f) });

  /** The check to show, or null. A hosted check without its two keys is replaced by the invisible one, so the form still works and is still guarded. */
  async function challengeFor(f: FormRow, c: CaptchaSetup): Promise<Row | null> {
    if (c.provider === 'none') return null;
    if (HOSTED_CAPTCHAS.includes(c.provider)) {
      if (c.site_key && await secretOf(f, c)) return { provider: c.provider, site_key: c.site_key };
      return newChallenge(d, f.id, c, 'proof_of_work', true);
    }
    return newChallenge(d, f.id, c, c.provider as 'smart_math');
  }

  function embedRefused(f: FormRow, b: Row): Response | null {
    const s = f.settings!, bot = ((s.security as Row | undefined)?.bot ?? {}) as Row, allowed = (Array.isArray(s.allowed_domains) ? s.allowed_domains : []).map(String).filter(Boolean);
    // The page around the form; empty when somebody opens the form's own link.
    return bot.enforce_origin && allowed.length && b.embedded_in && !hostAllowed(String(b.embedded_in), allowed) ? refuse('origin', 'This form cannot be used on this website.', 403) : null;
  }

  async function open(req: Request, b: Row, ip: string): Promise<Response> {
    if (tooMany(`open:${ip}`, 300, d.now())) return refuse('limit', 'Too many requests. Please wait a minute.', 429);
    const f = await findForm(b);
    if (f instanceof Response) return f;
    const no = closed(f) ?? embedRefused(f, b);
    if (no) return no;
    if (f.settings!.require_auth === true && !await d.isMember(req, f.tenant_id)) return refuse('sign_in', 'Please sign in to Marbee to answer this form.', 401);
    const c = captchaSetup(f.settings!);
    return reply({ form: publicForm(f), token: await openToken(f), challenge: c.trigger === 'always' ? await challengeFor(f, c) : null });
  }

  /** The signed token of this opened form, or the answer to give. */
  async function readToken(f: FormRow, token: unknown, maxAge: number): Promise<{ n: string; i: number; c: string } | Response> {
    const t = await unsign(d.secret, token), mine = t?.t === 'open' && t.f === f.id, c = mine ? String(t!.c ?? '') : '';
    if (!t || !mine || d.now() - Number(t.i) > maxAge) return refuse('session', 'This page was open for a long time. Your answers are still here: please send the form again.', 419, { token: await openToken(f, c) });
    return { n: String(t.n), i: Number(t.i), c };
  }

  async function upload(req: Request, ip: string): Promise<Response> {
    const size = Number(req.headers.get('content-length') ?? 0), limit = MAX_FILE_MB * 1024 * 1024;
    if (size > limit + 20_000) return refuse('file', `A file can be at most ${MAX_FILE_MB} MB.`, 413);
    if (tooMany(`up:${ip}`, 60, d.now())) return refuse('limit', 'Too many files at once. Please wait a minute.', 429);
    // Counted while it arrives: the size a sender claims proves nothing.
    const all = await readUpTo(req, limit + 20_000);
    if (!all) return refuse('file', `A file can be at most ${MAX_FILE_MB} MB.`, 413);
    const body = await new Response(all, { headers: { 'content-type': req.headers.get('content-type') ?? '' } }).formData().catch(() => null), file = body?.get('file');
    if (!body || !file || typeof file === 'string') return refuse('file', 'No file arrived. Please try again.', 400);
    const f = await findForm({ form_id: body.get('form_id') });
    if (f instanceof Response) return f;
    const no = closed(f) ?? embedRefused(f, { embedded_in: body.get('embedded_in') });
    if (no) return no;
    if (f.settings!.require_auth === true && !await d.isMember(req, f.tenant_id)) return refuse('sign_in', 'Please sign in to Marbee to answer this form.', 401);
    const t = await readToken(f, body.get('token'), DAY);
    if (t instanceof Response) return t;
    const field = f.fields.find((x) => x.field_type === 'file' && x.name === body.get('field'));
    if (!field) return refuse('file', 'This form does not ask for this file.', 400);
    const maxMb = Math.min(field.max_size_mb ?? 5, MAX_FILE_MB);
    if (file.size > maxMb * 1024 * 1024) return refuse('file', `This file is too big. At most ${maxMb} MB.`, 413);
    if (file.size === 0) return refuse('file', 'This file is empty.', 400);
    // Files cost storage before anything is sent: a limit per opened form and per form.
    if (tooMany(`upt:${t.n}`, (field.max_files ?? 1) + 10, d.now()) || tooMany(`upf:${f.id}`, 200, d.now())) return refuse('limit', 'Too many files. Please wait a minute.', 429);
    const bytes = new Uint8Array(await file.arrayBuffer()), name = plainText(file.name.replace(/[\\/:*?"<>|]/g, '_'), true).slice(-150) || 'file', type = fileType(name, bytes, field.accept);
    if (!type) return refuse('file', 'This type of file is not allowed here.', 415);
    const id = crypto.randomUUID(), path = `${f.tenant_id}/${f.id}/${id}.${type.ext}`;
    // Written down first: a file that is stored but not in the list could never be found and removed.
    const listed = await call<string | null>('form_file_add', { p: { id, form_id: f.id, field_name: field.name, file_name: name, mime: type.mime, size_bytes: bytes.length, path, token_key: t.n, ip: await ipCodeOf(ip) } });
    if (!listed) return refuse('limit', 'Too many files. Please try again later.', 429);
    const failed = await d.store.put(path, bytes, type.mime);
    if (failed) { console.error('form upload failed', failed); return refuse('server', 'The file could not be saved. Please try again.', 503); }
    d.later(sweep());
    return reply({ file: { id, name, size: bytes.length } });
  }

  /** Removes stored files nobody needs any more. */
  async function sweep(): Promise<void> {
    for (let i = 0; i < 20; i += 1) {
      const paths = await call<string[] | null>('form_files_expired', { p_limit: 50 });
      if (!paths?.length || await d.store.remove(paths)) return;
      await call('form_files_forget', { p_paths: paths });
      if (paths.length < 50) return;
    }
  }

  async function submit(req: Request, b: Row, ip: string): Promise<Response> {
    const f = await findForm(b);
    if (f instanceof Response) return f;
    const s = f.settings!, security = (s.security ?? {}) as Row, bot = (security.bot ?? {}) as Row, input = (security.input ?? {}) as Row, c = captchaSetup(s);
    const raw = b.data;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return refuse('data', 'The answers did not arrive. Please try again.', 400);
    const values = { ...(raw as Row) };
    const said = typeof s.success_message === 'string' && s.success_message ? s.success_message : null;
    // Everybody reads the same on a form with one response per person, so nobody can find out who answered.
    const thanks = s.allow_multiple_submissions === false ? `${said ?? 'Thank you! Your response has been received.'} Only the first response of each person counts.` : said;
    const done = (id: string) => { d.later(sweep()); return reply({ ok: true, submissionId: id, message: thanks, redirect: s.submit_action === 'thank_you' ? null : safeRedirect(s.redirect_url) }); };

    // Sent before, but the answer got lost on the way: say yes again, even when the form has closed since.
    const seen = await unsign(d.secret, b.token);
    if (seen?.t === 'open' && seen.f === f.id) { const id = await call<string | null>('form_token_used', { p_form_id: f.id, p_token: String(seen.n) }); if (id) return done(id); }

    const no = closed(f);
    if (no) return no;
    const ipCode = await ipCodeOf(ip), usual = visitorLimits(c.provider);
    const tries = await call<{ id?: string; limited: string | null; hour?: number }>('form_attempt', {
      p_form_id: f.id, p_ip: ipCode, p_minute: num(bot.rate_limit_per_minute, 0, 1000, usual.minute), p_hour: num(bot.rate_limit_per_hour, 0, 100000, usual.hour), p_day: num(bot.rate_limit_per_day, 0, 1000000, 0), p_form_minute: num(bot.form_limit_per_minute, 0, 100000, 600),
    });
    const note = async (result: string, flagged: unknown = null) => { if (tries.id) await call('form_attempt_result', { p_id: tries.id, p_result: result, p_flagged: flagged }); };
    const stop = async (code: string, error: string, status: number, more: Row = {}) => { await note(code); return refuse(code, error, status, more); };
    if (tries.limited) return refuse('limit', tries.limited === 'form' ? 'Many people are answering right now. Please try again in a minute.' : `Too many responses from your network. Please try again ${tries.limited === 'minute' ? 'in a minute' : tries.limited === 'hour' ? 'in an hour' : 'tomorrow'}.`, 429);
    if (ip !== 'unknown' && Array.isArray(bot.blocked_ips) && bot.blocked_ips.includes(ip)) return stop('blocked', 'This response cannot be accepted.', 403);
    const foreign = embedRefused(f, b);
    if (foreign) { await note('origin'); return foreign; }
    if (s.require_auth === true && !await d.isMember(req, f.tenant_id)) return stop('sign_in', 'Please sign in to Marbee to answer this form.', 401);

    const t = await readToken(f, b.token, num(bot.max_fill_seconds, 60, 7 * 86400, 86400) * 1000);
    if (t instanceof Response) { await note('session'); return t; }

    // A robot filled the field that people cannot see: it hears "thank you", nothing is kept.
    const trap = typeof bot.honeypot_field === 'string' && bot.honeypot_field ? bot.honeypot_field : 'mb_contact_pref';
    if (bot.honeypot_enabled !== false && !f.fields.some((x) => x.name === trap) && String(values[trap] ?? b[trap] ?? '').trim() !== '') { await note('robot'); return reply({ ok: true, submissionId: crypto.randomUUID(), message: s.success_message ?? null, redirect: null }); }
    delete values[trap];
    const wait = num(bot.min_fill_seconds, 0, 60, 1) * 1000 - (d.now() - t.i);
    if (wait > 0) return stop('too_fast', 'That was very quick. Please try again in a moment.', 425, { wait });

    // ---- the answers
    const loose = s.build_mode === 'html';
    const asked = withConsentBox(f.fields, s, f.schema_mapping!, f.brand);
    const checked = checkForm(asked, values, { loose, stripTags: input.sanitize_html !== false, maxLength: num(input.max_field_length, 1, 50000, 5000), keepUnknown: input.strict_field_whitelist === false });
    const data = checked.data, mapping = f.schema_mapping!, given = consentsOf(asked, data, mapping, policyOf(f)), sameText = same(t.c, await permissionCode(f));
    if (!sameText) {
      // The author changed what is asked while this page was open. A tick counts only for the words that were on the page.
      const { names } = permissionsOf(f);
      if (given.some((x) => x.given) || checked.problems.some((p) => names.includes(p.field))) return stop('consent_changed', 'The permission text of this form has just changed. Please read it and choose again. Your other answers are still here.', 409,
        { form: publicForm(f), token: await sign(d.secret, { t: 'open', f: f.id, n: t.n, i: t.i, c: await permissionCode(f) }), ask: names });
    }
    const consents = sameText ? given : [];   // nothing was ticked: do not keep a text that was not on the page
    if (checked.problems.length) { await note('answers'); return refuse('answers', checked.problems[0].message, 422, { problems: checked.problems }); }
    delete data[CONSENT_BOX];   // kept with its text under "consents", not as an answer
    if (!Object.values(data).some((v) => v !== false && v !== '')) return stop('answers', 'Please fill in the form first.', 422);
    const attacks = input.injection_scan === 'off' ? [] : findAttacks(values);
    if (attacks.length && input.injection_scan === 'block') { await note('attack', attacks); return refuse('attack', 'Some of your answers contain text that is not allowed here.', 400); }
    if (bot.block_disposable_email && f.fields.some((x) => x.field_type === 'email' && isThrowawayEmail(String(data[x.name] ?? '')))) return stop('throwaway', 'Please use an email address that you keep.', 422);

    // ---- the human check
    if (c.provider !== 'none' && (c.trigger === 'always' || b.captcha_token || (tries.hour ?? 0) > 3 || attacks.length > 0)) {
      const again = async (code: string, error: string, fallback = false) => stop(code, error, 428, { challenge: fallback ? await newChallenge(d, f.id, c, 'proof_of_work', true) : await challengeFor(f, c) });
      if (!b.captcha_token) return again('captcha_needed', 'Please confirm that you are a person.');
      const own = await unsign(d.secret, b.captcha_token), hosted = HOSTED_CAPTCHAS.includes(c.provider);
      if (own && (own.t === 'math' || own.t === 'pow')) {
        // The hosted check is replaced only when this server said so (fb), never because a browser asks.
        const right = own.f === f.id && (own.t === 'pow' ? c.provider === 'proof_of_work' || (hosted && own.fb === 1) : c.provider === 'smart_math');
        if (!right) return again('captcha_wrong', 'Please do the check again.');
        if (d.now() > Number(own.e)) return again('captcha_expired', 'The check has expired. Please do it once more.', own.fb === 1);
        const answer = String(b.captcha_answer ?? '').trim().slice(0, 40);
        const good = own.t === 'math' ? same(toHex(await hmac(d.secret, `answer:${own.n}:${answer}`)), String(own.h))
          : zeroBits(new Uint8Array(await crypto.subtle.digest('SHA-256', utf8.encode(`${own.n}${answer}`)))) >= Number(own.b);
        // One check belongs to one opened form. A wrong answer uses it up, so it cannot be guessed.
        const mine = await call<boolean>('form_nonce_use', { p_nonce: String(own.n), p_form_id: f.id, p_expires: new Date(Number(own.e)).toISOString(), p_holder: good ? t.n : `wrong:${crypto.randomUUID()}` });
        if (!good) return again('captcha_wrong', own.t === 'math' ? 'That answer is not right. Please try the new question.' : 'Please do the check again.', own.fb === 1);
        if (!mine) return again('captcha_used', 'This check was used already. Please do the new one.', own.fb === 1);
      } else if (!hosted) { return again('captcha_wrong', 'Please do the check again.'); }
      else {
        const secret = c.site_key ? await secretOf(f, c) : null;
        const v: Verdict = secret ? await askProvider(d, c.provider, String(b.captcha_token), secret, ip, c.score) : { ok: false, why: 'setup' };
        if (!v.ok) {
          // Two sends at the same moment: the provider accepts the first one only.
          const id = v.why === 'expired' ? await call<string | null>('form_token_used', { p_form_id: f.id, p_token: t.n }) : null;
          if (id) return done(id);
          if (v.why === 'setup' || v.why === 'down') { console.error('hosted captcha not usable', { form: f.id, provider: c.provider, why: v.why }); return again(v.why === 'setup' ? 'captcha_setup' : 'captcha_down', 'One moment, we are checking in another way. Please send again.', true); }
          return again(v.why === 'expired' ? 'captcha_expired' : 'captcha_wrong', v.why === 'expired' ? 'The check has expired. Please do it once more.' : 'The check was not successful. Please try again.');
        }
      }
    }

    // ---- where everything goes
    const to = destinations(f.fields, data, mapping, s, consents);
    const crypt = (s.encryption ?? {}) as { enabled?: boolean; key_variable?: string; encrypt_all?: boolean; fields?: string[] };
    const coded = crypt.enabled && crypt.key_variable ? f.fields.filter((x) => !isLayoutType(x.field_type) && x.field_type !== 'file' && (crypt.encrypt_all || crypt.fields?.includes(x.name))).map((x) => x.name) : [];
    let stored = data;
    if (coded.length) {
      const key = await d.variable(f.tenant_id, f.environment, crypt.key_variable!);
      if (key?.kind !== 'encryption_key') return stop('server', 'This form cannot take responses right now. Please try again later.', 503);
      stored = await d.encrypt(data, coded, key.plaintext);
    }
    const lead: Row = { ...to.lead };
    for (const [k, sources] of Object.entries(to.leadFrom)) if (sources.some((x) => x && coded.includes(x))) delete lead[k];
    const files = f.fields.filter((x) => x.field_type === 'file').flatMap((x) => (data[x.name] as string[] | undefined) ?? []);
    const person = [to.lead.email ?? '', String(to.lead.phone ?? '').replace(/\D/g, '')], canonical = JSON.stringify(Object.keys(data).sort().map((k) => [k, data[k]]));
    const meta: Row = {}, from = (b.source ?? {}) as Row;
    for (const k of ['page', 'referrer_host', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content']) if (typeof from[k] === 'string' && from[k]) meta[k] = plainText(from[k] as string, true).replace(k === 'page' ? /[?#].*$/ : /$^/, '').slice(0, 200);

    const saved = await call<{ ok: boolean; reason?: string; submission_id?: string; failed?: string[] }>('form_save', { p: {
      form_id: f.id, token_key: t.n, data: stored, version: Number(s.live_version) || 1, consents, customer: to.customer, match_key: mapping.customer_match_key ?? 'email_or_mobile', own_table: to.own_table, lead, files, meta,
      file_fields: Object.fromEntries(f.fields.filter((x) => x.field_type === 'file').flatMap((x) => ((data[x.name] as string[] | undefined) ?? []).map((id) => [id, x.name]))),
      fingerprint: toHex(await hmac(d.secret, `answers:${f.id}:${canonical}`)), duplicate_minutes: num(bot.duplicate_window_minutes, 0, 43200, 0),
      person_key: person.some(Boolean) ? toHex(await hmac(d.secret, `person:${f.id}:${person[0] || person[1]}`)) : null, one_per_person: s.allow_multiple_submissions === false,
      ...(coded.length ? { coded_keys: Object.entries(to.from).filter(([, x]) => coded.includes(x)).map(([k]) => k) } : {}),
    } });
    if (!saved.ok) {
      if (saved.reason === 'already_answered') { await note('already_answered'); return done(crypto.randomUUID()); }
      const text: Record<string, [string, number]> = {
        full: [String(s.closed_message || 'This form no longer accepts responses.'), 403], not_published: ['This form is not published any more.', 403],
        duplicate: ['We already have this response. Thank you!', 409], files: ['Please choose your files again.', 422],
      };
      const [error, status] = text[saved.reason ?? ''] ?? ['Your response could not be saved. Please try again.', 503];
      return stop(saved.reason ?? 'server', error, status);
    }
    await note('saved', attacks.length ? attacks : null);
    if (saved.failed?.length) console.error('form steps to try again', { submission: saved.submission_id, steps: saved.failed });
    return done(saved.submission_id!);
  }

  return async (req: Request): Promise<Response> => {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: HEADERS });
    if (req.method !== 'POST') return refuse('method', 'Method not allowed', 405);
    try {
      const ip = visitorIp(req.headers);
      if ((req.headers.get('content-type') ?? '').startsWith('multipart/form-data')) return await upload(req, ip);
      if (Number(req.headers.get('content-length') ?? 0) > MAX_BODY) return refuse('too_big', 'Your answers are too long to send.', 413);
      const sent = await readUpTo(req, MAX_BODY);
      if (!sent) return refuse('too_big', 'Your answers are too long to send.', 413);
      const text = new TextDecoder().decode(sent);
      let b: Row;
      try { b = JSON.parse(text); if (!b || typeof b !== 'object' || Array.isArray(b)) throw new Error(); } catch { return refuse('data', 'The answers did not arrive. Please try again.', 400); }
      if (b.action === 'open') return await open(req, b, ip);
      if (b.action === 'challenge') {
        if (tooMany(`ch:${ip}`, 120, d.now())) return refuse('limit', 'Too many requests. Please wait a minute.', 429);
        const f = await findForm(b);
        return f instanceof Response ? f : closed(f) ?? reply({ challenge: await challengeFor(f, captchaSetup(f.settings!)) });
      }
      // Removes files that are already deleted; does nothing else, so anybody may ask (the app after a deletion, the database every hour).
      if (b.action === 'sweep') { if (tooMany('sweep', 10, d.now())) return refuse('limit', 'Too many requests. Please wait a minute.', 429); await sweep(); return reply({ ok: true }); }
      if (b.action !== undefined && b.action !== 'submit') return refuse('data', 'Unknown action', 400);
      return await submit(req, b, ip);
    } catch (e) {
      // The reason goes to the log, never to the visitor.
      console.error('form-submit', e instanceof Error ? e.message : e);
      return refuse('server', 'Something went wrong on our side. Your answers are still here: please try again.', 503);
    }
  };
}
