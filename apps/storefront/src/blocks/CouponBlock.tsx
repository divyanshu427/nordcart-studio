import { useState } from 'react';
import type { CouponData } from '@nordcart/shared';

export function CouponBlock({ data }: { data: CouponData }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(data.code);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard not available */
    }
  };

  return (
    <section className="py-8 px-6">
      <div className="mx-auto max-w-lg text-center bg-gradient-to-br from-amber-50 to-orange-50 border-2 border-dashed border-amber-300 rounded-2xl p-8">
        <h2 className="text-2xl font-bold text-gray-900">{data.headline}</h2>
        {data.subtext && <p className="text-gray-600 mt-2">{data.subtext}</p>}

        <div className="mt-5 flex items-center justify-center gap-3">
          <code className="text-2xl font-mono font-bold tracking-widest text-amber-700 bg-white px-6 py-3 rounded-lg border border-amber-200">
            {data.code}
          </code>
          <button
            onClick={handleCopy}
            className="px-4 py-3 bg-amber-600 text-white rounded-lg font-medium hover:bg-amber-700 transition-colors"
          >
            {copied ? 'Copied!' : data.ctaLabel || 'Copy Code'}
          </button>
        </div>

        {data.terms && (
          <p className="text-xs text-gray-500 mt-4">{data.terms}</p>
        )}
      </div>
    </section>
  );
}
