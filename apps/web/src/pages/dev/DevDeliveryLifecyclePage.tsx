import { useState } from 'react';
import {
  ArrowLeft,
  BarChart3,
  Check,
  CheckCircle2,
  ChevronRight,
  Columns3,
  Download,
  ExternalLink,
  FileBarChart,
  Filter,
  Globe,
  History,
  LayoutDashboard,
  Link2,
  Loader2,
  MoreHorizontal,
  Search,
  Send,
  SlidersHorizontal,
  Users,
  Workflow,
  XCircle,
} from 'lucide-react';
import { Button } from '@/components/ui';
import { CampaignStatusBadge } from '@/components/campaigns/CampaignUi';
import { StatusBanner } from '@/components/campaigns/CampaignDashboardView';

/*
 * PROTOTYPE (founder review, 2026-12-03) — delivery lifecycle: a delivery appears when a run reaches its
 * Send step, then Preparing → Suppressing exclusions → Ready to deliver → (Deliver + confirm) → Sending → Sent.
 * Sample data only; nothing here talks to the server. ?screen=overview | confirm | content | audience | exclusions
 */

type Stage = 'preparing' | 'suppressing' | 'ready' | 'sending' | 'sent' | 'failed';

const STAGE: Record<Stage, { label: string; pill: string; icon: typeof Check }> = {
  preparing: { label: 'Preparing', pill: 'bg-slate-100 text-slate-700 ring-slate-300', icon: Loader2 },
  suppressing: { label: 'Suppressing exclusions', pill: 'bg-amber-50 text-amber-800 ring-amber-200', icon: Filter },
  ready: { label: 'Ready to deliver', pill: 'bg-sky-50 text-sky-800 ring-sky-200', icon: CheckCircle2 },
  sending: { label: 'Sending', pill: 'bg-emerald-50 text-emerald-700 ring-emerald-200', icon: Send },
  sent: { label: 'Sent', pill: 'bg-blue-50 text-blue-700 ring-blue-200', icon: Check },
  failed: { label: 'Failed', pill: 'bg-red-50 text-red-700 ring-red-200', icon: XCircle },
};

type Row = { code: string; name: string; workflow: string; stage: Stage; note: string; targeted?: number; excluded?: number; toSend?: number; sent?: number; progress?: number };

const ROWS: Row[] = [
  { code: 'DLV-1042', name: 'Diwali offer', workflow: 'Diwali — Loyal buyers', stage: 'ready', note: 'Prepared Dec 3, 09:02 · waiting for you', targeted: 48920, excluded: 4450, toSend: 44470 },
  { code: 'DLV-1043', name: 'Diwali reminder', workflow: 'Diwali — Reminder', stage: 'suppressing', note: 'Checking 21,300 people against exclusions', targeted: 21300 },
  { code: 'DLV-1044', name: 'VIP early access', workflow: 'Diwali — VIP', stage: 'preparing', note: 'Inserting recipients', progress: 62 },
  { code: 'DLV-1040', name: 'Weekend flash sale', workflow: 'Diwali — Loyal buyers', stage: 'sending', note: 'Started Dec 3, 08:40', targeted: 30210, excluded: 2010, toSend: 28200, sent: 17400 },
  { code: 'DLV-1039', name: 'Welcome back', workflow: 'Win-back', stage: 'sent', note: 'Finished Dec 3, 08:15', targeted: 12840, excluded: 1205, toSend: 11635, sent: 11635 },
];

const EXCLUSION_GROUPS = [
  { reason: 'No active browser subscription', rule: 'Channel reachability', count: 3410 },
  { reason: 'On exclusion list', rule: 'Staff and test accounts', count: 612 },
  { reason: 'Unsubscribed from Web Push', rule: 'Consent', count: 288 },
  { reason: 'Duplicate device', rule: 'One message per device', count: 140 },
];

