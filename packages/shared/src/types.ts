export type BlockType = 'hero' | 'coupon' | 'productGrid';

// --- Block data shapes ---

export interface HeroData {
  title: string;
  subtitle?: string;
  imageUrl: string;
  ctaText?: string;
  ctaLink?: string;
}

export interface CouponData {
  code: string;
  headline: string;
  subtext?: string;
  terms?: string;
  expiresAt?: string;
  ctaLabel?: string;
}

export interface ProductItem {
  id: string;
  name: string;
  price: number;
  imageUrl: string;
  badge?: string;
}

export interface ProductGridData {
  title?: string;
  layout: 2 | 3 | 4;
  products: ProductItem[];
  maxItems: number;
}

export type BlockDataMap = {
  hero: HeroData;
  coupon: CouponData;
  productGrid: ProductGridData;
};

export type BlockData = BlockDataMap[BlockType];

// --- Block instance ---

export interface Block<T extends BlockType = BlockType> {
  id: string;
  type: T;
  data: BlockDataMap[T];
}

// --- Campaign ---

export interface CampaignConfig {
  blocks: Block[];
}

export type CampaignStatus = 'draft' | 'published';

export interface CampaignVersion {
  id: number;
  campaignId: string;
  /** The campaign's name (it lives on the campaign, not on each version). The editor reads it. */
  name: string;
  version: number;
  status: CampaignStatus;
  startsAt: string | null;
  endsAt: string | null;
  configJson: CampaignConfig;
  createdBy: string | null;
  createdAt: string;
  /** When it was published (ISO 8601 UTC); null for a draft. */
  publishedAt: string | null;
}

export interface CampaignSummary {
  campaignId: string;
  name: string;
  latestVersion: number;
  latestStatus: CampaignStatus;
  createdAt: string;
  updatedAt: string;
}
