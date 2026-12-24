// "Create with AI" (D-095): whatever the AI answers, the form that comes out can be used. Run: node supabase/tests/functions/form-ai-draft.test.mjs
import { draftFromAi, formAiPrompt } from '../../../apps/web/src/lib/form-ai-draft.ts';
import { checkForm } from '../../functions/_shared/form-rules.ts';
let bad = 0; const ok = (c, n, got) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${c ? '' : `  got ${JSON.stringify(got)}`}`); if (!c) bad += 1; };
const good = { name: 'Fintech webinar', description: 'Join us', submit_label: 'Register', theme_preset: 'teal', fields: [
  { name: 'Work Email', label: 'Work email', field_type: 'email', required: true, width: 'half' }, { name: 'work_email', label: 'Again', field_type: 'email' },
  { name: 'diet', label: 'Diet', field_type: 'radio', options: ['Vegan', 'Vegan', 'None'] }, { name: 'size', label: 'Size', field_type: 'select', options: ['One'] },
  { name: 'news', label: 'Send me news', field_type: 'consent', required: true, default_value: 'true' }, { name: 'x', label: 'Odd', field_type: 'password' }, { label: '' }, null, { name: '名前', label: '名前<script>', field_type: 'text' }] };
let d = draftFromAi(JSON.stringify(good), 'r', true);
ok(d.fields.map((f) => f.name).join() === 'work_email,work_email_2,diet,size,news,x,question_7', 'names are clean and unique; empty questions left out', d.fields.map((f) => f.name));
ok(d.fields[2].options.join() === 'Vegan,None' && d.fields[3].field_type === 'text' && d.fields[5].field_type === 'text', 'choices without choices and unknown types become text');
ok(d.fields[4].required === false && !('default_value' in d.fields[4]), 'consent is never forced and never ticked beforehand', d.fields[4]);
ok(!JSON.stringify(d).includes('<script') && d.theme.preset === 'teal' && d.banner.enabled, 'no tags; colours and banner kept');
ok(draftFromAi('```json\n' + JSON.stringify(good) + '\n```', 'r', false)?.banner.enabled === false, 'an answer in a code block is read; banner off');
ok(['', 'Sorry, I cannot', '{"fields":[]}', '{"fields":"no"}', '{"name":', '[]', '{"fields":[{"label":""}]}'].every((x) => draftFromAi(x, 'r', true) === null), 'no usable form: null, never a crash');
d = draftFromAi(JSON.stringify({ fields: Array.from({ length: 40 }, (_, i) => ({ label: `Q${i}` })) }), 'r', true); ok(d.fields.length === 12 && d.name === 'Untitled form' && d.settings.submit_label === 'Submit', 'at most 12 questions; missing texts filled');
ok(checkForm(d.fields, { q0: 'a' }).problems.length === 0, 'the form accepts an answer with the same rules as the server');
ok(formAiPrompt('abc').includes('abc'), 'the request is in the prompt');
console.log(bad ? `${bad} FAILED` : 'All passed: form-ai-draft'); process.exit(bad ? 1 : 0);
