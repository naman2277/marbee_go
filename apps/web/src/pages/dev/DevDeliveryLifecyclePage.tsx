import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { SendPushActivityConfigurator } from '@/components/channels/SendPushActivityConfigurator';
import { DeliveriesLifecyclePanel, DeliveryDetailView, SendNowDialog, type DeliveryTab } from '@/components/campaigns/DeliveryLifecycle';
import type { EngagementQuery, EngagementRow } from '@/lib/campaign-deliveries-api';
import { foldDeliveryCounts, type CampaignDeliveryRow, type DeliveryCountRow } from '@/lib/campaign-delivery-lifecycle';
import type { RecipientPage, RecipientQuery, RecipientRow } from '@/lib/campaign-deliveries-api';

/*
 * Dev harness (D-030): the real delivery lifecycle components with sample data. Nothing talks to the server.
 * ?screen=overview | confirm | content | audience | exclusions | push-step   &phase=after (after Send now)
 */

const now = Date.now();
const at = (min: number) => new Date(now - min * 60_000).toISOString();
const uuid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;

function delivery(i: number, name: string, status: string, extra: Partial<CampaignDeliveryRow> = {}): CampaignDeliveryRow {
  return {
    id: `d${i}aa1042-0000-4000-8000-00000000000${i}`,
    tenant_id: 't',
    environment: 'production',
    campaign_id: 'c1',
    run_id: `r${i}f21a00-0000-4000-8000-000000000000`,
    job_id: 'j1',
    node_id: 'send',
    delivery_key: 'j1:send',
    name,
    channel: 'web_push',
    status,
    stats: { channel_name: 'Shop website (Firebase)', template_name: 'Diwali sale — push' },
    content: {
      title: 'Diwali sale is live 🪔',
      body: 'Up to 40% off sitewide. Today only.',
      click_url: 'https://shop.example.com/diwali?utm_campaign=diwali_2026',
    },
    content_snapshot: {},
    created_at: at(30 + i),
    started_at: at(30 + i),
    ready_at: ['ready', 'sending', 'sent', 'cancelled'].includes(status) ? at(28 + i) : null,
    confirmed_at: ['sending', 'sent'].includes(status) ? at(20) : null,
    confirmed_by_name: ['sending', 'sent'].includes(status) ? 'Naman' : null,
    cancelled_at: null,
    cancelled_by_name: null,
    completed_at: status === 'sent' ? at(5) : null,
    error: null,
    ...extra,
  };
}

const EXCLUDED_REASONS: Array<[string, string, number]> = [
  ['No active Web Push subscription', 'Channel reachability', 3410],
  ['On exclusion list', 'Staff and test accounts', 612],
  ['Customer deleted, merged or missing', 'Customer profile', 288],
];

function countRows(id: string, phase: 'before' | 'after'): DeliveryCountRow[] {
  const rows: DeliveryCountRow[] = EXCLUDED_REASONS.map(([reason, rule, n]) => ({ delivery_id: id, status: 'excluded', reason, rule, n }));
  if (phase === 'before') rows.push({ delivery_id: id, status: 'pending', reason: null, rule: null, n: 44610 });
  else {
    rows.push({ delivery_id: id, status: 'sent', reason: null, rule: null, n: 43912 });
    rows.push({ delivery_id: id, status: 'failed', reason: 'Browser subscription expired', rule: null, n: 498 });
    rows.push({ delivery_id: id, status: 'failed', reason: 'Push service error: 400 invalid payload', rule: null, n: 200 });
  }
  return rows;
}

const PEOPLE = [
  ['Ananya', 'Iyer', 'Bengaluru', 'Karnataka'],
  ['Kabir', 'Singh', 'Delhi', 'Delhi'],
  ['Meera', 'Joshi', 'Pune', 'Maharashtra'],
  ['Arjun', 'Reddy', 'Hyderabad', 'Telangana'],
  ['Diya', 'Shah', 'Ahmedabad', 'Gujarat'],
  ['Neel', 'Banerjee', 'Kolkata', 'West Bengal'],
  ['Aarav', 'Mehta', 'Mumbai', 'Maharashtra'],
  ['Priya', 'Nair', 'Kochi', 'Kerala'],
  ['Rohan', 'Gupta', 'Jaipur', 'Rajasthan'],
  ['Sneha', 'Kulkarni', 'Nagpur', 'Maharashtra'],
];

