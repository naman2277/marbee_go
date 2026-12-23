// Subscriptions (information services) data access — D-055.
// Every count and every subscription change goes through tenant- and permission-checked server
// functions in supabase/sql/150_subscription_engine.sql. The browser never writes subscription rows
// or their history directly (the database refuses it).
import { supabase } from './supabase';
import { logAudit, diffChanges } from './audit';
import {
  slugifyServiceName,
  type MatchKind,
  type ReachReason,
  type ServiceChannel,
  type SubscribeResult,
  type SubscriptionStatus,
} from './subscriptions-model';

export * from './subscriptions-model';

export type DeliveryMode = 'newsletter' | 'viral';
export type ConfirmationMode = 'none' | 'simple' | 'double_opt_in';
export type ServicePurpose = 'marketing' | 'transactional';
export type SubscriptionSource = 'manual' | 'import' | 'form' | 'workflow' | 'link' | 'audience' | 'api';
export type SubscriptionEventType = 'subscribe' | 'unsubscribe' | 'confirm' | 'expire' | 'resubscribe';

export type InformationService = {
  id: string;
  tenant_id: string;
  environment: string;
  name: string;
  slug: string;
  description: string | null;
  channel: ServiceChannel;
  delivery_mode: DeliveryMode | null;
  confirmation_mode: ConfirmationMode;
  send_subscribe_confirmation: boolean;
  send_unsubscribe_confirmation: boolean;
  subscribe_template: string | null;
  unsubscribe_template: string | null;
  unlimited: boolean;
  validity_value: number | null;
  validity_unit: 'days' | 'months' | null;
  subscriber_count: number;
  status: 'active' | 'archived';
  /** D-056: transactional services bypass marketing consent + rules (legal opt-outs still apply). */
  purpose: ServicePurpose;
  consent_text: string | null;
  /** Bumped by the server whenever consent_text changes. */
  consent_version: number;
  created_at: string;
  updated_at: string;
};

/** A service with its server-computed counts (sub_services_overview). */
export type ServiceOverview = InformationService & {
  active: number;
  pending: number;
  unsubscribed: number;
  expired: number;
  reachable: number;
  joined_30d: number;
  left_30d: number;
};

export type ServiceStats = {
  active: number;
  pending: number;
  unsubscribed: number;
  expired: number;
  reachable: number;
  expiring_7d: number;
  days: number;
  trend: { day: string; joined: number; left: number }[];
  sources: Record<string, number>;
  unreachable: Partial<Record<ReachReason, number>>;
};

export type ServiceMember = {
  id: string;
  customer_id: string;
  status: SubscriptionStatus;
  source: SubscriptionSource;
  subscribed_at: string;
  confirmed_at: string | null;
  unsubscribed_at: string | null;
  expires_at: string | null;
  email: string | null;
  mobile: string | null;
  first_name: string | null;
  last_name: string | null;
  reachable: boolean;
  reason: ReachReason | null;
};

export type SubscriptionEvent = {
  id: string;
  event_type: SubscriptionEventType;
  source: string;
  actor_email: string | null;
  created_at: string;
  customer_id: string;
  email: string | null;
  mobile: string | null;
  first_name: string | null;
  last_name: string | null;
};

export type Page<T> = { total: number; rows: T[] };

export const SERVICE_CHANNELS: { value: ServiceChannel; label: string }[] = [
  { value: 'email', label: 'Email' },
  { value: 'sms', label: 'SMS' },
  { value: 'whatsapp', label: 'WhatsApp' },
  { value: 'web_push', label: 'Web push' },
  { value: 'mobile_app', label: 'Mobile app' },
];

export const DELIVERY_MODES: { value: DeliveryMode; label: string }[] = [
  { value: 'newsletter', label: 'Newsletter' },
  { value: 'viral', label: 'Viral' },
];

export const CONFIRMATION_MODES: { value: ConfirmationMode; label: string }[] = [
  { value: 'none', label: 'No confirmation' },
  { value: 'simple', label: 'Simple confirmation' },
  { value: 'double_opt_in', label: 'Double opt-in' },
];

