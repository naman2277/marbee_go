import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Bell, ExternalLink, FileText, Maximize2, Plus, Radio, Trash2, X } from 'lucide-react';
import { PersonalizedField } from '@/components/channels/PushPersonalize';
import { PushDevicePreview } from '@/components/channels/PushDevicePreview';
import { fetchSourceColumns, visibleColumns, type UpstreamSource } from '@/lib/push-columns';
import { browserTimeZone, timeZones, tokenProblems } from '@/lib/push-personalization-ui';
import { fetchChannelProviders } from '@/lib/channel-providers';
import { fetchContentTemplates, templateStatusMeta, webPushTemplateContent } from '@/lib/content-templates';

/*
 * Web Push Send step (action_push): pick the configured Web Push channel and, optionally, a Web Push
 * template, then review/edit the message. Config keys read by pipeline-run-worker (campaign-send.ts):
 *   provider_id          channel_providers.id ('' = the environment's default channel)
 *   content_template_id  content_templates.id ('' = written here)
 *   title, body, url     may hold {{personalisation}} tokens (D-035)
 *   icon, image, badge   image links (no tokens)
 *   actions              up to 2 buttons [{ title, url }] (D-037; no tokens)
 *   require_interaction  stays on screen until closed (D-037)
 *   ttl_hours            dropped if not delivered within this many hours (D-037; 1–672, default 24)
 *   personalization_tz   time zone of {{system.*}} date values (defaults to the editor's browser zone)
 * provider_name / template_name are display copies for the canvas and the delivery page.
 */

type Config = Record<string, unknown>;
type PushAction = { title: string; url: string };

/** The message part of the step config, as edited. */
export type PushDraft = {
  title: string;
  body: string;
  url: string;
  icon: string;
  image: string;
  badge: string;
  actions: PushAction[];
  require_interaction: boolean;
  ttl_hours: number;
  personalization_tz: string;
};

const s = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v));
const isHttp = (v: string) => !v || /^https?:\/\//i.test(v);
const DEFAULT_TTL_HOURS = 24;
const MAX_TTL_HOURS = 672;

function readActions(v: unknown): PushAction[] {
  return Array.isArray(v)
    ? v.slice(0, 2).map((a) => ({ title: s((a as Record<string, unknown>)?.title), url: s((a as Record<string, unknown>)?.url) }))
    : [];
}

function readTtl(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.round(n), MAX_TTL_HOURS) : DEFAULT_TTL_HOURS;
}

function draftOf(config: Config): PushDraft {
  return {
    title: s(config.title),
    body: s(config.body),
    url: s(config.url),
    icon: s(config.icon),
    image: s(config.image),
    badge: s(config.badge),
    actions: readActions(config.actions),
    require_interaction: config.require_interaction === true,
    ttl_hours: readTtl(config.ttl_hours),
    personalization_tz: s(config.personalization_tz) || browserTimeZone(),
  };
}

/** Problems with a message (same rules as configure_campaign_send_step and the worker). */
function messageProblems(d: PushDraft, columns: string[]): string[] {
  const out: string[] = [];
  if (!d.title.trim()) out.push('Add a title.');
  out.push(...tokenProblems([d.title, d.body, d.url], columns));
  const links = [d.icon, d.image, d.badge, ...d.actions.map((a) => a.url)];
  if (links.join('').includes('{{') || d.actions.some((a) => a.title.includes('{{'))) {
    out.push('Personalisation is allowed in the title, body and click link only.');
  }
  if (![d.url, ...links].every(isHttp)) out.push('Links must start with https://');
  if (d.actions.some((a) => !a.title.trim())) out.push('Give every button a label.');
  if (d.actions.some((a) => a.title.length > 40)) out.push('Button labels are limited to 40 characters.');
  if (!(d.ttl_hours >= 1 && d.ttl_hours <= MAX_TTL_HOURS)) out.push(`Time to live is 1 to ${MAX_TTL_HOURS} hours.`);
  return out;
}

