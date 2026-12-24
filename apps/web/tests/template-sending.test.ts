import test from 'node:test';
import assert from 'node:assert/strict';
import { approvalNoteOk, describeSender, rulesForChannel, senderAfterPick } from '../src/lib/template-sending-model.ts';
import { publishBlockers } from '../src/lib/template-checks.ts';

test('sender of an account: direct, per traffic, never mixed, never keys', () => {
  assert.deepEqual(describeSender({ from_email: ' a@qa.test ', from_name: 'QA', api_key: 'x' }), { from_email: 'a@qa.test', from_name: 'QA' });
  const traffic = { message_traffic: { promotional: { enabled: true, config: { from_email: 'news@qa.test' } }, transactional: { enabled: true, config: { from_email: 'orders@qa.test', from_name: 'Orders' } } } };
  assert.deepEqual(describeSender(traffic), { from_email: 'news@qa.test' });
  traffic.message_traffic.promotional.enabled = false;
  assert.equal(describeSender(traffic).from_email, 'orders@qa.test');
  for (const bad of [null, undefined, 'x', {}, { message_traffic: null }]) assert.deepEqual(describeSender(bad), {});
});

test('choosing an account fills the sender; own text stays only where the account has none', () => {
  const one = { from_name: 'One', from_email: 'one@qa.test', reply_to: 'help@one.test' }, two = { from_email: 'two@qa.test' };
  assert.deepEqual(senderAfterPick({}, undefined, one), { ...one, sender_id: '' });
  const next = senderAfterPick(one, one, two);
  assert.equal(next.from_email, 'two@qa.test');
  assert.equal(next.reply_to, '', 'the reply address of the old account does not stay');
  assert.equal(senderAfterPick({ ...one, from_name: 'My own' }, one, two).from_name, 'My own');
});

test('rules per channel and the approval note', () => {
  const r = (id: string, channels: string[]) => ({ id, channels, position: 0, enabled: true });
  assert.deepEqual(rulesForChannel([r('a', []), r('b', ['email']), r('c', ['sms'])], 'email').map((x) => x.id), ['a', 'b']);
  assert.ok(!approvalNoteOk('  a ') && !approvalNoteOk('') && approvalNoteOk('ok 1') && !approvalNoteOk('x'.repeat(501)));
});

test('unfinished or email-style tokens stop publishing in every channel; good ones do not', () => {
  const push = (title: string) => publishBlockers('web_push', { title, body: 'x' } as never).length;
  assert.equal(push('Hi {{first_name|there}}'), 0);
  assert.ok(push('Hi {{first_name | default: "there"}}') && push('Hi {{first_name|"there"}}') && push('Hi {{first_name'));
  const email = (subject: string, body = '<style>@media (max-width:600px){.a{color:red}}</style><p>Hi {{ customer.first_name | default: "there" }}</p><a href="{{unsubscribe_url}}">Unsubscribe</a>') =>
    publishBlockers('email', { subject, html_body: body } as never).length;
  assert.equal(email('Hi {{customer.first_name}}'), 0);
  assert.ok(email('Hi {{first_name') && email('Hi', '<p>Hi {{first_name</p>'));
  const wa = (url: string) => publishBlockers('whatsapp', { body: 'Hi', category: 'UTILITY', buttons: [{ type: 'URL', text: 'Track', url }] } as never).length;
  assert.equal(wa('https://qa.test/{{id}}'), 0);
  assert.ok(wa('https://qa.test/{{id'));
  const rcs = (text: string) => publishBlockers('rcs', { format: 'text', description: 'Hi', suggestions: [{ type: 'reply', text }] } as never).length;
  assert.equal(rcs('Yes {{first_name}}'), 0);
  assert.ok(rcs('Yes {{first_name'));
});
