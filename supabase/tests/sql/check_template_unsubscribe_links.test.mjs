// The read-only query of D-103 on PGlite: finds foreign and missing unsubscribe links, and changes nothing.
// Run: node supabase/tests/sql/check_template_unsubscribe_links.test.mjs
import { readFileSync } from 'node:fs';
import { setup } from './_journey_harness.mjs';

const T = await setup();
const { ok, db, one, A } = T;
const file = (f) => readFileSync(`supabase/sql/${f}`, 'utf8').replace(/\r\n/g, '\n');
if (!(await one("SELECT to_regclass('public.content_templates')"))) for (const f of ['33_content_templates.sql', '34_content_templates_channels.sql']) await db.exec(file(f));
const add = (name, html, extra = {}, channel = 'email') => db.query(
  "INSERT INTO content_templates (tenant_id, environment, name, slug, channel, content, settings) VALUES ($1,'production',$2,$2,$3,$4,'{}')", [A, name, channel, { html_body: html, ...extra }]);
const own = '<a href="{{unsubscribe_url}}" style="color:red">Unsubscribe</a>';
await add('good', `<p>Hi</p>${own}`);
await add('old-basic', '<a href="https://themyracool.com/unsubscribe">Unsubscribe</a>');
await add('foreign', `${own}<a style="x" href='https://other.example/x?id=1'>Unsubscribe here</a>`);
await add('foreign-in-amp', own, { amp_html: '<a href="https://other.example/opt-out">Stop</a>' });
await add('missing', '<p>Sale</p><a href="https://shop.example/">Shop</a>');
await add('receipt', '<p>Paid</p>', { service_message: true });
await add('empty', '');
await add('sms', 'https://other.example/unsubscribe', {}, 'sms');
const config = { html_body: '<a href="https://themyracool.com/unsubscribe">Unsubscribe</a>' };
await db.query("INSERT INTO data_jobs (tenant_id, environment, name, job_type, status, workflow_json) VALUES ($1,'production','campaign-copy','journey_workflow','active',$2)", [A, { steps: [{ id: 's1', type: 'action_email', config }, { id: 's2', type: 'source' }] }]);
const j = await one("INSERT INTO journeys (tenant_id, environment, name) VALUES ($1,'production','journey-copy') RETURNING id", [A]);
await db.query('INSERT INTO journey_versions (journey_id, version_number, canvas_json) VALUES ($1,77,$2)', [j, { nodes: [{ id: 'n', data: { config } }] }]);

const sql = file('tools/check_template_unsubscribe_links.sql');
ok(!/\b(insert|update|delete|alter|drop|create|grant)\b/i.test(sql.replace(/--.*$/gm, '')), 'the query only reads');
const before = await one('SELECT md5(string_agg(t::text, $1 ORDER BY id)) FROM content_templates t', ['|']);
const rows = (await db.exec(sql)).at(-1).rows;
const got = Object.fromEntries(rows.map((r) => [r.name, r.problem.split(' (')[0]]));
const sample = 'Link of the sample company', other = "Unsubscribe link that is not Marbee's";
const want = { 'old-basic': sample, 'campaign-copy': sample, 'journey-copy': sample, foreign: other, 'foreign-in-amp': other, missing: 'No unsubscribe link' };
ok(Object.keys(got).length === Object.keys(want).length && Object.entries(want).every(([k, v]) => got[k] === v), 'finds exactly the wrong ones', got);
ok(rows.find((r) => r.name === 'foreign')?.links === 'https://other.example/x?id=1', 'shows the address of the link');
ok(before === await one('SELECT md5(string_agg(t::text, $1 ORDER BY id)) FROM content_templates t', ['|']), 'nothing changed');
T.finish();
