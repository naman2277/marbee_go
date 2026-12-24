import type { WebPushContent } from './content-templates';
import { invokeFunction } from './functions';
import { renderTokens, scanTokens, valueText } from './push-personalization';
import { supabase } from './supabase';
import { pushTtlHours } from './template-checks';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Sends one real test push of a template, filled with sample values. Returns what went wrong, or null. */
export async function sendTemplateTestPush(input: {
  tenantId: string;
  environment: string;
  /** Customer email, customer ID or subscriber ID. */
  to: string;
  providerId?: string;
  content: WebPushContent;
  tag?: string;
  sample?: Record<string, unknown>;
}): Promise<string | null> {
  const { tenantId, environment, content } = input;
  const to = input.to.trim();
  const target: { fcm_token?: string; customer_id?: string } = {};

  if (UUID.test(to)) {
    const { data, error } = await supabase
      .from('web_push_subscribers')
      .select('fcm_token')
      .eq('tenant_id', tenantId)
      .eq('environment', environment)
      .eq('id', to)
      .maybeSingle();
    if (error) return 'The subscriber could not be looked up.';
    if (data?.fcm_token) target.fcm_token = data.fcm_token;
    else target.customer_id = to;
  } else if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
    const { data, error } = await supabase
      .from('customers')
      .select('id')
      .eq('tenant_id', tenantId)
      .eq('environment', environment)
      .ilike('email', to.replace(/[\\%_]/g, '\\$&'))
      .limit(1);
    if (error) return 'The customer could not be looked up.';
    if (!data?.length) return 'No customer has this email address.';
    target.customer_id = data[0].id as string;
  } else {
    return 'Enter a customer email or a subscriber ID.';
  }

  // The same text rules as the send worker.
  const vars = Object.fromEntries(
    scanTokens(content.title ?? '', content.body ?? '', content.action_url ?? '').columns.map((c) => [c, valueText(input.sample?.[c])]),
  );
  const opts = { now: new Date(), tz: Intl.DateTimeFormat().resolvedOptions().timeZone };
  const result = await invokeFunction<{ status?: string; error?: string }>('channel-send', {
    action: 'send',
    tenant_id: tenantId,
    environment,
    ...target,
    provider_id: input.providerId,
    delivery_name: 'Template test',
    title: renderTokens(content.title ?? '', vars, opts),
    body: renderTokens(content.body ?? '', vars, opts),
    click_action: renderTokens(content.action_url ?? '', vars, { ...opts, encode: true }) || undefined,
    icon_url: content.icon_url || undefined,
    image_url: content.image_url || undefined,
    badge_url: content.badge_url || undefined,
    tag: input.tag || 'marbee-template-test',
    ttl_seconds: pushTtlHours(content.ttl_hours ?? 24) * 3600,
    require_interaction: Boolean(content.require_interaction),
    actions: (content.actions ?? [])
      .filter((a) => a.title?.trim())
      .slice(0, 2)
      .map((a, i) => ({ action: a.action || `a${i + 1}`, title: a.title, url: a.url || undefined })),
  });
  if (result.ok && result.data?.status === 'delivered') return null;
  return result.data?.error ?? result.error ?? 'The push was not sent.';
}
