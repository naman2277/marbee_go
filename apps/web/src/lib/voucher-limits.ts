/** How many uses are left before a store or shop refuses a code with "All uses of this voucher are taken" (rules of voucher__redeem, SQL 201). */
export type Uses = { where: 'voucher' | 'offer'; max: number; used: number; /** promised to customers by the decision engine, not used yet */ promised: number; left: number };
type V = { max_total_redemptions: number | null; redeemed: number; issued: number; expired_unused: number };
type O = { maxRedemptions: number | null; redemptionCount: number; reservedCount?: number | null };

/** Codes that somebody has and can still bring. */
export const openCodes = (v: V) => Math.max(0, Number(v.issued) - Number(v.expired_unused) - Number(v.redeemed));

/** The limit that is reached first: the voucher's own or that of its offer. null = no limit. */
export function usesLeft(v: V, offer?: O | null): Uses | null {
  const all: Uses[] = [];
  if (v.max_total_redemptions != null) { const max = Number(v.max_total_redemptions), used = Number(v.redeemed); all.push({ where: 'voucher', max, used, promised: 0, left: Math.max(0, max - used) }); }
  if (offer?.maxRedemptions != null) { const max = offer.maxRedemptions, used = offer.redemptionCount, promised = offer.reservedCount ?? 0; all.push({ where: 'offer', max, used, promised, left: Math.max(0, max - used - promised) }); }
  return all.sort((a, b) => a.left - b.left)[0] ?? null;
}

/** Codes that will be refused if everyone brings theirs. A promised use belongs to a code that is already out. more = codes about to be added. */
export function codesOverLimit(v: V, offer?: O | null, more = 0): number {
  const over = [0];
  if (v.max_total_redemptions != null) over.push(openCodes(v) + more - Math.max(0, Number(v.max_total_redemptions) - Number(v.redeemed)));
  if (offer?.maxRedemptions != null) { const promised = offer.reservedCount ?? 0; over.push(Math.max(0, openCodes(v) - promised) + more - Math.max(0, offer.maxRedemptions - offer.redemptionCount - promised)); }
  return Math.max(...over);
}