export const SUBSCRIPTION_SOURCES: { value: SubscriptionSource; label: string }[] = [
  { value: 'manual', label: 'Manual' },
  { value: 'import', label: 'Import' },
  { value: 'audience', label: 'Audience' },
  { value: 'form', label: 'Web form' },
  { value: 'workflow', label: 'Journey' },
  { value: 'link', label: 'Unsubscribe link' },
  { value: 'api', label: 'API' },
];

export function channelLabel(channel: ServiceChannel): string {
  return SERVICE_CHANNELS.find((c) => c.value === channel)?.label ?? channel;
}

export function sourceLabel(source: string): string {
  return SUBSCRIPTION_SOURCES.find((s) => s.value === source)?.label ?? source;
}

export function validityLabel(service: Pick<InformationService, 'unlimited' | 'validity_value' | 'validity_unit'>): string {
  if (service.unlimited) return 'Unlimited';
  if (!service.validity_value) return 'Limited';
  return `${service.validity_value} ${service.validity_unit === 'months' ? 'months' : 'days'}`;
}

async function rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
}

// ---------------------------------------------------------------- services

/** Plain list of services (for pickers in journeys / campaigns). RLS: customers.read. */
export async function fetchInformationServices(tenantId: string, environment: string): Promise<InformationService[]> {
  const { data, error } = await supabase
    .from('information_services')
    .select('*')
    .eq('tenant_id', tenantId)
    .eq('environment', environment)
    .order('updated_at', { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as InformationService[];
}

/** Services with live counts (active, reachable, 30-day joins/leaves) — one server query. */
export async function fetchServicesOverview(tenantId: string, environment: string): Promise<ServiceOverview[]> {
  return (await rpc<ServiceOverview[] | null>('sub_services_overview', { p_tenant_id: tenantId, p_environment: environment })) ?? [];
}

export async function fetchInformationService(id: string): Promise<InformationService | null> {
  const { data, error } = await supabase.from('information_services').select('*').eq('id', id).maybeSingle();
  if (error) throw new Error(error.message);
  return data as InformationService | null;
}

export type CreateServiceInput = {
  tenantId: string;
  environment: string;
  name: string;
  description?: string;
  channel: ServiceChannel;
  deliveryMode?: DeliveryMode | null;
  confirmationMode?: ConfirmationMode;
  sendSubscribeConfirmation?: boolean;
  sendUnsubscribeConfirmation?: boolean;
  subscribeTemplate?: string;
  unsubscribeTemplate?: string;
  unlimited?: boolean;
  validityValue?: number | null;
  validityUnit?: 'days' | 'months' | null;
  purpose?: ServicePurpose;
  consentText?: string;
};

export async function createInformationService(input: CreateServiceInput): Promise<InformationService> {
  const base = slugifyServiceName(input.name);
  const row = {
    tenant_id: input.tenantId,
    environment: input.environment,
    name: input.name.trim(),
    slug: base,
    description: input.description?.trim() || null,
    channel: input.channel,
    delivery_mode: input.channel === 'email' ? (input.deliveryMode ?? 'newsletter') : null,
    confirmation_mode: input.confirmationMode ?? 'simple',
    send_subscribe_confirmation: input.sendSubscribeConfirmation ?? false,
    send_unsubscribe_confirmation: input.sendUnsubscribeConfirmation ?? false,
    subscribe_template: input.subscribeTemplate?.trim() || null,
    unsubscribe_template: input.unsubscribeTemplate?.trim() || null,
    unlimited: input.unlimited ?? true,
    validity_value: input.unlimited === false ? input.validityValue ?? null : null,
    validity_unit: input.unlimited === false ? input.validityUnit ?? 'days' : null,
    status: 'active' as const,
    purpose: input.purpose ?? 'marketing',
    consent_text: input.consentText?.trim() || null,
  };

  let { data, error } = await supabase.from('information_services').insert(row).select('*').single();
  if (error?.code === '23505') {
    // Same name already used in this workspace: keep the name, make the slug unique.
    const slug = `${base.slice(0, 58)}-${Math.random().toString(36).slice(2, 7)}`;
    ({ data, error } = await supabase.from('information_services').insert({ ...row, slug }).select('*').single());
  }
  if (error) throw new Error(error.message);

  const service = data as InformationService;
  void logAudit({
    tenantId: input.tenantId,
    environment: input.environment,
    action: 'create',
    resourceType: 'information_service',
    resourceId: service.id,
    resourceName: service.name,
    summary: `Created information service "${service.name}"`,
  });
  return service;
}

export type UpdateServiceInput = Partial<Omit<CreateServiceInput, 'tenantId' | 'environment'>> & {
  id: string;
  tenantId: string;
  environment: string;
  status?: 'active' | 'archived';
};

export async function updateInformationService(existing: InformationService, input: UpdateServiceInput): Promise<InformationService> {
  const unlimited = input.unlimited ?? existing.unlimited;
  const patch: Record<string, unknown> = {};

  if (input.name !== undefined) patch.name = input.name.trim();
  if (input.description !== undefined) patch.description = input.description.trim() || null;
  if (input.channel !== undefined) patch.channel = input.channel;
  if (input.deliveryMode !== undefined) patch.delivery_mode = input.deliveryMode;
  if (input.confirmationMode !== undefined) patch.confirmation_mode = input.confirmationMode;
  if (input.sendSubscribeConfirmation !== undefined) patch.send_subscribe_confirmation = input.sendSubscribeConfirmation;
  if (input.sendUnsubscribeConfirmation !== undefined) patch.send_unsubscribe_confirmation = input.sendUnsubscribeConfirmation;
  if (input.subscribeTemplate !== undefined) patch.subscribe_template = input.subscribeTemplate.trim() || null;
  if (input.unsubscribeTemplate !== undefined) patch.unsubscribe_template = input.unsubscribeTemplate.trim() || null;
  if (input.unlimited !== undefined) patch.unlimited = input.unlimited;
  if (input.validityValue !== undefined || input.unlimited !== undefined) {
    patch.validity_value = unlimited ? null : (input.validityValue ?? existing.validity_value);
    patch.validity_unit = unlimited ? null : (input.validityUnit ?? existing.validity_unit ?? 'days');
  }
  if (input.status !== undefined) patch.status = input.status;
  if (input.purpose !== undefined) patch.purpose = input.purpose;
  if (input.consentText !== undefined) patch.consent_text = input.consentText.trim() || null;
  const channel = (patch.channel as ServiceChannel) ?? existing.channel;
  if (channel !== 'email') patch.delivery_mode = null;

  const { data, error } = await supabase.from('information_services').update(patch).eq('id', input.id).select('*').single();
  if (error) throw new Error(error.message);
  const updated = data as InformationService;

  void logAudit({
    tenantId: input.tenantId,
    environment: input.environment,
    action: 'update',
    resourceType: 'information_service',
    resourceId: updated.id,
    resourceName: updated.name,
    summary: `Updated information service "${updated.name}"`,
    changes: diffChanges(existing as unknown as Record<string, unknown>, updated as unknown as Record<string, unknown>, [
      'name', 'description', 'channel', 'delivery_mode', 'confirmation_mode',
      'send_subscribe_confirmation', 'send_unsubscribe_confirmation', 'unlimited', 'validity_value', 'status',
    ]),
  });
  return updated;
}

export async function deleteInformationService(service: InformationService, tenantId: string, environment: string): Promise<void> {
  const { error } = await supabase.from('information_services').delete().eq('id', service.id);
  if (error) throw new Error(error.message);
  void logAudit({
    tenantId,
    environment,
    action: 'delete',
    resourceType: 'information_service',
    resourceId: service.id,
    resourceName: service.name,
    summary: `Deleted information service "${service.name}"`,
  });
}

// ---------------------------------------------------------------- reads (server-paged)

export function fetchServiceStats(serviceId: string, days = 30): Promise<ServiceStats> {
  return rpc<ServiceStats>('sub_service_stats', { p_service_id: serviceId, p_days: days });
}

export async function fetchServiceMembers(input: {
  serviceId: string; search?: string; status?: SubscriptionStatus | 'all'; limit?: number; offset?: number;
}): Promise<Page<ServiceMember>> {
  return rpc<Page<ServiceMember>>('sub_members', {
    p_service_id: input.serviceId,
    p_search: input.search?.trim() || null,
    p_status: input.status && input.status !== 'all' ? input.status : null,
    p_limit: input.limit ?? 50,
    p_offset: input.offset ?? 0,
  });
}

export function fetchSubscriptionEvents(serviceId: string, limit = 50, offset = 0): Promise<Page<SubscriptionEvent>> {
  return rpc<Page<SubscriptionEvent>>('sub_events', { p_service_id: serviceId, p_limit: limit, p_offset: offset });
}

export type CustomerSubscription = {
  id: string;
  service_id: string;
  status: SubscriptionStatus;
  source: SubscriptionSource;
  subscribed_at: string;
  expires_at: string | null;
  information_services: Pick<InformationService, 'id' | 'name' | 'channel' | 'status'> | null;
};

export async function fetchCustomerSubscriptions(customerId: string): Promise<CustomerSubscription[]> {
  const { data, error } = await supabase
    .from('service_subscriptions')
    .select('id, service_id, status, source, subscribed_at, expires_at, information_services (id, name, channel, status)')
    .eq('customer_id', customerId)
    .order('subscribed_at', { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as CustomerSubscription[];
}

// ---------------------------------------------------------------- changes (server functions)

function audit(service: Pick<InformationService, 'id' | 'name' | 'tenant_id' | 'environment'>, action: 'create' | 'delete' | 'update', summary: string, metadata: Record<string, unknown>) {
  void logAudit({
    tenantId: service.tenant_id,
    environment: service.environment,
    action,
    resourceType: 'service_subscription',
    resourceId: service.id,
    resourceName: service.name,
    summary,
    metadata,
  });
}

/** Subscribe customers (one call, any size up to 250k). Journeys use source 'workflow'. */
export async function subscribeCustomers(input: {
  service: Pick<InformationService, 'id' | 'name' | 'tenant_id' | 'environment'>;
  customerIds: string[];
  source?: SubscriptionSource;
}): Promise<SubscribeResult> {
  const r = await rpc<SubscribeResult>('sub_subscribe', {
    p_service_id: input.service.id, p_customer_ids: input.customerIds, p_source: input.source ?? 'manual',
  });
  if (r.added + r.resubscribed > 0) {
    audit(input.service, 'create', `Subscribed ${r.added + r.resubscribed} profile(s) to "${input.service.name}"`, { ...r, source: input.source ?? 'manual' });
  }
  return r;
}

export async function subscribeContacts(input: {
  service: Pick<InformationService, 'id' | 'name' | 'tenant_id' | 'environment'>;
  values: string[];
  kind: MatchKind;
}): Promise<SubscribeResult> {
  const r = await rpc<SubscribeResult>('sub_subscribe_contacts', { p_service_id: input.service.id, p_values: input.values, p_kind: input.kind });
  audit(input.service, 'create', `Imported ${r.matched ?? 0} of ${r.values ?? 0} pasted ${input.kind} value(s) into "${input.service.name}"`, { ...r, kind: input.kind });
  return r;
}

export async function subscribeAudience(input: {
  service: Pick<InformationService, 'id' | 'name' | 'tenant_id' | 'environment'>;
  audienceId: string;
}): Promise<SubscribeResult> {
  const r = await rpc<SubscribeResult>('sub_subscribe_audience', { p_service_id: input.service.id, p_audience_id: input.audienceId });
  audit(input.service, 'create', `Subscribed audience "${r.audience ?? ''}" to "${input.service.name}"`, { ...r, audience_id: input.audienceId });
  return r;
}

export async function unsubscribeSubscriptions(input: {
  service: Pick<InformationService, 'id' | 'name' | 'tenant_id' | 'environment'>;
  subscriptionIds: string[];
}): Promise<number> {
  const n = await rpc<number>('sub_unsubscribe', { p_service_id: input.service.id, p_subscription_ids: input.subscriptionIds, p_source: 'manual' });
  if (n > 0) audit(input.service, 'delete', `Unsubscribed ${n} profile(s) from "${input.service.name}"`, { count: n });
  return n;
}

export async function confirmSubscriptions(input: {
  service: Pick<InformationService, 'id' | 'name' | 'tenant_id' | 'environment'>;
  subscriptionIds: string[];
}): Promise<number> {
  const n = await rpc<number>('sub_confirm', { p_service_id: input.service.id, p_subscription_ids: input.subscriptionIds });
  if (n > 0) audit(input.service, 'update', `Confirmed ${n} pending subscription(s) in "${input.service.name}"`, { count: n });
  return n;
}
