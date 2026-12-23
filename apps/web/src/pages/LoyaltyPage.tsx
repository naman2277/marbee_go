import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Award, Check as Tick, Coins, Crown, Gift, Hourglass, LayoutGrid, ListChecks, Plus, Search, Settings2, Trash2, TrendingUp, UserPlus, Users } from 'lucide-react';
import { Button, Card, EmptyState } from '@/components/ui';
import { Face, Group, MemberCard, Meter, TONE, type Tone } from '@/components/loyalty/visuals';
import { Check, Confirm, Dialog, ErrorState, Field, Kpi, Loading, Nothing, NumberField, Pager, Panel, SectionHeader, Status, Tabs, day, inputClass, money, num, td, th } from '@/components/loyalty/kit';
import { useAuth } from '@/contexts/AuthContext';
import { PERMISSIONS } from '@/lib/permissions';
import {
  changePoints, enrollMembers, fetchLedger, fetchLoyaltyOverview, fetchLoyaltyPrograms, fetchLoyaltyTiers, fetchMembers, saveLoyaltyProgram, saveProgramSettings, saveTiers, setMemberStatus, type LedgerMember,
} from '@/lib/loyalty';
import type { LoyaltyProgram, LoyaltyTier } from '@/lib/loyalty-types';

type Tab = 'overview' | 'program' | 'members';
const TABS: Array<{ id: Tab; label: string; icon: typeof Award }> = [{ id: 'overview', label: 'Overview', icon: LayoutGrid }, { id: 'program', label: 'Program and tiers', icon: Settings2 }, { id: 'members', label: 'Members', icon: Users }];

