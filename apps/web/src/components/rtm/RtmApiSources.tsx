// RTM console → API & Sources: source systems, their API keys (shown ONCE, stored only as SHA-256), and the API docs.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Gauge, KeyRound, Pencil, Plus, Server, ShieldAlert, ShieldCheck, ShieldOff, Zap } from 'lucide-react';
import { Button } from '@/components/ui';
import { ConfirmDialog } from '@/components/audiences/ConfirmDialog';
import { ERROR_HELP, fmtTime, type Source } from '@/lib/rtm-console';
import { REQUEST_FIELDS, exampleRequest } from '@/lib/rtm-request';
import { cn } from '@/lib/utils';
import { IpAllowlist, ruleProblems, type RuleDraft } from './RtmIpAllowlist';
import { CopyButton, Drawer, Empty, Field, JsonView, Loading, Notice, Section, Toggle, errMsg, inputCls, type ScreenProps } from './RtmUi';

export function RtmApiSources({ api, qk, can }: ScreenProps) {
  const qc = useQueryClient();
  const sources = useQuery({ queryKey: [...qk, 'sources'], queryFn: () => api.sources() });
  const events = useQuery({ queryKey: [...qk, 'event-types'], queryFn: () => api.eventTypes() });
  const ipInfo = useQuery({ queryKey: [...qk, 'ip-rejections'], queryFn: () => api.ipRejections() });
  const [edit, setEdit] = useState<Partial<Source> | null>(null);
  const [newKey, setNewKey] = useState<{ source: string; key: string } | null>(null);
  const [revoke, setRevoke] = useState<{ id: string; label: string } | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: qk });
  const create = useMutation({
    mutationFn: (s: Source) => api.createKey(s.id, `Key ${new Date().toLocaleDateString('en-IN')}`),
    onSuccess: (r, s) => { setNewKey({ source: s.code, key: r.key }); void refresh(); },
  });
  const rev = useMutation({ mutationFn: (id: string) => api.revokeKey(id), onSuccess: () => { setRevoke(null); void refresh(); } });
  const canKeys = can('api_keys.manage');
  const firstSource = sources.data?.[0]?.code ?? 'YOUR_SOURCE';
  const firstEvent = events.data?.[0];

  return (
    <div className="space-y-5">
      <Section title="Source systems" subtitle="Each system that sends events gets its own source and keys, so you can see, limit and revoke it on its own."
        action={can('journeys.write') && <Button size="sm" onClick={() => setEdit({ code: '', name: '', status: 'active', allowed_events: null })}><Plus className="mr-1 h-4 w-4" />Add source</Button>}>
        {create.error && <div className="mb-3"><Notice tone="error">{errMsg(create.error)}</Notice></div>}
        {sources.isLoading ? <Loading /> : (sources.data ?? []).length === 0 ? <Empty title="No sources yet">Add one (e.g. INDIGO_WEBSITE), then create an API key for it.</Empty> : (
          <div className="space-y-3">
            {(sources.data ?? []).map((src) => (
              <SourceCard key={src.id} source={src} ip={ipInfo.data?.find((x) => x.source_id === src.id)}
                canEdit={can('journeys.write') || canKeys} canKeys={canKeys} creating={create.isPending}
                onEdit={() => setEdit(src)} onNewKey={() => create.mutate(src)} onRevoke={(k) => setRevoke({ id: k.id, label: `${k.key_prefix}…` })} />
            ))}
          </div>
        )}
      </Section>

      <ApiDocs baseUrl={api.apiBaseUrl} source={firstSource} eventName={firstEvent?.event_name ?? 'FLIGHT_BOOKING_CONFIRMED'}
        payload={Object.fromEntries((firstEvent?.payload_schema ?? []).filter((f) => !f.path.includes('.')).map((f) => [f.path, f.example ?? '…']))} />

      {edit && <SourceEditor api={api} qk={qk} source={edit} events={(events.data ?? []).map((e) => e.event_name)} canWrite={can('journeys.write')} canKeys={canKeys}
        onClose={() => setEdit(null)} onSaved={() => { setEdit(null); void refresh(); }} />}
      <Drawer open={Boolean(newKey)} title="Your new API key" subtitle={`Source ${newKey?.source ?? ''}`} onClose={() => setNewKey(null)}
        footer={<Button onClick={() => setNewKey(null)}>I have stored it safely</Button>}>
        <div className="space-y-3">
          <Notice tone="warn"><p className="flex items-center gap-1 font-semibold"><ShieldAlert className="h-4 w-4" />Copy it now — it is shown only once.</p>
            <p className="text-xs">Marbee keeps only a fingerprint (SHA-256) of the key, so nobody — including Marbee — can show it again. Store it in your server’s secret manager. Never put it in a website, app or public repository.</p></Notice>
          <div className="flex items-center gap-2 rounded-lg border border-slate-300 bg-slate-50 p-3"><code className="min-w-0 flex-1 break-all text-sm">{newKey?.key}</code><CopyButton text={newKey?.key ?? ''} /></div>
        </div>
      </Drawer>
      <ConfirmDialog open={Boolean(revoke)} title={`Revoke key ${revoke?.label ?? ''}?`} confirmLabel="Revoke key" loadingLabel="Revoking…"
        message="Requests with this key are refused straight away (401). This cannot be undone — create a new key if you need one."
        onConfirm={() => { if (revoke) rev.mutate(revoke.id); }} onCancel={() => setRevoke(null)} loading={rev.isPending} />
    </div>
  );
}

