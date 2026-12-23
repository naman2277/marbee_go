// Forms for tools/local-db/serve.mjs: the real form-submit code (supabase/functions/form-submit) on the local database, files in
// memory, and a few made-up forms with responses that went the real way (open, human check, send).
import { formLab } from '../../supabase/tests/functions/_form_harness.mjs';

const field = (name, label, field_type = 'text', more = {}) => ({ id: name, name, label, field_type, ...more });
const fields = (...f) => f.map((x, i) => ({ ...x, sort_order: i }));
const mail = field('email', 'Email address', 'email', { required: true, placeholder: 'you@example.com' });
const html = `<style>body{font-family:sans-serif;padding:16px}input,button{display:block;margin:8px 0 16px;padding:10px;width:100%;box-sizing:border-box}</style>
<h1>Get the guide</h1>
<form onsubmit="event.preventDefault();document.body.dataset.fake=1">
<label>Email<input type="email" name="email" required></label><label>Name<input name="name"></label><button type="submit">Send me the guide</button></form>`;

export const FORMS = {
  'all-fields': ['Everything form', fields(
    field('intro', 'About you', 'heading', { content: 'All kinds of questions on one form.' }),
    field('full_name', 'Your name', 'text', { required: true, width: 'half', max_length: 80 }), { ...mail, width: 'half' },
    field('phone', 'Phone', 'phone', { width: 'half' }), field('site', 'Website', 'url', { width: 'half' }),
    field('age', 'Age', 'number', { min_value: 18, max_value: 120, width: 'half' }), field('birthday', 'Preferred date', 'date', { width: 'half' }),
    field('p2', 'Your interests', 'page_break'),
    field('city', 'City', 'select', { options: ['Pune', 'Delhi', 'Mumbai', 'Other'], required: true }),
    field('other_city', 'Which city?', 'text', { required: true, condition: { field: 'city', operator: 'equals', value: 'Other' } }),
    field('size', 'Size', 'radio', { options: ['S', 'M', 'L'] }), field('likes', 'What do you like?', 'multiselect', { options: ['Shoes', 'Bags', 'Shirts'] }),
    field('stars', 'How do you rate us?', 'rating', { max_value: 5 }), field('line', 'Line', 'divider'),
    field('p3', 'Last step', 'page_break'),
    field('message', 'Message', 'textarea', { max_length: 500, help_text: 'Up to 500 characters.' }),
    field('proof', 'Upload a photo or PDF', 'file', { accept: ['image', 'pdf'], max_files: 2, max_size_mb: 2 }),
    field('gift', 'Gift wrap', 'checkbox', { placeholder: 'Please wrap it as a gift' }),
    field('news', 'Marketing', 'consent', { placeholder: 'Yes, send me offers by email and SMS. I can stop at any time.', consent_purpose: 'marketing', consent_channels: ['email', 'sms'], consent_version: 1 }),
    field('terms', 'Terms', 'consent', { required: true, placeholder: 'I agree to the terms.' }), field('utm_source', 'Source', 'hidden')),
  { description: 'One form with every field type, three steps and a condition.', show_progress_bar: true, save_and_resume: true, submit_label: 'Send', privacy: { notice_url: 'https://example.com/privacy', notice_text: 'We use your details only to answer you.' }, security: { captcha: { provider: 'proof_of_work' } } }],
  contact: ['Contact us', fields(field('name', 'Your name', 'text', { required: true }), mail, field('message', 'Message', 'textarea')), { security: { captcha: { provider: 'proof_of_work' } } }],
  'keys-missing': ['Turnstile without keys', fields(mail), { security: { captcha: { provider: 'turnstile' } } }],
  'old-captcha': ['Old form with the old captcha switch', fields(mail), { captcha_enabled: true, captcha_type: 'smart_math' }],
  html: ['Pasted HTML form', fields({ ...mail, label: 'Email' }, field('name', 'Name')), { build_mode: 'html', captcha_enabled: true, captcha_type: 'smart_math', html_content: html }],
  closed: ['Closed contest', fields(mail), { accepting_responses: false, closed_message: 'The contest is over. Thank you!' }],
  redirect: ['With redirect', fields(mail), { submit_action: 'redirect', redirect_url: 'https://example.com/thanks' }],
  draft: ['A form that is not ready, with a rather long name to see how the list and the top bar deal with it', fields(field('first', 'First question')), {}, 'draft'],
};

export async function startForms(ctx) {
  const lab = await formLab({ db: ctx });
  await ctx.db.exec("INSERT INTO role_permissions (role_id, permission_id) SELECT 'aaaaaaaa-0000-0000-0000-0000000000a1', id FROM permissions ON CONFLICT DO NOTHING");
  const made = {};
  for (const [slug, [name, f, settings, status]] of Object.entries(FORMS)) made[slug] = await lab.form(f, settings, { slug, name, status });
  const names = ['Asha Rao', 'Ben Dsouza', 'Meera Pillai', 'Om Verma', 'Tara Sen', 'Zoya Ali'];
  for (let i = 0; i < 40; i += 1) {
    const n = names[i % 6], ip = { 'cf-connecting-ip': `198.18.0.${i + 1}` }, o = await lab.open(made.contact, {}, ip);
    lab.clock += 2000;
    const check = o.challenge ? { captcha_token: o.challenge.token, captcha_answer: await lab.solve(o.challenge) } : {};
    const data = { name: `${n} ${i}`, email: `${n.split(' ')[0].toLowerCase()}${i}@example.test`, message: i === 3 ? 'A very long message. '.repeat(30) : `Question ${i}` };
    const r = await lab.post({ form_id: made.contact.id, token: o.token, ...check, data, source: { utm_source: i % 2 ? 'instagram' : 'google' } }, ip);
    if (!r.ok && i === 0) console.log('seed response:', JSON.stringify(r).slice(0, 300));
  }
  await lab.settle();
  lab.clock = 0;
  return { lab, made };
}

/** One request of the browser to the function, or to a file. */
export async function answer(forms, req, url, bytes) {
  const json = (status, o) => ({ status, type: 'application/json', body: Buffer.from(JSON.stringify(o)) });
  if (url.pathname === '/functions/v1/form-submit') {
    const headers = new Headers();
    for (const k of ['content-type', 'origin', 'referer', 'user-agent', 'authorization']) if (typeof req.headers[k] === 'string') headers.set(k, req.headers[k]);
    headers.set('cf-connecting-ip', '192.0.2.10');
    const r = await forms.lab.handler(new Request('http://local/functions/v1/form-submit', { method: req.method, headers, body: bytes.length ? bytes : undefined }));
    return { status: r.status, type: 'application/json', body: Buffer.from(await r.arrayBuffer()) };
  }
  const path = url.pathname.split('/object/sign/form-files/')[1] ?? '';
  if (req.method === 'POST') return json(200, { signedURL: `/object/sign/form-files/${path}?token=local` });
  const f = forms.lab.files.get(decodeURIComponent(path));
  return f ? { status: 200, type: f.mime, body: Buffer.from(f.bytes), name: url.searchParams.get('download') } : json(404, { message: 'no such file' });
}
