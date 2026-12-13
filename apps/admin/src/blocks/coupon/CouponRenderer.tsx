import { memo } from 'react';
import { Tag, Copy } from 'lucide-react';
import type { CouponData } from '@nordcart/shared';

export const CouponRenderer = memo(function CouponRenderer({ data }: { data: CouponData }) {
  return (
    <div className="rounded-lg border-2 border-dashed border-amber-300 bg-amber-50 p-5 text-center">
      <Tag className="mx-auto h-6 w-6 text-amber-600 mb-2" />
      <h3 className="text-lg font-bold text-gray-900">{data.headline || 'Your Offer'}</h3>
      {data.subtext && <p className="text-sm text-gray-600 mt-1">{data.subtext}</p>}

      <div className="mt-3 inline-flex items-center gap-2 bg-white rounded-lg border border-gray-200 px-4 py-2">
        <code className="text-lg font-mono font-bold tracking-wider text-amber-700">
          {data.code || 'CODE'}
        </code>
        <Copy className="h-4 w-4 text-gray-400" />
      </div>

      {data.ctaLabel && data.ctaLabel !== 'Copy Code' && (
        <p className="text-xs text-gray-500 mt-2">{data.ctaLabel}</p>
      )}
      {data.terms && <p className="text-xs text-gray-400 mt-3">{data.terms}</p>}
    </div>
  );
});
