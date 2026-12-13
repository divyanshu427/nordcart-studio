import type { HeroData } from '@nordcart/shared';

export function HeroBlock({ data }: { data: HeroData }) {
  return (
    <section className="relative bg-gray-900 min-h-[320px] md:min-h-[420px] flex items-center">
      {data.imageUrl && (
        <img
          src={data.imageUrl}
          alt=""
          className="absolute inset-0 w-full h-full object-cover opacity-60"
        />
      )}
      <div className="relative z-10 px-6 md:px-12 py-12 max-w-2xl">
        <h1 className="text-3xl md:text-5xl font-bold text-white leading-tight">
          {data.title}
        </h1>
        {data.subtitle && (
          <p className="text-lg md:text-xl text-white/80 mt-3">{data.subtitle}</p>
        )}
        {data.ctaText && (
          <button
            onClick={() => {
              if (data.ctaLink) {
                alert(`Navigate to: ${data.ctaLink}\n\n(Navigation disabled in demo storefront)`);
              }
            }}
            className="mt-6 bg-white text-gray-900 font-semibold px-8 py-3 rounded-lg
              hover:bg-gray-100 transition-colors text-base cursor-pointer"
          >
            {data.ctaText}
          </button>
        )}
      </div>
    </section>
  );
}
