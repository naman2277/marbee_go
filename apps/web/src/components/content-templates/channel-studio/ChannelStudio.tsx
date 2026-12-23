import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  ArrowLeft,
  Bell,
  Check,
  CheckCircle2,
  ChevronRight,
  ExternalLink,
  History,
  Loader2,
  MessageSquare,
  Monitor,
  PlugZap,
  Rocket,
  Send,
  Settings2,
  Smartphone,
  Sparkles,
  TriangleAlert,
  X,
} from 'lucide-react';
import {
  TEMPLATE_STATUS_FLOW,
  normalizeTemplateStatus,
  type ContentChannel,
  type ContentTemplateSettings,
  type MarbeeContentTemplate,
  type RcsContent,
  type SmsContent,
  type TemplateContent,
  type TemplateStatus,
  type WebPushContent,
  type WhatsAppContent,
} from '@/lib/content-templates';
import { fetchChannelProviders } from '@/lib/channel-providers';
import {
  APPROVAL_STATUS_OPTIONS,
  getProviderApprovalForChannel,
  mergeProviderApproval,
  providerApprovalTabLabel,
  type ProviderApprovalStatus,
  type RcsProviderApproval,
  type SmsDltApproval,
  type WhatsAppMetaApproval,
} from '@/lib/template-provider-approval';
import { useAuth } from '@/contexts/AuthContext';
import { PERMISSIONS } from '@/lib/permissions';
import { templateChecks } from '@/lib/template-checks';
import { sendTemplateTestPush } from '@/lib/template-test-send';
import type { TemplateSaveState } from '../useTemplateDraft';
import { extractVariables, nowLabel, statusIndex } from './channel-studio-utils';
import { Field, StudioSection, TextInput, useToast } from './studio-ui';
import { WhatsAppComposer } from './WhatsAppComposer';
import { WhatsAppPreview } from './WhatsAppPreview';
import { RcsComposer } from './RcsComposer';
import { RcsPreview } from './RcsPreview';
import { SmsComposer } from './SmsComposer';
import { SmsPreview } from './SmsPreview';
import { WebPushComposer } from './WebPushComposer';
import { WebPushPreview } from './WebPushPreview';

type Props = {
  template: MarbeeContentTemplate;
  content: TemplateContent;
  settings: ContentTemplateSettings;
  onChangeContent: (content: TemplateContent) => void;
  onChangeSettings: (settings: ContentTemplateSettings) => void;
  /** Resolves to true once the server confirmed it. */
  onSave: (status?: TemplateStatus) => Promise<boolean>;
  onBack: () => void;
  saveState?: TemplateSaveState;
  readOnly?: boolean;
  personalizationSample?: Record<string, unknown>;
};

const CHANNEL_META: Record<
  Exclude<ContentChannel, 'email'>,
  { label: string; studio: string; accent: string; icon: typeof Bell; recipientLabel: string; recipientPlaceholder: string }
> = {
  whatsapp: { label: 'WhatsApp', studio: 'WhatsApp Studio', accent: '#16a34a', icon: MessageSquare, recipientLabel: 'Test phone numbers', recipientPlaceholder: '+15551234567' },
  rcs: { label: 'RCS', studio: 'RCS Studio', accent: '#7c3aed', icon: Smartphone, recipientLabel: 'Test phone numbers', recipientPlaceholder: '+15551234567' },
  sms: { label: 'SMS', studio: 'SMS Studio', accent: '#d97706', icon: Smartphone, recipientLabel: 'Test phone numbers', recipientPlaceholder: '+15551234567' },
  web_push: { label: 'Web Push', studio: 'Web Push Studio', accent: '#4f46e5', icon: Bell, recipientLabel: 'Test subscriber IDs', recipientPlaceholder: 'you@company.com or subscriber ID' },
};

type Tab = 'content' | 'settings' | 'test';
type TestResult = { id: string; at: string; to: string; error: string | null };

