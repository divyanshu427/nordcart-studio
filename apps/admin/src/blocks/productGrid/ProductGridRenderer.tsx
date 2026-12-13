import { memo } from 'react';
import type { ProductGridData } from '@nordcart/shared';

const gridCols: Record<number, string> = {
  2: 'grid-cols-2',
  3: 'grid-cols-3',
  4: 'grid-cols-4',
};

export const ProductGridRenderer = memo(function ProductGridRenderer({
  data,
}: {
  data: ProductGridData;
}) {
  const visibleProducts = data.products.slice(0, data.maxItems);

  return (
    <div>
      {data.title && (
        <h3 className="text-base font-semibold text-gray-900 mb-3">{data.title}</h3>
      )}

      {visibleProducts.length === 0 ? (
        <div className="text-xs text-gray-400 text-center py-6">No products added yet</div>
      ) : (
        <div className={`grid gap-3 ${gridCols[data.layout] ?? 'grid-cols-3'}`}>
          {visibleProducts.map((product) => (
            <div
              key={product.id}
              className="rounded-lg border border-gray-200 overflow-hidden bg-white"
            >
              <div className="relative aspect-square bg-gray-100">
                <img
                  src={product.imageUrl}
                  alt={product.name}
                  className="w-full h-full object-cover"
                  onError={(e) => {
                    (e.target as HTMLImageElement).src =
                      'https://placehold.co/300x300/e2e8f0/94a3b8?text=No+Image';
                  }}
                />
                {product.badge && (
                  <span className="absolute top-1.5 left-1.5 bg-blue-600 text-white text-[10px] font-medium px-1.5 py-0.5 rounded">
                    {product.badge}
                  </span>
                )}
              </div>
              <div className="p-2">
                <p className="text-xs font-medium text-gray-900 truncate">
                  {product.name || 'Product Name'}
                </p>
                <p className="text-xs font-semibold text-blue-600 mt-0.5">
                  ${product.price?.toFixed(2) ?? '0.00'}
                </p>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
});