function person(i: number): Record<string, unknown> {
  const [first, last, city, state] = PEOPLE[i % PEOPLE.length];
  return {
    id: uuid(i),
    first_name: first,
    last_name: last,
    email: `${first.toLowerCase()}.${last.toLowerCase()[0]}${i}@example.com`,
    mobile: `+91 98${String(400000000 + i * 7919).slice(0, 8)}`,
    city,
    state,
    country: 'India',
    gender: i % 2 ? 'Male' : 'Female',
    dob: `199${i % 10}-0${(i % 9) + 1}-1${i % 9}`,
    consent_web_push: true,
    status: 'active',
  };
}

// Engagement sample: Asha clicked 3 times (2 repeats), Ravi opened once, an anonymous device clicked once.
async function fakeEngagement(q: EngagementQuery): Promise<{ rows: EngagementRow[]; total: number }> {
  const base = Date.parse('2026-12-05T13:10:00Z');
  const ev = (i: number, who: 'asha' | 'ravi' | 'dev', event: 'opened' | 'clicked', min: number, repeat: boolean): EngagementRow => ({
    event_id: `e${i}`, event, occurred_at: new Date(base + min * 60_000).toISOString(), repeat, channel: 'web_push', message_id: `m-${who}-0000-0000`,
    customer_id: who === 'dev' ? null : who === 'asha' ? '11111111-1111-1111-1111-111111111111' : '22222222-2222-2222-2222-222222222222',
    subscriber_id: who === 'dev' ? 'dddddddd-dddd-dddd-dddd-dddddddddddd' : null,
    customer: who === 'asha' ? { first_name: 'Asha', last_name: 'Rao', email: 'asha@example.com' } : who === 'ravi' ? { first_name: 'Ravi', last_name: 'K', email: 'ravi@example.com' } : null,
    device: who === 'dev' ? { browser: 'Chrome', os: 'Windows' } : null,
    detail: event === 'clicked' ? { click_url: 'https://shop.example.com/diwali' } : {}, person_events: 0,
  });
  let all = [ev(1, 'asha', 'clicked', 1, false), ev(2, 'asha', 'clicked', 4, true), ev(3, 'asha', 'clicked', 9, true), ev(4, 'ravi', 'opened', 2, false), ev(5, 'dev', 'clicked', 6, false)];
  if (q.event) all = all.filter((r) => r.event === q.event);
  const key = (r: EngagementRow) => r.customer_id ?? r.subscriber_id ?? '';
  all = all.map((r) => ({ ...r, person_events: all.filter((x) => key(x) === key(r)).length }));
  if (q.unique) {
    const by = new Map<string, EngagementRow>();
    for (const r of [...all].sort((a, b) => (q.pick === 'oldest' ? 1 : -1) * (Date.parse(a.occurred_at) - Date.parse(b.occurred_at)))) if (!by.has(key(r))) by.set(key(r), r);
    all = [...by.values()];
  }
  all.sort((a, b) => (q.dir === 'asc' ? 1 : -1) * (Date.parse(a.occurred_at) - Date.parse(b.occurred_at)));
  return { rows: all, total: all.length };
}