export function ChannelStudio({
  template,
  content,
  settings,
  onChangeContent,
  onChangeSettings,
  onSave,
  onBack,
  saveState = 'saved',
  readOnly = false,
  personalizationSample,
}: Props) {
  const channel = template.channel as Exclude<ContentChannel, 'email'>;
  const meta = CHANNEL_META[channel] ?? CHANNEL_META.sms;
  const ChannelIcon = meta.icon;
  const { tenantId, environment, hasPermission } = useAuth();

  const [tab, setTab] = useState<Tab>('content');
  // The saved status: it only changes once the server confirmed it.
  const status = normalizeTemplateStatus(template.status);
  const [busy, setBusy] = useState(false);
  const [pushSurface, setPushSurface] = useState<'desktop' | 'android'>('desktop');
  const { msg: toast, show: showToast } = useToast();

  // BYOP sending accounts for this channel (also used to send proofs)
  const { data: providers = [] } = useQuery({
    queryKey: ['channel-providers', tenantId, environment, channel],
    queryFn: () => fetchChannelProviders(tenantId, environment, channel as any),
    staleTime: 60_000,
  });
  const activeProviders = providers.filter((p) => p.status === 'active');
  const selectedProvider =
    activeProviders.find((p) => p.id === settings.provider_account_id) ??
    activeProviders.find((p) => p.isDefault) ??
    activeProviders[0];

  const commitStatus = async (next: TemplateStatus) => {
    setBusy(true);
    const ok = await onSave(next);
    setBusy(false);
    if (!ok) {
      if (next === 'published' && blockers.length) setTab('test');
      return;
    }
    showToast(`Status set to “${TEMPLATE_STATUS_FLOW.find((s) => s.id === next)?.label ?? next}”`);
  };

  // send-test state
  const [recipients, setRecipients] = useState('');
  const [recipientDraft, setRecipientDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [history, setHistory] = useState<TestResult[]>([]);

  const recipientList = recipients.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
  const addRecipient = (raw: string) => {
    const v = raw.trim().replace(/[,;]+$/, '');
    if (!v) return;
    if (!recipientList.includes(v)) setRecipients([...recipientList, v].join(', '));
    setRecipientDraft('');
  };

  const patchSettings = (p: Partial<ContentTemplateSettings>) => onChangeSettings({ ...settings, ...p });

  // Provider registration / template IDs (DLT for SMS, Meta for WhatsApp, SP for RCS)
  const needsApproval = channel === 'sms' || channel === 'whatsapp' || channel === 'rcs';
  const approval = getProviderApprovalForChannel(settings.provider_approval, channel) as
    | (SmsDltApproval & WhatsAppMetaApproval & RcsProviderApproval)
    | undefined;
  const patchApproval = (p: Record<string, unknown>) => {
    const merged = { status: 'not_registered' as ProviderApprovalStatus, ...(approval ?? {}), ...p };
    patchSettings({ provider_approval: mergeProviderApproval(settings.provider_approval, channel, merged as any) });
  };
  const APPROVAL_FIELDS: Record<'sms' | 'whatsapp' | 'rcs', Array<{ key: string; label: string; placeholder: string; mono?: boolean }>> = {
    sms: [
      { key: 'dlt_template_id', label: 'DLT template ID', placeholder: '1234567890123456789', mono: true },
      { key: 'dlt_entity_id', label: 'DLT entity ID', placeholder: 'Registered entity id', mono: true },
      { key: 'principal_entity_id', label: 'Principal entity ID (PE ID)', placeholder: 'PE id from operator portal', mono: true },
      { key: 'sender_id', label: 'Registered sender / header', placeholder: 'MRBEEE', mono: true },
      { key: 'template_name', label: 'DLT template name', placeholder: 'As registered on the portal' },
      { key: 'operator', label: 'Operator / aggregator', placeholder: 'Jio, Airtel, Vi, aggregator…' },
    ],
    whatsapp: [
      { key: 'meta_template_id', label: 'Meta template ID', placeholder: 'From WhatsApp Manager', mono: true },
      { key: 'template_name', label: 'Meta template name', placeholder: 'order_update_v2' },
      { key: 'waba_id', label: 'WABA ID', placeholder: 'WhatsApp Business Account id', mono: true },
      { key: 'namespace', label: 'Namespace', placeholder: 'message template namespace', mono: true },
    ],
    rcs: [
      { key: 'template_id', label: 'Provider template ID', placeholder: 'From RBM / carrier console', mono: true },
      { key: 'agent_id', label: 'Agent ID', placeholder: 'RCS agent id', mono: true },
      { key: 'route_id', label: 'Route ID', placeholder: 'Delivery route id', mono: true },
      { key: 'provider_name', label: 'Provider', placeholder: 'Google RBM, Jio, …' },
    ],
  };

  /* ---- preflight checks (per channel, computed from real content) ---- */
  const checks = useMemo(() => templateChecks(channel, content), [channel, content]);

  const failing = checks.filter((c) => !c.ok).length;

  const variables = useMemo(() => {
    if (channel === 'whatsapp') {
      const c = content as WhatsAppContent;
      return extractVariables(c.body, c.header?.text, c.footer, ...(c.carousel_cards ?? []).map((x) => x.body));
    }
    if (channel === 'rcs') {
      const c = content as RcsContent;
      return extractVariables(c.title, c.description, c.fallback?.text, ...(c.carousel_cards ?? []).flatMap((x) => [x.title, x.description]));
    }
    if (channel === 'sms') return extractVariables((content as SmsContent).message);
    const c = content as WebPushContent;
    return extractVariables(c.title, c.body, c.action_url);
  }, [channel, content]);

  // Only Web Push has a connected sender in Marbee today.
  const canTest = channel === 'web_push';
  const blockers = checks.filter((c) => c.blocking && !c.ok);
  const maySend = hasPermission(PERMISSIONS.JOURNEYS_PUBLISH) || hasPermission(PERMISSIONS.SETTINGS_MANAGE);

  const runSend = async () => {
    if (!canTest || !recipientList.length || !selectedProvider || blockers.length) return;
    setSending(true);
    try {
      const results: TestResult[] = [];
      for (const to of recipientList) {
        results.push({
          id: crypto.randomUUID(),
          at: nowLabel(),
          to,
          error: await sendTemplateTestPush({
            tenantId,
            environment,
            to,
            providerId: selectedProvider.id,
            content: content as WebPushContent,
            tag: settings.tag,
            sample: personalizationSample,
          }),
        });
      }
      setHistory((h) => [...results.reverse(), ...h].slice(0, 20));
      const sent = results.filter((r) => !r.error).length;
      if (sent && status === 'draft' && !readOnly) await onSave('in_review');
      showToast(sent === results.length ? `Test sent to ${sent} recipient${sent === 1 ? '' : 's'}` : `${sent} sent, ${results.length - sent} failed. See the list below.`);
    } finally {
      setSending(false);
    }
  };

  const composer =
    channel === 'whatsapp' ? (
      <WhatsAppComposer content={content as WhatsAppContent} onChange={(n) => onChangeContent(n)} />
    ) : channel === 'rcs' ? (
      <RcsComposer content={content as RcsContent} onChange={(n) => onChangeContent(n)} />
    ) : channel === 'sms' ? (
      <SmsComposer content={content as SmsContent} onChange={(n) => onChangeContent(n)} />
    ) : (
      <WebPushComposer content={content as WebPushContent} onChange={(n) => onChangeContent(n)} />
    );

  const preview =
    channel === 'whatsapp' ? (
      <WhatsAppPreview content={content as WhatsAppContent} sample={personalizationSample} businessName={settings.from_name || 'Marbee Business'} />
    ) : channel === 'rcs' ? (
      <RcsPreview content={content as RcsContent} sample={personalizationSample} agentName={settings.from_name || 'Marbee'} />
    ) : channel === 'sms' ? (
      <SmsPreview content={content as SmsContent} sample={personalizationSample} senderId={settings.sender_id || 'MARBEE'} />
    ) : (
      <WebPushPreview
        content={content as WebPushContent}
        sample={personalizationSample}
        surface={pushSurface}
        siteName={(() => {
          try {
            return new URL((content as WebPushContent).action_url || '').host || 'yoursite.com';
          } catch {
            return 'yoursite.com';
          }
        })()}
      />
    );

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-slate-50">
      {/* ---------- top bar ---------- */}
      <header className="flex h-14 shrink-0 items-center justify-between border-b border-slate-200 bg-white px-4 shadow-sm">
        <div className="flex min-w-0 flex-1 items-center gap-3 overflow-hidden lg:flex-none">
          <button
            type="button"
            onClick={onBack}
            aria-label="Back to templates"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-500 transition hover:bg-slate-100"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-white" style={{ background: meta.accent }}>
            <ChannelIcon className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="truncate text-sm font-semibold text-slate-900">{meta.studio}</span>
              <span className="truncate text-xs font-medium text-slate-500">· {template.name}</span>
            </div>
            <div className="truncate text-[11px] font-medium text-slate-500">/{template.slug}</div>
          </div>
        </div>

        {/* status pipeline */}
        <div className="hidden items-center gap-1 lg:flex">
          {TEMPLATE_STATUS_FLOW.map((s, i) => {
            const reached = i <= statusIndex(status);
            return (
              <div key={s.id} className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={readOnly || busy}
                  onClick={() => void commitStatus(s.id)}
                  title={s.hint}
                  className={`disabled:cursor-not-allowed flex items-center gap-1 rounded-full px-2 py-1 text-[11px] font-semibold transition ${
                    reached ? 'bg-brand-600 text-white' : 'bg-slate-100 text-slate-500 hover:bg-slate-200'
                  }`}
                >
                  {reached ? <Check className="h-3 w-3" /> : <span className="h-1.5 w-1.5 rounded-full bg-current" />}
                  {s.label}
                </button>
                {i < TEMPLATE_STATUS_FLOW.length - 1 && <ChevronRight className="h-3 w-3 text-slate-300" />}
              </div>
            );
          })}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {!readOnly && (
            <span
              role="status"
              className={`hidden whitespace-nowrap text-xs font-medium sm:inline ${
                saveState === 'error' || saveState === 'conflict' ? 'text-red-600' : saveState === 'dirty' && status === 'published' ? 'text-amber-700' : 'text-slate-500'
              }`}
            >
              {saveState === 'saved' ? 'Saved' : saveState === 'error' || saveState === 'conflict' ? 'Not saved' : saveState === 'dirty' && status === 'published' ? 'Unsaved changes' : 'Saving…'}
            </span>
          )}
          <button
            type="button"
            onClick={() => setTab('test')}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Send className="h-3.5 w-3.5" /> Test
          </button>
          <button
            type="button"
            disabled={readOnly || busy}
            onClick={() => void commitStatus('published')}
            className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-lg bg-brand-600 px-4 text-xs font-medium text-white transition-colors hover:bg-brand-700 disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Rocket className="h-3.5 w-3.5" />}
            {busy ? 'Saving…' : 'Save & publish'}
          </button>
        </div>
      </header>

      {/* ---------- tabs ---------- */}
      <div className="flex shrink-0 items-center gap-1 border-b border-slate-200 bg-white px-4">
        {([
          { id: 'content', label: 'Content', icon: Sparkles },
          { id: 'settings', label: 'Settings', icon: Settings2 },
          { id: 'test', label: 'Test & publish', icon: Send },
        ] as const).map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`-mb-px flex items-center gap-1.5 border-b-2 px-3 py-2.5 text-xs font-semibold transition ${
              tab === id ? 'border-brand-600 text-brand-700' : 'border-transparent text-slate-500 hover:text-slate-700'
            }`}
          >
            <Icon className="h-3.5 w-3.5" />
            {label}
          </button>
        ))}
      </div>

      {/* ---------- body: composer + preview ---------- */}
      <div className="flex min-h-0 flex-1 flex-col-reverse lg:flex-row">
        <div className="min-w-0 flex-1 overflow-y-auto p-5 [scrollbar-width:thin]">
          <div className="mx-auto max-w-2xl">
            {tab === 'content' && (
              <fieldset disabled={readOnly} className="min-w-0">
                {composer}
              </fieldset>
            )}

            {tab === 'settings' && (
              <fieldset disabled={readOnly} className="min-w-0 space-y-4">
                <StudioSection title="Sender identity" description="How this message appears in the recipient's app.">
                  <Field label={channel === 'sms' ? 'Sender ID' : 'From / business name'}>
                    <TextInput
                      value={channel === 'sms' ? settings.sender_id ?? '' : settings.from_name ?? ''}
                      onChange={(e) =>
                        channel === 'sms'
                          ? patchSettings({ sender_id: e.target.value })
                          : patchSettings({ from_name: e.target.value })
                      }
                      placeholder={channel === 'sms' ? 'MARBEE (≤11 chars alphanumeric)' : 'Marbee Business'}
                    />
                  </Field>
                  <Field label="Internal description" hint="not shown to recipients">
                    <TextInput
                      value={settings.description ?? ''}
                      onChange={(e) => patchSettings({ description: e.target.value })}
                      placeholder="What this template is for"
                    />
                  </Field>
                  <Field label="Tag">
                    <TextInput value={settings.tag ?? ''} onChange={(e) => patchSettings({ tag: e.target.value })} placeholder="e.g. transactional" />
                  </Field>
                </StudioSection>

                <StudioSection
                  title="Sending account (BYOP)"
                  description="The connected provider this template sends from — proofs use it too."
                  right={
                    <Link
                      to="/settings/channels"
                      className="flex items-center gap-1 text-[11px] font-semibold text-brand-600 hover:underline"
                    >
                      Manage <ExternalLink className="h-3 w-3" />
                    </Link>
                  }
                >
                  {activeProviders.length === 0 ? (
                    <div className="flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-500">
                      <PlugZap className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
                      <span>
                        No active {meta.label} account connected.{' '}
                        <Link to="/settings/channels" className="font-semibold text-brand-600 hover:underline">
                          Connect one
                        </Link>{' '}
                        in Settings → Channels{canTest ? ' to send and test.' : `. ${meta.label} sending is not available in Marbee yet.`}
                      </span>
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      {activeProviders.map((p) => {
                        const active = (selectedProvider?.id ?? '') === p.id;
                        return (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() => patchSettings({ provider_account_id: p.id })}
                            className={`flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left transition ${
                              active ? 'border-brand-500 bg-brand-50/60 ring-2 ring-brand-100' : 'border-slate-200 bg-white hover:border-slate-300'
                            }`}
                          >
                            <span className="min-w-0">
                              <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                                {p.name || p.providerType}
                                {p.isDefault && (
                                  <span className="rounded bg-slate-100 px-1 py-0.5 text-[11px] font-semibold text-slate-500">Default</span>
                                )}
                              </span>
                              <span className="block truncate text-[11px] text-slate-500">{p.providerType}</span>
                            </span>
                            {active && <Check className="h-3.5 w-3.5 shrink-0 text-brand-600" />}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </StudioSection>

                <StudioSection title="Detected variables" description="Merge tags this template will require at send time.">
                  {variables.length === 0 ? (
                    <p className="text-xs text-slate-500">No <code className="rounded bg-slate-100 px-1">{'{{variables}}'}</code> used yet.</p>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {variables.map((v) => (
                        <span key={v} className="rounded-lg bg-brand-50 px-2 py-1 text-[11px] font-semibold text-brand-700">
                          {`{{${v}}}`}
                        </span>
                      ))}
                    </div>
                  )}
                </StudioSection>

                {needsApproval ? (
                  <StudioSection
                    title={providerApprovalTabLabel(channel)}
                    description={
                      channel === 'sms'
                        ? 'Record the DLT-registered IDs so journeys reference them at send time.'
                        : channel === 'whatsapp'
                          ? 'Record the Meta-approved template name and ID after approval.'
                          : 'Link the approved RCS template / agent IDs for delivery routing.'
                    }
                  >
                    <Field label="Registration status">
                      <div className="grid grid-cols-2 gap-1.5">
                        {APPROVAL_STATUS_OPTIONS.map((o) => {
                          const active = (approval?.status ?? 'not_registered') === o.id;
                          return (
                            <button
                              key={o.id}
                              type="button"
                              onClick={() => patchApproval({ status: o.id })}
                              title={o.description}
                              className={`rounded-lg border px-2 py-1.5 text-left text-xs font-semibold transition ${
                                active ? 'border-brand-500 bg-brand-50 text-brand-700 ring-2 ring-brand-100' : 'border-slate-200 bg-white text-slate-500 hover:border-slate-300'
                              }`}
                            >
                              {o.label}
                            </button>
                          );
                        })}
                      </div>
                    </Field>
                    {APPROVAL_FIELDS[channel as 'sms' | 'whatsapp' | 'rcs'].map((f) => (
                      <Field key={f.key} label={f.label}>
                        <TextInput
                          value={String((approval as any)?.[f.key] ?? '')}
                          onChange={(e) => patchApproval({ [f.key]: e.target.value })}
                          placeholder={f.placeholder}
                          />
                      </Field>
                    ))}
                    {channel === 'sms' && (
                      <Field label="Message type">
                        <div className="grid grid-cols-2 gap-1.5">
                          {(['promotional', 'transactional', 'service_implicit', 'service_explicit'] as const).map((m) => {
                            const active = (approval?.message_type ?? 'promotional') === m;
                            return (
                              <button
                                key={m}
                                type="button"
                                onClick={() => patchApproval({ message_type: m })}
                                className={`rounded-lg border px-2 py-1.5 text-xs font-semibold capitalize transition ${
                                  active ? 'border-brand-500 bg-brand-50 text-brand-700' : 'border-slate-200 bg-white text-slate-500 hover:border-slate-300'
                                }`}
                              >
                                {m.replace('_', ' ')}
                              </button>
                            );
                          })}
                        </div>
                      </Field>
                    )}
                    <p className="text-[11px] text-slate-500">
                      Marbee doesn't submit templates — enter IDs from your{' '}
                      {channel === 'sms' ? 'operator / DLT portal' : channel === 'whatsapp' ? 'WhatsApp Manager' : 'RCS provider console'} after approval.
                    </p>
                  </StudioSection>
                ) : (
                  <StudioSection title="Provider approval" description="Web Push needs no outside registration.">
                    <div className="flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500" />
                      <span>Nothing to do here. Publishing makes the template available for campaigns; only opted-in subscribers receive it.</span>
                    </div>
                  </StudioSection>
                )}
              </fieldset>
            )}

            {tab === 'test' && (
              <div className="space-y-4">
                {!canTest && (
                  <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
                    <PlugZap className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>
                      {meta.label} sending is not connected in Marbee yet, so test messages cannot be sent. You can design, check,
                      preview and publish the template now.
                    </span>
                  </div>
                )}
                <StudioSection
                  title={meta.recipientLabel}
                  description={canTest ? 'A customer email or a subscriber ID. Comma, space or Enter to add. Filled with sample values.' : 'Comma, space or Enter to add. Personalized with a sample profile.'}
                >
                  <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-slate-200 bg-white p-2 focus-within:ring-2 focus-within:ring-brand-100">
                    {recipientList.map((r) => (
                      <span key={r} className="inline-flex items-center gap-1 rounded-lg bg-brand-100 px-2 py-1 text-xs font-semibold text-brand-700">
                        {r}
                        <button type="button" aria-label={`Remove ${r}`} onClick={() => setRecipients(recipientList.filter((x) => x !== r).join(', '))}>
                          <X className="h-2.5 w-2.5" />
                        </button>
                      </span>
                    ))}
                    <input
                      value={recipientDraft}
                      onChange={(e) => setRecipientDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (['Enter', ',', ' '].includes(e.key)) {
                          e.preventDefault();
                          addRecipient(recipientDraft);
                        } else if (e.key === 'Backspace' && !recipientDraft && recipientList.length) {
                          setRecipients(recipientList.slice(0, -1).join(', '));
                        }
                      }}
                      onBlur={() => recipientDraft && addRecipient(recipientDraft)}
                      disabled={!canTest}
                      aria-label={meta.recipientLabel}
                      placeholder={recipientList.length ? 'Add another…' : meta.recipientPlaceholder}
                      className="min-w-[140px] flex-1 bg-transparent px-1 py-1 text-xs outline-hidden"
                    />
                  </div>
                </StudioSection>

                <StudioSection title="Send from" description="Proofs are dispatched through this connected account.">
                  {selectedProvider ? (
                    <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2">
                      <span className="flex items-center gap-2 text-xs font-semibold text-slate-800">
                        <PlugZap className="h-4 w-4 text-emerald-500" />
                        {selectedProvider.name || selectedProvider.providerType}
                        <span className="text-[11px] font-normal text-slate-500">{selectedProvider.providerType}</span>
                      </span>
                      <button type="button" onClick={() => setTab('settings')} className="text-[11px] font-semibold text-brand-600 hover:underline">
                        Change
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50/60 p-3 text-xs text-amber-800">
                      <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>
                        No sending account selected.{' '}
                        <button type="button" onClick={() => setTab('settings')} className="font-semibold underline">
                          Choose one in Settings
                        </button>
                        .
                      </span>
                    </div>
                  )}
                </StudioSection>

                <StudioSection title={`Preflight ${failing === 0 ? '· all clear' : `· ${failing} to review`}`}>
                  <div className="space-y-1.5">
                    {checks.map((c, i) => (
                      <div key={i} className="flex items-center gap-1.5 text-xs">
                        {c.ok ? (
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                        ) : (
                          <TriangleAlert className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                        )}
                        <span className={c.ok ? 'text-slate-600' : 'font-semibold text-amber-700'}>
                          {c.label}
                          {!c.ok && c.blocking && ' (needed to publish)'}
                        </span>
                      </div>
                    ))}
                  </div>
                </StudioSection>

                <button
                  type="button"
                  disabled={!canTest || sending || recipientList.length === 0 || !selectedProvider || blockers.length > 0 || !maySend}
                  title={
                    !canTest
                      ? `${meta.label} sending is not connected yet`
                      : !maySend
                        ? 'Your role cannot send messages'
                        : blockers.length
                          ? 'Fix the points under Preflight first'
                          : undefined
                  }
                  onClick={() => void runSend()}
                  className="flex w-full items-center justify-center gap-2 rounded-lg bg-brand-600 py-2.5 text-xs font-semibold text-white transition hover:bg-brand-700 disabled:opacity-50"
                >
                  {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                  {sending ? 'Sending…' : `Send test${recipientList.length ? ` (${recipientList.length})` : ''}`}
                </button>

                {history.length > 0 && (
                  <StudioSection title="Sent this session">
                    <div className="space-y-1">
                      {history.map((h) => (
                        <div key={h.id} className="flex items-center justify-between text-[11px] text-slate-500">
                          <span className="flex min-w-0 items-center gap-1.5">
                            <History className="h-3 w-3 shrink-0" /> <span className="truncate">{h.to}</span>
                          </span>
                          <span className={`shrink-0 pl-3 ${h.error ? 'max-w-[60%] text-right text-red-600' : ''}`}>
                            {h.error ? `Failed: ${h.error}` : 'Accepted by the push service'} · {h.at}
                          </span>
                        </div>
                      ))}
                    </div>
                  </StudioSection>
                )}
              </div>
            )}
          </div>
        </div>

        {/* preview column */}
        <aside className="flex max-h-[46vh] w-full shrink-0 flex-col border-b border-slate-200 bg-[radial-gradient(circle_at_1px_1px,rgba(15,23,42,0.06)_1px,transparent_0)] [background-size:16px_16px] lg:max-h-none lg:w-[420px] lg:border-b-0 lg:border-l">
          <div className="flex items-center justify-between border-b border-slate-200 bg-white/70 px-4 py-2 backdrop-blur">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-500">
              <Smartphone className="h-3.5 w-3.5" /> Live preview
            </span>
            {channel === 'web_push' && (
              <div className="flex rounded-lg border border-slate-200 bg-white p-0.5">
                {(['desktop', 'android'] as const).map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setPushSurface(s)}
                    className={`flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold capitalize transition ${
                      pushSurface === s ? 'bg-brand-600 text-white' : 'text-slate-500'
                    }`}
                  >
                    {s === 'desktop' ? <Monitor className="h-3 w-3" /> : <Smartphone className="h-3 w-3" />}
                    {s}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="flex flex-1 items-start justify-center overflow-y-auto p-6 [scrollbar-width:thin]">
            <div className="origin-top scale-95">{preview}</div>
          </div>
          <div className="border-t border-slate-200 bg-white/70 px-4 py-2 text-center text-[11px] text-slate-500 backdrop-blur">
            Rendered with sample data · {variables.length} variable{variables.length === 1 ? '' : 's'}
          </div>
        </aside>
      </div>

      {toast && (
        <div className="fixed bottom-6 right-6 z-[100] flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white shadow-2xl animate-in slide-in-from-bottom-5">
          <Sparkles className="h-4 w-4 text-brand-500" />
          {toast}
        </div>
      )}
    </div>
  );
}
