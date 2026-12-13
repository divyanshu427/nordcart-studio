import type { ProductGridData } from '@nordcart/shared';

const gridCols: Record<number, string> = {
  2: 'grid-cols-1 sm:grid-cols-2',
  3: 'grid-cols-1 sm:grid-cols-2 md:grid-cols-3',
  4: 'grid-cols-2 sm:grid-cols-3 md:grid-cols-4',
};

export function ProductGridBlock({ data }: { data: ProductGridData }) {
  const products = data.products.slice(0, data.maxItems);

  return (
    <section className="py-8 px-6">
      {data.title && (
        <h2 className="text-2xl font-bold text-gray-900 mb-6">{data.title}</h2>
      )}
      <div className={`grid gap-4 ${gridCols[data.layout] ?? 'grid-cols-3'}`}>
        {products.map((product) => (
          <div
            key={product.id}
            className="group rounded-xl border border-gray-200 overflow-hidden bg-white hover:shadow-md transition-shadow"
          >
            <div className="relative aspect-square bg-gray-100 overflow-hidden">
              <img
                src={product.imageUrl}
                alt={product.name}
                className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
              />
              {product.badge && (
                <span className="absolute top-3 left-3 bg-blue-600 text-white text-xs font-semibold px-2.5 py-1 rounded-md">
                  {product.badge}
                </span>
              )}
            </div>
            <div className="p-4">
              <h3 className="font-medium text-gray-900">{product.name}</h3>
              <p className="text-lg font-bold text-blue-600 mt-1">
                ${product.price.toFixed(2)}
              </p>
              <button className="mt-3 w-full py-2 bg-gray-900 text-white text-sm font-medium rounded-lg hover:bg-gray-800 transition-colors">
                View Product
              </button>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
