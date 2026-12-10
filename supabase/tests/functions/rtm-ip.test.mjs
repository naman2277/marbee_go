// Unit tests for the RTM IP allowlist helpers (sql/135): CIDR matching (IPv4, IPv6, IPv4-mapped), malformed input,
// empty list, trusted client IP extraction (spoofed X-Forwarded-For ignored), masking, and the cached gate.
// Run: node supabase/tests/functions/rtm-ip.test.mjs
let failures = 0;
let count = 0;
const ok = (c, l) => { count += 1; console.log(`${c ? 'PASS' : 'FAIL'}  ${l}`); if (!c) failures += 1; };
const eq = (a, b, l) => ok(JSON.stringify(a) === JSON.stringify(b), `${l}${JSON.stringify(a) === JSON.stringify(b) ? '' : `  (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`}`);

const I = await import('../../functions/_shared/rtm-engine/ip.ts');
const G = await import('../../functions/_shared/rtm-engine/ip-gate.ts');

// ---- parsing
eq(I.normalizeIp('203.0.113.9'), '203.0.113.9', 'IPv4 parses');
eq(I.normalizeIp(' 203.0.113.9 '), '203.0.113.9', 'whitespace trimmed');
for (const bad of ['256.1.1.1', '1.2.3', '1.2.3.4.5', '01.2.3.4', '1.2.3.-1', '1.2.3.4/24', '1.2.3.4:443', '[::1]', 'fe80::1%eth0', 'example.com', '', '1:2:3:4:5:6:7:8:9', '1::2::3', ':::', 'gggg::1', null, 42]) {
  eq(I.normalizeIp(bad), null, `malformed address refused: ${JSON.stringify(bad)}`);
}
eq(I.normalizeIp('2001:DB8:0:0:0:0:0:1'), '2001:db8::1', 'IPv6 canonicalised (RFC 5952)');
eq(I.normalizeIp('::1'), '::1', 'IPv6 loopback');
eq(I.normalizeIp('2001:db8:0:1:0:0:1:0'), '2001:db8:0:1::1:0', 'longest zero run compressed');
eq(I.normalizeIp('::ffff:203.0.113.9'), '203.0.113.9', 'IPv4-mapped IPv6 → IPv4');
eq(I.normalizeIp('::FFFF:cb00:7109'), '203.0.113.9', 'IPv4-mapped in hex form → IPv4');
eq(I.normalizeIp('64:ff9b::203.0.113.9'), '64:ff9b::cb00:7109', 'other embedded-IPv4 forms stay IPv6');

eq(I.normalizeCidr('203.0.113.7/24'), '203.0.113.0/24', 'host bits cleared');
eq(I.normalizeCidr('203.0.113.7'), '203.0.113.7/32', 'single IPv4 → /32');
eq(I.normalizeCidr('2001:db8::1'), '2001:db8::1/128', 'single IPv6 → /128');
eq(I.normalizeCidr('2001:db8:abcd:12::/48'), '2001:db8:abcd::/48', 'IPv6 network normalised');
for (const bad of ['10.0.0.0/33', '2001:db8::/129', '10.0.0.0/-1', '10.0.0.0/8/8', '/24', '10.0.0.0/', 'x/24', '::ffff:10.0.0.0/104']) {
  eq(I.normalizeCidr(bad), null, `malformed range refused: ${bad}`);
}
eq(I.cidrWidth('0.0.0.0/0'), 'everything', '/0 flagged');
eq(I.cidrWidth('::/0'), 'everything', '::/0 flagged');
eq(I.cidrWidth('10.0.0.0/8'), 'wide', 'IPv4 wider than /16 flagged');
eq(I.cidrWidth('10.0.0.0/16'), 'ok', 'IPv4 /16 fine');
eq(I.cidrWidth('2001:db8::/31'), 'wide', 'IPv6 wider than /32 flagged');
eq(I.cidrWidth('2001:db8::/32'), 'ok', 'IPv6 /32 fine');
eq(I.cidrWidth('nope'), 'invalid', 'invalid flagged');

// ---- matching
const allow = ['203.0.113.0/24', '198.51.100.20/32', '2001:db8:1::/48'];
ok(I.isIpAllowed('203.0.113.255', allow), 'v4 inside /24');
ok(!I.isIpAllowed('203.0.114.0', allow), 'v4 just outside /24');
ok(I.isIpAllowed('198.51.100.20', allow), 'v4 exact /32');
ok(!I.isIpAllowed('198.51.100.21', allow), 'v4 neighbour of /32');
ok(I.isIpAllowed('2001:db8:1:ffff:ffff:ffff:ffff:ffff', allow), 'v6 last address inside /48');
ok(!I.isIpAllowed('2001:db8:2::', allow), 'v6 outside /48');
ok(I.isIpAllowed('::ffff:203.0.113.9', allow), 'IPv4-mapped caller matches IPv4 range');
ok(!I.isIpAllowed('::ffff:192.0.2.1', allow), 'IPv4-mapped caller outside');
ok(!I.isIpAllowed('::cb00:7109', allow), 'IPv4-compatible (not mapped) address is not treated as IPv4');
ok(I.isIpAllowed('10.9.8.7', ['10.0.0.0/8']), '/8 range');
ok(I.isIpAllowed('192.0.2.1', ['192.0.2.1/32', 'garbage']), 'garbage entries ignored, valid ones still match');
ok(!I.isIpAllowed('192.0.2.1', ['garbage']), 'only garbage entries → deny (list is not empty)');
ok(I.isIpAllowed('192.0.2.1', []), 'empty list → allowlist off');
ok(I.isIpAllowed(null, []), 'empty list → allowed even without an IP');
ok(I.isIpAllowed(null, null), 'missing list → allowed');
ok(!I.isIpAllowed(null, allow), 'no IP + list → deny (fail closed)');
ok(!I.isIpAllowed('not-an-ip', allow), 'garbage IP + list → deny');
ok(!I.isIpAllowed('203.0.113.9', ['2001:db8::/32']), 'families never cross-match');

// ---- masking
eq(I.maskIp('203.0.113.9'), '203.0.113.x', 'IPv4 masked');
eq(I.maskIp('2001:db8:85a3::8a2e:370:7334'), '2001:db8:85a3:x', 'IPv6 masked');
eq(I.maskIp('nope'), '—', 'invalid masked to a dash');

// ---- trusted client IP: the caller controls the LEFT of X-Forwarded-For, never what the proxy appends
const H = (o) => ({ get: (n) => o[n.toLowerCase()] ?? null });
const spoofed = H({ 'x-forwarded-for': '1.2.3.4, 203.0.113.9', 'x-real-ip': '203.0.113.9', 'cf-connecting-ip': '203.0.113.9' });
eq(I.trustedClientIp(spoofed, 'xff-rightmost'), '203.0.113.9', 'xff-rightmost ignores the spoofed left entry');
eq(I.trustedClientIp(spoofed, 'x-real-ip'), '203.0.113.9', 'x-real-ip strategy');
eq(I.trustedClientIp(spoofed, 'cf-connecting-ip'), '203.0.113.9', 'cf-connecting-ip strategy');
eq(I.trustedClientIp(H({ 'x-forwarded-for': '1.2.3.4, 203.0.113.9, 10.0.0.1' }), 'xff-rightmost-2'), '203.0.113.9', 'xff-rightmost-2 skips one internal hop');
eq(I.trustedClientIp(H({ 'x-forwarded-for': '203.0.113.9' }), 'xff-rightmost-2'), null, 'xff-rightmost-2 with too few hops → none');
eq(I.trustedClientIp(spoofed, null), null, 'no strategy configured → no trusted IP');
eq(I.trustedClientIp(H({ 'x-real-ip': '1.2.3.4, 5.6.7.8' }), 'x-real-ip'), null, 'list in a single-value header → refused, not guessed');
eq(I.trustedClientIp(H({ 'x-real-ip': 'evil' }), 'x-real-ip'), null, 'garbage header → none');
eq(I.trustedClientIp(H({}), 'xff-rightmost'), null, 'missing header → none');
eq(I.trustedClientIp(H({ 'x-forwarded-for': '203.0.113.9, 10.0.3.7' }), 'xff-rightmost'), null, 'internal proxy hop (private address) is never trusted as the caller');
eq(I.trustedClientIp(H({ 'x-real-ip': '127.0.0.1' }), 'x-real-ip'), null, 'loopback never trusted');
eq(I.trustedClientIp(H({ 'x-real-ip': 'fd00::1' }), 'x-real-ip'), null, 'IPv6 unique-local never trusted');
eq(I.trustedClientIp(H({ 'x-real-ip': '::ffff:10.1.1.1' }), 'x-real-ip'), null, 'mapped private address never trusted');
ok(I.isPublicIp('8.8.8.8') && I.isPublicIp('2606:4700::1') && !I.isPublicIp('172.20.1.1') && !I.isPublicIp('100.64.0.1'), 'public / non-public classification');
eq(I.asStrategy('X-Real-IP'), 'x-real-ip', 'strategy names case-insensitive');
eq(I.asStrategy('x-forwarded-for'), null, 'left-most X-Forwarded-For is not an allowed strategy');
eq(I.asStrategy(undefined), null, 'unset strategy');

// ---- the cached gate (fake database)
let clock = 1_000_000;
const calls = [];
let rules = ['203.0.113.0/24'];
const db = { rpc: async (fn, args) => {
  calls.push(fn);
  if (fn === 'rtm_source_gate') return { data: args.p_key_hash === 'good' ? { source_id: 'S1', tenant_id: 'T', environment: 'production', cidrs: rules } : null, error: null };
  if (fn === 'rtm_ip_rejections_record') { calls.push(JSON.stringify(args.p_items)); return { data: null, error: null }; }
  return { data: null, error: { message: 'unexpected' } };
} };
const bg = [];
const gate = G.createIpGate({ now: () => clock, background: (p) => bg.push(p), log: () => {} });
let d = await gate.check(db, 'bad', '203.0.113.9');
ok(!d.ok && d.status === 401, 'unknown key → 401 (no allowlist information)');
d = await gate.check(db, 'good', '203.0.113.9');
ok(d.ok, 'allowed IP passes');
d = await gate.check(db, 'good', '192.0.2.1');
ok(!d.ok && d.status === 403 && d.code === 'IP_NOT_ALLOWED', 'other IP → 403');
d = await gate.check(db, 'good', null);
ok(!d.ok && d.status === 403, 'no trusted IP → 403 (fail closed)');
ok(calls.filter((c) => c === 'rtm_source_gate').length === 2, 'gate cached: one lookup for the known key (+1 for the unknown key, never cached)');
rules = [];
d = await gate.check(db, 'good', '192.0.2.1');
ok(!d.ok, 'within the cache window the old list still applies (≤ 45 s)');
clock += G.CACHE_MS + 1;
d = await gate.check(db, 'good', '192.0.2.1');
ok(d.ok, 'after the cache window the new (empty) list applies');
ok(bg.length === 1, 'rejections flushed by a single background write per source');
await gate.flushAll(db);
const items = JSON.parse(calls.find((c) => c.startsWith('[')) ?? '[]');
ok(items.some((x) => x.ip === '192.0.2.1' && x.reason === 'not_allowed' && x.count === 2) && items.some((x) => x.ip === '' && x.reason === 'no_trusted_ip'),
  'aggregated: per IP + reason with counts');

console.log(`\n${count - failures}/${count} passed`);
if (failures) { console.log(`${failures} FAILED`); process.exit(1); }
process.exit(0);