function fakeLoader(phase: 'before' | 'after') {
  return async (q: RecipientQuery): Promise<RecipientPage> => {
    const all: RecipientRow[] = [];
    if (q.view === 'excluded') {
      EXCLUDED_REASONS.forEach(([reason, rule], g) => {
        for (let k = 0; k < 4; k++) {
          const i = 100 + g * 10 + k;
          all.push({ log_id: `x${i}`, customer_id: uuid(i), status: 'excluded', reason, rule, message_id: null, updated_at: at(28), customer: person(i) });
        }
      });
    } else {
      for (let i = 0; i < 12; i++) {
        const failed = phase === 'after' && (i === 1 || i === 4);
        all.push({
          log_id: `l${i}`,
          customer_id: uuid(i),
          status: phase === 'before' ? 'pending' : failed ? 'failed' : 'sent',
          reason: phase === 'before' ? 'Waiting for Send now' : failed ? (i === 1 ? 'Browser subscription expired' : 'Push service error: 400 invalid payload') : 'Sent',
          rule: failed ? 'Push service' : null,
          message_id: phase === 'before' ? null : `7f3a${i}c2e-91b4-4d10-8a77-0c3e5b2d${String(i).padStart(4, '0')}`,
          updated_at: phase === 'before' ? at(28) : at(19),
          customer: person(i),
        });
      }
    }
    const rows = all.filter((r) => (!q.status || r.status === q.status) && (!q.reason || r.reason === q.reason) && (!q.search || JSON.stringify(r.customer).toLowerCase().includes(q.search.toLowerCase())));
    const total = q.view === 'excluded' ? (q.reason ? EXCLUDED_REASONS.find((e) => e[0] === q.reason)?.[2] ?? rows.length : 4310) : q.status ? rows.length : 44610;
    return { rows: rows.slice(q.offset, q.offset + q.limit), total };
  };
}

const DEV_TENANT = '00000000-0000-0000-0000-000000000001';

function seedPushStep(qc: ReturnType<typeof useQueryClient>) {
  const p = (id: string, name: string, isDefault: boolean, status: 'active' | 'disabled') => ({
    id, tenantId: DEV_TENANT, environment: 'production', channel: 'web_push' as const, providerType: 'firebase', name,
    config: {}, credentials: {}, status, isDefault, createdAt: at(9000), updatedAt: at(9000),
  });
  qc.setQueryData(['channel-providers', DEV_TENANT, 'production', 'web_push'], [
    p(uuid(901), 'Shop website (Firebase)', true, 'active'),
    p(uuid(902), 'Blog (Firebase)', false, 'active'),
    p(uuid(903), 'Old staging site', false, 'disabled'),
  ]);
  const t = (i: number, name: string, status: 'draft' | 'published', content: Record<string, string>) => ({
    id: uuid(i), tenant_id: DEV_TENANT, environment: 'production', name, slug: name.toLowerCase().replace(/W+/g, '-'),
    channel: 'web_push', content, settings: {}, status, created_at: at(5000), updated_at: at(5000),
  });
  qc.setQueryData(['content-templates', DEV_TENANT, 'production'], [
    t(911, 'Diwali sale — push', 'published', { title: 'Diwali sale is live 🪔', body: 'Up to 40% off sitewide. Today only.', action_url: 'https://shop.example.com/diwali', icon_url: '', image_url: '' }),
    t(912, 'Back in stock', 'draft', { title: 'It is back!', body: 'The item on your wishlist is back in stock.', action_url: 'https://shop.example.com/wishlist' }),
  ]);
}

function DevPushStep() {
  const qc = useQueryClient();
  const [seeded] = useState(() => { seedPushStep(qc); return true; });
  const [label, setLabel] = useState('Diwali — Push');
  const [config, setConfig] = useState<Record<string, unknown>>({ provider: 'web', provider_id: '', content_template_id: '', title: '', body: '', icon: '', image: '', url: '' });
  if (!seeded) return null;
  return (
    <div className="grid gap-6 lg:grid-cols-[420px_minmax(0,1fr)]">
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <SendPushActivityConfigurator activityName={label} onActivityNameChange={setLabel} config={config} onChange={setConfig} tenantId={DEV_TENANT} environment="production" columns={["first_name", "last_name", "city", "points", "customer_id"]} />
      </div>
      <pre className="h-fit overflow-auto rounded-2xl bg-slate-900 p-4 text-[11px] text-emerald-200">{JSON.stringify(config, null, 2)}</pre>
    </div>
  );
}

