import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Bell, ExternalLink, FileText, Globe, Radio } from 'lucide-react';
import { fetchChannelProviders } from '@/lib/channel-providers';
import { fetchContentTemplates, templateStatusMeta, type WebPushContent } from '@/lib/content-templates';

/*
 * Web Push Send step (action_push): pick the configured Web Push channel and, optionally, a Web Push
 * template, then review/edit the message. Config keys read by pipeline-run-worker (campaign-send.ts):
 *   provider_id          channel_providers.id ('' = the environment's default channel)
 *   content_template_id  content_templates.id ('' = written here)
 *   title, body, icon, image, url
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
}: {
  activityName: string;
  onActivityNameChange: (label: string) => void;
  config: Config;
  onChange: (config: Config) => void;
  tenantId: string;
  environment: string;
}) {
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

  const patch = (next: Config) => onChange({ ...config, provider: 'web', ...next });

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
  if (`${title}${body}${url}`.includes('{{')) problems.push('Personalisation like {{first_name}} is not supported in push yet.');
  if (!isHttp(icon) || !isHttp(image) || !isHttp(url)) problems.push('Links must start with https://');
  if (providerId && !selectedProvider && providersQ.isSuccess) problems.push('The chosen channel no longer exists. Pick another.');
  if (selectedProvider && selectedProvider.status !== 'active') problems.push(`“${selectedProvider.name}” is disabled. Enable it or pick another channel.`);
  if (!providerId && providersQ.isSuccess && !defaultProvider) problems.push('No default Web Push channel in this environment. Pick a channel or set one up.');

  const host = (() => {
    try {
      return url ? new URL(url).host : 'your-site.com';
    } catch {
      return 'your-site.com';
    }
  })();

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
              <option value="">No template — write the message below</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} · {templateStatusMeta(t.status).label}
                </option>
              ))}
            </select>
            {templates.length === 0 && <p className="text-[11px] text-slate-500">No Web Push templates yet. Write the message below, or create one in Templates.</p>}
            {templateId && !selectedTemplate && templatesQ.isSuccess && (
              <p className="text-[11px] text-amber-700">The template “{s(config.template_name) || templateId}” no longer exists. The message below is kept.</p>
            )}
            {selectedTemplate && (
              <p className="text-[11px] text-slate-500">
                Picking a template copies its message below. {editedFromTemplate ? 'You changed it for this step; the template itself is unchanged.' : 'Edit it below to change it for this step only.'}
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
        <label className="block">
          <span className={label}>Title</span>
          <input value={title} maxLength={120} onChange={(e) => patch({ title: e.target.value })} placeholder="New offer just for you" className={input} />
        </label>
        <label className="block">
          <span className={label}>Body</span>
          <textarea value={body} maxLength={300} rows={3} onChange={(e) => patch({ body: e.target.value })} placeholder="Up to 40% off today only." className={input} />
        </label>
        <label className="block">
          <span className={label}>Click URL</span>
          <input value={url} onChange={(e) => patch({ url: e.target.value })} placeholder="https://shop.example.com/offers" className={input} />
        </label>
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
                <p className="truncate text-[13px] font-semibold text-slate-900">{title || 'Your title'}</p>
                <p className="line-clamp-2 text-xs text-slate-600">{body || 'Your message'}</p>
              </div>
            </div>
            {image && isHttp(image) && <img src={image} alt="" className="max-h-32 w-full object-cover" referrerPolicy="no-referrer" />}
          </div>
        </div>
      </section>
    </div>
  );
}
