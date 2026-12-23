export type LoyaltyProgramStatus = 'draft' | 'active' | 'paused' | 'archived';

export type LoyaltyProgram = {
  id: string;
  tenantId: string;
  environment: string;
  name: string;
  slug: string;
  description: string | null;
  pointsCurrency: string;
  earnRate: number;
  status: LoyaltyProgramStatus;
  settings: { auto_earn?: boolean; points_expiry_days?: number | null; tier_window_days?: number | null; point_value?: number | null };
  memberCount: number;
  createdAt: string;
  updatedAt: string;
};

export type LoyaltyTier = {
  id: string;
  programId: string;
  name: string;
  slug: string;
  minPoints: number;
  pointsMultiplier: number;
  color: string;
  benefits: unknown[];
  sortOrder: number;
};

export type OfferType =
  | 'discount_percent'
  | 'discount_fixed'
  | 'cashback'
  | 'bogo'
  | 'free_shipping'
  | 'points_bonus'
  | 'bundle'
  | 'tier_upgrade'
  | 'custom';

export type OfferStatus = 'draft' | 'scheduled' | 'active' | 'paused' | 'expired';

export type OfferCtaParam = {
  id: string;
  label: string;
  type: 'link' | 'button' | 'deeplink' | 'coupon_code' | 'custom';
  value: string;
  style?: string;
};

export type LoyaltyOffer = {
  id: string;
  tenantId: string;
  environment: string;
  programId: string | null;
  name: string;
  slug: string;
  description: string | null;
  offerType: OfferType;
  offerValue: number;
  maxDiscount: number | null;
  minPurchase: number | null;
  channel: string;
  placement: string;
  status: OfferStatus;
  priority: number;
  stackingMode: 'exclusive' | 'stackable';
  startsAt: string | null;
  endsAt: string | null;
  budgetTotal: number | null;
  budgetSpent: number;
  maxRedemptions: number | null;
  redemptionCount: number;
  frequencyCapHours: number | null;
  audienceId: string | null;
  requiredTierSlug: string | null;
  eligibilityRules: unknown[];
  personalization: Record<string, unknown>;
  tags: string[];
  /** what one use costs the brand, when it cannot be worked out from the order */
  costPerUse: number | null;
  maxPerCustomer: number | null;
  budgetReserved: number;
  reservedCount: number;
  voucherCampaignId: string | null;
  imageUrl: string | null;
  thumbnailUrl: string | null;
  termsAndConditions: string | null;
  ctaParams: OfferCtaParam[];
  redemptionType: 'auto' | 'code' | 'link' | 'manual';
  redemptionInstructions: string | null;
  targetIndustry: string | null;
  /** stamped when status becomes 'active'; updatedAt > publishedAt ⇒ unpublished edits */
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export const OFFER_TYPE_LABELS: Record<OfferType, string> = {
  discount_percent: '% Discount',
  discount_fixed: 'Fixed discount',
  cashback: 'Cashback',
  bogo: 'Buy one get one',
  free_shipping: 'Free shipping',
  points_bonus: 'Points bonus',
  bundle: 'Bundle deal',
  tier_upgrade: 'Tier upgrade',
  custom: 'Custom',
};

export const CHANNEL_OPTIONS = ['any', 'web', 'app', 'email', 'sms', 'whatsapp', 'pos', 'journey'] as const;
export const PLACEMENT_OPTIONS = ['any', 'homepage', 'checkout', 'cart', 'email', 'journey', 'push', 'in_app'] as const;
export const DISCOUNT_TYPE_OPTIONS = ['discount_percent', 'discount_fixed', 'cashback', 'bogo', 'free_shipping', 'points_bonus', 'bundle', 'tier_upgrade', 'custom'] as const;
