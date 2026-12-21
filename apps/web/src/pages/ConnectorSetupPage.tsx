// Add a connector (D-063): 4 simple steps — choose app → connect & test → map fields → schedule & save.
// Secrets go only to the `connectors` edge function (sealed server-side). Google apps use "Connect with Google"
// Google, Slack, Meta and Shopify use one-click sign-in (connector-oauth), with a paste-a-token fallback. Nothing shows as connected until the server test passes.
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Check, CheckCircle2, Copy, KeyRound, Loader2, Plus, ShieldCheck, Trash2, Upload, XCircle } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { supabase } from '@/lib/supabase';
import { invokeFunction } from '@/lib/functions';
import { fetchSchemasWithFields } from '@/lib/fetch-schemas';
import { cn } from '@/lib/utils';
import { CONNECTOR_APPS, OAUTH_LABEL, SCHEDULES, appById, suggestMapping, visible, type AppField, type ConnectorApp } from '@/lib/connector-apps';

type TestResult = { ok: boolean; message: string; checks?: Array<{ label: string; ok: boolean; detail?: string }> };
type MapRow = { source: string; target: string; transform: string; key: boolean };
const TRANSFORMS = [
  { value: 'none', label: 'As is' }, { value: 'trim', label: 'Trim spaces' }, { value: 'lowercase', label: 'lowercase' },
  { value: 'uppercase', label: 'UPPERCASE' }, { value: 'number', label: 'Number' }, { value: 'phone_in', label: 'Phone (+91)' },
  { value: 'date', label: 'Date' },
];
const STEPS = ['Choose app', 'Connect', 'Map fields', 'Schedule & save'];
const MAX_UPLOAD = 20 * 1024 * 1024;

