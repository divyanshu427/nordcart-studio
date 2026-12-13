import type { ComponentType } from 'react';
import type { BlockType, BlockDataMap } from '@nordcart/shared';
import { HeroInspector } from './hero/HeroInspector';
import { HeroRenderer } from './hero/HeroRenderer';
import { CouponInspector } from './coupon/CouponInspector';
import { CouponRenderer } from './coupon/CouponRenderer';
import { ProductGridInspector } from './productGrid/ProductGridInspector';
import { ProductGridRenderer } from './productGrid/ProductGridRenderer';

export interface InspectorProps<T extends BlockType = BlockType> {
  blockId: string;
  data: BlockDataMap[T];
}

export interface RendererProps<T extends BlockType = BlockType> {
  data: BlockDataMap[T];
}

interface BlockRegistryEntry<T extends BlockType = BlockType> {
  Inspector: ComponentType<InspectorProps<T>>;
  Renderer: ComponentType<RendererProps<T>>;
}

export const blockRegistry: Record<BlockType, BlockRegistryEntry> = {
  hero: {
    Inspector: HeroInspector as ComponentType<InspectorProps>,
    Renderer: HeroRenderer as ComponentType<RendererProps>,
  },
  coupon: {
    Inspector: CouponInspector as ComponentType<InspectorProps>,
    Renderer: CouponRenderer as ComponentType<RendererProps>,
  },
  productGrid: {
    Inspector: ProductGridInspector as ComponentType<InspectorProps>,
    Renderer: ProductGridRenderer as ComponentType<RendererProps>,
  },
};
