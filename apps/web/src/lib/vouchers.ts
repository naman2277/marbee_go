import { rpc } from './rpc';
import { logAudit } from './audit';

export type Voucher = {
  id: string; name: string; code_pattern: string; is_generic: boolean; discount_type: 'percentage' | 'fixed_amount' | 'free_shipping' | 'points_multiplier' | 'free_gift'; discount_value: number;
  min_cart_value: number; max_discount_cap: number | null; max_redemptions_per_customer: number; max_total_redemptions: number | null; budget_cap: number | null;
  starts_at: string; expires_at: string | null; valid_days: number | null; status: string; code_source: 'marbee' | 'uploaded';
  offer_id: string | null; offer_name: string | null; issued: number; available: number; expired_unused: number; redeemed: number; discount: number | null; revenue: number | null; problems: number;
  onsite_allowed?: boolean | null;
};
export type AddedCodes = { added: number; already_there: number; not_valid: number; codes: string[] };
export type VoucherStore = { id: string; name: string; active: boolean; last_used_at: string | null; created_at: string; used: number; /** its link can be shown again (SQL 206) */ can_show?: boolean };
export type VoucherCode = { id: string; code: string; customer_id: string | null; customer: string | null; claimed_at: string | null; redeemed_at: string | null; expires_at: string | null; order_id: string | null; discount_applied: number | null; state: 'used' | 'expired' | 'given' | 'available'; redemption_id: string | null };

const scope = (t: string, e: string) => ({ p_tenant_id: t, p_environment: e });

export const fetchVouchers = (t: string, e: string) => rpc<Voucher[]>('voucher_campaigns_list', scope(t, e));
export async function saveVoucher(t: string, e: string, id: string | null, payload: Record<string, unknown>) {
  const out = await rpc<string>('voucher_campaign_save', { ...scope(t, e), p_id: id, p_payload: payload });
  void logAudit({ tenantId: t, environment: e, action: id ? 'update' : 'create', resourceType: 'coupon_campaign', resourceId: out, resourceName: String(payload.name ?? '') });
  return out;
}
export async function deleteVoucher(t: string, e: string, id: string, name: string) {
  await rpc<void>('voucher_campaign_delete', { ...scope(t, e), p_id: id });
  void logAudit({ tenantId: t, environment: e, action: 'delete', resourceType: 'coupon_campaign', resourceId: id, resourceName: name });
}
export const addCodes = (t: string, e: string, id: string, codes: string[] | null, count: number, handedOut: boolean) =>
  rpc<AddedCodes>('voucher_codes_add', { ...scope(t, e), p_campaign_id: id, p_codes: codes, p_count: count, p_handed_out: handedOut });
export const allowInStore = (t: string, e: string, id: string, allowed: boolean) => rpc<void>('voucher_onsite_set', { ...scope(t, e), p_campaign_id: id, p_allowed: allowed });
export const fetchStores = (t: string, e: string) => rpc<VoucherStore[]>('voucher_stores_list', scope(t, e));
/** The answer holds the secret key only when a new link was made. A new name, or on and off, keeps the link. */
export async function saveStore(t: string, e: string, id: string | null, name: string, active: boolean, newLink: boolean) {
  const out = await rpc<{ id: string; key: string | null }>('voucher_store_save', { ...scope(t, e), p_id: id, p_name: name, p_active: active, p_new_link: newLink });
  void logAudit({ tenantId: t, environment: e, action: id ? 'update' : 'create', resourceType: 'voucher_store', resourceId: out.id, resourceName: name });
  return out;
}
/** The key of a store's link, or null when it was made before links were kept. */
export async function fetchStoreKey(t: string, e: string, s: VoucherStore) {
  const key = await rpc<string | null>('voucher_store_link', { ...scope(t, e), p_id: s.id });
  void logAudit({ tenantId: t, environment: e, action: 'view', resourceType: 'voucher_store', resourceId: s.id, resourceName: s.name });
  return key;
}
/** codes = null: every code in stock. */
export const markGiven = (t: string, e: string, id: string, codes: string[] | null) => rpc<number>('voucher_codes_mark_given', { ...scope(t, e), p_campaign_id: id, p_codes: codes });
export const fetchCodes = (t: string, e: string, id: string, search: string, state: string, page: number) =>
  rpc<{ total: number; rows: VoucherCode[] }>('voucher_codes_list', { ...scope(t, e), p_campaign_id: id, p_search: search || null, p_state: state || null, p_page: page, p_page_size: 25 });
export const markUsed = (t: string, e: string, code: string, order: string, cart: number | null) =>
  rpc<{ ok: boolean; message?: string; discount?: number | null; repeat?: boolean }>('voucher_mark_used', { ...scope(t, e), p_code: code, p_order_ref: order.trim() || null, p_cart_value: cart });
export const reverseRedemption = (t: string, e: string, id: string) => rpc<void>('voucher_redemption_reverse', { ...scope(t, e), p_redemption_id: id });

export function voucherText(v: Pick<Voucher, 'discount_type' | 'discount_value'>): string {
  if (v.discount_type === 'percentage') return `${Number(v.discount_value)}% off`;
  if (v.discount_type === 'fixed_amount') return `₹${Number(v.discount_value)} off`;
  return v.discount_type === 'free_gift' ? 'Free gift' : v.discount_type === 'points_multiplier' ? `${Number(v.discount_value)}× points` : 'Free shipping';
}