const boxCls =
  'rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm shadow-sm focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-100';
const inputCls = `w-full ${boxCls}`;
const labelCls = 'mb-1.5 block text-xs font-semibold text-slate-600';

export function SendPushActivityConfigurator({
  activityName,
  onActivityNameChange,
  config,
  onChange,
  tenantId,
  environment,
  columns: givenColumns = [],
  sources = [],
  sampleRows = [],
  showConfigureButton = true,
  journeyTz,
}: {
  activityName: string;
  onActivityNameChange: (label: string) => void;
  config: Config;
  onChange: (config: Config) => void;
  tenantId: string;
  environment: string;
  /** Columns of the rows reaching this step (offered in Personalise). */
  columns?: string[];
  /** Read steps upstream: their columns are offered when `columns` is empty (no rows loaded in the browser). */
  sources?: UpstreamSource[];
  /** Rows reaching this step (last run): the preview is filled in for these people. */
  sampleRows?: Record<string, unknown>[];
  /** The "Configure message" popup button (off where this editor already is the popup). */
  showConfigureButton?: boolean;
  /** In a journey: dates use the journey's time zone, so none is chosen here. */
  journeyTz?: string;
}) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const sourceColumnsQ = useQuery({
    queryKey: ['push-source-columns', tenantId, environment, sources],
    queryFn: () => fetchSourceColumns(tenantId, environment, sources),
    enabled: Boolean(tenantId) && sources.length > 0,
    staleTime: 5 * 60_000,
  });
  const sampleColumns = useMemo(() => {
    const set = new Set<string>();
    for (const r of sampleRows.slice(0, 100)) Object.keys(r).forEach((k) => set.add(k));
    return [...set];
  }, [sampleRows]);
  const columns = useMemo(
    () => visibleColumns([...givenColumns, ...sampleColumns, ...(sourceColumnsQ.data ?? [])]),
    [givenColumns, sampleColumns, sourceColumnsQ.data],
  );
  const providersQ = useQuery({
    queryKey: ['channel-providers', tenantId, environment, 'web_push'],
    queryFn: () => fetchChannelProviders(tenantId, environment, 'web_push'),
    enabled: Boolean(tenantId),
    staleTime: 60_000,
  });
  const templatesQ = useQuery({
    queryKey: ['content-templates', tenantId, environment],
    queryFn: () => fetchContentTemplates(tenantId, environment),
    enabled: Boolean(tenantId),
    staleTime: 60_000,
  });

  const providers = providersQ.data ?? [];
  const activeProviders = providers.filter((p) => p.status === 'active');
  const defaultProvider = activeProviders.find((p) => p.isDefault);
  const templates = useMemo(() => (templatesQ.data ?? []).filter((t) => t.channel === 'web_push'), [templatesQ.data]);

  const providerId = s(config.provider_id);
  const selectedProvider = providers.find((p) => p.id === providerId);
  const templateId = s(config.content_template_id);
  const selectedTemplate = templates.find((t) => t.id === templateId);

  const patch = (next: Config) => {
    const merged: Config = { ...config, provider: 'web', ...next };
    if (`${s(merged.title)}${s(merged.body)}${s(merged.url)}`.includes('{{') && !s(merged.personalization_tz)) merged.personalization_tz = browserTimeZone();
    onChange(merged);
  };

  const pickProvider = (id: string) => {
    const p = providers.find((x) => x.id === id);
    patch({ provider_id: id, provider_name: p?.name ?? '' });
  };

  const pickTemplate = (id: string) => {
    if (!id) {
      patch({ content_template_id: '', template_name: '' });
      return;
    }
    const t = templates.find((x) => x.id === id);
    if (!t) return;
    const c = webPushTemplateContent(t);
    // The template's own sending account, while it is still connected.
    const account = activeProviders.find((p) => p.id === t.settings?.provider_account_id);
    patch({
      ...(account ? { provider_id: account.id, provider_name: account.name } : {}),
      content_template_id: t.id,
      template_name: t.name,
      title: c.title ?? '',
      body: c.body ?? '',
      icon: c.icon_url ?? '',
      image: c.image_url ?? '',
      badge: c.badge_url ?? '',
      url: c.action_url ?? '',
      actions: readActions(c.actions),
      require_interaction: c.require_interaction === true,
      ttl_hours: readTtl(c.ttl_hours),
    });
  };

  const d = draftOf(config);
  const editedFromTemplate = Boolean(
    selectedTemplate &&
      (() => {
        const c = webPushTemplateContent(selectedTemplate);
        return d.title !== (c.title ?? '') || d.body !== (c.body ?? '') || d.icon !== (c.icon_url ?? '') || d.image !== (c.image_url ?? '') || d.url !== (c.action_url ?? '') || d.badge !== (c.badge_url ?? '')
          || JSON.stringify(readActions(config.actions)) !== JSON.stringify(readActions(c.actions)) || readTtl(config.ttl_hours) !== readTtl(c.ttl_hours) || (config.require_interaction === true) !== (c.require_interaction === true);
      })(),
  );

  const problems = messageProblems(d, columns);
  if (providerId && !selectedProvider && providersQ.isSuccess) problems.push('The chosen channel no longer exists. Pick another.');
  if (selectedProvider && selectedProvider.status !== 'active') problems.push(`“${selectedProvider.name}” is disabled. Enable it or pick another channel.`);
  if (!providerId && providersQ.isSuccess && !defaultProvider) problems.push('No default Web Push channel in this environment. Pick a channel or set one up.');

  return (
    <div className="space-y-4">
      <label className="block">
        <span className={labelCls}>Display name</span>
        <input value={activityName} onChange={(e) => onActivityNameChange(e.target.value)} className={`${inputCls} font-medium`} />
      </label>

      {/* Channel */}
      <section className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/60 p-3">
        <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-widest text-slate-500">
          <Radio className="h-3 w-3" /> Channel
        </p>
        {providersQ.isLoading ? (
          <p className="text-xs text-slate-400">Loading channels…</p>
        ) : providersQ.isError ? (
          <p className="text-xs text-red-600">Could not load channels: {(providersQ.error as Error).message}</p>
        ) : providers.length === 0 ? (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
            No Web Push channel is set up in this environment.{' '}
            <Link to="/settings/channels?tab=web_push" className="font-semibold underline">Set one up in Channels</Link>
          </div>
        ) : (
          <>
            <select aria-label="Web Push channel" value={providerId} onChange={(e) => pickProvider(e.target.value)} className={inputCls}>
              <option value="">{defaultProvider ? `Default channel — ${defaultProvider.name}` : 'Default channel (none set)'}</option>
              {providers.map((p) => (
                <option key={p.id} value={p.id} disabled={p.status !== 'active'}>
                  {p.name}
                  {p.isDefault ? ' · default' : ''}
                  {p.status !== 'active' ? ' · disabled' : ''}
                </option>
              ))}
            </select>
            <p className="text-[11px] text-slate-500">
              The push goes out through this channel’s Firebase project to browsers subscribed on its site. {activeProviders.length} active channel{activeProviders.length === 1 ? '' : 's'}.
            </p>
          </>
        )}
      </section>

      {/* Template */}
      <section className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/60 p-3">
        <div className="flex items-center justify-between">
          <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-widest text-slate-500">
            <FileText className="h-3 w-3" /> Template
          </p>
          <Link to="/content/templates?channel=web_push" target="_blank" className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-600 hover:underline">
            Templates <ExternalLink className="h-3 w-3" />
          </Link>
        </div>
        {templatesQ.isLoading ? (
          <p className="text-xs text-slate-400">Loading templates…</p>
        ) : templatesQ.isError ? (
          <p className="text-xs text-red-600">Could not load templates: {(templatesQ.error as Error).message}</p>
        ) : (
          <>
            <select aria-label="Web Push template" value={selectedTemplate ? templateId : ''} onChange={(e) => pickTemplate(e.target.value)} className={inputCls}>
              <option value="">No template — write your own message</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} · {templateStatusMeta(t.status).label}
                </option>
              ))}
            </select>
            {templates.length === 0 && <p className="text-[11px] text-slate-500">No Web Push templates yet. Write your own message, or create one in Templates.</p>}
            {templateId && !selectedTemplate && templatesQ.isSuccess && (
              <p className="text-[11px] text-amber-700">The template “{s(config.template_name) || templateId}” no longer exists. The message is kept.</p>
            )}
            {selectedTemplate && (
              <p className="text-[11px] text-slate-500">
                Picking a template copies its message. {editedFromTemplate ? 'You changed it for this step; the template itself is unchanged.' : 'Change it with Configure message for this step only.'}
              </p>
            )}
          </>
        )}
      </section>

      {/* Message */}
      <section className="space-y-3">
        <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-widest text-slate-400">
          <Bell className="h-3 w-3" /> Message
        </p>
        {showConfigureButton ? (
          <>
            {/* The message is edited in the popup; the panel shows what is set (preview below). */}
            <dl className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white text-xs">
              {[
                ['Title', d.title],
                ['Body', d.body],
                ['Click link', d.url],
                ['Icon', d.icon],
                ['Image', d.image],
                ['Badge', d.badge],
                ['Buttons', d.actions.map((a) => a.title).filter(Boolean).join(' · ')],
                ['Delivery', `${d.require_interaction ? 'Stays until closed · ' : ''}dropped after ${d.ttl_hours} h`],
              ].map(([k, v]) => (
                <div key={k} className="flex gap-3 px-3 py-2">
                  <dt className="w-16 shrink-0 font-semibold text-slate-500">{k}</dt>
                  <dd className={`min-w-0 flex-1 [overflow-wrap:anywhere] ${v ? 'text-slate-800' : 'text-slate-400'}`}>{v || 'Not set'}</dd>
                </div>
              ))}
            </dl>
            <button
              type="button"
              onClick={() => setDialogOpen(true)}
              className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-indigo-600 px-3 py-2.5 text-xs font-semibold text-white shadow-sm hover:bg-indigo-700"
            >
              <Maximize2 className="h-3.5 w-3.5" /> Configure message
            </button>
          </>
        ) : (
          <MessageFields d={d} onChange={(p) => patch(p as Config)} columns={columns} />
        )}
      </section>

      {problems.length > 0 && (
        <ul className="space-y-1 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-800">
          {problems.map((p) => (
            <li key={p} className="flex items-start gap-1.5">
              <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" /> {p}
            </li>
          ))}
        </ul>
      )}

      {/* Preview */}
      <section className="space-y-2">
        <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">Preview</p>
        <PushDevicePreview content={d} tz={journeyTz ?? d.personalization_tz} rows={sampleRows} compact journey={Boolean(journeyTz)} />
      </section>

      {dialogOpen && createPortal(
        <PushMessageDialog
          config={config}
          columns={columns}
          sampleRows={sampleRows}
          journeyTz={journeyTz}
          onClose={() => setDialogOpen(false)}
          onApply={(next) => {
            patch(next);
            setDialogOpen(false);
          }}
        />,
        document.body,
      )}
    </div>
  );
}

