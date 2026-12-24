// A customer added by a form shows the form's name as source (sql/216). Run: node supabase/tests/sql/216_customer_source_form.test.mjs
import { formLab, reporter, A, B } from '../functions/_form_harness.mjs';
import { sqlFile } from './_loyalty_harness.mjs';
const L = await formLab(), { db, q, one } = L, { ok, done } = reporter();
const mail = () => L.field('email', 'email', { required: true }), src = async (e) => (await q('SELECT source FROM customers WHERE email = $1', [e]))[0]?.source;
const named = async (name) => { const f = await L.form([mail()]); await q('UPDATE forms SET name = $2 WHERE id = $1', [f.id, name]); return f; };
const webinar = await named("Webinar: Asha's 50% day"), other = await named('Other form');

await L.send(webinar, { email: 'new@src.test' });
ok(await src('new@src.test') === "form:Webinar: Asha's 50% day", 'a new customer gets the name of the form', await src('new@src.test'));
await L.send(other, { email: 'new@src.test' });
ok((await src('new@src.test')).startsWith('form:Webinar'), 'a second form does not change where the customer came from');
await q("INSERT INTO customers (tenant_id, environment, email, source) VALUES ($1,'production','import@src.test','csv import'), ($1,'production','lonely@src.test','form'), ($1,'production','bot@src.test','chatbot:Helper')", [A]);
await L.send(webinar, { email: 'import@src.test' });
ok(await src('import@src.test') === 'csv import', 'a known customer keeps the earlier source');

// customers from before this script
await q("UPDATE customers SET source = 'form' WHERE email = 'new@src.test'");
await q("INSERT INTO customers (tenant_id, environment, email, source) VALUES ($1,'production','b@src.test','form')", [B]);
const run = () => db.exec(sqlFile(216)); await run(); await run();
ok((await src('new@src.test')).startsWith('form:Webinar'), 'an earlier customer gets the name of the first form answered', await src('new@src.test'));
ok(await src('lonely@src.test') === 'form' && await src('b@src.test') === 'form', 'without a response the source stays "form"');
ok(await src('import@src.test') === 'csv import' && await src('bot@src.test') === 'chatbot:Helper', 'other sources are not touched');
ok(!await one("SELECT has_function_privilege('anon', 'form__customer(forms, jsonb)', 'EXECUTE') OR has_function_privilege('authenticated', 'form__customer(forms, jsonb)', 'EXECUTE')"), 'the function cannot be called from a browser');
done('216');
