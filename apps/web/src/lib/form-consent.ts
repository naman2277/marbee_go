// The consent box above the button: brand name, privacy policy, subscriptions and audiences (D-097).
import { useQuery } from '@tanstack/react-query';
import { supabase } from './supabase';
import type { FormBrand } from '../../../../supabase/functions/_shared/form-rules';

export type BrandInfo = FormBrand & { services: Array<{ id: string; name: string }>; workspace: string; ownName: string };
export type FixedList = { id: string; name: string; member_count: number };

/** Brand, policy and active subscriptions: what the server uses for the box. */
async function fetchBrand(tenantId: string, environment: string): Promise<BrandInfo> {
  const [brand, tenant, services] = await Promise.all([
    supabase.from('form_brand').select('name, policy_text, policy_url').eq('tenant_id', tenantId).maybeSingle(),
    supabase.from('tenants').select('name').eq('id', tenantId).maybeSingle(),
    supabase.from('information_services').select('id, name').eq('tenant_id', tenantId).eq('environment', environment).eq('status', 'active').order('name'),
  ]);
  const error = brand.error ?? tenant.error ?? services.error;
  if (error) throw error;
  const workspace = (tenant.data?.name as string | undefined) ?? 'Our company', ownName = (brand.data?.name as string | null) ?? '';
  return { name: ownName.trim() || workspace, workspace, ownName, policy_text: brand.data?.policy_text ?? '', policy_url: brand.data?.policy_url ?? '', services: (services.data ?? []) as Array<{ id: string; name: string }> };
}

export const brandKey = (tenantId: string, environment: string) => ['form-brand', tenantId, environment];
export function useFormBrand(tenantId: string, environment: string, enabled = true) {
  return useQuery({ queryKey: brandKey(tenantId, environment), queryFn: () => fetchBrand(tenantId, environment), enabled: enabled && Boolean(tenantId) && tenantId !== 'demo', retry: false, staleTime: 60_000 });
}

export async function saveBrand(tenantId: string, b: { name: string; policy_text: string; policy_url: string }): Promise<void> {
  const row = { tenant_id: tenantId, name: b.name.trim() || null, policy_text: b.policy_text.trim() || null, policy_url: b.policy_url.trim() || null, updated_at: new Date().toISOString() };
  const { error } = await supabase.from('form_brand').upsert(row, { onConflict: 'tenant_id' });
  if (error) throw new Error(error.code === '42501' ? 'You need the permission “Manage content” to change this.' : error.message);
}

/** Lists that keep who was put on them. Audiences with rules choose their people themselves. */
export async function fetchFixedLists(tenantId: string, environment: string): Promise<FixedList[]> {
  const [a, l] = await Promise.all([
    supabase.from('audiences').select('id, name, member_count, schema_slug').eq('tenant_id', tenantId).eq('environment', environment).eq('cohort_type', 'static').order('name'),
    supabase.from('audience_lists').select('audience_id').eq('tenant_id', tenantId).eq('environment', environment).eq('match', false),
  ]);
  if (a.error ?? l.error) throw a.error ?? l.error;
  const unmatched = new Set((l.data ?? []).map((x) => x.audience_id));
  return ((a.data ?? []) as Array<FixedList & { schema_slug: string | null }>).filter((x) => !unmatched.has(x.id) && (!x.schema_slug || ['customer', 'customers'].includes(x.schema_slug)));
}

/** A first text to work from. It says only what Marbee forms really do; the brand has to check and complete it. */
export const starterPolicy = (brand: string): string => `Privacy policy of ${brand}

1. What we collect
The details you enter in our forms, for example your name, email address and phone number, together with the date and the page you sent them from.

2. Why we use them
To answer your request and to provide what you asked for. If you gave permission, also to send you promotional and informational messages on the channels named next to the box you ticked.

3. Your permission is your choice
You can use our forms without agreeing to messages. You can withdraw your permission at any time: use the unsubscribe option in a message or contact us. This does not affect what happened before.

4. Who receives your details
Our team, and service providers who process them for us and only on our instructions. We do not sell your details.

5. How long we keep them
Only as long as we need them for these purposes or as the law requires.

6. Your rights
You can ask us to show, correct or delete your details, and you can complain to us or to the data protection authority.

7. Contact
${brand}, [address], [email address], [name of the person responsible for privacy questions]`;
