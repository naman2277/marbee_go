// Made-up shop for tools/local-db/serve.mjs.
export async function seed({ db, q, one }, A) {
  const P = 'production'; const names = ['Asha Rao', 'Ben Dsouza', 'Chitra Nair', 'Dev Shah', 'Esha Iyer', 'Farhan Khan', 'Gita Menon', 'Harsh Jain', 'Isha Roy', 'Jay Patil', 'Kiran Das', 'Leela Bose'];
  const m = [[12, 1800, 6, 420], [3, 1400, 210, 600], [0, 0, null, null], [5, 1200, 125, 700], [1, 900, 9, 9], [8, 2100, 20, 380], [2, 700, 420, 800], [4, 1500, 35, 300], [6, 1000, 95, 500], [2, 1300, 50, 120], [15, 2600, 3, 700], [1, 800, 260, 260]];
  await db.exec(`UPDATE tenants SET name = 'Test shop' WHERE id = '${A}'; INSERT INTO audience_semantic_roles (tenant_id, environment, role, event_type, amount_property) VALUES ('${A}','${P}','purchase','order','total') ON CONFLICT DO NOTHING;`);
  const prog = await one(`INSERT INTO loyalty_programs (tenant_id, environment, name, slug, status, settings) VALUES ('${A}','${P}','Test Club','test-club','active','{"point_value":0.25,"points_expiry_days":365}') RETURNING id`); const tiers = {};
  for (const [n, p, x, c] of [['Bronze', 0, 1, '#b45309'], ['Silver', 500, 1.5, '#64748b'], ['Gold', 2000, 2, '#ca8a04']]) tiers[n] = await one(`INSERT INTO loyalty_tiers (program_id, tenant_id, environment, name, slug, min_points, points_multiplier, color, sort_order) VALUES ($1,'${A}','${P}',$2,lower($2),$3,$4,$5,$3) RETURNING id`, [prog, n, p, x, c]);
  for (const [i, n] of names.entries()) {
    const [first, last] = n.split(' '); const id = await one(`INSERT INTO customers (tenant_id, environment, email, first_name, last_name, city, consent_email, consent_sms, mobile) VALUES ('${A}','${P}',$1,$2,$3,$4,$5,$6,$7) RETURNING id`, [`${first.toLowerCase()}@test.example`, first, last, i % 2 ? 'Pune' : 'Delhi', i !== 6, i % 3 === 0, `90000000${10 + i}`]);
    const [o, avg, l, f] = m[i]; await q(`INSERT INTO customer_metrics (tenant_id, environment, customer_id, orders, revenue, first_purchase_at, last_purchase_at, computed_at) VALUES ('${A}','${P}',$1,$2,$3,current_date-$4::int,current_date-$5::int,now())`, [id, o, o * avg, f, l]);
    if (i % 2 === 0 || i > 8) { const pts = [1890, 0, 120, 0, 60, 0, 640, 0, 1200, 300, 5200, 90][i]; const t = pts >= 2000 ? 'Gold' : pts >= 500 ? 'Silver' : 'Bronze'; const mem = await one(`INSERT INTO loyalty_members (tenant_id, environment, program_id, customer_id, tier_id, points_balance, lifetime_points) VALUES ('${A}','${P}',$1,$2,$3,0,0) RETURNING id`, [prog, id, tiers[t]]);
      if (pts) await q(`SELECT loyalty__post($1::uuid,'earn',$2,'seed:'||$1,$2,'T-100',now()+($3||' days')::interval,NULL)`, [mem, pts, i === 8 ? '12' : '200']); }
  }
  const offer = (p) => one(`SELECT upsert_loyalty_offer('${A}','${P}',NULL,$1)`, [{ channel: 'any', placement: 'any', status: 'active', ...p }]);
  const back = await offer({ name: 'Come back: 10% off', slug: 'come-back', offer_type: 'discount_percent', offer_value: 10, max_discount: 400, budget_total: 20000 });
  await offer({ name: '20% off', slug: 'twenty', offer_type: 'discount_percent', offer_value: 20 }); await offer({ name: '200 bonus points', slug: 'bonus-200', offer_type: 'points_bonus', offer_value: 200 }); await offer({ name: 'Gold gift', slug: 'gold-gift', offer_type: 'custom', offer_value: 1, cost_per_use: 150, required_tier_slug: 'gold', status: 'draft' });
  await one(`SELECT voucher_campaign_save('${A}','${P}',NULL,$1)`, [{ name: 'Come back code', code_pattern: 'BACK-', discount_type: 'percentage', discount_value: 10, max_discount_cap: 400, valid_days: 14, offer_id: back }]);
  await one(`SELECT decision_policy_save('${A}','${P}',NULL,$1)`, [{ name: 'Bring customers back', status: 'active', settings: { margin_pct: 45, typical_order_value: 1200, holdout_percent: 10, exploration_rate: 0.1, max_actions: 4, period_days: 30 } }]);
}

