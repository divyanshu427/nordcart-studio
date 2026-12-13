import { memo } from 'react';
import type { HeroData } from '@nordcart/shared';

export const HeroRenderer = memo(function HeroRenderer({ data }: { data: HeroData }) {
  return (
    <div className="relative rounded-lg overflow-hidden bg-gray-800 min-h-[160px]">
      {data.imageUrl && (
        <img
          src={data.imageUrl}
          alt=""
          className="absolute inset-0 w-full h-full object-cover opacity-70"
          onError={(e) => {
            (e.target as HTMLImageElement).style.display = 'none';
          }}
        />
      )}
      <div className="relative p-6 flex flex-col justify-center min-h-[160px]">
        <h2 className="text-xl font-bold text-white drop-shadow-sm">
          {data.title || 'Your Headline'}
        </h2>
        {data.subtitle && (
          <p className="text-sm text-white/80 mt-1">{data.subtitle}</p>
        )}
        {data.ctaText && (
          <div className="mt-3">
            <span className="inline-block bg-white text-gray-900 px-4 py-1.5 rounded-md text-sm font-medium">
              {data.ctaText}
            </span>
          </div>
        )}
      </div>
    </div>
  );
});
