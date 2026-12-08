import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Bell, ExternalLink, FileText, Globe, Maximize2, Radio, X } from 'lucide-react';
import { PersonalizedField } from '@/components/channels/PushPersonalize';
import { fetchSourceColumns, visibleColumns, type UpstreamSource } from '@/lib/push-columns';
import { browserTimeZone, previewText, timeZones, tokenProblems } from '@/lib/push-personalization-ui';
import { fetchChannelProviders } from '@/lib/channel-providers';
import { fetchContentTemplates, templateStatusMeta, type WebPushContent } from '@/lib/content-templates';

/*
 * Web Push Send step (action_push): pick the configured Web Push channel and, optionally, a Web Push
 * template, then review/edit the message. Config keys read by pipeline-run-worker (campaign-send.ts):
 *   provider_id          channel_providers.id ('' = the environment's default channel)
 *   content_template_id  content_templates.id ('' = written here)
 *   title, body, icon, image, url      title / body / url may hold {{personalisation}} tokens (D-035)
 *   personalization_tz   time zone of {{system.*}} date values (defaults to the editor's browser zone)
 * provider_name / template_name are display copies for the canvas and the delivery page.
 */

type Config = Record<string, unknown>;

const s = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v));
const isHttp = (v: string) => !v || /^https?:\/\//i.test(v);

