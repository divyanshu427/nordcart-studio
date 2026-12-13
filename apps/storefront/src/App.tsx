import { useEffect, useState } from 'react';
import type { CampaignConfig } from '@nordcart/shared';
import { BlockRenderer } from './components/BlockRenderer';

const API_URL = 'http://localhost:4000';

interface ActiveCampaign {
  campaignId: string;
  name: string;
  version: number;
  configJson: CampaignConfig;
  publishedAt: string;
}

export function App() {
  const [campaign, setCampaign] = useState<ActiveCampaign | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch(`${API_URL}/storefront/campaigns/active`)
      .then((res) => {
        if (!res.ok) throw new Error(res.status === 404 ? 'No active campaign' : 'Fetch failed');
        return res.json();
      })
      .then(setCampaign)
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));
  }, []);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50">
        <p className="text-gray-500 animate-pulse">Loading campaign...</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-gray-50 gap-4">
        <div className="text-center">
          <p className="text-xl font-semibold text-gray-700">No Active Campaign</p>
          <p className="text-sm text-gray-500 mt-1">{error}</p>
        </div>
        <button
          onClick={() => window.location.reload()}
          className="px-4 py-2 bg-blue-600 text-white rounded-md text-sm hover:bg-blue-700"
        >
          Retry
        </button>
      </div>
    );
  }

  if (!campaign) return null;

  return (
    <div className="min-h-screen bg-white">
      <header className="border-b border-gray-200 bg-gray-50 px-4 py-3">
        <div className="mx-auto max-w-5xl flex items-center justify-between">
          <span className="text-sm font-semibold text-gray-700">NordCart Storefront</span>
          <span className="text-xs text-gray-400">
            {campaign.name} — v{campaign.version}
          </span>
        </div>
      </header>
      <main className="mx-auto max-w-5xl">
        {campaign.configJson.blocks.map((block) => (
          <BlockRenderer key={block.id} block={block} />
        ))}
      </main>
    </div>
  );
}