/** Title, body, link, imagery, buttons and delivery behaviour of a push (the panel and the popup). */
function MessageFields({ d, onChange, columns, large = false }: { d: PushDraft; onChange: (p: Partial<PushDraft>) => void; columns: string[]; large?: boolean }) {
  const card = 'space-y-3 rounded-xl border border-slate-200 p-3';
  const head = 'text-[11px] font-bold uppercase tracking-wider text-slate-700';
  const hint = 'text-[10px] font-medium text-slate-400';
  const setAction = (i: number, p: Partial<PushAction>) => onChange({ actions: d.actions.map((a, k) => (k === i ? { ...a, ...p } : a)) });
  return (
    <div className="space-y-3">
      <PersonalizedField label="Title" value={d.title} maxLength={200} onChange={(v) => onChange({ title: v })} columns={columns} tz={d.personalization_tz} placeholder="Hi {{first_name|there}}, your offer is here" className={inputCls} />
      <PersonalizedField label="Body" value={d.body} maxLength={1000} multiline rows={large ? 5 : 3} onChange={(v) => onChange({ body: v })} columns={columns} tz={d.personalization_tz} placeholder="Valid till {{system.today+7}}." className={inputCls} />
      <PersonalizedField label="Click link" value={d.url} onChange={(v) => onChange({ url: v })} columns={columns} tz={d.personalization_tz} placeholder="https://shop.example.com/offers?c={{customer_id}}" className={inputCls} />

      <section className={card}>
        <div>
          <p className={head}>Imagery</p>
          <p className={hint}>The icon shows everywhere; the large image on Chrome for Windows and Android.</p>
        </div>
        {([
          ['icon', 'Icon URL', '192×192', 'https://…/icon.png'],
          ['image', 'Large image URL', 'optional, 2:1 e.g. 720×360', 'https://…/hero.jpg'],
          ['badge', 'Badge URL', 'monochrome, Android status bar', 'https://…/badge.png'],
        ] as const).map(([k, l, h, ph]) => (
          <label key={k} className="block">
            <span className="mb-1.5 flex items-baseline justify-between gap-2 text-xs font-semibold text-slate-600">{l} <span className={hint}>{h}</span></span>
            <input value={d[k]} onChange={(e) => onChange({ [k]: e.target.value } as Partial<PushDraft>)} placeholder={ph} className={inputCls} />
          </label>
        ))}
      </section>

      <section className={card}>
        <div className="flex items-start justify-between gap-2">
          <div>
            <p className={head}>Buttons</p>
            <p className={hint}>Up to 2. Shown by Chrome on Windows and Android (under Options on macOS).</p>
          </div>
          <span className="text-[11px] font-semibold text-slate-400">{d.actions.length}/2</span>
        </div>
        {d.actions.map((a, i) => (
          <div key={i} className="flex items-start gap-2">
            <input value={a.title} maxLength={40} onChange={(e) => setAction(i, { title: e.target.value })} placeholder={i === 0 ? 'Shop now' : 'Later'} aria-label={`Button ${i + 1} label`} autoFocus={i === d.actions.length - 1 && !a.title} className={`${boxCls} w-40 shrink-0`} />
            <input value={a.url} onChange={(e) => setAction(i, { url: e.target.value })} placeholder="https://… (empty = the click link)" aria-label={`Button ${i + 1} link`} className={`${boxCls} min-w-0 flex-1`} />
            <button type="button" onClick={() => onChange({ actions: d.actions.filter((_, k) => k !== i) })} aria-label={`Remove button ${i + 1}`} className="mt-1.5 rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"><Trash2 className="h-4 w-4" /></button>
          </div>
        ))}
        {d.actions.length < 2 && (
          <button type="button" onClick={() => onChange({ actions: [...d.actions, { title: '', url: '' }] })} className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-indigo-300 py-2 text-xs font-semibold text-indigo-600 hover:bg-indigo-50">
            <Plus className="h-3.5 w-3.5" /> Add button
          </button>
        )}
      </section>

      <section className={card}>
        <p className={head}>Delivery behaviour</p>
        <label className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-slate-200 px-3 py-2">
          <span>
            <span className="block text-xs font-semibold text-slate-700">Require interaction</span>
            <span className={hint}>The notification stays on screen until the person closes it (Windows, macOS).</span>
          </span>
          <input type="checkbox" role="switch" checked={d.require_interaction} onChange={(e) => onChange({ require_interaction: e.target.checked })} className="h-4 w-4 accent-indigo-600" />
        </label>
        <label className="block">
          <span className="mb-1.5 flex items-baseline justify-between gap-2 text-xs font-semibold text-slate-600">Time to live (hours) <span className={hint}>dropped if not delivered within this time</span></span>
          <input type="number" min={1} max={MAX_TTL_HOURS} value={d.ttl_hours} onChange={(e) => onChange({ ttl_hours: Number(e.target.value) })} className={inputCls} />
        </label>
      </section>
    </div>
  );
}

