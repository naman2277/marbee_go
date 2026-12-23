import { rpc } from './rpc';
import { logAudit } from './audit';

/** The decision engine lives in the database (sql/202). The browser only shows and asks. */
export type Goal = 'margin' | 'revenue' | 'orders';
export const ACTIONS = [
  { id: 'offer', label: 'Offers', hint: 'A live offer without a voucher' },
  { id: 'voucher', label: 'Vouchers', hint: 'An offer with the customer’s own code' },
  { id: 'points_bonus', label: 'Bonus points', hint: 'For loyalty members' },
  { id: 'tier_nudge', label: 'Reminder: close to the next tier', hint: 'Costs nothing' },
  { id: 'expiry_nudge', label: 'Reminder: points expire soon', hint: 'Costs nothing' },
] as const;
export const GOALS: Array<{ id: Goal; label: string; hint: string }> = [
  { id: 'margin', label: 'Profit', hint: 'Order value × margin, minus the cost of the action. Recommended.' },
  { id: 'revenue', label: 'Sales value', hint: 'Order value minus the cost of the action.' },
  { id: 'orders', label: 'Number of orders', hint: 'Ignores what the action costs. Always set a budget.' },
];
export type Policy = {
  id: string; name: string; slug: string; description: string | null; status: 'draft' | 'active' | 'paused'; channel: string; placement: string; goal: Goal;
  allowed_actions: string[]; settings: Record<string, number>; offer_ids: string[]; decisions_30d: number;
};
export type Decision = {
  decision_id: string | null; customer_id: string; customer?: string; decided_at: string; action: string; title: string;
  offer: { id: string; name: string; text: string; type: string; needs_voucher: boolean } | null; voucher_code: string | null; voucher_expires_at: string | null; channel: string | null;
  reason: string; reason_text: string; facts: string[]; level: 'rules' | 'early_data' | 'model'; level_text: string; confidence: number | null; chance_without: number | null; chance_with: number | null;
  expected_gain: number | null; order_value: number | null; window_days: number; probability: number; explored: boolean; is_control: boolean; intended: string | null; stage: string; status: string; revenue: number | null;
  known: Record<string, string | number | boolean>; others: Array<{ arm: string; name: string; reason: string; reason_text: string }>; preview?: boolean;
};
export const LEVELS: Record<Decision['level'], string> = { rules: 'Rules', early_data: 'Early data', model: 'Trained model' };
export const STAGES: Record<string, string> = { prospect: 'Not bought yet', new: 'New', active: 'Active', loyal: 'Loyal', at_risk: 'At risk', lapsed: 'Lapsed', lost: 'Lost', unknown: 'Unknown' };
export const CHANNELS: Array<{ id: string; label: string }> = [
  { id: 'any', label: 'Best reachable channel' }, { id: 'web_push', label: 'Web Push' }, { id: 'email', label: 'Email' }, { id: 'whatsapp', label: 'WhatsApp' }, { id: 'sms', label: 'SMS' }, { id: 'rcs', label: 'RCS' }, { id: 'website', label: 'Website' },
];
export const channelLabel = (id: string | null) => CHANNELS.find((c) => c.id === id)?.label ?? id ?? '—';

const scope = (t: string, e: string) => ({ p_tenant_id: t, p_environment: e });
export const fetchPolicies = (t: string, e: string) => rpc<Policy[]>('decision_policies_list', scope(t, e));
export async function savePolicy(t: string, e: string, id: string | null, payload: Record<string, unknown>) {
  const out = await rpc<string>('decision_policy_save', { ...scope(t, e), p_id: id, p_payload: payload });
  void logAudit({ tenantId: t, environment: e, action: id ? 'update' : 'create', resourceType: 'offer_decision_policy', resourceId: out, resourceName: String(payload.name ?? '') });
  return out;
}
export async function deletePolicy(t: string, e: string, id: string, name: string) {
  await rpc<void>('decision_policy_delete', { ...scope(t, e), p_id: id });
  void logAudit({ tenantId: t, environment: e, action: 'delete', resourceType: 'offer_decision_policy', resourceId: id, resourceName: name });
}
/** What would the engine do now? Records nothing, reserves nothing. */
export const previewDecision = (t: string, e: string, policy: string, customerId: string, channel: string, cart: number | null) =>
  rpc<Decision>('decide_action', { ...scope(t, e), p_policy: policy, p_customer_id: customerId, p_context: { channel, ...(cart ? { cart_value: cart } : {}) }, p_request_key: null, p_preview: true });
export const fetchDecisions = (t: string, e: string, customerId: string | null, policyId: string | null, limit = 20) =>
  rpc<Decision[]>('decisions_list', { ...scope(t, e), p_customer_id: customerId, p_policy_id: policyId, p_limit: limit });

export type Results = {
  decisions: number; given: number; nothing: number; control: number; used: number; cost: number; waiting: number;
  actions: Array<{ name: string; given: number; shown: number; clicked: number; used: number; finished: number; ordered: number }>;
  effect: { enough: boolean; given_people: number; control_people: number; given_orders: number; control_orders: number; given_rate?: number; control_rate?: number; difference?: number; low?: number; high?: number; verdict?: 'better' | 'worse' | 'unclear'; money?: number; money_low?: number; money_high?: number };
  health: { purchase_role: boolean; last_purchase_at: string | null; finished: number; learned: boolean; no_control: number; model: { status: string; trained_at: string; metrics: Record<string, number> } | null };
};
export const fetchResults = (t: string, e: string, policyId: string | null, days: number) => rpc<Results>('decision_results', { ...scope(t, e), p_policy_id: policyId, p_days: days });