/** Ten weeks of made-up decisions and orders, so the Results screen has something to show. */
export async function history({ db, q, one }, A) {
  const P = 'production'; const pol = await one(`SELECT id FROM offer_decision_policies WHERE slug = 'bring-customers-back'`); let s = 11; const rnd = () => (s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296;
  await q(`UPDATE offer_decision_policies SET holdout_since = now() - interval '100 days', settings = settings || '{"holdout_percent":25}' WHERE id = $1`, [pol]);
  await q(`UPDATE offer_decision_policies SET holdout_since = now() - interval '100 days' WHERE id = $1`, [pol]);
  const ids = (await q(`WITH c AS (INSERT INTO customers (tenant_id, environment, email, first_name, consent_email) SELECT '${A}','${P}','guest'||g||'@test.example','Guest '||g,true FROM generate_series(1,900) g RETURNING id), m AS (INSERT INTO customer_metrics (tenant_id, environment, customer_id, orders, revenue, first_purchase_at, last_purchase_at, computed_at) SELECT '${A}','${P}',id,3,3600,current_date-600,current_date-220,now() FROM c) SELECT id FROM c`)).map((x) => x.id);
  for (let w = 9; w >= 1; w -= 1) {
    const now = new Date(Date.now() - w * 8 * 864e5).toISOString(); await db.exec('BEGIN'); await q(`SELECT decision__run($1,$2,$3,$4,'{}',true,$5,$6)`, [A, P, pol, ids.slice((9 - w) * 100, (9 - w) * 100 + 100), 'week' + w, now]); await db.exec('COMMIT');
    for (const d of await q(`SELECT customer_id c, arm, voucher_code_id v, id FROM customer_decisions WHERE request_key = $1`, ['week' + w])) if (rnd() < (d.arm === 'none' ? 0.09 : 0.22)) await q(`INSERT INTO events (tenant_id, environment, customer_id, event_type, timestamp, properties) VALUES ('${A}','${P}',$1,'order',$2::timestamptz + interval '2 days',$3)`, [d.c, now, { total: 1200, order_id: d.id.slice(0, 8), ...(d.v ? { coupon_code: await one('SELECT code FROM coupon_codes WHERE id=$1', [d.v]) } : {}) }]);
    await q(`UPDATE customer_decisions SET shown_at = decided_at + interval '1 hour', clicked_at = CASE WHEN hashtext(id::text) % 4 = 0 THEN decided_at + interval '2 hours' END WHERE request_key = $1 AND arm <> 'none'`, ['week' + w]);
  }
  await q(`INSERT INTO events (tenant_id, environment, event_type, timestamp, properties) VALUES ('${A}','${P}','order',now() - interval '1 hour','{"total":900}')`); await q('SELECT decision_learn_tick()');
  await q(`INSERT INTO web_push_subscribers (tenant_id, environment, fcm_token, customer_id, subscription_status, permission_status, browser, os, device) SELECT '${A}','${P}','made-up-'||c.id,c.id,'active','granted','Chrome','Android','mobile' FROM customers c WHERE c.tenant_id='${A}' ORDER BY c.email LIMIT 60`);
}

// Made-up message templates, one or more per channel (Content → Templates).
export async function templates({ q }, A) {
  // Made-up sending accounts and suppression rules for the template settings (no keys: nothing can be sent).
  for (const [channel, type, name, isDefault, config] of [
    ['email', 'smtp', 'QA Newsletter account', true, { from_name: 'Test shop', from_email: 'news@qa-shop.test', reply_to: 'help@qa-shop.test' }],
    ['email', 'sendgrid', 'QA Orders account', false, { from_name: 'Test shop orders', from_email: 'orders@qa-shop.test' }],
    ['web_push', 'vapid', 'QA Website push', true, { from_name: 'Test shop' }],
    ['web_push', 'vapid', 'QA Blog push', false, { from_name: 'Test shop blog' }],
    ['sms', 'twilio', 'QA SMS account', true, { message_traffic: { promotional: { enabled: true, config: { sender_id: 'QASHOP' } } } }],
  ]) await q("INSERT INTO channel_providers (tenant_id, environment, channel, provider_type, name, status, is_default, config) VALUES ($1,'production',$2,$3,$4,'active',$5,$6)", [A, channel, type, name, isDefault, config]);
  for (const [name, kind, params, enabled] of [
    ['QA Three messages a week', 'frequency_cap', { max: 3, days: 7, scope: 'channel' }, false],
    ['QA Not to Pune', 'field_equals', { field: 'city', value: 'Pune' }, false],
    ['QA Failed last month', 'recent_bounce', { days: 30 }, true],
  ]) await q("INSERT INTO suppression_rules (tenant_id, environment, name, kind, params, enabled) VALUES ($1,'production',$2,$3,$4,$5)", [A, name, kind, params, enabled]);

  const P = 'production'; const block = (id, type, content, styles = {}) => ({ id, type, content, styles: { padding_top: 16, padding_bottom: 16, padding_left: 24, padding_right: 24, ...styles } });
  const add = (name, channel, status, content, settings = {}, days = 0) => q(`INSERT INTO content_templates (tenant_id, environment, name, slug, channel, status, content, settings, created_at, updated_at) VALUES ('${A}','${P}',$1,$2,$3,$4,$5,$6,now()-($7||' days')::interval,now()-($7||' days')::interval)`, [name, name.toLowerCase().replace(/[^a-z0-9]+/g, '_'), channel, status, content, settings, String(days)]);
  await add('QA Monsoon sale email', 'email', 'draft', { subject: 'Hi {{customer.first_name}}, the monsoon sale is on', preheader: 'Up to 30% off until Sunday', from_name: 'Test Shop', from_email: 'news@test.example', reply_to: 'help@test.example', enabled_versions: ['html', 'text'], html_body: '', text_body: '',
    builder_state: { blocks: [block('t1', 'title', { text: 'The monsoon sale is on', heading_level: 'h1' }, { alignment: 'center' }), block('p1', 'paragraph', { text: 'Hi {{customer.first_name}}, raincoats and umbrellas are up to 30% off until Sunday.' }), block('b1', 'button', { text: 'See the sale', url: 'https://shop.example/monsoon' }, { bg_color: '#0f766e', text_color: '#ffffff', alignment: 'center' }), block('d1', 'divider', {}), block('f1', 'footer', { company: 'Test Shop', address: '12 Example Road, Pune', unsubscribe_url: 'https://shop.example/unsubscribe' })],
      theme: { canvas_bg: '#f1f5f9', card_bg: '#ffffff', text_color: '#334155', heading_color: '#0f172a', primary_color: '#0f766e', font_family: 'Arial, sans-serif', max_width: 600, border_radius: 8 } } }, {}, 1);
  await add('QA Order receipt', 'email', 'published', { subject: 'Your order {{order_id}}', preheader: '', enabled_versions: ['html'], html_body: '<!doctype html><html><body style="font-family:Arial"><h1>Thank you</h1><p>Hi {{ customer.first_name | default: "there" }}, order {{order_id}} is confirmed.</p><a href="https://shop.example/orders">View order</a></body></html>', text_body: '' }, {}, 9);
  await add('QA Cart reminder push', 'web_push', 'published', { title: 'Your cart is waiting', body: 'Hi {{first_name|there}}, your items are still here.', action_url: 'https://shop.example/cart', icon_url: 'https://shop.example/icon.png', actions: [{ action: 'a1', title: 'Open cart', url: 'https://shop.example/cart' }, { action: 'a2', title: 'Later', url: 'https://shop.example/' }], ttl_hours: 12, require_interaction: true }, {}, 2);
  await add('QA Diwali greeting push', 'web_push', 'draft', { title: 'शुभ दीपावली, {{first_name|दोस्त}}!', body: 'आज की खास छूट देखें।', action_url: 'https://shop.example/diwali', icon_url: 'https://shop.example/icon.png', ttl_hours: 24 }, {}, 4);
  await add('QA Shipping SMS', 'sms', 'in_review', { message: 'Hi {{first_name}}, order {{order_id}} has shipped. Reply STOP to opt out.' }, { sender_id: 'TSTSHP' }, 3);
  await add('QA Order update WhatsApp', 'whatsapp', 'draft', { template_format: 'standard', category: 'UTILITY', language: 'en', header: { format: 'TEXT', text: 'Order update' }, body: 'Hi *{{first_name}}*, order {{order_id}} is on its way.', footer: 'Test Shop', buttons: [{ type: 'URL', text: 'Track order', url: 'https://shop.example/track' }, { type: 'QUICK_REPLY', text: 'Need help' }] }, { from_name: 'Test Shop' }, 5);
  await add('QA New arrivals RCS', 'rcs', 'draft', { format: 'rich_card', title: 'New arrivals', description: 'Hi {{first_name}}, the winter range is here.', media: { url: '', height: 'MEDIUM' }, suggestions: [{ type: 'open_url', text: 'Shop now', url: 'https://shop.example/new' }, { type: 'reply', text: 'Not now' }], fallback: { channel: 'sms', text: 'The winter range is here: https://shop.example/new' } }, { from_name: 'Test Shop' }, 6);
}