export function SendPushActivityConfigurator({
  activityName,
  onActivityNameChange,
  config,
  onChange,
  tenantId,
  environment,
  columns: givenColumns = [],
  sources = [],
  showConfigureButton = true,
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
  /** The "Configure message" popup button (off where this editor already is the popup). */
  showConfigureButton?: boolean;
}) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const sourceColumnsQ = useQuery({
    queryKey: ['push-source-columns', tenantId, environment, sources],
    queryFn: () => fetchSourceColumns(tenantId, environment, sources),
    enabled: Boolean(tenantId) && sources.length > 0,
    staleTime: 5 * 60_000,
  });
  const columns = useMemo(
    () => visibleColumns([...givenColumns, ...(sourceColumnsQ.data ?? [])]),
    [givenColumns, sourceColumnsQ.data],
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
    const c = (t.content ?? {}) as WebPushContent;
    patch({
      content_template_id: t.id,
      template_name: t.name,
      title: c.title ?? '',
      body: c.body ?? '',
      icon: c.icon_url ?? '',
      image: c.image_url ?? '',
      url: c.action_url ?? '',
    });
  };

  const title = s(config.title);
  const body = s(config.body);
  const icon = s(config.icon);
  const image = s(config.image);
  const url = s(config.url);
  const editedFromTemplate = Boolean(
    selectedTemplate &&
      (() => {
        const c = (selectedTemplate.content ?? {}) as WebPushContent;
        return title !== (c.title ?? '') || body !== (c.body ?? '') || icon !== (c.icon_url ?? '') || image !== (c.image_url ?? '') || url !== (c.action_url ?? '');
      })(),
  );

  const problems: string[] = [];
  if (!title.trim()) problems.push('Add a title.');
  problems.push(...tokenProblems([title, body, url], columns));
  if (`${icon}${image}`.includes('{{')) problems.push('Personalisation is not allowed in the icon or image link.');
  if (!isHttp(icon) || !isHttp(image) || !isHttp(url)) problems.push('Links must start with https://');
  if (providerId && !selectedProvider && providersQ.isSuccess) problems.push('The chosen channel no longer exists. Pick another.');
  if (selectedProvider && selectedProvider.status !== 'active') problems.push(`“${selectedProvider.name}” is disabled. Enable it or pick another channel.`);
  if (!providerId && providersQ.isSuccess && !defaultProvider) problems.push('No default Web Push channel in this environment. Pick a channel or set one up.');

  const host = (() => {
    try {
      return url ? new URL(url.replace(/\{\{[^}]*\}\}/g, 'x')).host : 'your-site.com';
    } catch {
      return 'your-site.com';
    }
  })();

  const tz = s(config.personalization_tz) || browserTimeZone();
  const label = 'mb-1.5 block text-xs font-semibold text-slate-600';
  const input =
    'w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm shadow-sm focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-100';

  return (
    <div className="space-y-4">
      <label className="block">
        <span className={label}>Display name</span>
        <input value={activityName} onChange={(e) => onActivityNameChange(e.target.value)} className={`${input} font-medium`} />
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
            <select aria-label="Web Push channel" value={providerId} onChange={(e) => pickProvider(e.target.value)} className={input}>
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
            <select aria-label="Web Push template" value={selectedTemplate ? templateId : ''} onChange={(e) => pickTemplate(e.target.value)} className={input}>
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
                ['Title', title],
                ['Body', body],
                ['Click link', url],
                ['Icon', icon],
                ['Image', image],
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
          <>
            <PersonalizedField label="Title" value={title} maxLength={200} onChange={(v) => patch({ title: v })} columns={columns} tz={tz} placeholder="New offer just for you" className={input} />
            <PersonalizedField label="Body" value={body} maxLength={1000} multiline onChange={(v) => patch({ body: v })} columns={columns} tz={tz} placeholder="Up to 40% off today only." className={input} />
            <PersonalizedField label="Click URL" value={url} onChange={(v) => patch({ url: v })} columns={columns} tz={tz} placeholder="https://shop.example.com/offers" className={input} />
            <div className="grid grid-cols-2 gap-2">
              <label className="block">
                <span className={label}>Icon URL</span>
                <input value={icon} onChange={(e) => patch({ icon: e.target.value })} placeholder="https://…/icon.png" className={input} />
              </label>
              <label className="block">
                <span className={label}>Image URL</span>
                <input value={image} onChange={(e) => patch({ image: e.target.value })} placeholder="https://…/banner.jpg" className={input} />
              </label>
            </div>
          </>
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
        <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">Preview · Chrome on desktop</p>
        <div className="rounded-xl bg-slate-100 p-3">
          <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
            <div className="flex items-center gap-1.5 px-3 pt-2 text-[10px] text-slate-500">
              <Globe className="h-3 w-3" /> {host} · now
            </div>
            <div className="flex items-start gap-2.5 px-3 pb-3 pt-1.5">
              {icon && isHttp(icon) ? (
                <img src={icon} alt="" className="h-9 w-9 shrink-0 rounded-md object-cover" referrerPolicy="no-referrer" />
              ) : (
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-indigo-600 text-sm font-bold text-white">{(title || 'N')[0].toUpperCase()}</div>
              )}
              <div className="min-w-0">
                <p className="truncate text-[13px] font-semibold text-slate-900">{previewText(title, tz) || 'Your title'}</p>
                <p className="line-clamp-2 text-xs text-slate-600">{previewText(body, tz) || 'Your message'}</p>
              </div>
            </div>
            {image && isHttp(image) && <img src={image} alt="" className="max-h-32 w-full object-cover" referrerPolicy="no-referrer" />}
          </div>
        </div>
      </section>

      {dialogOpen && createPortal(
        <PushMessageDialog
          config={config}
          columns={columns}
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

/** "Configure message": the whole message in a large popup, with personalisation and a live preview. */
function PushMessageDialog({ config, columns, onClose, onApply }: { config: Config; columns: string[]; onClose: () => void; onApply: (next: Config) => void }) {
  const [d, setD] = useState({
    title: s(config.title),
    body: s(config.body),
    url: s(config.url),
    icon: s(config.icon),
    image: s(config.image),
    personalization_tz: s(config.personalization_tz) || browserTimeZone(),
  });
  const zones = useMemo(() => timeZones(), []);
  const set = (k: keyof typeof d) => (v: string) => setD((p) => ({ ...p, [k]: v }));
  const problems: string[] = [];
  if (!d.title.trim()) problems.push('Add a title.');
  problems.push(...tokenProblems([d.title, d.body, d.url], columns));
  if (`${d.icon}${d.image}`.includes('{{')) problems.push('Personalisation is not allowed in the icon or image link.');
  if (!isHttp(d.icon) || !isHttp(d.image) || !isHttp(d.url)) problems.push('Links must start with https://');
  const usesTokens = `${d.title}${d.body}${d.url}`.includes('{{');
  const pTitle = previewText(d.title, d.personalization_tz);
  const pBody = previewText(d.body, d.personalization_tz);
  const host = (() => {
    try {
      return d.url ? new URL(d.url.replace(/\{\{[^}]*\}\}/g, 'x')).host : 'your-site.com';
    } catch {
      return 'your-site.com';
    }
  })();
  const input =
    'w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm shadow-sm focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-100';
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4" role="dialog" aria-modal="true" aria-labelledby="push-message-title">
      <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-start justify-between gap-4 border-b border-slate-100 px-6 py-4">
          <div>
            <h3 id="push-message-title" className="text-base font-bold text-slate-900">Configure message</h3>
            <p className="mt-0.5 text-xs text-slate-500">Use Personalise to add values from the previous step or system values like today’s date. They are filled in for each person when the push is sent.</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700" aria-label="Close"><X className="h-4 w-4" /></button>
        </div>
        <div className="grid flex-1 gap-6 overflow-y-auto px-6 py-5 md:grid-cols-[minmax(0,1fr)_300px]">
          <div className="min-w-0 space-y-3">
            <PersonalizedField label="Title" value={d.title} maxLength={200} onChange={set('title')} columns={columns} tz={d.personalization_tz} placeholder="Hi {{first_name|there}}, your offer is here" className={input} />
            <PersonalizedField label="Body" value={d.body} maxLength={1000} multiline rows={5} onChange={set('body')} columns={columns} tz={d.personalization_tz} placeholder="Valid till {{system.today+7}}." className={input} />
            <PersonalizedField label="Click URL" value={d.url} onChange={set('url')} columns={columns} tz={d.personalization_tz} placeholder="https://shop.example.com/offers?c={{customer_id}}" className={input} />
            <div className="grid grid-cols-2 gap-2">
              <label className="block">
                <span className="mb-1.5 block text-xs font-semibold text-slate-600">Icon URL</span>
                <input value={d.icon} onChange={(e) => set('icon')(e.target.value)} placeholder="https://…/icon.png" className={input} />
              </label>
              <label className="block">
                <span className="mb-1.5 block text-xs font-semibold text-slate-600">Image URL</span>
                <input value={d.image} onChange={(e) => set('image')(e.target.value)} placeholder="https://…/banner.jpg" className={input} />
              </label>
            </div>
            <label className="block">
              <span className="mb-1.5 block text-xs font-semibold text-slate-600">Time zone for dates and time</span>
              <select value={d.personalization_tz} onChange={(e) => set('personalization_tz')(e.target.value)} className={input}>
                {(zones.includes(d.personalization_tz) ? zones : [d.personalization_tz, ...zones]).map((z) => (
                  <option key={z} value={z}>{z}</option>
                ))}
              </select>
            </label>
            {problems.length > 0 && (
              <ul className="space-y-1 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-800">
                {problems.map((p) => (
                  <li key={p} className="flex items-start gap-1.5"><AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" /> {p}</li>
                ))}
              </ul>
            )}
          </div>
          <div className="md:sticky md:top-0 md:self-start">
            <p className="text-xs font-semibold text-slate-700">Preview</p>
            <p className="text-[11px] text-slate-500">Chrome on a desktop{usesTokens ? ' · ‹column› is filled per person' : ''}</p>
            <div className="mt-2 rounded-2xl bg-slate-100 p-4">
              <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
                <div className="flex items-center gap-1.5 px-3 pt-2 text-[10px] text-slate-500"><Globe className="h-3 w-3" /> {host} · now</div>
                <div className="flex items-start gap-2.5 px-3 pb-3 pt-1.5">
                  {d.icon && isHttp(d.icon) ? (
                    <img src={d.icon} alt="" className="h-9 w-9 shrink-0 rounded-md object-cover" referrerPolicy="no-referrer" />
                  ) : (
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-indigo-600 text-sm font-bold text-white">{(pTitle || 'N')[0].toUpperCase()}</div>
                  )}
                  <div className="min-w-0">
                    <p className="break-words text-[13px] font-semibold text-slate-900">{pTitle || 'Your title'}</p>
                    <p className="break-words text-xs text-slate-600">{pBody || 'Your message'}</p>
                  </div>
                </div>
                {d.image && isHttp(d.image) && <img src={d.image} alt="" className="max-h-32 w-full object-cover" referrerPolicy="no-referrer" />}
              </div>
            </div>
          </div>
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-slate-100 px-6 py-3">
          <button type="button" onClick={onClose} className="rounded-lg px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100">Cancel</button>
          <button
            type="button"
            disabled={!d.title.trim()}
            onClick={() => onApply({ ...d, personalization_tz: usesTokens ? d.personalization_tz : s(config.personalization_tz) || d.personalization_tz })}
            className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            Apply to step
          </button>
        </div>
      </div>
    </div>
  );
}
