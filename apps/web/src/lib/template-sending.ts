// The sending account, suppression rules and approval of a template (D-101, D-102). The server applies them (SQL 231, 232).
import { supabase } from './supabase';
import type { ContentChannel } from './content-templates';
import { describeSender, type SendingAccount } from './template-sending-model';

export * from './template-sending-model';

/** Active accounts of a channel, without their keys. */
export async function fetchSendingAccounts(tenantId: string, environment: string, channel: ContentChannel): Promise<SendingAccount[]> {
  const { data, error } = await supabase
    .from('channel_providers')
    .select('id, name, provider_type, config, is_default')
    .eq('tenant_id', tenantId)
    .eq('environment', environment)
    .eq('channel', channel)
    .eq('status', 'active')
    .order('is_default', { ascending: false })
    .order('name');
  if (error) throw error;
  return (data ?? []).map((r) => ({
    id: r.id as string,
    name: (r.name as string) || (r.provider_type as string),
    providerType: r.provider_type as string,
    isDefault: Boolean(r.is_default),
    sender: describeSender(r.config),
  }));
}

/** Whether this database applies the suppression rules of a template (SQL 231). Unknown (null) when it could not be asked. */
export async function fetchTemplateRulesReady(): Promise<boolean | null> {
  const { data, error } = await supabase.rpc('template_rules_ready');
  if (error) return error.code === 'PGRST202' || error.code === '42883' ? false : null;
  return data === true;
}