export function DevDeliveryLifecyclePage() {
  const params = new URLSearchParams(window.location.search);
  const screen = params.get('screen') ?? 'overview';
  if (screen === 'push-step') {
    return (
      <div className="min-h-screen bg-slate-50 p-6">
        <p className="mb-4 inline-block rounded-full bg-amber-100 px-3 py-1 text-[11px] font-semibold text-amber-800">Dev harness · Web Push Send step · sample channels and templates</p>
        <DevPushStep />
      </div>
    );
  }
  const phase: 'before' | 'after' = params.get('phase') === 'after' ? 'after' : 'before';
  const [tab, setTab] = useState<DeliveryTab>(screen === 'audience' || screen === 'exclusions' || screen === 'engagement' ? screen : 'content');
  const [dialog, setDialog] = useState(screen === 'confirm');

  const main = delivery(1, 'Diwali offer', phase === 'after' ? 'sent' : 'ready');
  const list: CampaignDeliveryRow[] = [
    main,
    delivery(2, 'Diwali reminder', 'suppressing'),
    delivery(3, 'VIP early access', 'preparing'),
    delivery(4, 'Weekend flash sale', 'sending'),
    delivery(5, 'Welcome back', 'sent'),
    delivery(6, 'Old test', 'cancelled', { cancelled_by_name: 'Naman', cancelled_at: at(200) }),
  ];
  const countData: DeliveryCountRow[] = [
    ...countRows(main.id, phase),
    { delivery_id: list[1].id, status: 'pending', reason: null, rule: null, n: 21300 },
    { delivery_id: list[2].id, status: 'pending', reason: null, rule: null, n: 9120 },
    { delivery_id: list[3].id, status: 'excluded', reason: 'No active Web Push subscription', rule: 'Channel reachability', n: 2010 },
    { delivery_id: list[3].id, status: 'sent', reason: null, rule: null, n: 17400 },
    { delivery_id: list[3].id, status: 'sending', reason: null, rule: null, n: 10800 },
    { delivery_id: list[4].id, status: 'excluded', reason: 'On exclusion list', rule: 'Staff', n: 1205 },
    { delivery_id: list[4].id, status: 'sent', reason: null, rule: null, n: 11502 },
    { delivery_id: list[4].id, status: 'failed', reason: 'Browser subscription expired', rule: null, n: 133 },
    { delivery_id: list[5].id, status: 'cancelled', reason: null, rule: null, n: 300 },
  ];
  const counts = foldDeliveryCounts(countData);

  return (
    <div className="min-h-screen bg-slate-50 p-6">
      <p className="mb-4 inline-block rounded-full bg-amber-100 px-3 py-1 text-[11px] font-semibold text-amber-800">Dev harness · real components · sample data · nothing is sent</p>
      {screen === 'overview' || screen === 'confirm' ? (
        <DeliveriesLifecyclePanel
          deliveries={list}
          counts={counts}
          workflowName={(d) => (d.name === 'Welcome back' ? 'Win-back' : 'Diwali — Loyal buyers')}
          hrefFor={() => '/dev/delivery-lifecycle?screen=content'}
          busyId={null}
          canSend
          onSend={() => setDialog(true)}
          onRefresh={() => undefined}
          refreshing={false}
        />
      ) : (
        <DeliveryDetailView
          delivery={main}
          counts={counts.get(main.id)!}
          campaignName="Diwali 2026 · CMP-2026-DIWALI"
          campaignHref="/dev/delivery-lifecycle"
          workflowName="Diwali — Loyal buyers"
          runHref="/dev/delivery-lifecycle"
          builderHref="/dev/delivery-lifecycle"
          approval={{ status: 'approved', by: 'Naman', at: at(60 * 20) }}
          canSend
          busy={false}
          tab={tab}
          onTab={setTab}
          onSend={() => setDialog(true)}
          onCancel={() => undefined}
          loadRecipients={fakeLoader(phase)}
          loadEngagement={fakeEngagement}
          exportCsv={async () => undefined}
          canEdit
          step={{ label: main.name ?? 'Web Push', config: { provider: 'web', provider_id: '', content_template_id: '', title: main.content?.title ?? '', body: main.content?.body ?? '', url: main.content?.click_url ?? '', icon: '', image: '' } }}
          onSaveStep={async () => { await new Promise((r) => setTimeout(r, 400)); }}
        />
      )}
      {dialog && <SendNowDialog delivery={main} counts={counts.get(main.id)!} busy={false} error="" onClose={() => setDialog(false)} onConfirm={() => setDialog(false)} />}
    </div>
  );
}
