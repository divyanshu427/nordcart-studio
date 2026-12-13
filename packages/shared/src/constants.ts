import type { BlockType, HeroData, CouponData, ProductGridData } from './types.js';

export const BLOCK_TYPES: BlockType[] = ['hero', 'coupon', 'productGrid'];

export const BLOCK_META: Record<BlockType, { label: string; description: string }> = {
  hero: { label: 'Hero Banner', description: 'Large banner with headline, image, and CTA' },
  coupon: { label: 'Coupon', description: 'Promotional coupon code with terms' },
  productGrid: { label: 'Product Grid', description: 'Grid of product cards' },
};

export const BLOCK_DEFAULTS: {
  hero: HeroData;
  coupon: CouponData;
  productGrid: ProductGridData;
} = {
  hero: {
    title: 'Your Headline Here',
    subtitle: '',
    imageUrl: 'https://placehold.co/1200x400/1e293b/white?text=Hero+Banner',
    ctaText: '',
    ctaLink: '',
  },
  coupon: {
    code: 'SAVE10',
    headline: 'Get 10% Off',
    subtext: '',
    terms: '',
    expiresAt: '',
    ctaLabel: 'Copy Code',
  },
  productGrid: {
    title: 'Featured Products',
    layout: 3,
    maxItems: 6,
    products: [
      {
        id: 'prod-1',
        name: 'Classic T-Shirt',
        price: 29.99,
        imageUrl: 'https://placehold.co/300x300/e2e8f0/1e293b?text=T-Shirt',
        badge: 'New',
      },
      {
        id: 'prod-2',
        name: 'Slim Jeans',
        price: 59.99,
        imageUrl: 'https://placehold.co/300x300/e2e8f0/1e293b?text=Jeans',
        badge: '',
      },
      {
        id: 'prod-3',
        name: 'Running Shoes',
        price: 89.99,
        imageUrl: 'https://placehold.co/300x300/e2e8f0/1e293b?text=Shoes',
        badge: 'Best Seller',
      },
    ],
  },
};