/** "Configure message": the whole message in a large popup, with personalisation and a live preview. */
function PushMessageDialog({
  config,
  columns,
  sampleRows,
  journeyTz,
  onClose,
  onApply,
}: {
  config: Config;
  columns: string[];
  sampleRows: Record<string, unknown>[];
  journeyTz?: string;
  onClose: () => void;
  onApply: (next: Config) => void;
}) {
  const [d, setD] = useState<PushDraft>(() => draftOf(config));
  const zones = useMemo(() => timeZones(), []);
  const problems = messageProblems(d, columns);
  const usesTokens = `${d.title}${d.body}${d.url}`.includes('{{');
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4" role="dialog" aria-modal="true" aria-labelledby="push-message-title">
      <div className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-start justify-between gap-4 border-b border-slate-100 px-6 py-4">
          <div>
            <h3 id="push-message-title" className="text-base font-bold text-slate-900">Configure message</h3>
            <p className="mt-0.5 text-xs text-slate-500">Use Personalise to add values from the previous step or system values like today’s date. They are filled in for each person when the push is sent.</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700" aria-label="Close"><X className="h-4 w-4" /></button>
        </div>
        <div className="grid flex-1 gap-6 overflow-y-auto px-6 py-5 md:grid-cols-[minmax(0,1fr)_400px]">
          <div className="min-w-0 space-y-3">
            <MessageFields d={d} onChange={(p) => setD((prev) => ({ ...prev, ...p }))} columns={columns} large />
            {!journeyTz && <label className="block">
              <span className={labelCls}>Time zone for dates and time</span>
              <select value={d.personalization_tz} onChange={(e) => setD((p) => ({ ...p, personalization_tz: e.target.value }))} className={inputCls}>
                {(zones.includes(d.personalization_tz) ? zones : [d.personalization_tz, ...zones]).map((z) => (
                  <option key={z} value={z}>{z}</option>
                ))}
              </select>
            </label>}
            {problems.length > 0 && (
              <ul className="space-y-1 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-800">
                {problems.map((p) => (
                  <li key={p} className="flex items-start gap-1.5"><AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" /> {p}</li>
                ))}
              </ul>
            )}
          </div>
          <div className="md:sticky md:top-0 md:self-start">
            <p className="mb-2 text-xs font-semibold text-slate-700">Preview</p>
            <PushDevicePreview content={d} tz={journeyTz ?? d.personalization_tz} rows={sampleRows} journey={Boolean(journeyTz)} />
          </div>
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-slate-100 px-6 py-3">
          <button type="button" onClick={onClose} className="rounded-lg px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100">Cancel</button>
          <button
            type="button"
            disabled={!d.title.trim()}
            onClick={() =>
              onApply({
                ...d,
                actions: d.actions.map((a) => ({ title: a.title.trim(), url: a.url.trim() })).filter((a) => a.title),
                ttl_hours: readTtl(d.ttl_hours),
                personalization_tz: usesTokens ? d.personalization_tz : s(config.personalization_tz) || d.personalization_tz,
              })
            }
            className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            Apply to step
          </button>
        </div>
      </div>
    </div>
  );
}