const Chip = ({ icon, tone = 'slate', children, title }: { icon: React.ReactNode; tone?: 'slate' | 'amber' | 'emerald' | 'red'; children: React.ReactNode; title?: string }) => (
  <span title={title} className={cn('inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium', {
    slate: 'border-slate-200 bg-white text-slate-600', amber: 'border-amber-200 bg-amber-50 text-amber-800',
    emerald: 'border-emerald-200 bg-emerald-50 text-emerald-800', red: 'border-red-200 bg-red-50 text-red-700' }[tone])}>{icon}{children}</span>
);

type SourceKey = Source['keys'][number];

/** One source system: who it is, its limits and network lock at a glance, then its keys. */
function SourceCard({ source: s, ip, canEdit, canKeys, creating, onEdit, onNewKey, onRevoke }: {
  source: Source; ip?: { restricted: boolean; rejected_24h: number }; canEdit: boolean; canKeys: boolean; creating: boolean;
  onEdit: () => void; onNewKey: () => void; onRevoke: (k: SourceKey) => void;
}) {
  const active = s.status === 'active';
  const liveKeys = s.keys.filter((k) => !k.revoked_at);
  return (
    <div className={cn('overflow-hidden rounded-2xl border bg-white', active ? 'border-slate-200' : 'border-slate-200 opacity-75')}>
      <div className="flex flex-wrap items-start gap-3 p-4">
        <span className={cn('flex h-10 w-10 shrink-0 items-center justify-center rounded-xl', active ? 'bg-brand-50 text-brand-700' : 'bg-slate-100 text-slate-400')}><Server className="h-5 w-5" /></span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="truncate text-sm font-semibold text-slate-900">{s.name || s.code}</p>
            <span className={cn('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold', active ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500')}>
              <span className={cn('h-1.5 w-1.5 rounded-full', active ? 'bg-emerald-500' : 'bg-slate-400')} />{active ? 'Active' : 'Disabled'}</span>
          </div>
          <p className="font-mono text-[11px] text-slate-500">{s.code}</p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            <Chip icon={<Gauge className="h-3 w-3" />} title="Rate limits">{s.rate_per_second}/sec · {s.daily_limit.toLocaleString('en-IN')}/day</Chip>
            <Chip icon={<Zap className="h-3 w-3" />} title={s.allowed_events?.join(', ')}>{s.allowed_events?.length ? `${s.allowed_events.length} event${s.allowed_events.length === 1 ? '' : 's'} only` : 'Any registered event'}</Chip>
            {ip && (ip.restricted
              ? <Chip tone="emerald" icon={<ShieldCheck className="h-3 w-3" />}>IP restricted</Chip>
              : <Chip tone="amber" icon={<ShieldOff className="h-3 w-3" />} title="Any IP with a valid key can call. Add your servers’ IPs in Edit.">Any IP</Chip>)}
            {ip && ip.rejected_24h > 0 && <Chip tone="red" icon={<ShieldAlert className="h-3 w-3" />}>{ip.rejected_24h.toLocaleString('en-IN')} refused · 24 h</Chip>}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {canEdit && <Button size="sm" variant="secondary" onClick={onEdit}><Pencil className="mr-1 h-3.5 w-3.5" />Edit</Button>}
          {canKeys && <Button size="sm" onClick={onNewKey} disabled={creating}><KeyRound className="mr-1 h-3.5 w-3.5" />New key</Button>}
        </div>
      </div>
      <div className="border-t border-slate-100 bg-slate-50/70 px-4 py-2.5">
        <p className="mb-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">API keys · {liveKeys.length} active</p>
        {s.keys.length === 0 ? <p className="py-1 text-xs text-slate-500">No keys yet. Create one to start sending events.</p> : (
          <ul className="divide-y divide-slate-200/70">
            {s.keys.map((k) => (
              <li key={k.id} className={cn('flex flex-wrap items-center gap-x-3 gap-y-0.5 py-1.5 text-xs', k.revoked_at && 'opacity-60')}>
                <KeyRound className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                <code className="font-mono text-slate-800">{k.key_prefix}…</code>
                {k.label && <span className="text-slate-500">{k.label}</span>}
                <span className="text-slate-400">created {fmtTime(k.created_at)} · {k.last_used_at ? `last used ${fmtTime(k.last_used_at)}` : 'never used'}</span>
                <span className="ml-auto flex items-center gap-3">
                  {k.revoked_at ? <span className="font-medium text-red-700">Revoked {fmtTime(k.revoked_at)}</span>
                    : <span className="inline-flex items-center gap-1 font-medium text-emerald-700"><span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />Active</span>}
                  {canKeys && !k.revoked_at && <button type="button" className="font-semibold text-red-600 hover:underline" onClick={() => onRevoke(k)}>Revoke</button>}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function SourceEditor({ api, qk, source, events, canWrite, canKeys, onClose, onSaved }: {
  api: ScreenProps['api']; qk: readonly unknown[]; source: Partial<Source>; events: string[]; canWrite: boolean; canKeys: boolean; onClose: () => void; onSaved: () => void;
}) {
  const [s, setS] = useState({ code: source.code ?? '', name: source.name ?? '', description: source.description ?? '', status: source.status ?? 'active', allowed: source.allowed_events ?? [] });
  const net = useQuery({ queryKey: [...qk, 'source-network', source.id], queryFn: () => api.sourceNetwork(source.id!), enabled: Boolean(source.id) });
  const [rules, setRules] = useState<RuleDraft[] | null>(null);
  const draft: RuleDraft[] = rules ?? (net.data?.rules ?? []).map((r) => ({ cidr: r.cidr, label: r.label ?? '' }));
  const rulesChanged = rules !== null;
  const [confirmMsg, setConfirmMsg] = useState<string | null>(null);
  const [savedId, setSavedId] = useState<string | null>(source.id ?? null); // a new source is created once, even if the IP step needs a confirm
  const problems = ruleProblems(draft, net.data?.recent_ips ?? []);
  const save = useMutation({
    mutationFn: async (confirm: boolean) => {
      const id = canWrite
        ? await api.saveSource({ id: savedId, code: s.code, name: s.name, description: s.description || null, status: s.status, allowed_events: s.allowed.length ? s.allowed : null })
        : source.id!;
      setSavedId(id);
      if (canKeys && (rulesChanged || (!source.id && draft.length))) {
        await api.saveIpRules(id, draft.map((r) => ({ cidr: r.cidr.trim(), label: r.label.trim() || null })), confirm);
      }
      return id;
    },
    onSuccess: onSaved,
    onError: (e) => { const m = errMsg(e); if (m.includes('CONFIRM_REQUIRED')) setConfirmMsg(m.replace(/^.*CONFIRM_REQUIRED:\s*/, '')); },
  });
  const needsConfirm = Boolean(confirmMsg);
  const blockedSave = problems.invalid.length > 0 || problems.tooMany;
  return (
    <Drawer open wide title={source.id ? `Edit ${source.code}` : 'Add source'} onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button>
        {needsConfirm
          ? <Button onClick={() => save.mutate(true)} disabled={save.isPending}>{save.isPending ? 'Saving…' : 'I understand — save anyway'}</Button>
          : <Button onClick={() => save.mutate(false)} disabled={save.isPending || !s.code || !s.name.trim() || blockedSave}>{save.isPending ? 'Saving…' : 'Save source'}</Button>}</>}>
      <div className="space-y-3">
        {save.error && !needsConfirm && <Notice tone="error">{errMsg(save.error)}</Notice>}
        {needsConfirm && <Notice tone="warn"><p className="font-semibold">Please confirm</p><p className="text-xs">{confirmMsg}</p></Notice>}
        <fieldset disabled={!canWrite} className="space-y-3">
        <Field label="Source code" hint="Sent as “source” in each request, e.g. INDIGO_WEBSITE"><input className={`${inputCls} font-mono`} value={s.code} onChange={(e) => setS({ ...s, code: e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '_') })} /></Field>
        <Field label="Name"><input className={inputCls} value={s.name} onChange={(e) => setS({ ...s, name: e.target.value })} /></Field>
        <Field label="Description"><input className={inputCls} value={s.description} onChange={(e) => setS({ ...s, description: e.target.value })} /></Field>
        <Field label="Status"><div className="flex h-9 items-center gap-2"><Toggle checked={s.status === 'active'} onChange={(v) => setS({ ...s, status: v ? 'active' : 'inactive' })} label="Source active" /><span className="text-sm text-slate-700">{s.status === 'active' ? 'Active' : 'Disabled — all its requests are refused (403 SOURCE_INACTIVE)'}</span></div></Field>
        <Field label="Allowed events" hint="None selected = any registered event">
          <div className="flex flex-wrap gap-1.5">{events.map((e) => {
            const on = s.allowed.includes(e);
            return <button key={e} type="button" aria-pressed={on} onClick={() => setS({ ...s, allowed: on ? s.allowed.filter((x) => x !== e) : [...s.allowed, e] })}
              className={`rounded-full border px-2 py-0.5 font-mono text-[11px] ${on ? 'border-brand-600 bg-brand-50 text-brand-700' : 'border-slate-200 text-slate-600'}`}>{e}</button>;
          })}</div>
        </Field>
        </fieldset>
        <div className="border-t border-slate-100 pt-3">
          <p className="text-sm font-semibold text-slate-900">Allowed IPs / ranges</p>
          <p className="mb-2 text-xs text-slate-500">An extra lock on top of the API key: only calls from these addresses are accepted. Use your servers’ fixed outgoing IPs.</p>
          {source.id && net.isLoading ? <p className="text-xs text-slate-500">Loading…</p>
            : <IpAllowlist rules={draft} onChange={(r) => { setRules(r); setConfirmMsg(null); }} network={net.data ?? null} readOnly={!canKeys} />}
        </div>
      </div>
    </Drawer>
  );
}

function ApiDocs({ baseUrl, source, eventName, payload }: { baseUrl: string; source: string; eventName: string; payload: Record<string, unknown> }) {
  const [open, setOpen] = useState(false);
  const body = { ...exampleRequest(eventName, payload), source, eventId: 'EVT_100001' };
  const curl = `curl -X POST "${baseUrl}/v1/events/trigger" \\\n  -H "Content-Type: application/json" \\\n  -H "X-Api-Key: $MARBEE_RTM_KEY" \\\n  -d '${JSON.stringify(body).replaceAll("'", "'\\''")}'`; // shell-safe: ' → '\''
  const statusCurl = `curl "${baseUrl}/v1/events/EVT_100001" -H "X-Api-Key: $MARBEE_RTM_KEY"`;
  const codes = ['UNAUTHORIZED', 'IP_NOT_ALLOWED', 'SOURCE_MISMATCH', 'SOURCE_INACTIVE', 'EVENT_UNKNOWN', 'EVENT_INACTIVE', 'EVENT_NOT_ALLOWED_FOR_SOURCE', 'PAYLOAD_INVALID', 'RATE_LIMITED', 'DAILY_LIMIT_REACHED'];
  return (
    <Section title="API reference" subtitle="Server-to-server only. Keys must never be used from a browser or mobile app."
      action={<Button size="sm" variant="secondary" onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Show'} reference</Button>}>
      {open && <div className="space-y-5 text-sm text-slate-700">
        <div>
          <p className="font-semibold text-slate-900">Send an event</p>
          <p className="mt-1"><code className="rounded bg-slate-100 px-1">POST {baseUrl}/v1/events/trigger</code> with header <code className="rounded bg-slate-100 px-1">X-Api-Key</code> (or <code>Authorization: Bearer</code>). Body up to 64 KB.</p>
          <div className="mt-2 flex justify-end"><CopyButton text={curl} label="Copy curl" /></div>
          <pre className="mt-1 overflow-auto rounded-lg bg-slate-950 p-3 font-mono text-[12px] text-slate-100">{curl}</pre>
        </div>
        <div>
          <p className="font-semibold text-slate-900">Request fields</p>
          <p className="mt-1 text-xs text-slate-500">Real-time messages do not need a customer: send <code>email</code>, <code>mobile</code> or <code>token</code> and each mapped channel goes there.</p>
          <table className="mt-2 w-full text-xs"><tbody className="divide-y divide-slate-100">
            {REQUEST_FIELDS.map((r) => (
              <tr key={r.key}>
                <td className="py-1.5 pr-3 align-top font-mono font-semibold text-slate-800">{r.key}</td>
                <td className="py-1.5 pr-3 align-top"><span className={cn('rounded-full px-1.5 py-0.5 text-[10px] font-bold', r.need === 'required' ? 'bg-brand-50 text-brand-700' : r.need === 'recommended' ? 'bg-sky-50 text-sky-700' : 'bg-slate-100 text-slate-500')}>{r.need}</span></td>
                <td className="py-1.5 pr-3 align-top text-slate-600">{r.text}</td>
                <td className="py-1.5 align-top font-mono text-[11px] text-slate-500">{r.use ?? '—'}</td>
              </tr>
            ))}
          </tbody></table>
        </div>
        <div className="grid gap-4 lg:grid-cols-2">
          <div><p className="font-semibold text-slate-900">202 Accepted</p><JsonView maxHeight={220} value={{ success: true, status: 'ACCEPTED', eventId: 'EVT_100001', referenceId: 'rtm_evt_8f3a2c1e9b7d4f60a1c2…', receivedAt: '2026-12-10T10:30:01.120Z', message: 'Event received successfully' }} /></div>
          <div><p className="font-semibold text-slate-900">200 Duplicate (same eventId again — never sent twice)</p><JsonView maxHeight={220} value={{ success: true, status: 'DUPLICATE', eventId: 'EVT_100001', referenceId: 'rtm_evt_8f3a2c1e9b7d4f60a1c2…', message: 'Event already received; not processed again' }} /></div>
          <div><p className="font-semibold text-slate-900">422 Invalid payload</p><JsonView maxHeight={220} value={{ success: false, error: { code: 'PAYLOAD_INVALID', message: 'Payload does not match the event schema', retryable: false, fields: [{ field: 'payload.departureDate', message: 'departureDate must be a date like 2026-12-15' }] } }} /></div>
          <div><p className="font-semibold text-slate-900">429 Rate limited</p><JsonView maxHeight={220} value={{ success: false, retryAfter: 1, error: { code: 'RATE_LIMITED', message: 'Source limit of 50 events/second reached', retryable: true } }} /></div>
        </div>
        <div>
          <p className="font-semibold text-slate-900">Check an event’s status</p>
          <p className="mt-1"><code className="rounded bg-slate-100 px-1">GET {baseUrl}/v1/events/&#123;eventId or referenceId&#125;</code> — status and per-message state, never payloads or personal data.</p>
          <pre className="mt-2 overflow-auto rounded-lg bg-slate-950 p-3 font-mono text-[12px] text-slate-100">{statusCurl}</pre>
        </div>
        <div>
          <p className="font-semibold text-slate-900">Rules</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            <li><b>Always send eventId</b> (your own unique id). Resending the same eventId within 7 days returns DUPLICATE, so retrying on timeouts is safe.</li>
            <li>Retry on <code>429</code> (after <code>Retry-After</code> seconds) and on <code>5xx</code>. Do not retry other <code>4xx</code> — fix the request.</li>
            <li>Unknown top-level fields are refused. Put your data inside <code>payload</code>.</li>
            <li><code>token</code> is the push token the Marbee SDK registered for this workspace. An unknown token fails with <code>NO_ENDPOINT</code>; another workspace’s token never works.</li>
            <li>If the source has <b>allowed IPs</b>, calls from any other address get <code>403 IP_NOT_ALLOWED</code> — even with a valid key. Changes to the list apply within a minute.</li>
            <li><code>timestamp</code> is ISO 8601 with a time zone. Dates in the payload: <code>2026-12-15</code>; times: <code>08:30</code>.</li>
          </ul>
        </div>
        <div>
          <p className="font-semibold text-slate-900">Error codes</p>
          <table className="mt-1 w-full text-xs"><tbody className="divide-y divide-slate-100">
            {codes.map((c) => <tr key={c}><td className="py-1 pr-3 font-mono text-slate-800">{c}</td><td className="py-1 text-slate-600">{ERROR_HELP[c]}</td></tr>)}
          </tbody></table>
        </div>
      </div>}
    </Section>
  );
}