export default function ConnectorSetupPage() {
  const { tenantId, environment } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [step, setStep] = useState(0);
  const [app, setApp] = useState<ConnectorApp | undefined>(() => appById(params.get('app')));
  const [modeId, setModeId] = useState<string>(() => appById(params.get('app'))?.modes[0]?.id ?? '');
  const [name, setName] = useState(() => appById(params.get('app'))?.name ?? '');
  const [values, setValues] = useState<Record<string, string>>({});
  const [connectorId, setConnectorId] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [test, setTest] = useState<TestResult | null>(null);
  const [inbound, setInbound] = useState<{ url: string; secret: string } | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [columns, setColumns] = useState<string[]>([]);
  const [schemaId, setSchemaId] = useState('');
  const [rows, setRows] = useState<MapRow[]>([]);
  const [every, setEvery] = useState('');
  const [manual, setManual] = useState(false);          // paste a token instead of one-click sign-in
  const [signedIn, setSignedIn] = useState(false);
  const [metaPages, setMetaPages] = useState<Array<{ id: string; name: string }> | null>(null);
  const [metaPage, setMetaPage] = useState('');
  const [metaForms, setMetaForms] = useState<Array<{ id: string; name: string; status: string }> | null>(null);

  const mode = app?.modes.find((m) => m.id === modeId) ?? app?.modes[0];
  const inboundDir = mode?.direction === 'inbound';
  const vals = useMemo(() => ({ ...values, __mode: mode?.id ?? '' }), [values, mode]);
  const oneClick = Boolean(app?.oauth) && !manual;
  // One-click: secrets come from the vendor, and Meta's forms come from the picker.
  const fields = app ? [...app.auth, ...app.data].filter((f) => visible(f, vals) && !(oneClick && (f.kind === 'password' || (app.oauth === 'meta' && f.key === 'form_ids')))) : [];

  const { data: schemas = [] } = useQuery({
    queryKey: ['connector-setup-schemas', tenantId, environment],
    queryFn: () => fetchSchemasWithFields(tenantId!, environment!),
    enabled: Boolean(tenantId && environment),
  });
  const published = schemas.filter((s) => s.status === 'published' && s.table_name);
  const schema = published.find((s) => s.id === schemaId);
  const targetFields = (schema?.schema_fields ?? []).map((f) => f.name).filter((n) => !['id', 'tenant_id', 'environment', 'created_at', 'updated_at'].includes(n));

  // Re-suggest the mapping whenever the columns or the chosen schema change.
  useEffect(() => {
    if (!columns.length) return;
    const guess = inboundDir ? suggestMapping(columns, targetFields) : {};
    setRows(columns.map((c) => {
      const t = inboundDir ? guess[c] ?? '' : c;
      return { source: c, target: t, transform: /email/i.test(t) ? 'lowercase' : /phone|mobile/i.test(t) ? 'phone_in' : 'none', key: false };
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [columns, schemaId]);

  function pick(a: ConnectorApp) {
    if (a.status !== 'ready') return;
    setApp(a); setModeId(a.modes[0]?.id ?? ''); setName(`${a.name}`); setValues({}); setTest(null); setConnectorId(null);
    setInbound(null); setColumns([]); setRows([]); setErr(null);
    setManual(false); setSignedIn(false); setMetaPages(null); setMetaPage(''); setMetaForms(null);
  }

  const missing = fields.filter((f) => f.required && !values[f.key]?.trim()).map((f) => f.label);

  /** Create (or update) the draft row, send secrets to the server, then run the server-side test. */
  async function connectAndTest() {
    if (!app || !mode || !tenantId || !environment) return;
    setErr(null); setTest(null); setBusy('test');
    try {
      const config: Record<string, unknown> = {};
      const secrets: Record<string, string> = {};
      for (const f of fields) {
        const v = values[f.key]?.trim();
        if (!v) continue;
        if (f.kind === 'password') secrets[f.key] = v; else config[f.key] = f.kind === 'number' ? Number(v) : v;
      }
      if (app.id === 'rest' && !config.auth) config.auth = 'none';
      if (app.id === 'meta_leads' || app.id === 'google_ads') {
        for (const k of ['form_ids']) if (typeof config[k] === 'string') config[k] = String(config[k]).split(',').map((x) => x.trim()).filter(Boolean);
      }
      config.mode = mode.id;
      let id = connectorId;
      const row = { name: name.trim() || app.name, connector_type: mode.type, direction: mode.direction, config };
      if (!id) {
        const { data, error } = await supabase.from('connectors')
          .insert({ ...row, tenant_id: tenantId, environment, status: 'draft' }).select('id').single();
        if (error) throw new Error(error.message);
        id = data.id as string; setConnectorId(id);
      } else {
        const { data: cur } = await supabase.from('connectors').select('config').eq('id', id).single();
        const { error } = await supabase.from('connectors').update({ ...row, config: { ...(cur?.config ?? {}), ...config } }).eq('id', id);
        if (error) throw new Error(error.message);
      }
      if (Object.keys(secrets).length) {
        const r = await invokeFunction('connectors', { action: 'save_secrets', connector_id: id, secrets });
        if (!r.ok) throw new Error(r.error ?? 'Could not save credentials');
        setValues((v) => Object.fromEntries(Object.entries(v).map(([k, x]) => [k, secrets[k] ? '' : x])));
      }
      if (app.id === 'csv') {
        if (!file) throw new Error('Choose a file first');
        if (file.size > MAX_UPLOAD) throw new Error('File is larger than 20 MB');
        const safe = file.name.replace(/[^A-Za-z0-9 _().,@+=.-]/g, '_').replace(/^\.+/, '');
        const path = `${tenantId}/connectors/${id}/${safe}`;
        const up = await supabase.storage.from('files').upload(path, file, { upsert: true });
        if (up.error) throw new Error(up.error.message);
        await supabase.from('connectors').update({ config: { ...config, file_path: path, file_name: file.name } }).eq('id', id);
      }
      if (oneClick && !signedIn) {
        const ok = await vendorConsent(id!);
        if (!ok) return;
        setSignedIn(true);
        if (app.oauth === 'meta') { await loadMetaPages(id!); return; }   // pick a Page + forms, then test
      }
      if (oneClick && app.oauth === 'meta' && !values.form_ids) throw new Error('Pick at least one lead form');
      if (mode.type === 'webhook_in') {
        const r = await invokeFunction<{ secret: string; endpoint_url: string }>('connectors', { action: 'rotate_inbound_secret', connector_id: id });
        if (!r.ok || !r.data) throw new Error(r.error ?? 'Could not create the endpoint');
        setInbound({ url: r.data.endpoint_url, secret: r.data.secret });
        setTest({ ok: true, message: 'Endpoint ready. Send a signed test event, then continue.' });
        return;
      }
      const r = await invokeFunction<TestResult>('connectors', { action: 'test', connector_id: id });
      if (!r.ok || !r.data) throw new Error(r.error ?? 'Test failed');
      setTest(r.data);
      if (r.data.ok && inboundDir) await discover(id!);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Something went wrong');
    } finally { setBusy(null); }
  }

  /** Opens the vendor's consent screen in a popup; resolves when the server has stored the access. */
  async function vendorConsent(id: string): Promise<boolean> {
    const r = await invokeFunction<{ url: string }>('connector-oauth', { action: 'start', connector_id: id, origin: window.location.origin });
    if (!r.ok || !r.data?.url) { setErr(r.error ?? 'Sign-in is not set up yet'); return false; }
    const popup = window.open(r.data.url, 'marbee-oauth', 'width=560,height=720');
    if (!popup) { setErr('Allow pop-ups for this site, then try again'); return false; }
    return new Promise((resolve) => {
      const done = (ok: boolean, msg?: string) => { window.removeEventListener('message', onMsg); clearInterval(timer); if (!ok) setErr(msg ?? 'Sign-in was cancelled'); resolve(ok); };
      const onMsg = (e: MessageEvent) => {
        if (e.origin !== window.location.origin || e.source !== popup) return;
        const d = e.data as { marbee_oauth?: string; message?: string };
        if (d?.marbee_oauth === 'ok') done(true); else if (d?.marbee_oauth === 'error') done(false, d.message);
      };
      window.addEventListener('message', onMsg);
      const timer = setInterval(() => { if (popup.closed) done(false); }, 800);
    });
  }

  async function loadMetaPages(id: string) {
    const r = await invokeFunction<{ pages: Array<{ id: string; name: string }> }>('connector-oauth', { action: 'meta_pages', connector_id: id });
    if (!r.ok || !r.data) throw new Error(r.error ?? 'Could not list your Facebook Pages');
    setMetaPages(r.data.pages);
    if (!r.data.pages.length) throw new Error('This Facebook account manages no Pages');
    if (r.data.pages.length === 1) await chooseMetaPage(r.data.pages[0].id, id);
  }

  async function chooseMetaPage(pageId: string, id = connectorId) {
    if (!id) return;
    setMetaPage(pageId); setMetaForms(null); setValues((v) => ({ ...v, form_ids: '' })); setErr(null);
    const r = await invokeFunction<{ forms: Array<{ id: string; name: string; status: string }> }>('connector-oauth', { action: 'meta_select', connector_id: id, page_id: pageId });
    if (!r.ok || !r.data) { setErr(r.error ?? 'Could not load lead forms'); return; }
    setMetaForms(r.data.forms);
    if (r.data.forms.length === 1) setValues((v) => ({ ...v, form_ids: r.data!.forms[0].id }));
  }

  function toggleForm(formId: string) {
    setValues((v) => {
      const cur = new Set((v.form_ids ?? '').split(',').filter(Boolean));
      if (cur.has(formId)) cur.delete(formId); else cur.add(formId);
      return { ...v, form_ids: [...cur].join(',') };
    });
  }

  async function discover(id: string) {
    const r = await invokeFunction<{ columns: Array<{ name: string }> }>('connectors', { action: 'discover', connector_id: id });
    if (r.ok && r.data?.columns?.length) setColumns(r.data.columns.map((c) => c.name));
  }

  async function finish(runNow: boolean) {
    if (!connectorId || !mode) return;
    setErr(null); setBusy('save');
    try {
      const mapped = rows.filter((r) => r.source && r.target);
      const { data: cur } = await supabase.from('connectors').select('config').eq('id', connectorId).single();
      const config = { ...(cur?.config ?? {}), ...(inboundDir ? { target_schema_id: schemaId || undefined, key_fields: mapped.filter((r) => r.key).map((r) => r.target) } : { source_schema_id: schemaId || undefined }) };
      const { error } = await supabase.from('connectors').update({
        status: 'active', config,
        mapping: mapped.map((r) => ({ source_field: r.source, target_field: r.target, transform: r.transform, target_schema: schema?.name })),
        sync_every_minutes: every ? Number(every) : null,
      }).eq('id', connectorId);
      if (error) throw new Error(error.message);
      if (runNow && inboundDir) await invokeFunction('connectors', { action: 'sync_now', connector_id: connectorId });
      navigate(`/data/connectors/${connectorId}`);
    } catch (e) { setErr(e instanceof Error ? e.message : 'Could not save'); } finally { setBusy(null); }
  }

  /** Leaving without saving removes the draft row (and its sealed secrets, by cascade). */
  async function leave() {
    if (connectorId) await supabase.from('connectors').delete().eq('id', connectorId).eq('status', 'draft');
    navigate('/data/connectors');
  }

  const canNext = [Boolean(app && mode), Boolean(test?.ok), !inboundDir || Boolean(schemaId && rows.some((r) => r.target)), true][step];

  return (
    <div className="mx-auto max-w-5xl space-y-5 p-6">
      <button type="button" onClick={() => void leave()} className="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800"><ArrowLeft className="h-4 w-4" />Connectors</button>
      <div>
        <h1 className="text-2xl font-semibold text-slate-900">Add a connector</h1>
        <p className="text-sm text-slate-500">Connect an app, test it, and decide where its data goes.</p>
      </div>

      <ol className="grid grid-cols-4 gap-2" aria-label="Steps">
        {STEPS.map((s, i) => (
          <li key={s} className={cn('flex items-center gap-2 rounded-xl border px-3 py-2 text-sm', i === step ? 'border-indigo-300 bg-indigo-50 text-indigo-900' : i < step ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-slate-200 text-slate-400')}>
            <span className={cn('flex h-6 w-6 items-center justify-center rounded-full text-xs font-semibold', i < step ? 'bg-emerald-600 text-white' : i === step ? 'bg-indigo-600 text-white' : 'bg-slate-100')}>{i < step ? <Check className="h-3.5 w-3.5" /> : i + 1}</span>
            {s}
          </li>
        ))}
      </ol>

      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-2xs">
        {step === 0 && (
          <div className="space-y-6">
            {(['Google', 'Ads & commerce', 'Team', 'Files & developer'] as const).map((g) => (
              <div key={g}>
                <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{g}</h2>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {CONNECTOR_APPS.filter((a) => a.group === g).map((a) => (
                    <button key={a.id} type="button" disabled={a.status !== 'ready'} onClick={() => pick(a)}
                      className={cn('flex items-start gap-3 rounded-xl border p-3 text-left transition', app?.id === a.id ? 'border-indigo-500 ring-2 ring-indigo-100' : 'border-slate-200 hover:border-slate-300', a.status !== 'ready' && 'cursor-not-allowed opacity-60')}>
                      <AppLogo app={a} />
                      <span className="min-w-0">
                        <span className="flex items-center gap-2 text-sm font-semibold text-slate-900">{a.name}
                          {a.status === 'coming_soon' && <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-500">Coming soon</span>}
                        </span>
                        <span className="mt-0.5 block text-xs text-slate-500">{a.blurb}</span>
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            ))}
            {app && app.modes.length > 1 && (
              <div>
                <h2 className="mb-2 text-sm font-semibold text-slate-900">What should {app.name} do?</h2>
                <div className="grid gap-2 sm:grid-cols-2">
                  {app.modes.map((m) => (
                    <label key={m.id} className={cn('flex cursor-pointer items-start gap-3 rounded-xl border p-3', modeId === m.id ? 'border-indigo-500 bg-indigo-50/40' : 'border-slate-200')}>
                      <input type="radio" name="mode" checked={modeId === m.id} onChange={() => setModeId(m.id)} className="mt-1" />
                      <span><span className="block text-sm font-semibold text-slate-900">{m.label}</span><span className="text-xs text-slate-500">{m.hint}</span></span>
                    </label>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {step === 1 && app && mode && (
          <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
            <div className="space-y-4">
              <Field label="Connector name"><input value={name} onChange={(e) => setName(e.target.value)} className={INPUT} /></Field>
              {app.oauth && (
                <div className="flex items-start justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
                  <p className="flex items-start gap-2"><KeyRound className="mt-0.5 h-4 w-4 shrink-0" />
                    {oneClick ? `You'll sign in with ${app.oauth === 'meta' ? 'Facebook' : app.oauth[0].toUpperCase() + app.oauth.slice(1)} in a pop-up and approve access. Marbee keeps the access on its server only; you can remove it any time.`
                      : 'Paste a token you created yourself. It is encrypted on our server and never shown again.'}</p>
                  {!signedIn && (
                    <button type="button" onClick={() => { setManual((m) => !m); setTest(null); setErr(null); }} className="shrink-0 font-semibold text-indigo-700 hover:underline">
                      {manual ? 'Use one-click sign-in' : 'Use a token instead'}
                    </button>
                  )}
                </div>
              )}
              {oneClick && app.oauth === 'meta' && metaPages && (
                <div className="space-y-3 rounded-xl border border-slate-200 p-3">
                  <Field label="Facebook Page">
                    <select value={metaPage} onChange={(e) => void chooseMetaPage(e.target.value)} className={INPUT}>
                      <option value="">Choose a Page…</option>
                      {metaPages.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                  </Field>
                  {metaForms && (
                    <div>
                      <p className="mb-1 text-sm font-medium text-slate-800">Lead forms</p>
                      {!metaForms.length && <p className="text-xs text-slate-500">This Page has no lead forms yet.</p>}
                      <div className="max-h-48 space-y-1 overflow-auto">
                        {metaForms.map((fm) => (
                          <label key={fm.id} className="flex items-center gap-2 text-sm text-slate-700">
                            <input type="checkbox" checked={(values.form_ids ?? '').split(',').includes(fm.id)} onChange={() => toggleForm(fm.id)} />
                            {fm.name} <span className="text-xs text-slate-400">{fm.status.toLowerCase()}</span>
                          </label>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
              {app.id === 'csv' && (
                <Field label="File" help="CSV, TSV or Excel, up to 20 MB. The first row must hold the column names.">
                  <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-dashed border-slate-300 p-4 text-sm text-slate-600 hover:border-indigo-400">
                    <Upload className="h-4 w-4" />{file ? `${file.name} · ${(file.size / 1024).toFixed(0)} KB` : 'Choose a file'}
                    <input type="file" accept=".csv,.tsv,.txt,.xlsx,.xls" className="sr-only" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
                  </label>
                </Field>
              )}
              {fields.map((f) => <AppInput key={f.key} f={f} value={values[f.key] ?? ''} onChange={(v) => setValues((s) => ({ ...s, [f.key]: v }))} />)}
              {inbound && (
                <div className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                  <p className="font-semibold">Copy these now. The secret is shown only once.</p>
                  <CopyLine label="Endpoint URL" value={inbound.url} />
                  <CopyLine label="Signing secret" value={inbound.secret} />
                  <p>Sign each request: header <code>X-Marbee-Signature: t=&lt;unix&gt;,v1=HMAC_SHA256(secret, "t.body")</code>.</p>
                </div>
              )}
            </div>
            <aside className="space-y-3">
              <button type="button" disabled={busy !== null || missing.length > 0 || (app.id === 'csv' && !file)} onClick={connectAndTest}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50">
                {busy === 'test' ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
                {oneClick && !signedIn ? OAUTH_LABEL[app.oauth!] : oneClick && app.oauth === 'meta' ? 'Test connection' : mode.type === 'webhook_in' ? 'Create endpoint' : 'Save & test connection'}
              </button>
              {missing.length > 0 && <p className="text-xs text-slate-500">Fill in: {missing.join(', ')}</p>}
              {test && (
                <div className={cn('rounded-xl border p-3 text-sm', test.ok ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : 'border-rose-200 bg-rose-50 text-rose-900')}>
                  <p className="flex items-center gap-2 font-semibold">{test.ok ? <CheckCircle2 className="h-4 w-4" /> : <XCircle className="h-4 w-4" />}{test.message}</p>
                  {test.checks?.map((c) => <p key={c.label} className="mt-1 text-xs">{c.ok ? '✓' : '✗'} {c.label}{c.detail ? ` — ${c.detail}` : ''}</p>)}
                </div>
              )}
              {app.auth.find((f) => f.help) && <p className="text-xs text-slate-500">Credentials are encrypted on our server and never shown again.</p>}
            </aside>
          </div>
        )}

        {step === 2 && mode && (
          <div className="space-y-4">
            {mode.type === 'webhook_in' && !columns.length && (
              <p className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">We haven't seen an event yet, so add the field names your payload will contain.</p>
            )}
            <Field label={inboundDir ? 'Save the data into' : 'Send data from'} help={inboundDir ? 'A published schema. Records are matched by the key fields you tick, so re-runs update instead of duplicating.' : 'The schema whose records you send.'}>
              <select value={schemaId} onChange={(e) => setSchemaId(e.target.value)} className={INPUT}>
                <option value="">Choose a schema…</option>
                {published.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </Field>
            {!inboundDir && schema && !rows.length && (
              <button type="button" onClick={() => setColumns(targetFields)} className="text-sm font-semibold text-indigo-600">Use all fields of {schema.name}</button>
            )}
            {rows.length > 0 && (
              <div className="overflow-hidden rounded-xl border border-slate-200">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 text-left text-xs text-slate-500">
                    <tr><th className="p-2">{inboundDir ? `From ${appById(app?.id)?.name ?? 'source'}` : 'Marbee field'}</th><th className="p-2">{inboundDir ? 'Into field' : 'Send as'}</th><th className="p-2">Clean up</th>{inboundDir && <th className="p-2" title="Used to recognise the same record again">Key</th>}<th /></tr>
                  </thead>
                  <tbody>
                    {rows.map((r, i) => {
                      const set = (p: Partial<MapRow>) => setRows((rs) => rs.map((x, j) => (j === i ? { ...x, ...p } : x)));
                      return (
                        <tr key={i} className="border-t border-slate-100">
                          <td className="p-2"><input value={r.source} onChange={(e) => set({ source: e.target.value })} className={cn(INPUT, 'h-8')} aria-label="Source field" /></td>
                          <td className="p-2">
                            {inboundDir ? (
                              <select value={r.target} onChange={(e) => set({ target: e.target.value })} className={cn(INPUT, 'h-8', !r.target && 'text-slate-400')} aria-label="Target field">
                                <option value="">Skip</option>{targetFields.map((t) => <option key={t} value={t}>{t}</option>)}
                              </select>
                            ) : <input value={r.target} onChange={(e) => set({ target: e.target.value })} className={cn(INPUT, 'h-8')} aria-label="Send as" />}
                          </td>
                          <td className="p-2"><select value={r.transform} onChange={(e) => set({ transform: e.target.value })} className={cn(INPUT, 'h-8')} aria-label="Clean up">{TRANSFORMS.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}</select></td>
                          {inboundDir && <td className="p-2 text-center"><input type="checkbox" checked={r.key} disabled={!r.target} onChange={(e) => set({ key: e.target.checked })} aria-label="Key field" /></td>}
                          <td className="p-2"><button type="button" onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))} aria-label="Remove row" className="text-slate-400 hover:text-rose-600"><Trash2 className="h-4 w-4" /></button></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <button type="button" onClick={() => setRows((rs) => [...rs, { source: '', target: '', transform: 'none', key: false }])} className="inline-flex items-center gap-1 text-sm font-semibold text-indigo-600"><Plus className="h-4 w-4" />Add a field</button>
            {inboundDir && rows.length > 0 && !rows.some((r) => r.key) && <p className="text-xs text-amber-700">Tip: tick a key (such as email or id) so re-runs update records instead of adding duplicates.</p>}
          </div>
        )}

        {step === 3 && app && mode && (
          <div className="grid gap-6 lg:grid-cols-2">
            <div className="space-y-4">
              {inboundDir && mode.type !== 'webhook_in' && mode.type !== 'csv_upload' && (
                <Field label="Run" help="Scheduled runs start once this connector type is certified. Until then, use Run now on the connector page.">
                  <select value={every} onChange={(e) => setEvery(e.target.value)} className={INPUT}>{SCHEDULES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}</select>
                </Field>
              )}
              {!inboundDir && <p className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-600">This connector sends data when an Automation uses it. Automations that use connectors are coming next.</p>}
            </div>
            <dl className="space-y-2 rounded-xl border border-slate-200 p-4 text-sm">
              <Row k="App" v={`${app.name} · ${mode.label}`} />
              <Row k="Name" v={name || app.name} />
              <Row k="Connection" v={test?.ok ? 'Tested ✓' : 'Not tested'} />
              <Row k={inboundDir ? 'Saves into' : 'Sends from'} v={schema?.name ?? '—'} />
              <Row k="Fields" v={`${rows.filter((r) => r.source && r.target).length} mapped${inboundDir ? `, key: ${rows.filter((r) => r.key).map((r) => r.target).join(', ') || 'none'}` : ''}`} />
            </dl>
          </div>
        )}
        {err && <p role="alert" className="mt-4 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{err}</p>}
      </section>

      <div className="flex items-center justify-between">
        <button type="button" onClick={() => (step ? setStep(step - 1) : void leave())} className="rounded-xl px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-100">{step ? 'Back' : 'Cancel'}</button>
        {step < 3 ? (
          <button type="button" disabled={!canNext} onClick={() => setStep(step + 1)} className="rounded-xl bg-indigo-600 px-5 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-40">Continue</button>
        ) : (
          <div className="flex gap-2">
            {inboundDir && <button type="button" disabled={busy !== null} onClick={() => finish(true)} className="rounded-xl border border-indigo-200 px-4 py-2 text-sm font-semibold text-indigo-700 hover:bg-indigo-50">Save & run now</button>}
            <button type="button" disabled={busy !== null} onClick={() => finish(false)} className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-5 py-2 text-sm font-semibold text-white hover:bg-indigo-700">{busy === 'save' && <Loader2 className="h-4 w-4 animate-spin" />}Save connector</button>
          </div>
        )}
      </div>
    </div>
  );
}

const INPUT = 'h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-100';

export function AppLogo({ app, size = 40 }: { app: ConnectorApp; size?: number }) {
  return (
    <span aria-hidden className="flex shrink-0 items-center justify-center rounded-xl text-xs font-bold text-white" style={{ width: size, height: size, background: app.color }}>{app.initials}</span>
  );
}

function Field({ label, help, children }: { label: string; help?: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="text-sm font-medium text-slate-800">{label}</span>
      {children}
      {help && <span className="block text-xs text-slate-500">{help}</span>}
    </label>
  );
}

function AppInput({ f, value, onChange }: { f: AppField; value: string; onChange: (v: string) => void }) {
  const label = f.required ? `${f.label} *` : f.label;
  if (f.kind === 'select') return <Field label={label} help={f.help}><select value={value || f.options?.[0]?.value} onChange={(e) => onChange(e.target.value)} className={INPUT}>{f.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select></Field>;
  if (f.kind === 'textarea') return <Field label={label} help={f.help}><textarea value={value} onChange={(e) => onChange(e.target.value)} placeholder={f.placeholder} rows={3} className={cn(INPUT, 'h-auto py-2')} /></Field>;
  return (
    <Field label={label} help={f.help}>
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={f.kind === 'password' ? 'Paste here — stored encrypted, never shown again' : f.placeholder}
        type={f.kind === 'password' ? 'password' : f.kind === 'number' ? 'number' : 'text'} autoComplete="off" className={cn(INPUT, f.kind === 'password' && 'font-mono')} />
    </Field>
  );
}

function CopyLine({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center gap-2"><span className="w-28 shrink-0">{label}</span>
      <code className="min-w-0 flex-1 truncate rounded bg-white px-2 py-1">{value}</code>
      <button type="button" onClick={() => void navigator.clipboard.writeText(value)} aria-label={`Copy ${label}`}><Copy className="h-3.5 w-3.5" /></button>
    </div>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return <div className="flex justify-between gap-4"><dt className="text-slate-500">{k}</dt><dd className="text-right font-medium text-slate-900">{v}</dd></div>;
}
