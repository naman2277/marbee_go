// Unit tests for the RTM engine core (D-045): personalisation, validation, mapping, masking, errors.
// Run: node supabase/tests/functions/rtm-engine.test.mjs
let failures = 0;
let count = 0;
const ok = (c, l) => { count += 1; console.log(`${c ? 'PASS' : 'FAIL'}  ${l}`); if (!c) failures += 1; };
const eq = (a, b, l) => ok(JSON.stringify(a) === JSON.stringify(b), `${l}${JSON.stringify(a) === JSON.stringify(b) ? '' : `  (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`}`);

const P = await import('../../functions/_shared/rtm-engine/personalize.ts');
const V = await import('../../functions/_shared/rtm-engine/validate.ts');
const M = await import('../../functions/_shared/rtm-engine/mapping.ts');
const K = await import('../../functions/_shared/rtm-engine/mask.ts');
const E = await import('../../functions/_shared/rtm-engine/errors.ts');
const C = await import('../../functions/_shared/rtm-engine/channels.ts');

const payload = {
  customerName: 'Rahul', email: 'rahul@example.com', mobile: '9876543210', bookingReference: 'PNR123456',
  flightNumber: '6E203', origin: 'DEL', destination: 'BOM', departureDate: '2026-12-15', departureTime: '08:30',
  booking: { pnr: 'PNR123456', seats: [{ no: '12A' }, { no: '12B' }] }, amount: 4599.5, count: 0, vip: true,
  departsAt: '2026-12-15T03:00:00Z', empty: '', nothing: null, obj: { a: 1 },
};
const ctx = { payload, event: { name: 'FLIGHT_BOOKING_CONFIRMED', id: 'EVT_1', source: 'INDIGO_WEBSITE' }, profile: { first_name: 'Rahul' } };
const R = (t, c = ctx, mode = 'text') => P.renderField(t, c, 'f', mode);

// ------------------------------------------------------------------ personalise: paths
eq(R('Hi {{customerName}}').text, 'Hi Rahul', 'simple variable');
eq(R('{{booking.pnr}}').text, 'PNR123456', 'nested path');
eq(R('{{booking.seats.1.no}}').text, '12B', 'array index path');
eq(R('{{event.name}}/{{event.source}}').text, 'FLIGHT_BOOKING_CONFIRMED/INDIGO_WEBSITE', 'event metadata');
eq(R('{{profile.first_name}}').text, 'Rahul', 'profile enrichment');
eq(R('{{payload.flightNumber}}').text, '6E203', 'explicit payload root');
eq(R('no tags at all').text, 'no tags at all', 'plain text untouched');
eq(R('{{ customerName }}').text, 'Rahul', 'whitespace inside braces');
eq(R('{{amount}}').text, '4599.5', 'number value as text');
eq(R('{{vip}}').text, 'true', 'boolean value as text');
eq(R('{{count}}').text, '0', 'zero is a value, not missing');

// ------------------------------------------------------------------ strict missing
let r = R('Seat {{seatNumber}}');
ok(r.issues.length === 1 && r.issues[0].code === 'MISSING_VARIABLE' && r.issues[0].path === 'seatNumber', 'missing variable flagged');
ok(R('{{empty}}').issues[0]?.code === 'MISSING_VARIABLE', 'empty string counts as missing');
ok(R('{{nothing}}').issues[0]?.code === 'MISSING_VARIABLE', 'null counts as missing');
ok(R('{{booking.nope.deeper}}').issues[0]?.code === 'MISSING_VARIABLE', 'missing nested path');
ok(R('{{obj}}').issues[0]?.code === 'INVALID_VARIABLE', 'object value is invalid, not stringified');
ok(R('{{booking.seats}}').issues[0]?.code === 'INVALID_VARIABLE', 'list value is invalid');
ok(R('{{__proto__.polluted}}').issues[0]?.code === 'MISSING_VARIABLE', 'prototype path never resolves');
ok(R('{{constructor}}').issues.length === 1, 'constructor path never resolves');

// ------------------------------------------------------------------ defaults
eq(R('Hi {{nick | default:"there"}}').text, 'Hi there', 'default for missing');
eq(R('Hi {{empty | default:"there"}}').text, 'Hi there', 'default for empty');
eq(R('Hi {{customerName | default:"there"}}').text, 'Hi Rahul', 'default ignored when present');
eq(R('{{nick | default:"guest" | upper}}').text, 'GUEST', 'default then filter');
eq(R('[{{nick | default:""}}]').text, '[]', 'empty default renders nothing, no error');

// ------------------------------------------------------------------ formatting
eq(R('{{departureDate | date:"DD MMM YYYY"}}').text, '15 Dec 2026', 'date format');
eq(R('{{departureDate | date:"ddd, D MMMM"}}').text, 'Tue, 15 December', 'date weekday + long month');
eq(R('{{departureDate | date}}').text, '15 Dec 2026', 'date default format');
eq(R('{{departureTime | time:"h:mm A"}}').text, '8:30 AM', 'time-only 12h');
eq(R('{{departureTime | time:"HH:mm"}}').text, '08:30', 'time-only 24h');
eq(R('{{departsAt | datetime:"D MMM, HH:mm"}}').text, '15 Dec, 08:30', 'UTC instant shown in Asia/Kolkata');
eq(P.renderField('{{departsAt | datetime:"HH:mm"}}', { ...ctx, timezone: 'Europe/London' }).text, '03:00', 'timezone respected');
eq(R('{{departureDate | date:"[Day] D"}}').text, 'Day 15', 'bracket literal text');
eq(R('{{amount | currency:"INR"}}').text, '₹4,599.50', 'currency INR (en-IN)');
eq(R('{{amount | number:0}}').text, '4,600', 'number with decimals arg');
eq(R('{{customerName | upper}} {{customerName | lower}}').text, 'RAHUL rahul', 'upper/lower');
eq(P.renderField('{{n | title}}', { payload: { n: "mary-jane o'neil" } }).text, "Mary-Jane O'Neil", 'title case');
eq(P.renderField('{{n | truncate:5}}', { payload: { n: 'abcdefgh' } }).text, 'abcd…', 'truncate');
eq(P.renderField('{{n | trim}}', { payload: { n: '  x ' } }).text, 'x', 'trim');
ok(R('{{customerName | date}}').issues[0]?.code === 'INVALID_VARIABLE', 'date filter on non-date is invalid');
ok(P.renderField('{{d | date}}', { payload: { d: '2026-02-30' } }).issues[0]?.code === 'INVALID_VARIABLE', 'impossible date is invalid');
ok(R('{{customerName | currency:"INR"}}').issues[0]?.code === 'INVALID_VARIABLE', 'currency on text is invalid');
ok(R('{{departureDate | time}}').issues[0]?.code === 'INVALID_VARIABLE', 'time filter on date-only is invalid');

// ------------------------------------------------------------------ conditionals
eq(R('{{#if vip}}VIP{{else}}Std{{/if}}').text, 'VIP', 'if truthy');
eq(R('{{#if seatNumber}}Seat {{seatNumber}}{{else}}Seat at check-in{{/if}}').text, 'Seat at check-in', 'else branch; missing var in untaken branch is fine');
eq(R('{{#if count}}x{{else}}zero{{/if}}').text, 'zero', '0 is falsy');
eq(R('{{#if origin == "DEL"}}Delhi{{/if}}').text, 'Delhi', 'equality with string');
eq(R('{{#if origin != "DEL"}}Other{{else}}Delhi{{/if}}').text, 'Delhi', 'inequality');
eq(R('{{#if amount > 1000}}big{{/if}}').text, 'big', 'numeric greater-than');
eq(R('{{#if amount <= 1000}}small{{else}}big{{/if}}').text, 'big', 'numeric less-or-equal');
eq(R('{{#if vip}}{{#if origin == "DEL"}}A{{else}}B{{/if}}{{/if}}').text, 'A', 'nested ifs');
eq(R('{{#if nope == null}}none{{/if}}').text, 'none', 'compare to null');
ok(R('{{#if vip}}open').issues[0]?.code === 'TEMPLATE_SYNTAX', 'unclosed if is a syntax error');
ok(R('{{/if}}').issues[0]?.code === 'TEMPLATE_SYNTAX', 'stray /if');
ok(R('{{else}}').issues[0]?.code === 'TEMPLATE_SYNTAX', 'stray else');
ok(R('{{#each x}}{{/each}}').issues[0]?.code === 'TEMPLATE_SYNTAX', 'unsupported block refused');
ok(R('{{x | nosuch}}').issues[0]?.code === 'TEMPLATE_SYNTAX', 'unknown filter refused');
ok(R('{{x y}}').issues[0]?.code === 'TEMPLATE_SYNTAX', 'helper-call syntax refused');
ok(R('{{x').issues[0]?.code === 'TEMPLATE_SYNTAX', 'missing closing braces');
ok(R('{{#if a == DEL}}x{{/if}}').issues[0]?.code === 'TEMPLATE_SYNTAX', 'unquoted text literal refused');

// ------------------------------------------------------------------ injection + escaping
const evil = { payload: { name: '{{secret}}', secret: 'S3CRET', html: '<script>alert(1)</script>', q: 'a b&c=d', bidi: 'abc‮def\u0007', link: 'javascript:alert(1)', good: 'https://ok.example/x' } };
eq(P.renderField('Hi {{name}}', evil).text, 'Hi {{secret}}', 'one pass: value never re-parsed (no injection)');
eq(P.renderField('{{html}}', evil, 'html', 'html').text, '&lt;script&gt;alert(1)&lt;/script&gt;', 'html mode escapes values');
eq(P.renderField('<b>{{q}}</b>', evil, 'html', 'html').text, '<b>a b&amp;c=d</b>', 'html mode keeps template markup');
eq(P.renderField('https://x.example/s?q={{q}}', evil, 'u', 'url').text, 'https://x.example/s?q=a%20b%26c%3Dd', 'url mode encodes inserted values');
eq(P.renderField('{{good}}', evil, 'u', 'url').text, 'https://ok.example/x', 'url mode: whole-field variable kept raw');
ok(P.renderField('{{link}}', evil, 'u', 'url').issues[0]?.code === 'INVALID_VARIABLE', 'url mode refuses javascript: links');
ok(P.renderField('http://plain.example', evil, 'u', 'url').issues[0]?.code === 'INVALID_VARIABLE', 'url mode requires https');
ok(P.renderField('https://user:pw@x.example', evil, 'u', 'url').issues.length === 1, 'url mode refuses credentials in links');
eq(P.renderField('', evil, 'u', 'url').issues, [], 'empty optional url is fine');
eq(P.renderField('{{bidi}}', evil).text, 'abcdef', 'control and bidi-override characters stripped');

// ------------------------------------------------------------------ content + variables
const content = { title: 'Hi {{customerName}}', body: '{{#if seat}}{{seat}}{{/if}} {{nick | default:"x"}}', click_url: 'https://e.example/b/{{bookingReference}}', actions: [{ title: 'View', url: '{{link}}' }] };
const vars = P.extractVariables(content).variables;
eq(vars.map((v) => `${v.path}:${v.required}`), ['bookingReference:true', 'customerName:true', 'link:true', 'nick:false', 'seat:false'], 'extractVariables: required vs optional');
eq(vars.find((v) => v.path === 'link').fields, ['actions.0.url'], 'extractVariables records where a variable is used');
const rc = P.renderContent(content, ctx, { click_url: 'url', 'actions.*.url': 'url' });
ok(!rc.ok && rc.issues.length === 1 && rc.issues[0].field === 'actions.0.url', 'renderContent: wildcard field mode + missing reported with field');
ok(P.extractVariables({ t: '{{#if a}}' }).errors.length === 1, 'extractVariables reports syntax errors');

// ------------------------------------------------------------------ envelope validation
const env = { eventName: 'FLIGHT_BOOKING_CONFIRMED', source: 'INDIGO_WEBSITE', eventId: 'EVT_10001234', customerId: 'CUST_98765', timestamp: '2026-12-10T10:30:00Z', payload };
ok(V.validateEnvelope(env).ok, 'brief sample envelope is valid');
let ve = V.validateEnvelope({ ...env, eventName: undefined });
ok(!ve.ok && ve.code === 'MISSING_FIELD' && ve.errors[0].field === 'eventName', 'missing eventName → MISSING_FIELD');
ve = V.validateEnvelope({ ...env, eventName: 'flight booked' });
ok(!ve.ok && ve.code === 'INVALID_FIELD', 'bad eventName format → INVALID_FIELD');
ok(!V.validateEnvelope({ ...env, payload: [1] }).ok, 'payload must be an object');
ok(!V.validateEnvelope({ ...env, payload: undefined }).ok, 'payload required');
ok(!V.validateEnvelope({ ...env, timestamp: '2026-12-10 10:30' }).ok, 'timestamp needs ISO + zone');
ok(!V.validateEnvelope({ ...env, eventId: 'has space' }).ok, 'eventId charset enforced');
ok(!V.validateEnvelope({ ...env, extra: 1 }).ok, 'unknown top-level field refused');
ok(!V.validateEnvelope({ ...env, eventId: 5 }).ok, 'eventId must be a string');
ok(!V.validateEnvelope(JSON.parse('{"eventName":"ABC_DEF","payload":{"__proto__":{"x":1}}}')).ok, '__proto__ key refused');
let deep = {}; let cur = deep; for (let i = 0; i < 12; i++) { cur.a = {}; cur = cur.a; }
ok(!V.validateEnvelope({ eventName: 'ABC', payload: deep }).ok, 'over-deep payload refused');
ok(V.validateEnvelope({ eventName: 'ABC', payload: {} }).ok, 'minimal envelope (eventName + payload) is valid');

// ------------------------------------------------------------------ payload schema
const schema = [
  { path: 'customerName', type: 'string', required: true, pii: true },
  { path: 'flightNumber', type: 'string', required: true },
  { path: 'departureDate', type: 'date', required: true },
  { path: 'departureTime', type: 'time', required: true },
  { path: 'email', type: 'email', required: false, pii: true },
  { path: 'booking.pnr', type: 'string', required: true },
  { path: 'amount', type: 'number' },
  { path: 'seats', type: 'integer' },
];
eq(V.validatePayload(schema, payload), [], 'brief payload passes its schema');
const pe = V.validatePayload(schema, { ...payload, flightNumber: '', departureDate: '15/12/2026', amount: '12', booking: {} });
eq(pe.map((e) => e.field), ['payload.flightNumber', 'payload.departureDate', 'payload.booking.pnr', 'payload.amount'], 'schema errors list each bad field');
eq(V.validatePayload(schema, { ...payload, seats: 1.5 }).map((e) => e.field), ['payload.seats'], 'integer type');
eq(V.validateSchemaDefinition([{ path: 'a', type: 'string' }, { path: 'a', type: 'nope' }]).length, 2, 'schema definition: duplicate + unknown type');
const inferred = V.inferSchema({ customerName: 'R', email: 'r@x.io', mobile: '9876543210', d: '2026-12-15', t: '08:30', n: 3, b: { c: true } });
eq(inferred.map((f) => `${f.path}:${f.type}:${f.pii}`), ['customerName:string:true', 'email:email:true', 'mobile:phone:true', 'd:date:false', 't:time:false', 'n:integer:false', 'b.c:boolean:false'], 'inferSchema types + pii guesses');

// ------------------------------------------------------------------ conditions
const cctx = { payload, event: { name: 'X' } };
ok(V.evaluateCondition(null, cctx), 'no condition = match');
ok(V.evaluateCondition({ rules: [{ path: 'origin', op: 'eq', value: 'DEL' }, { path: 'amount', op: 'gt', value: 1000 }] }, cctx), 'all rules match');
ok(!V.evaluateCondition({ rules: [{ path: 'origin', op: 'eq', value: 'BOM' }, { path: 'amount', op: 'gt', value: 1000 }] }, cctx), 'all: one fails');
ok(V.evaluateCondition({ match: 'any', rules: [{ path: 'origin', op: 'eq', value: 'BOM' }, { path: 'vip', op: 'exists' }] }, cctx), 'any: one matches');
ok(V.evaluateCondition({ rules: [{ path: 'destination', op: 'in', value: ['BOM', 'GOI'] }] }, cctx), 'in operator');
ok(V.evaluateCondition({ rules: [{ path: 'event.name', op: 'eq', value: 'X' }] }, cctx), 'event root in condition');
ok(!V.evaluateCondition({ rules: [{ path: 'origin', op: 'regex', value: '.*' }] }, cctx), 'unknown operator fails closed');

// ------------------------------------------------------------------ mapping
const ver = (id, c) => ({ id, version: 1, content: c, settings: null });
const wp = { title: 'Booked {{flightNumber}}', body: 'Hi {{customerName}}', click_url: 'https://e.example/{{bookingReference}}' };
const templates = {
  t1: { id: 't1', name: 'Push A', channel: 'web_push', category: 'transactional', status: 'active', approved_version: ver('v1', wp) },
  t2: { id: 't2', name: 'Push B', channel: 'web_push', category: 'transactional', status: 'active', approved_version: ver('v2', wp) },
  t3: { id: 't3', name: 'Email', channel: 'email', category: 'transactional', status: 'active', approved_version: ver('v3', { subject: 's', html: 'h' }) },
  t4: { id: 't4', name: 'Draft', channel: 'web_push', category: 'transactional', status: 'active', approved_version: null },
  t5: { id: 't5', name: 'Off', channel: 'web_push', category: 'transactional', status: 'inactive', approved_version: ver('v5', wp) },
};
const map = (id, t, priority = 10, extra = {}) => ({ id, template_id: t, priority, status: 'active', condition: null, ...extra });
let plan = M.planDispatches([map('m2', 't2', 20), map('m1', 't1', 10)], templates, cctx);
eq(plan.items.map((i) => `${i.kind}:${i.template.id}`), ['send:t1', 'send:t2'], 'one event → two templates, priority order');
eq(M.planDispatches([], templates, cctx), { ok: false, code: 'NO_MAPPING' }, 'no mappings → NO_MAPPING');
eq(M.planDispatches([map('m1', 't1', 10, { status: 'inactive' })], templates, cctx), { ok: false, code: 'NO_MAPPING' }, 'only inactive mappings → NO_MAPPING');
plan = M.planDispatches([map('a', 't3'), map('b', 't4'), map('c', 't5'), map('d', 'gone'), map('e', 't1', 10, { condition: { rules: [{ path: 'origin', op: 'eq', value: 'BOM' }] } })], templates, cctx);
eq(plan.items.map((i) => i.code ?? i.kind), ['CHANNEL_NOT_CONFIGURED', 'TEMPLATE_NOT_APPROVED', 'TEMPLATE_INACTIVE', 'TEMPLATE_INACTIVE', 'CONDITION_NOT_MET'], 'skip reasons per mapping');
ok(M.planDispatches([map('a', 't3')], templates, cctx, ['web_push', 'email']).items[0].kind === 'send', 'channel becomes live by config, no engine change');

let out = M.renderForChannel('web_push', templates.t1.approved_version, ctx);
ok(out.ok && out.rendered.title === 'Booked 6E203' && out.rendered.click_url === 'https://e.example/PNR123456', 'renderForChannel web push');
ok(out.ok && Array.isArray(out.rendered.actions) && out.rendered.ttl_seconds === 86400, 'web push content shaped (actions, ttl)');
out = M.renderForChannel('web_push', ver('x', { title: 'Hi {{customerName}} {{seat}}' }), ctx);
ok(!out.ok && out.code === 'MISSING_VARIABLE' && out.detail === 'Missing: seat', 'renderForChannel strict missing variable → nothing to send');
out = M.renderForChannel('web_push', ver('x', { title: '' }), ctx);
ok(!out.ok && out.code === 'CONTENT_INVALID', 'empty push title → CONTENT_INVALID');
out = M.renderForChannel('web_push', ver('x', { title: 'x', actions: [{ title: 'Go', url: '' }] }), ctx);
ok(!out.ok && out.code === 'CONTENT_INVALID', 'button without link → CONTENT_INVALID');
out = M.renderForChannel('web_push', ver('x', { title: 'x', evil: '{{secret}}' }), ctx);
ok(out.ok && !('evil' in out.rendered), 'unknown content keys dropped by channel shape');
ok(C.CHANNEL_SPECS.email.modes.html === 'html', 'email html field rendered in html mode');

// ------------------------------------------------------------------ masking
eq(K.maskEmail('rahul@example.com'), 'ra***@example.com', 'mask email');
eq(K.maskPhone('9876543210'), '98******10', 'mask phone');
const masked = K.maskPayload(payload, schema);
ok(masked.customerName === 'R***l' && masked.email === 'ra***@example.com' && masked.mobile === '98******10', 'maskPayload masks pii fields');
ok(masked.flightNumber === '6E203' && masked.booking.pnr === 'PNR123456', 'maskPayload keeps non-pii');
eq(K.maskPayload({ note: 'call me on +91 98765 43210', contact: { workEmail: 'a@b.co' } }).contact.workEmail, 'a***@b.co', 'camelCase pii key masked without schema');
eq(K.maskPayload({ company: 'Acme', companyName: 'Acme Ltd' }).company, 'Acme', 'non-pii key containing "pan" is not masked');
eq(K.maskPayload({ x: 'someone@x.io' }).x, 'so***@x.io', 'email-looking value masked under any key');
eq(K.maskRecipient({ customerRef: 'CUST_98765' }), '…8765', 'mask recipient ref');

// ------------------------------------------------------------------ errors
ok(E.ERRORS.PROVIDER_ERROR.retryable && !E.ERRORS.MISSING_VARIABLE.retryable, 'retryable flags');
eq([1, 2, 3, 4, 5, 6].map((n) => E.backoffSeconds(n, () => 0.5)), [30, 60, 120, 240, 480, 480], 'exponential backoff capped at 8 min');
ok(E.isErrorCode('NO_MAPPING') && !E.isErrorCode('nope'), 'isErrorCode');

// ------------------------------------------------------------------ conditions: and / or / not / contains / else if
eq(R('{{#if vip and amount > 1000}}A{{else}}B{{/if}}').text, 'A', 'and: both true');
eq(R('{{#if vip and amount > 9999}}A{{else}}B{{/if}}').text, 'B', 'and: one false');
eq(R('{{#if count or empty}}A{{else}}B{{/if}}').text, 'B', 'or: both falsy');
eq(R('{{#if count or vip}}A{{else}}B{{/if}}').text, 'A', 'or: one true');
eq(R('{{#if not seat}}no seat{{/if}}').text, 'no seat', 'not on a missing field');
eq(R('{{#if not vip}}x{{else}}y{{/if}}').text, 'y', 'not on a true field');
eq(R('{{#if customerName contains "rah"}}yes{{/if}}').text, 'yes', 'contains (case-insensitive)');
eq(R('{{#if not customerName contains "zz"}}yes{{/if}}').text, 'yes', 'not … contains');
eq(R('{{#if missing contains "a"}}y{{else}}n{{/if}}').text, 'n', 'contains on a missing field is false');
eq(R('{{#if tags contains "gold"}}y{{else}}n{{/if}}', { payload: { tags: ['Gold', 'x'] } }).text, 'y', 'contains on a list = has that item');
eq(R('{{#if obj contains "a"}}y{{else}}n{{/if}}').text, 'n', 'contains on an object is false');
eq(R('{{#if origin == "BLR"}}1{{else if origin == "DEL"}}2{{else}}3{{/if}}').text, '2', 'else if: second branch');
eq(R('{{#if origin == "BLR"}}1{{else if origin == "BOM"}}2{{else}}3{{/if}}').text, '3', 'else if: falls to else');
eq(R('{{#if origin == "DEL"}}1{{else if nope}}{{nope}}{{/if}}!').text, '1!', 'else if: branch not taken is not evaluated');
eq(R('{{#if a}}1{{else if b}}2{{else if vip}}3{{/if}}', { payload: { vip: true } }).text, '3', 'three-way else if chain closed by one /if');
eq(R('{{#if vip}}{{#if count}}x{{else if amount >= 4599.5}}inner{{/if}}{{/if}}').text, 'inner', 'else if nested inside another if');
eq(R('{{#if note contains "and"}}y{{else}}n{{/if}}', { payload: { note: 'this and that' } }).text, 'y', 'quoted "and" is a value, not a keyword');
eq(R('{{#if a and b or c}}x{{/if}}').issues[0]?.code, 'TEMPLATE_SYNTAX', 'mixing and / or is refused');
eq(R('{{#if vip and}}x{{/if}}').issues[0]?.code, 'TEMPLATE_SYNTAX', 'dangling and is refused');
eq(R('{{#if amount >}}x{{/if}}').issues[0]?.code, 'TEMPLATE_SYNTAX', 'operator without a value is refused');
eq(R('{{#if a}}x{{else}}y{{else if b}}z{{/if}}').issues[0]?.code, 'TEMPLATE_SYNTAX', 'else if after else is refused');
eq(R('{{else if a}}').issues[0]?.code, 'TEMPLATE_SYNTAX', 'else if without if is refused');
eq(R(`{{#if ${Array.from({ length: 11 }, (_, i) => `f${i}`).join(' and ')}}}x{{/if}}`).issues[0]?.code, 'TEMPLATE_SYNTAX', 'more than 10 checks refused');
eq(P.extractVariables({ t: '{{#if tier == "gold" and miles > 5}}{{name}}{{else if city}}x{{/if}}' }).variables.map((v) => `${v.path}:${v.required}`),
  ['city:false', 'miles:false', 'name:false', 'tier:false'], 'every condition field is listed (not required)');

// ------------------------------------------------------------------ block visibility (show_if)
const wpv = { id: 'v', version: 1, content: {
  title: 'Hi', body: 'b', click_url: 'https://x.com', image_url: 'https://img.example.com/{{imageName}}',
  show_if: { image_url: { rules: [{ path: 'imageName', op: 'exists' }] } },
  actions: [
    { title: 'Upgrade', url: 'https://x.com/up/{{upgradeCode}}', show_if: { rules: [{ path: 'tier', op: 'eq', value: 'gold' }] } },
    { title: 'Manage', url: 'https://x.com/m' },
  ] } };
let rv = M.renderForChannel('web_push', wpv, { payload: { tier: 'silver' } });
ok(rv.ok && rv.rendered.image_url === '' && rv.rendered.actions.length === 1 && rv.rendered.actions[0].title === 'Manage',
  'hidden blocks removed; their fields are not required');
ok(rv.ok && !('show_if' in rv.rendered) && !rv.rendered.actions.some((a) => 'show_if' in a), 'show_if never reaches the rendered message');
rv = M.renderForChannel('web_push', wpv, { payload: { tier: 'gold', imageName: 'a.png', upgradeCode: 'U1' } });
ok(rv.ok && rv.rendered.image_url === 'https://img.example.com/a.png' && rv.rendered.actions.length === 2 && rv.rendered.actions[0].url === 'https://x.com/up/U1',
  'shown blocks are personalised');
rv = M.renderForChannel('web_push', wpv, { payload: { tier: 'gold' } });
ok(!rv.ok && rv.code === 'MISSING_VARIABLE' && /upgradeCode/.test(rv.detail), 'a shown block still needs its fields (strict)');
eq(C.cleanCondition({ rules: [{ path: '__x', op: 'eq', value: 1 }, { path: 'a', op: 'bogus' }] })?.rules.length, 1, 'cleanCondition keeps only valid rules');
eq(C.cleanCondition({ rules: [{ path: 'a.b', op: 'eq', value: { evil: 1 } }] })?.rules[0].value, '', 'cleanCondition drops object values');
eq(C.cleanCondition({ rules: [] }), undefined, 'empty condition = always shown');
ok(V.evaluateCondition({ rules: [{ path: 'city', op: 'not_contains', value: 'del' }] }, { payload: { city: 'Mumbai' } })
  && !V.evaluateCondition({ rules: [{ path: 'city', op: 'not_contains', value: 'del' }] }, { payload: { city: 'New Delhi' } }), 'not_contains');
eq(Object.keys(C.withoutVisibility(C.CHANNEL_SPECS.web_push.shape(wpv.content))).includes('show_if'), false, 'withoutVisibility strips the map');

// ------------------------------------------------------------------ every channel renders and checks
const chCtx = { payload: { customerName: 'Asha', flightNumber: '6E1', bookingReference: 'PNR9', amount: 10, paymentId: 'P1', departureDate: '2026-12-15', origin: 'DEL', destination: 'BOM', departureTime: '08:30' } };
for (const ch of C.CHANNELS) {
  const r = M.renderForChannel(ch, { id: 'v', version: 1, content: C.CHANNEL_SPECS[ch].example }, chCtx);
  ok(r.ok, `${ch}: example renders and passes its checks${r.ok ? '' : ` (${r.detail})`}`);
}
const rcsV = M.renderForChannel('rcs', { id: 'v', version: 1, content: { description: 'd', suggestions: [{ type: 'url', text: 'Go' }] } }, chCtx);
ok(!rcsV.ok && rcsV.code === 'CONTENT_INVALID', 'rcs: url chip without a link is refused');
const emailV = M.renderForChannel('email', { id: 'v', version: 1, content: { subject: 's', html: '<p>{{customerName}}</p>' } }, { payload: { customerName: '<script>' } });
ok(emailV.ok && emailV.rendered.html === '<p>&lt;script&gt;</p>', 'email: values are HTML-escaped');

// ------------------------------------------------------------------ direct contacts + event.* (sql/136)
{
  const env = V.validateEnvelope({ eventName: 'ORDER_PAID', email: ' Ana@Example.COM ', mobile: '+91 98765 43210',
    token: 'fcmTok_abc:APA91bHk-123456789', payload: { amount: 1250 } });
  ok(env.ok && env.value.email === 'ana@example.com' && env.value.mobile === '+91 98765 43210' && env.value.token === 'fcmTok_abc:APA91bHk-123456789',
    'envelope accepts email (lower-cased), mobile, token');
  const bad = V.validateEnvelope({ eventName: 'ORDER_PAID', email: 'x@', mobile: 'abc', token: 'has spaces in it but long enough', payload: {} });
  eq(bad.ok ? [] : bad.errors.map((e) => e.field).sort(), ['email', 'mobile', 'token'], 'bad email / mobile / token → field errors');
  const ev = P.eventContext({ eventName: 'ORDER_PAID', eventId: 'O-1', email: 'ana@example.com', mobile: null, payload: { amount: 1250, items: [{ n: 'Tea' }] } });
  const c2 = { payload: { amount: 1250, items: [{ n: 'Tea' }] }, event: ev };
  eq(R('{{event.eventName}} {{event.eventId}} {{event.email}} ₹{{event.payload.amount}} {{event.payload.items.0.n}}', c2).text,
    'ORDER_PAID O-1 ana@example.com ₹1250 Tea', 'event.eventName / eventId / email / payload.x resolve');
  eq(R('{{event.name}} {{event.id}} {{amount}}', c2).text, 'ORDER_PAID O-1 1250', 'older event.name / event.id and bare payload paths still work');
  ok(R('{{event.mobile}}', c2).issues[0]?.code === 'MISSING_VARIABLE', 'event.mobile absent → required variable missing');
  eq(R('{{event.mobile | default:"no phone"}}', c2).text, 'no phone', 'event.mobile with default');
  ok(!('token' in ev), 'token never reaches templates');
  ok(V.evaluateCondition({ rules: [{ path: 'event.payload.amount', op: 'gt', value: 1000 }, { path: 'event.email', op: 'exists' }] }, c2),
    'mapping conditions read event.payload.x and event.email');
  eq(K.maskRecipient({ token: 'fcmTok_abc:APA91bHk-123456789' }), 'push token …6789', 'token recipient label masked');
}

console.log(`\n${count - failures}/${count} passed`);
if (failures) { console.log(`${failures} FAILED`); process.exit(1); }