export function LoyaltyPage() {
  const { tenantId, environment, hasPermission } = useAuth();
  const [params, setParams] = useSearchParams();
  const tab = TABS.find((t) => t.id === params.get('tab'))?.id ?? 'overview';
  const [chosen, setChosen] = useState('');
  const [creating, setCreating] = useState(false);
  const canEdit = hasPermission(PERMISSIONS.LOYALTY_WRITE);
  const programs = useQuery({ queryKey: ['loyalty-programs', tenantId, environment], queryFn: () => fetchLoyaltyPrograms(tenantId, environment), enabled: Boolean(tenantId) });
  const list = programs.data ?? [];
  const program = list.find((p) => p.id === chosen) ?? list.find((p) => p.status === 'active') ?? list[0];

  return (
    <div>
      <SectionHeader icon={Award} title="Loyalty program" description="Points, tiers and members. Every change of points is kept, so a balance can always be explained."
        action={canEdit && programs.isSuccess && !program ? <Button onClick={() => setCreating(true)}>Create program</Button> : undefined} />
      {list.length > 1 && (
        <Field label="Program" className="mb-4 max-w-xs">{(id) => <select id={id} className={inputClass} value={program?.id} onChange={(e) => setChosen(e.target.value)}>{list.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}</Field>
      )}
      <Tabs label="Loyalty program" tabs={TABS} value={tab} onChange={(id) => setParams(id === 'overview' ? {} : { tab: id })} />
      {programs.isPending ? <Loading /> : programs.isError ? <ErrorState error={programs.error} onRetry={() => void programs.refetch()} /> : !program ? (
        <Nothing icon={Award} title="No loyalty program yet" text="A program gives customers points for what they buy, and tiers with better benefits." action={canEdit ? <Button variant="secondary" onClick={() => setCreating(true)}>Create program</Button> : undefined} />
      ) : tab === 'overview' ? <Overview program={program} /> : tab === 'program' ? <ProgramTab key={program.id + program.updatedAt} program={program} canEdit={canEdit} /> : <Members program={program} canEdit={canEdit} />}
      {creating && <CreateProgram onClose={() => setCreating(false)} />}
    </div>
  );
}

function Overview({ program }: { program: LoyaltyProgram }) {
  const { tenantId, environment } = useAuth();
  const q = useQuery({ queryKey: ['loyalty-overview', tenantId, environment], queryFn: () => fetchLoyaltyOverview(tenantId, environment) });
  if (q.isPending) return <Loading rows={2} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const o = q.data; const value = program.settings.point_value; const worth = (n: number) => (value ? `Worth about ${money(n * value)}` : undefined);
  const steps = [
    { ok: program.status === 'active', yes: 'The program is live', no: 'The program is not live yet', to: '/loyalty?tab=program' },
    { ok: Boolean(program.settings.auto_earn), yes: 'Points are given automatically for purchases', no: 'Points are not given automatically. Turn it on when purchases arrive in Marbee', to: '/loyalty?tab=program' },
    { ok: Boolean(value), yes: 'The value of a point is set', no: 'The value of a point is not set, so the cost of bonus points is unknown', to: '/loyalty?tab=program' },
    { ok: o.members > 0, yes: `${num(o.members)} members`, no: 'No members yet', to: '/loyalty?tab=members' },
  ];
  const done = steps.filter((s) => s.ok).length; const flow: Array<[string, number, typeof Award, Tone]> = [['Given', o.earned_30d, TrendingUp, 'emerald'], ['Used', o.redeemed_30d, Gift, 'brand'], ['Expired', o.expired_30d, Hourglass, 'amber']]; const top = Math.max(...flow.map((x) => Number(x[1])), 1);
  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi icon={Users} label="Active members" value={num(o.members)} hint={`In ${program.name}`} />
        <Kpi icon={Coins} tone="amber" label="Points not used yet" value={num(o.points_open)} hint={worth(o.points_open) ?? 'Set the value of a point to see what they are worth'} />
        <Kpi icon={TrendingUp} tone="emerald" label="Points given, last 30 days" value={num(o.earned_30d)} hint={worth(o.earned_30d)} />
        <Kpi icon={Gift} tone="violet" label="Offers that are live" value={num(o.offers_live)}><Link to="/loyalty/offers" className="inline-flex items-center gap-1 text-xs font-semibold text-brand-600 hover:underline">See the offers<ArrowRight className="h-3 w-3" /></Link></Kpi>
      </div>
      <TierLadder program={program} />
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <Panel icon={Coins} tone="amber" title="Where the points go" subtitle="Last 30 days">
          <ul className="space-y-5 p-5">{flow.map(([label, n, Icon, tone]) => (
            <li key={label}><div className="mb-1.5 flex items-center justify-between text-sm"><span className="inline-flex items-center gap-2 text-slate-700"><Icon aria-hidden className="h-4 w-4 text-slate-500" />{label}</span><span className="font-semibold tabular-nums text-slate-900">{num(n)}</span></div><Meter value={Number(n)} max={top} tone={tone} label={`${label}: ${num(n)} points`} /></li>))}</ul>
        </Panel>
        <Panel icon={ListChecks} tone="emerald" title="Is everything set up?" subtitle="What the program and the decision engine need" action={<span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold tabular-nums text-slate-700">{done} of {steps.length}</span>}>
          <div className="px-5 pt-4"><Meter value={done} max={steps.length} tone={done === steps.length ? 'emerald' : 'brand'} label={`${done} of ${steps.length} steps done`} /></div>
          <ul className="space-y-1 p-3 text-sm">{steps.map((s) => (
            <li key={s.yes} className={`flex items-center gap-3 rounded-xl px-2 py-2.5 ${s.ok ? '' : 'bg-amber-50'}`}>
              <span aria-hidden className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full ${s.ok ? 'bg-emerald-100 text-emerald-700' : 'bg-white text-amber-600 ring-1 ring-amber-300'}`}>{s.ok ? <Tick className="h-3.5 w-3.5" /> : '!'}</span>
              <span className={s.ok ? 'flex-1 text-slate-700' : 'flex-1 font-medium text-slate-900'}>{s.ok ? s.yes : s.no}</span>
              {!s.ok && <Link to={s.to} className="shrink-0 font-semibold text-brand-600 hover:underline">Open</Link>}
            </li>))}</ul>
        </Panel>
      </div>
    </div>
  );
}

/** The tiers from low to high, with how many members are in each. */
function TierLadder({ program }: { program: LoyaltyProgram }) {
  const { tenantId, environment } = useAuth();
  const q = useQuery({ queryKey: ['loyalty-members', tenantId, environment, program.id, 'per-tier'], queryFn: async () => {
    const tiers = await fetchLoyaltyTiers(program.id); const all = (await fetchMembers(tenantId, environment, program.id, '', '', 1)).total;
    const counts = await Promise.all(tiers.map(async (t) => (await fetchMembers(tenantId, environment, program.id, '', t.id, 1)).total)); return { all, tiers: tiers.map((t, i) => ({ ...t, count: counts[i] })) };
  } });
  if (q.isPending) return <Loading rows={2} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const { all, tiers } = q.data;
  return (
    <Panel icon={Crown} tone="violet" title="Tier ladder" subtitle="Members move up by themselves as they earn" action={<Link to="/loyalty?tab=program" className="text-sm font-semibold text-brand-600 hover:underline">Edit tiers</Link>}>
      <ol className="grid grid-cols-[repeat(auto-fit,minmax(13rem,1fr))] gap-4 p-5">{tiers.map((t) => (
        <li key={t.id} className="relative overflow-hidden rounded-xl border border-slate-200 p-4">
          <span aria-hidden className="absolute inset-x-0 top-0 h-1" style={{ background: t.color }} />
          <div className="flex items-center gap-2.5"><span aria-hidden className="flex h-8 w-8 items-center justify-center rounded-lg text-white" style={{ background: t.color }}><Crown className="h-4 w-4" /></span><div><p className="text-sm font-semibold text-slate-900">{t.name}</p><p className="text-xs text-slate-600">From {num(t.minPoints)} points</p></div></div>
          <p className="mt-4 text-2xl font-bold text-slate-900">{num(t.count)}<span className="ml-1.5 text-xs font-medium text-slate-600">{t.count === 1 ? 'member' : 'members'}</span></p>
          <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-100"><div className="h-full rounded-full" style={{ width: `${all ? (t.count / all) * 100 : 0}%`, background: t.color }} /></div>
          <p className="mt-2 text-xs text-slate-600">{all ? `${Math.round((t.count / all) * 100)}% of members` : 'No members yet'} · earns {t.pointsMultiplier}× points</p>
        </li>))}</ol>
    </Panel>
  );
}

function CreateProgram({ onClose }: { onClose: () => void }) {
  const { tenantId, environment } = useAuth(); const qc = useQueryClient();
  const [name, setName] = useState('');
  const save = useMutation({
    mutationFn: async () => {
      const id = await saveLoyaltyProgram({ tenantId, environment, name, slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'program', status: 'draft' });
      await saveTiers(tenantId, environment, id, [{ name: 'Member', min_points: 0, points_multiplier: 1, color: '#94a3b8' }]);
    },
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['loyalty-programs'] }); onClose(); },
  });
  return (
    <Dialog icon={Award} title="Create a loyalty program" description="It starts as a draft. You set tiers and points next." onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={!name.trim() || save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Creating…' : 'Create program'}</Button></>}>
      <Field label="Name" hint="Customers may see this name">{(id) => <input id={id} className={inputClass} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />}</Field>
      {save.isError && <div className="mt-4"><ErrorState error={save.error} /></div>}
    </Dialog>
  );
}

type TierRow = { id?: string; name: string; min: string; mult: string; color: string };
const COLORS = ['#94a3b8', '#b45309', '#64748b', '#ca8a04', '#4f46e5', '#0d9488'];

function ProgramTab({ program, canEdit }: { program: LoyaltyProgram; canEdit: boolean }) {
  const tiers = useQuery({ queryKey: ['loyalty-tiers', program.id], queryFn: () => fetchLoyaltyTiers(program.id) });
  if (tiers.isPending) return <Loading />;
  if (tiers.isError) return <ErrorState error={tiers.error} onRetry={() => void tiers.refetch()} />;
  return <ProgramForm program={program} tiers={tiers.data} canEdit={canEdit} />;
}

function ProgramForm({ program, tiers, canEdit }: { program: LoyaltyProgram; tiers: LoyaltyTier[]; canEdit: boolean }) {
  const { tenantId, environment, hasPermission } = useAuth(); const qc = useQueryClient(); const s = program.settings;
  const [f, setF] = useState({ name: program.name, status: program.status, earn: String(program.earnRate), auto: Boolean(s.auto_earn), expiry: s.points_expiry_days?.toString() ?? '', window: s.tier_window_days?.toString() ?? '', value: s.point_value?.toString() ?? '' });
  const [rows, setRows] = useState<TierRow[]>(() => tiers.map((t) => ({ id: t.id, name: t.name, min: String(t.minPoints), mult: String(t.pointsMultiplier), color: t.color })));
  const row = (i: number, p: Partial<TierRow>) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const save = useMutation({
    mutationFn: async () => {
      await saveTiers(tenantId, environment, program.id, rows.map((r) => ({ id: r.id, name: r.name, min_points: Math.round(Number(r.min || 0)), points_multiplier: Number(r.mult || 1), color: r.color })));
      await saveProgramSettings(tenantId, environment, program.id, { auto_earn: f.auto, points_expiry_days: f.expiry ? Math.round(Number(f.expiry)) : null, tier_window_days: f.window ? Math.round(Number(f.window)) : null, point_value: f.value ? Number(f.value) : null });
      await saveLoyaltyProgram({ tenantId, environment, id: program.id, name: f.name, slug: program.slug, description: program.description ?? undefined, pointsCurrency: program.pointsCurrency, earnRate: Number(f.earn || 0), status: f.status });
    },
    onSuccess: () => { for (const k of ['loyalty-programs', 'loyalty-tiers', 'loyalty-overview', 'loyalty-members']) void qc.invalidateQueries({ queryKey: [k] }); },
  });
  return (
    <form className="grid items-start gap-6 xl:grid-cols-[1fr_20rem]" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <div className="space-y-6">
      <fieldset disabled={!canEdit} className="space-y-6">
        <Group icon={Coins} tone="amber" title="Points" hint="How customers earn, and how long points last">
          <div className="grid gap-5 md:grid-cols-2">
            <Field label="Program name">{(id) => <input id={id} className={inputClass} value={f.name} maxLength={80} onChange={(e) => setF({ ...f, name: e.target.value })} />}</Field>
            <Field label="Status">{(id) => <select id={id} className={inputClass} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value as LoyaltyProgram['status'] })}>
              <option value="draft">Draft</option><option value="active" disabled={!hasPermission(PERMISSIONS.LOYALTY_PUBLISH)}>Live</option><option value="paused">Paused</option></select>}</Field>
            <NumberField label="Points for every ₹1 spent" value={f.earn} onChange={(earn) => setF({ ...f, earn })} hint="Tiers can multiply this" />
            <NumberField label="Value of one point" prefix="₹" value={f.value} placeholder="Not set" onChange={(value) => setF({ ...f, value })} hint="Needed to know what bonus points cost you" />
            <NumberField label="Points expire after" suffix="days" value={f.expiry} placeholder="Never" onChange={(expiry) => setF({ ...f, expiry })} hint="Empty = they never expire" />
            <NumberField label="Tier counts points of the last" suffix="days" value={f.window} placeholder="All time" onChange={(window) => setF({ ...f, window })} hint="Empty = all points ever earned" />
            <Check label="Give points automatically for purchases" hint="Marbee checks new purchases every 10 minutes. A refund takes the points back." checked={f.auto} onChange={(auto) => setF({ ...f, auto })} />
          </div>
        </Group>
        <Group icon={Crown} tone="violet" title="Tiers" hint="The first tier starts at 0 points. Members move by themselves.">
          <div className="space-y-3">
            {rows.map((r, i) => (
              <div key={r.id ?? `new-${i}`} className="grid grid-cols-[2.5rem_1fr_1fr_1fr_2.5rem] items-end gap-3 rounded-xl border border-slate-200 border-l-4 bg-slate-50/60 p-3" style={{ borderLeftColor: r.color }}>
                <input type="color" aria-label={`Colour of tier ${i + 1}`} className="h-10 w-10 cursor-pointer rounded-lg border border-slate-300 bg-white p-1" value={r.color} onChange={(e) => row(i, { color: e.target.value })} />
                <Field label="Name">{(id) => <input id={id} className={inputClass} value={r.name} maxLength={40} onChange={(e) => row(i, { name: e.target.value })} />}</Field>
                <NumberField label="From points" value={r.min} disabled={i === 0} onChange={(min) => row(i, { min })} />
                <NumberField label="Points ×" value={r.mult} onChange={(mult) => row(i, { mult })} />
                <button type="button" aria-label={`Remove tier ${r.name || i + 1}`} disabled={i === 0} onClick={() => setRows(rows.filter((_, j) => j !== i))} className="flex h-10 w-10 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 disabled:opacity-30"><Trash2 className="h-4 w-4" /></button>
              </div>
            ))}
            {rows.length < 12 && <Button size="sm" variant="secondary" onClick={() => setRows([...rows, { name: '', min: '', mult: '1', color: COLORS[rows.length % COLORS.length] }])}><Plus className="mr-1 h-4 w-4" />Add tier</Button>}
          </div>
        </Group>
      </fieldset>
      {save.isError && <ErrorState error={save.error} />}
      {canEdit && <div className="flex items-center gap-3"><Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save changes'}</Button>{save.isSuccess && <span role="status" className="text-sm text-emerald-700">Saved</span>}</div>}
      </div>
      <aside aria-label="Preview" className="space-y-4 xl:sticky xl:top-4">
        <div className="flex items-center justify-between"><p className="text-sm font-semibold text-slate-900">Preview</p><Status value={f.status} /></div>
        <MemberCard program={f.name || 'Your program'} name="New member" tier={rows[0]?.name || 'First tier'} color={rows[0]?.color ?? '#94a3b8'} points="0" note={f.expiry ? `Points last ${f.expiry} days` : 'Points never expire'} />
        <div className="rounded-2xl border border-slate-200 bg-white p-4"><p className="text-sm font-semibold text-slate-900">An order of ₹1,000 gives</p>
          <ul className="mt-3 space-y-2.5 text-sm">{rows.map((r, i) => { const p = Math.floor(1000 * Number(f.earn || 0) * Number(r.mult || 1)); return (
            <li key={r.id ?? i} className="flex items-center justify-between gap-3"><span className="inline-flex min-w-0 items-center gap-2 text-slate-700"><span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: r.color }} /><span className="truncate">{r.name || `Tier ${i + 1}`}</span></span><span className="text-right tabular-nums"><span className="font-semibold text-slate-900">{num(p)} points</span>{f.value && <span className="block text-xs text-slate-600">worth {money(p * Number(f.value))}</span>}</span></li>); })}</ul></div>
      </aside>
    </form>
  );
}

function Members({ program, canEdit }: { program: LoyaltyProgram; canEdit: boolean }) {
  const { tenantId, environment } = useAuth();
  const [search, setSearch] = useState(''); const [tier, setTier] = useState(''); const [page, setPage] = useState(1);
  const [open, setOpen] = useState<LedgerMember | null>(null); const [enroll, setEnroll] = useState(false);
  const tiers = useQuery({ queryKey: ['loyalty-tiers', program.id], queryFn: () => fetchLoyaltyTiers(program.id) });
  const q = useQuery({ queryKey: ['loyalty-members', tenantId, environment, program.id, search, tier, page], queryFn: () => fetchMembers(tenantId, environment, program.id, search, tier, page), placeholderData: (d) => d });
  const rows = q.data?.rows ?? [];
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <Field label="Search" className="w-72">{(id) => <div className="relative"><Search aria-hidden className="absolute left-3 top-3 h-4 w-4 text-slate-400" /><input id={id} type="search" className={`${inputClass} pl-9`} placeholder="Name, email or mobile" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} /></div>}</Field>
        <Field label="Tier" className="w-44">{(id) => <select id={id} className={inputClass} value={tier} onChange={(e) => { setTier(e.target.value); setPage(1); }}><option value="">All tiers</option>{(tiers.data ?? []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>}</Field>
        {canEdit && <Button className="ml-auto h-10" onClick={() => setEnroll(true)}><UserPlus className="mr-2 h-4 w-4" />Add members</Button>}
      </div>
      {q.isPending ? <Loading /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
        <Card className="overflow-x-auto">
          {rows.length === 0 ? <EmptyState icon={Users} title={search || tier ? 'No member found' : 'No members yet'} description={search || tier ? 'Try another name or tier.' : 'Add your customers to the program to start.'} /> : (
            <table className="w-full min-w-[720px]">
              <thead className="border-b border-slate-200 bg-slate-50"><tr><th className={th}>Member</th><th className={th}>Tier</th><th className={`${th} text-right`}>Points</th><th className={`${th} text-right`}>Expiring in 30 days</th><th className={th}>Status</th><th className={th}>Member since</th></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((m) => (
                  <tr key={m.id} className="hover:bg-slate-50">
                    <td className={td}><div className="flex items-center gap-3"><Face name={m.name ?? m.email ?? '?'} /><div><button type="button" className="text-left font-semibold text-slate-900 hover:text-brand-700 hover:underline" onClick={() => setOpen(m)}>{m.name ?? m.email ?? m.mobile ?? 'No name'}</button>{m.name && <span className="block text-xs text-slate-600">{m.email ?? m.mobile}</span>}</div></div></td>
                    <td className={td}>{m.tier ? <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-800"><Crown aria-hidden className="h-3.5 w-3.5" style={{ color: m.tier_color ?? '#94a3b8' }} />{m.tier}</span> : '—'}</td>
                    <td className={`${td} text-right font-medium tabular-nums`}>{num(m.balance)}</td>
                    <td className={`${td} text-right tabular-nums`}>{m.expiring_30d ? num(m.expiring_30d) : '—'}</td>
                    <td className={td}><Status member value={m.status} /></td><td className={td}>{day(m.enrolled_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <Pager page={page} size={25} total={q.data.total} onPage={setPage} />
        </Card>
      )}
      {open && <MemberDialog program={program.name} member={open} canEdit={canEdit} onClose={() => setOpen(null)} />}
      {enroll && <EnrollDialog program={program} onClose={() => setEnroll(false)} />}
    </div>
  );
}

function EnrollDialog({ program, onClose }: { program: LoyaltyProgram; onClose: () => void }) {
  const { tenantId, environment } = useAuth(); const qc = useQueryClient(); const [who, setWho] = useState<'buyers' | 'all'>('buyers');
  const go = useMutation({ mutationFn: () => enrollMembers(tenantId, environment, program.id, who), onSuccess: () => { for (const k of ['loyalty-members', 'loyalty-overview', 'loyalty-programs']) void qc.invalidateQueries({ queryKey: [k] }); } });
  return (
    <Dialog icon={UserPlus} title="Add members" description="No message is sent. Customers start with 0 points." onClose={onClose}
      footer={go.isSuccess ? <Button onClick={onClose}>Done</Button> : <><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={go.isPending} onClick={() => go.mutate()}>{go.isPending ? 'Adding…' : 'Add members'}</Button></>}>
      {go.isSuccess ? <p role="status" className="text-sm text-slate-700">{num(go.data)} customers were added. Customers who were already members stay as they are.</p> : (
        <div className="space-y-1">
          {([['buyers', 'Everyone who has bought at least once'], ['all', 'All customers']] as const).map(([v, l]) => (
            <label key={v} className="flex cursor-pointer items-center gap-3 rounded-lg p-2 text-sm hover:bg-slate-50"><input type="radio" name="who" className="accent-brand-600" checked={who === v} onChange={() => setWho(v)} />{l}</label>
          ))}
          {go.isError && <ErrorState error={go.error} />}
        </div>
      )}
    </Dialog>
  );
}

const ENTRY: Record<string, string> = { opening: 'Starting balance', earn: 'Earned', bonus: 'Bonus', redeem: 'Used', redeem_return: 'Given back', expire: 'Expired', refund_reversal: 'Order refunded', adjust: 'Corrected', merge: 'Profiles joined', tier: 'Tier changed' };

function MemberDialog({ program, member, canEdit, onClose }: { program: string; member: LedgerMember; canEdit: boolean; onClose: () => void }) {
  const { tenantId, environment } = useAuth(); const qc = useQueryClient();
  const [action, setAction] = useState<'bonus' | 'redeem' | 'adjust'>('bonus'); const [points, setPoints] = useState(''); const [minus, setMinus] = useState(false); const [reason, setReason] = useState('');
  const [key, setKey] = useState(() => crypto.randomUUID()); const [balance, setBalance] = useState(member.balance); const [status, setStatus] = useState(member.status); const [suspend, setSuspend] = useState(false);
  const ledger = useQuery({ queryKey: ['loyalty-ledger', member.id], queryFn: () => fetchLedger(member.id) });
  const refresh = () => { for (const k of ['loyalty-ledger', 'loyalty-members', 'loyalty-overview']) void qc.invalidateQueries({ queryKey: [k] }); };
  const change = useMutation({
    mutationFn: () => changePoints(tenantId, environment, member.id, action, Math.round(Number(points)) * (action === 'adjust' && minus ? -1 : 1), key, reason),
    onSuccess: (r) => { setBalance(r.balance); setPoints(''); setReason(''); setKey(crypto.randomUUID()); refresh(); },
  });
  const flip = useMutation({ mutationFn: () => setMemberStatus(tenantId, environment, member.id, status === 'active' ? 'suspended' : 'active'), onSuccess: () => { setStatus(status === 'active' ? 'suspended' : 'active'); setSuspend(false); refresh(); } });
  return (
    <Dialog full title={member.name ?? member.email ?? 'Member'} icon={Award} description={`Member since ${day(member.enrolled_at)}`} onClose={onClose}
      footer={<><Link to={`/customers/${member.customer_id}`} className="mr-auto text-sm font-medium text-brand-600 hover:underline">Open customer profile</Link>{canEdit && <Button variant="secondary" disabled={flip.isPending} onClick={() => (status === 'active' ? setSuspend(true) : flip.mutate())}>{status === 'active' ? 'Suspend member' : 'Make active again'}</Button>}</>}>
      <div className="mb-6"><MemberCard program={program} name={member.name ?? member.email ?? 'Member'} tier={member.tier ?? 'No tier'} color={member.tier_color ?? '#94a3b8'} points={num(balance)} note={member.expiring_30d ? `${num(member.expiring_30d)} expire in 30 days` : `${num(member.lifetime)} earned in total`} /></div>
      {canEdit && status === 'active' && (
        <form className="mb-6 rounded-xl border border-slate-200 bg-white p-4" onSubmit={(e) => { e.preventDefault(); change.mutate(); }}>
          <h3 className="mb-3 text-sm font-semibold text-slate-900">Change points</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="What">{(id) => <select id={id} className={inputClass} value={action} onChange={(e) => setAction(e.target.value as typeof action)}><option value="bonus">Give bonus points</option><option value="redeem">Use points</option><option value="adjust">Correct a mistake</option></select>}</Field>
            <NumberField label="Points" value={points} onChange={(v) => setPoints(v.replace('.', ''))} />
            <Field className="sm:col-span-2" label={action === 'adjust' ? 'Reason (required)' : 'Reason'}>{(id) => <input id={id} className={inputClass} value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} />}</Field>
            {action === 'adjust' && <Check label="Take these points away" checked={minus} onChange={setMinus} />}
          </div>
          {change.isError && <div className="mt-3"><ErrorState error={change.error} /></div>}
          <Button type="submit" className="mt-3" disabled={!Number(points) || change.isPending || (action === 'adjust' && !reason.trim())}>{change.isPending ? 'Saving…' : 'Save points'}</Button>
          {change.isSuccess && <span role="status" className="ml-3 text-sm text-emerald-700">Saved. New balance: {num(balance)}</span>}
        </form>
      )}
      <h3 className="mb-2 text-sm font-semibold text-slate-900">Points history</h3>
      {ledger.isPending ? <Loading rows={3} /> : ledger.isError ? <ErrorState error={ledger.error} onRetry={() => void ledger.refetch()} /> : ledger.data.length === 0 ? <p className="text-sm text-slate-500">Nothing yet.</p> : (
        <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
          {ledger.data.map((l) => (
            <li key={l.id} className="flex items-start gap-3 px-4 py-3 text-sm">
              <span aria-hidden className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-base font-bold ring-1 ${TONE[l.points < 0 ? 'rose' : l.points > 0 ? 'emerald' : 'slate'].tile}`}>{l.points < 0 ? '−' : l.points > 0 ? '+' : '='}</span><div className="flex-1"><p className="font-medium text-slate-900">{ENTRY[l.entry_type] ?? l.entry_type}</p><p className="text-xs text-slate-500">{day(l.created_at)}{l.reason ? ` · ${l.reason}` : ''}{l.reference ? ` · order ${l.reference}` : ''}{l.expires_at && l.points > 0 ? ` · expires ${day(l.expires_at)}` : ''}</p></div>
              <div className="text-right tabular-nums"><p className={l.points < 0 ? 'font-medium text-red-700' : 'font-medium text-emerald-700'}>{l.points > 0 ? '+' : ''}{num(l.points)}</p><p className="text-xs text-slate-500">Balance {num(l.balance_after)}</p></div>
            </li>
          ))}
        </ul>
      )}
      {suspend && <Confirm title="Suspend this member?" text="They keep their points but cannot earn or use them, and get no loyalty offers, until you make them active again." action="Suspend member" busy={flip.isPending} error={flip.error} onConfirm={() => flip.mutate()} onClose={() => setSuspend(false)} />}
    </Dialog>
  );
}
