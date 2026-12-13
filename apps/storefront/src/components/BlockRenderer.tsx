import type { Block } from '@nordcart/shared';
import { HeroBlock } from '../blocks/HeroBlock';
import { CouponBlock } from '../blocks/CouponBlock';
import { ProductGridBlock } from '../blocks/ProductGridBlock';

const renderers: Record<string, React.ComponentType<{ data: never }>> = {
  hero: HeroBlock as React.ComponentType<{ data: never }>,
  coupon: CouponBlock as React.ComponentType<{ data: never }>,
  productGrid: ProductGridBlock as React.ComponentType<{ data: never }>,
};

export function BlockRenderer({ block }: { block: Block }) {
  const Component = renderers[block.type];

  if (!Component) {
    return (
      <div className="p-4 bg-yellow-50 border border-yellow-200 text-yellow-700 text-sm">
        Unknown block type: {block.type}
      </div>
    );
  }

  return <Component data={block.data as never} />;
}