const EXCLUDED = [
  { name: 'Aarav Mehta', id: 'CUS-20931', email: 'aarav.m@example.com', reason: 'No active browser subscription', rule: 'Channel reachability' },
  { name: 'Priya Nair', id: 'CUS-11207', email: 'priya.n@example.com', reason: 'On exclusion list', rule: 'Staff and test accounts' },
  { name: 'Rohan Gupta', id: 'CUS-30488', email: 'rohan.g@example.com', reason: 'Unsubscribed from Web Push', rule: 'Consent' },
  { name: 'Sneha Kulkarni', id: 'CUS-40312', email: 'sneha.k@example.com', reason: 'No active browser subscription', rule: 'Channel reachability' },
  { name: 'Vikram Rao', id: 'CUS-18820', email: 'vikram.r@example.com', reason: 'Duplicate device', rule: 'One message per device' },
  { name: 'Isha Kapoor', id: 'CUS-22714', email: 'isha.k@example.com', reason: 'No active browser subscription', rule: 'Channel reachability' },
];

const n = (v?: number) => (v === undefined ? '—' : v.toLocaleString());

function StagePill({ stage }: { stage: Stage }) {
  const s = STAGE[stage];
  return (
    <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${s.pill}`}>
      <s.icon className={`h-3 w-3 ${stage === 'preparing' ? 'animate-spin' : ''}`} />
      {s.label}
    </span>
  );
}

function Panel({ title, sub, action, children, flush }: { title?: React.ReactNode; sub?: string; action?: React.ReactNode; children: React.ReactNode; flush?: boolean }) {
  return (
    <section className="rounded-2xl border border-slate-200/80 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
      {title && (
        <header className="flex flex-wrap items-start justify-between gap-2 px-5 pt-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
            {sub && <p className="mt-0.5 text-[11px] text-slate-500">{sub}</p>}
          </div>
          {action}
        </header>
      )}
      <div className={flush ? 'pt-3' : 'px-5 pb-5 pt-3'}>{children}</div>
    </section>
  );
}

function Header({ crumbs, title, badge, meta, right }: { crumbs: string[]; title: string; badge: React.ReactNode; meta: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div className="space-y-4">
      <nav className="flex items-center gap-1 text-xs text-slate-500">
        {crumbs.map((c, i) => (
          <span key={c} className="flex items-center gap-1">
            {i > 0 && <ChevronRight className="h-3 w-3 text-slate-300" />}
            <span className={i === crumbs.length - 1 ? 'font-semibold text-slate-800' : 'font-medium'}>{c}</span>
          </span>
        ))}
      </nav>
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-2xl font-semibold tracking-tight text-slate-900">{title}</h1>
            {badge}
          </div>
          <p className="mt-1.5 text-xs text-slate-500">{meta}</p>
        </div>
        {right}
      </div>
    </div>
  );
}

// ─── Screen 1: campaign Overview with the delivery lifecycle ───────────

function OverviewScreen({ confirm, onOpen }: { confirm: boolean; onOpen: () => void }) {
  const [dialog, setDialog] = useState(confirm);
  return (
    <div className="space-y-6">
      <Header
        crumbs={['Campaigns', 'CMP-2026-DIWALI']}
        title="Diwali 2026"
        badge={<CampaignStatusBadge status="sending" size="sm" />}
        meta={
          <>
            Campaign ID: <span className="font-mono font-medium text-slate-700">CMP-2026-DIWALI</span> · 5 deliveries in 4 workflows · Oct 14, 2026 – Nov 30, 2026 · Owner: Naman
          </>
        }
        right={
          <div className="flex items-start gap-2">
            <div className="flex items-center gap-4 rounded-2xl border border-slate-200/80 bg-white px-4 py-3 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
              <div>
                <p className="flex items-center gap-1.5 text-[11px] font-medium text-slate-500"><FileBarChart className="h-3.5 w-3.5 text-slate-400" /> Consolidated report</p>
                <p className="mt-0.5 font-mono text-xs text-slate-800">29,035 sent <span className="text-slate-500">· 97.9% delivered</span></p>
              </div>
              <button className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white"><BarChart3 className="h-3.5 w-3.5" /> Report</button>
            </div>
            <Button variant="secondary" className="h-[38px] px-2.5 text-xs" aria-label="More"><MoreHorizontal className="h-4 w-4" /></Button>
          </div>
        }
      />
      <nav className="inline-flex gap-1 rounded-xl bg-slate-100 p-1">
        {[
          { l: 'Overview', i: LayoutDashboard, on: true },
          { l: 'Campaign Details', i: SlidersHorizontal },
          { l: 'Workflows', i: Workflow, c: 4 },
          { l: 'Activity', i: History },
        ].map((t) => (
          <span key={t.l} className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold ${t.on ? 'bg-slate-900 text-white shadow-sm' : 'text-slate-600'}`}>
            <t.i className="h-3.5 w-3.5" />
            {t.l}
            {t.c && <span className="rounded-full bg-white px-1.5 text-[10px] text-slate-500">{t.c}</span>}
          </span>
        ))}
      </nav>

      <StatusBanner title="Sending." tone="emerald" text="1 delivery is sending and 1 is ready for you to deliver. 1 is being checked against exclusions and 1 is still being prepared." />

      <Panel
        flush
        title="Deliveries"
        sub="A delivery appears when a workflow run reaches its Send step. Each one is prepared and checked against exclusions before anyone can send it."
        action={<span className="font-mono text-[10px] text-slate-400">Updated 09:04</span>}
      >
        <div className="overflow-x-auto">
          <table className="w-full min-w-[900px] text-xs">
            <thead>
              <tr className="border-y border-slate-100 bg-slate-50/70 text-left text-[11px] font-semibold text-slate-500">
                <th className="py-2.5 pl-5 pr-3">Delivery</th>
                <th className="px-3 py-2.5">Status</th>
                <th className="px-3 py-2.5 text-right">Targeted</th>
                <th className="px-3 py-2.5 text-right">Excluded</th>
                <th className="px-3 py-2.5 text-right">To send</th>
                <th className="px-3 py-2.5 text-right">Sent</th>
                <th className="py-2.5 pl-3 pr-5 text-right">Action</th>
              </tr>
            </thead>
            <tbody>
              {ROWS.map((r) => (
                <tr key={r.code} className={`border-t border-slate-100 ${r.stage === 'ready' ? 'bg-sky-50/40' : ''}`}>
                  <td className="py-3 pl-5 pr-3">
                    <span className="flex items-center gap-2.5">
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600"><Globe className="h-4 w-4" /></span>
                      <span>
                        <button onClick={onOpen} className="block text-left text-[13px] font-semibold text-slate-900 hover:text-indigo-700">{r.name}</button>
                        <span className="block text-[11px] text-slate-400">{r.workflow} · Web Push · <span className="font-mono">{r.code}</span></span>
                      </span>
                    </span>
                  </td>
                  <td className="px-3 py-3">
                    <StagePill stage={r.stage} />
                    <span className="mt-1 block text-[11px] text-slate-500">{r.note}</span>
                    {r.progress !== undefined && (
                      <span className="mt-1 block h-1 w-36 overflow-hidden rounded-full bg-slate-100"><span className="block h-full rounded-full bg-slate-400" style={{ width: `${r.progress}%` }} /></span>
                    )}
                    {r.stage === 'sending' && r.sent && r.toSend && (
                      <span className="mt-1 block h-1 w-36 overflow-hidden rounded-full bg-slate-100"><span className="block h-full rounded-full bg-emerald-500" style={{ width: `${(r.sent / r.toSend) * 100}%` }} /></span>
                    )}
                  </td>
                  <td className="px-3 py-3 text-right font-mono text-slate-700">{n(r.targeted)}</td>
                  <td className={`px-3 py-3 text-right font-mono ${r.excluded ? 'text-amber-700' : 'text-slate-300'}`}>{n(r.excluded)}</td>
                  <td className={`px-3 py-3 text-right font-mono ${r.toSend ? 'text-slate-900' : 'text-slate-300'}`}>{n(r.toSend)}</td>
                  <td className={`px-3 py-3 text-right font-mono ${r.sent ? 'text-slate-700' : 'text-slate-300'}`}>{n(r.sent)}</td>
                  <td className="py-3 pl-3 pr-5 text-right">
                    {r.stage === 'ready' ? (
                      <Button onClick={() => setDialog(true)} className="text-xs"><Send className="mr-1.5 h-3.5 w-3.5" />Deliver</Button>
                    ) : (
                      <button onClick={onOpen} className="inline-flex items-center gap-1 text-xs font-semibold text-slate-600 hover:text-indigo-700"><ExternalLink className="h-3.5 w-3.5" />Open</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>

      {dialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-xs" role="dialog" aria-modal="true">
          <div className="w-full max-w-md space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
            <div className="flex items-start gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600"><Send className="h-5 w-5" /></span>
              <div>
                <h3 className="text-base font-bold text-slate-900">Deliver "Diwali offer" now?</h3>
                <p className="mt-0.5 font-mono text-[11px] text-slate-400">DLV-1042 · Web Push</p>
              </div>
            </div>
            <dl className="grid grid-cols-3 gap-2 rounded-xl bg-slate-50 p-3 text-center">
              <div><dt className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Targeted</dt><dd className="font-mono text-sm font-semibold text-slate-800">48,920</dd></div>
              <div><dt className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Excluded</dt><dd className="font-mono text-sm font-semibold text-amber-700">4,450</dd></div>
              <div><dt className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Will receive</dt><dd className="font-mono text-sm font-semibold text-slate-900">44,470</dd></div>
            </dl>
            <p className="text-sm text-slate-600">The push goes to 44,470 people now. Messages can't be recalled once sent. Your name is recorded in Activity.</p>
            <div className="flex justify-end gap-2 border-t border-slate-100 pt-3">
              <Button variant="ghost" onClick={() => setDialog(false)} className="text-xs">No, go back</Button>
              <Button onClick={() => setDialog(false)} className="text-xs font-semibold">Yes, deliver</Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Screen 2: one delivery, opened in full ────────────────────────────

type DTab = 'content' | 'audience' | 'exclusions';

function DeliveryScreen({ initial, phase, onBack }: { initial: DTab; phase: Phase; onBack: () => void }) {
  const [tab, setTab] = useState<DTab>(initial);
  const total = EXCLUSION_GROUPS.reduce((s, g) => s + g.count, 0);
  const steps: Stage[] = ['preparing', 'suppressing', 'ready', 'sending', 'sent'];
  return (
    <div className="space-y-6">
      <button onClick={onBack} className="inline-flex items-center gap-1 text-xs font-semibold text-slate-500 hover:text-slate-800"><ArrowLeft className="h-3.5 w-3.5" /> Back to campaign</button>
      <Header
        crumbs={['Campaigns', 'CMP-2026-DIWALI', 'Deliveries', 'DLV-1042']}
        title="Diwali offer"
        badge={<StagePill stage={phase === 'after' ? 'sent' : 'ready'} />}
        meta={
          <>
            Delivery ID: <span className="font-mono font-medium text-slate-700">DLV-1042</span> · Web Push · Workflow: Diwali — Loyal buyers · Run <span className="font-mono">RUN-8F21A0</span> · Prepared Dec 3, 09:02
          </>
        }
        right={phase === 'before' ? <Button className="text-xs"><Send className="mr-1.5 h-3.5 w-3.5" />Deliver</Button> : undefined}
      />

      {/* Lifecycle stepper */}
      <ol className="flex flex-wrap items-center gap-2 rounded-2xl border border-slate-200/80 bg-white px-5 py-3.5 text-xs shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
        {steps.map((s, i) => {
          const done = phase === 'after' || i < 2;
          const current = phase === 'before' && i === 2;
          return (
            <li key={s} className="flex items-center gap-2">
              <span className={`flex h-6 w-6 items-center justify-center rounded-full text-[11px] font-bold ${done ? 'bg-emerald-600 text-white' : current ? 'bg-sky-600 text-white' : 'bg-slate-100 text-slate-400'}`}>
                {done ? <Check className="h-3.5 w-3.5" /> : i + 1}
              </span>
              <span className={`font-semibold ${current ? 'text-slate-900' : done ? 'text-slate-700' : 'text-slate-400'}`}>{STAGE[s].label}</span>
              {done && <span className="font-mono text-[10px] text-slate-400">{['09:00 · 48,920 rows', '09:02 · 4,450 excluded', '09:05 · Naman confirmed', '09:05 · 44,470 tried', '09:07 · 558 failed'][i]}</span>}
              {i < steps.length - 1 && <ChevronRight className="h-3.5 w-3.5 text-slate-300" />}
            </li>
          );
        })}
      </ol>

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {[
          { l: 'Targeted', v: '48,920', s: 'Reached this Send step' },
          { l: 'Excluded', v: '4,450', s: '9.1% removed by 4 rules', tone: 'text-amber-700' },
          { l: 'Targetable', v: '44,470', s: 'Will receive the push' },
          { l: 'Devices', v: '61,208', s: 'Active browser subscriptions' },
        ].map((k) => (
          <div key={k.l} className="rounded-2xl border border-slate-200/80 bg-white px-4 py-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
            <p className="text-xs font-semibold text-slate-700">{k.l}</p>
            <p className={`mt-2 text-[28px] font-semibold leading-none tracking-tight tabular-nums ${k.tone ?? 'text-slate-900'}`}>{k.v}</p>
            <p className="mt-2 text-[11px] text-slate-500">{k.s}</p>
          </div>
        ))}
      </div>

      <nav className="inline-flex gap-1 rounded-xl bg-slate-100 p-1" role="tablist">
        {(
          [
            { id: 'content', l: 'Content', i: FileBarChart },
            { id: 'audience', l: 'Targetable audience', i: Users, c: '44,470' },
            { id: 'exclusions', l: 'Exclusions', i: Filter, c: '4,450' },
          ] as const
        ).map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)} className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold ${tab === t.id ? 'bg-slate-900 text-white shadow-sm' : 'text-slate-600 hover:bg-white/70'}`}>
            <t.i className="h-3.5 w-3.5" />
            {t.l}
            {'c' in t && <span className={`rounded-full px-1.5 text-[10px] ${tab === t.id ? 'bg-white/20 text-white' : 'bg-white text-slate-500'}`}>{t.c}</span>}
          </button>
        ))}
      </nav>

      {tab === 'content' && (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
          <Panel title="Message" sub="Exactly what every targetable person receives. Content was approved before the run.">
            <dl className="grid gap-4 text-sm sm:grid-cols-2">
              {[
                ['Title', 'Diwali sale is live 🪔'],
                ['Body', 'Up to 40% off sitewide. Today only.'],
                ['Click URL', 'https://shop.example.com/diwali?utm_campaign=diwali_2026'],
                ['Icon', 'brand-icon-192.png'],
                ['Image', 'diwali-banner-1200x600.jpg'],
                ['Content approved', 'Naman · Dec 2, 2026, 15:30'],
              ].map(([k, v]) => (
                <div key={k} className="min-w-0">
                  <dt className="text-[11px] font-medium text-slate-400">{k}</dt>
                  <dd className="mt-0.5 truncate text-slate-800">{v}</dd>
                </div>
              ))}
            </dl>
          </Panel>
          <Panel title="Preview" sub="Chrome on Windows">
            <div className="rounded-2xl bg-slate-100 p-4">
              <div className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
                <div className="flex items-center gap-2 text-[11px] text-slate-500"><Globe className="h-3.5 w-3.5" /> shop.example.com · now</div>
                <div className="mt-2 flex gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-indigo-600 text-sm font-bold text-white">S</div>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-slate-900">Diwali sale is live 🪔</p>
                    <p className="text-xs text-slate-600">Up to 40% off sitewide. Today only.</p>
                  </div>
                </div>
                <div className="mt-3 flex h-28 items-center justify-center rounded-lg bg-gradient-to-br from-amber-200 via-orange-300 to-rose-300 text-xs font-semibold text-orange-900">Banner image</div>
              </div>
            </div>
          </Panel>
        </div>
      )}

      {tab === 'audience' && <AudienceLog phase={phase} />}

      {tab === 'exclusions' && (
        <div className="grid gap-5 lg:grid-cols-[360px_minmax(0,1fr)]">
          <Panel title="Excluded, by reason" sub={`${total.toLocaleString()} people removed before sending`}>
            <ul className="space-y-3">
              {EXCLUSION_GROUPS.map((g, i) => (
                <li key={g.reason}>
                  <button className={`w-full rounded-xl px-3 py-2.5 text-left ${i === 0 ? 'bg-amber-50 ring-1 ring-amber-200' : 'hover:bg-slate-50'}`}>
                    <span className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-800">{g.reason}</span>
                      <span className="font-mono text-xs font-semibold text-slate-900">{g.count.toLocaleString()}</span>
                    </span>
                    <span className="mt-1.5 block h-1.5 overflow-hidden rounded-full bg-slate-100"><span className="block h-full rounded-full bg-amber-400" style={{ width: `${(g.count / total) * 100}%` }} /></span>
                    <span className="mt-1 flex justify-between text-[10px] text-slate-500"><span>Rule: {g.rule}</span><span>{((g.count / total) * 100).toFixed(1)}%</span></span>
                  </button>
                </li>
              ))}
            </ul>
          </Panel>
          <Panel
            flush
            title="Excluded customers"
            sub="Filtered: all reasons. Pick a reason on the left to narrow the list."
            action={<Button variant="secondary" className="text-xs"><Download className="mr-1.5 h-3.5 w-3.5" />Export CSV</Button>}
          >
            <table className="w-full text-xs">
              <thead>
                <tr className="border-y border-slate-100 bg-slate-50/70 text-left text-[11px] font-semibold text-slate-500">
                  <th className="py-2.5 pl-5 pr-3">Customer</th>
                  <th className="px-3 py-2.5">Reason</th>
                  <th className="py-2.5 pl-3 pr-5">Rule</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {EXCLUDED.map((e) => (
                  <tr key={e.id}>
                    <td className="py-2.5 pl-5 pr-3"><span className="block text-[13px] font-medium text-slate-900">{e.name}</span><span className="font-mono text-[10px] text-slate-400">{e.id} · {e.email}</span></td>
                    <td className="px-3 py-2.5"><span className="inline-block rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800 ring-1 ring-inset ring-amber-200">{e.reason}</span></td>
                    <td className="py-2.5 pl-3 pr-5 text-slate-600">{e.rule}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="border-t border-slate-100 px-5 py-2.5 text-[11px] text-slate-400">Showing 6 of 4,450</p>
          </Panel>
        </div>
      )}
    </div>
  );
}

// ─── Targetable audience = this delivery's rows in customer_delivery_log ─

type Phase = 'before' | 'after';
type LogStatus = 'pending' | 'sent' | 'failed';

const LOG_STATUS: Record<LogStatus, { label: string; pill: string }> = {
  pending: { label: 'Pending confirmation', pill: 'bg-sky-50 text-sky-800 ring-sky-200' },
  sent: { label: 'Sent', pill: 'bg-emerald-50 text-emerald-700 ring-emerald-200' },
  failed: { label: 'Failed', pill: 'bg-red-50 text-red-700 ring-red-200' },
};

type LogRow = {
  name: string;
  customerId: string;
  device: string;
  messageId: string;
  after: { status: LogStatus; reason: string; at: string };
  profile: Record<string, string>;
};

const LOG_ROWS: LogRow[] = [
  { name: 'Ananya Iyer', customerId: 'CUS-10442', device: 'Chrome · Windows', messageId: 'wp_7f3a91c2', after: { status: 'sent', reason: 'Sent', at: '09:05:12' }, profile: { email: 'ananya.i@example.com', mobile: '+91 98450 11223', city: 'Bengaluru', state: 'Karnataka', country: 'India', gender: 'Female', dob: '1994-03-11', consent_web_push: 'Yes' } },
  { name: 'Kabir Singh', customerId: 'CUS-20877', device: 'Edge · Windows', messageId: 'wp_1b84e0d7', after: { status: 'failed', reason: 'Subscription expired (410 Gone)', at: '09:05:12' }, profile: { email: 'kabir.s@example.com', mobile: '+91 98110 44551', city: 'Delhi', state: 'Delhi', country: 'India', gender: 'Male', dob: '1990-07-02', consent_web_push: 'Yes' } },
  { name: 'Meera Joshi', customerId: 'CUS-31055', device: 'Chrome · Android', messageId: 'wp_c29d5a10', after: { status: 'sent', reason: 'Sent', at: '09:05:13' }, profile: { email: 'meera.j@example.com', mobile: '+91 98220 77310', city: 'Pune', state: 'Maharashtra', country: 'India', gender: 'Female', dob: '1997-12-24', consent_web_push: 'Yes' } },
  { name: 'Arjun Reddy', customerId: 'CUS-12093', device: 'Firefox · macOS', messageId: 'wp_5e60b4f8', after: { status: 'sent', reason: 'Sent', at: '09:05:13' }, profile: { email: 'arjun.r@example.com', mobile: '+91 99490 33018', city: 'Hyderabad', state: 'Telangana', country: 'India', gender: 'Male', dob: '1988-05-19', consent_web_push: 'Yes' } },
  { name: 'Diya Shah', customerId: 'CUS-27740', device: 'Chrome · Windows', messageId: 'wp_0aa7c3e1', after: { status: 'failed', reason: 'Push service rejected payload (400)', at: '09:05:14' }, profile: { email: 'diya.s@example.com', mobile: '+91 98250 66042', city: 'Ahmedabad', state: 'Gujarat', country: 'India', gender: 'Female', dob: '1999-09-08', consent_web_push: 'Yes' } },
  { name: 'Neel Banerjee', customerId: 'CUS-33105', device: 'Safari · macOS', messageId: 'wp_93f2d6b5', after: { status: 'sent', reason: 'Sent', at: '09:05:14' }, profile: { email: 'neel.b@example.com', mobile: '+91 98300 12876', city: 'Kolkata', state: 'West Bengal', country: 'India', gender: 'Male', dob: '1992-01-30', consent_web_push: 'Yes' } },
];

const PROFILE_FIELDS = [
  { key: 'email', label: 'Email' },
  { key: 'mobile', label: 'Mobile' },
  { key: 'city', label: 'City' },
  { key: 'state', label: 'State' },
  { key: 'country', label: 'Country' },
  { key: 'gender', label: 'Gender' },
  { key: 'dob', label: 'Date of birth' },
  { key: 'consent_web_push', label: 'Web Push consent' },
];

function AudienceLog({ phase }: { phase: Phase }) {
  const [cols, setCols] = useState<string[]>(['email', 'city']);
  const [picker, setPicker] = useState(false);
  const [filter, setFilter] = useState<LogStatus | 'all'>('all');
  const rows = LOG_ROWS.map((r) => ({ ...r, cur: phase === 'before' ? { status: 'pending' as LogStatus, reason: 'Waiting for Deliver', at: '09:02:41' } : r.after }));
  const shown = rows.filter((r) => filter === 'all' || r.cur.status === filter);
  const counts =
    phase === 'before'
      ? [{ id: 'pending' as const, n: '44,470' }]
      : [
          { id: 'sent' as const, n: '43,912' },
          { id: 'failed' as const, n: '558' },
        ];
  const toggle = (k: string) => setCols((c) => (c.includes(k) ? c.filter((x) => x !== k) : [...c, k]));
  return (
    <Panel
      flush
      title="Targetable audience"
      sub="One row per person in this delivery's log (customer_delivery_log). Each row's status follows the delivery: Pending confirmation until Deliver, then Sent or Failed after the send is tried."
      action={
        <div className="relative flex items-center gap-1.5">
          <div className="relative"><Search className="absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" /><input placeholder="Find a customer…" className="w-44 rounded-lg border border-slate-200 py-1 pl-7 pr-2 text-xs" /></div>
          <Button variant="secondary" onClick={() => setPicker((p) => !p)} className="text-xs" aria-expanded={picker}><Columns3 className="mr-1.5 h-3.5 w-3.5" />Configure columns</Button>
          <Button variant="secondary" className="text-xs"><Download className="mr-1.5 h-3.5 w-3.5" />Export CSV</Button>
          {picker && (
            <div className="absolute right-0 top-full z-20 mt-2 w-72 rounded-xl border border-slate-200 bg-white p-3 shadow-xl">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Delivery log (always shown)</p>
              <p className="mt-1 text-[11px] text-slate-600">Customer · Device · Status · Reason · Message ID · Updated</p>
              <div className="my-3 border-t border-slate-100" />
              <p className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400"><Link2 className="h-3 w-3" /> From customer profile</p>
              <p className="mt-0.5 text-[10px] text-slate-400">Linked by customer_id → customers</p>
              <ul className="mt-2 grid grid-cols-2 gap-1">
                {PROFILE_FIELDS.map((f) => (
                  <li key={f.key}>
                    <label className="flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-xs text-slate-700 hover:bg-slate-50">
                      <input type="checkbox" checked={cols.includes(f.key)} onChange={() => toggle(f.key)} className="accent-indigo-600" />
                      {f.label}
                    </label>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      }
    >
      <div className="flex flex-wrap items-center gap-1.5 px-5 pb-3">
        <button onClick={() => setFilter('all')} className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${filter === 'all' ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600'}`}>All · 44,470</button>
        {counts.map((c) => (
          <button key={c.id} onClick={() => setFilter(c.id)} className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ring-1 ring-inset ${filter === c.id ? 'bg-slate-900 text-white ring-slate-900' : LOG_STATUS[c.id].pill}`}>
            {LOG_STATUS[c.id].label} · {c.n}
          </button>
        ))}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[960px] text-xs">
          <thead>
            <tr className="border-y border-slate-100 bg-slate-50/70 text-left text-[11px] font-semibold text-slate-500">
              <th className="py-2.5 pl-5 pr-3">Customer</th>
              {cols.map((k) => (
                <th key={k} className="px-3 py-2.5"><span className="inline-flex items-center gap-1">{PROFILE_FIELDS.find((f) => f.key === k)?.label}<Link2 className="h-3 w-3 text-indigo-400" /></span></th>
              ))}
              <th className="px-3 py-2.5">Device</th>
              <th className="px-3 py-2.5">Status</th>
              <th className="px-3 py-2.5">Reason</th>
              <th className="px-3 py-2.5">Message ID</th>
              <th className="py-2.5 pl-3 pr-5 text-right">Updated</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {shown.map((r) => (
              <tr key={r.customerId}>
                <td className="py-2.5 pl-5 pr-3"><span className="block text-[13px] font-medium text-slate-900">{r.name}</span><span className="font-mono text-[10px] text-slate-400">{r.customerId}</span></td>
                {cols.map((k) => (
                  <td key={k} className="px-3 py-2.5 text-slate-600">{r.profile[k]}</td>
                ))}
                <td className="px-3 py-2.5 text-slate-600">{r.device}</td>
                <td className="px-3 py-2.5"><span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${LOG_STATUS[r.cur.status].pill}`}>{LOG_STATUS[r.cur.status].label}</span></td>
                <td className={`px-3 py-2.5 ${r.cur.status === 'failed' ? 'font-medium text-red-700' : r.cur.status === 'sent' ? 'text-emerald-700' : 'text-slate-400'}`}>{r.cur.reason}</td>
                <td className="px-3 py-2.5 font-mono text-[11px] text-slate-500">{phase === 'before' ? '—' : r.messageId}</td>
                <td className="py-2.5 pl-3 pr-5 text-right font-mono text-[11px] text-slate-500">{r.cur.at}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="border-t border-slate-100 px-5 py-2.5 text-[11px] text-slate-400">Showing {shown.length} of 44,470 · updates live while the delivery is sending</p>
    </Panel>
  );
}

export function DevDeliveryLifecyclePage() {
  const params = new URLSearchParams(window.location.search);
  const screen = params.get('screen') ?? 'overview';
  const [view, setView] = useState<'overview' | DTab>(screen === 'confirm' || screen === 'overview' ? 'overview' : (screen as DTab));
  return (
    <div className="min-h-screen bg-slate-50 p-6">
      <p className="mb-4 inline-block rounded-full bg-amber-100 px-3 py-1 text-[11px] font-semibold text-amber-800">Prototype for review · sample data · nothing is sent</p>
      {view === 'overview' ? (
        <OverviewScreen confirm={screen === 'confirm'} onOpen={() => setView('content')} />
      ) : (
        <DeliveryScreen initial={view} phase={params.get('phase') === 'after' ? 'after' : 'before'} onBack={() => setView('overview')} />
      )}
    </div>
  );
}
