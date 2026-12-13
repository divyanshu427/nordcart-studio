import { useParams, useNavigate } from 'react-router-dom';
import { ArrowLeft, Clock, FileText } from 'lucide-react';
import { useCampaignVersions } from '../../api/campaigns';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';

export function VersionsPage() {
  const { campaignId } = useParams<{ campaignId: string }>();
  const navigate = useNavigate();
  const { data: versions, isLoading, error } = useCampaignVersions(campaignId ?? '');

  const campaignName = versions?.[0]?.name ?? 'Campaign';

  return (
    <div className="mx-auto max-w-3xl px-6 py-8">
      <div className="flex items-center gap-3 mb-6">
        <button
          onClick={() => navigate('/')}
          className="rounded-md p-1.5 text-gray-500 hover:text-gray-700 hover:bg-gray-100 transition-colors"
        >
          <ArrowLeft className="h-5 w-5" />
        </button>
        <div>
          <h1 className="text-xl font-bold text-gray-900">{campaignName}</h1>
          <p className="text-sm text-gray-500">Version history</p>
        </div>
        <div className="flex-1" />
        <Button variant="secondary" onClick={() => navigate(`/campaigns/${campaignId}/edit`)}>
          Open Editor
        </Button>
      </div>

      {isLoading && <p className="text-gray-500 text-center py-8">Loading versions...</p>}
      {error && (
        <div className="rounded-lg bg-red-50 p-4 text-sm text-red-700">
          Failed to load versions.
        </div>
      )}

      {versions && versions.length === 0 && (
        <div className="text-center py-12 text-gray-500">
          <FileText className="mx-auto h-8 w-8 text-gray-300" />
          <p className="mt-2 text-sm">No versions yet</p>
        </div>
      )}

      {versions && versions.length > 0 && (
        <div className="space-y-3">
          {versions.map((v) => (
            <div
              key={v.id}
              className="flex items-center gap-4 rounded-lg border border-gray-200 bg-white p-4 shadow-sm"
            >
              <div className="flex items-center justify-center h-10 w-10 rounded-full bg-gray-100 text-sm font-bold text-gray-600">
                v{v.version}
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <Badge color={v.status === 'published' ? 'green' : 'gray'}>
                    {v.status}
                  </Badge>
                  <span className="text-sm font-medium text-gray-800">
                    {v.configJson?.blocks?.length ?? 0} blocks
                  </span>
                </div>
                <div className="flex items-center gap-1 mt-1 text-xs text-gray-500">
                  <Clock className="h-3 w-3" />
                  {new Date(v.createdAt).toLocaleString()}
                </div>
              </div>
              <details className="text-xs">
                <summary className="cursor-pointer text-blue-600 hover:text-blue-700">
                  View JSON
                </summary>
                <pre className="mt-2 max-h-40 overflow-auto rounded bg-gray-50 p-2 text-[10px] text-gray-600 border">
                  {JSON.stringify(v.configJson, null, 2)}
                </pre>
              </details>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
