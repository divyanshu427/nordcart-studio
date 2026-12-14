import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Plus, LayoutDashboard } from 'lucide-react';
import { useCurrentUser } from '../../api/auth';
import { useCampaigns, useCreateCampaign, useDeleteCampaign } from '../../api/campaigns';
import { AccountMenu } from '../auth/AccountMenu';
import { Button } from '../../components/ui/Button';
import { Badge } from '../../components/ui/Badge';
import { CreateCampaignDialog } from './components/CreateCampaignDialog';

export function CampaignListPage() {
  const navigate = useNavigate();
  const { data, isLoading, error, hasNextPage, fetchNextPage, isFetchingNextPage } = useCampaigns();
  const campaigns = data?.pages.flatMap((page) => page.items);
  const createMutation = useCreateCampaign();
  const deleteMutation = useDeleteCampaign();
  const [showCreate, setShowCreate] = useState(false);
  // Only admins may delete (the API returns 403 for editors; hiding the button just avoids the error).
  const canDelete = useCurrentUser().data?.role === 'admin';

  const handleCreate = async (name: string) => {
    const result = await createMutation.mutateAsync(name);
    setShowCreate(false);
    navigate(`/campaigns/${result.campaignId}/edit`);
  };

  return (
    <div className="mx-auto max-w-5xl px-6 py-8">
      <div className="flex items-center justify-between mb-8">
        <div className="flex items-center gap-3">
          <LayoutDashboard className="h-7 w-7 text-blue-600" />
          <div>
            <h1 className="text-2xl font-bold text-gray-900">Campaigns</h1>
            <p className="text-sm text-gray-500">Manage your promotional campaigns</p>
          </div>
        </div>
        <div className="flex items-center gap-4">
          <AccountMenu />
          <Button onClick={() => setShowCreate(true)}>
            <Plus className="h-4 w-4" />
            New Campaign
          </Button>
        </div>
      </div>

      {isLoading && (
        <div className="text-center py-12 text-gray-500">Loading campaigns...</div>
      )}

      {error && (
        <div className="rounded-lg bg-red-50 p-4 text-sm text-red-700">
          Failed to load campaigns. Is the API running on port 4001?
        </div>
      )}

      {campaigns && campaigns.length === 0 && (
        <div className="text-center py-16 border-2 border-dashed border-gray-200 rounded-xl">
          <LayoutDashboard className="mx-auto h-10 w-10 text-gray-300" />
          <p className="mt-3 text-sm text-gray-500">No campaigns yet</p>
          <Button onClick={() => setShowCreate(true)} className="mt-4" variant="secondary">
            <Plus className="h-4 w-4" />
            Create your first campaign
          </Button>
        </div>
      )}

      {campaigns && campaigns.length > 0 && (
        <div className="overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
              <tr>
                <th className="px-4 py-3">Name</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Version</th>
                <th className="px-4 py-3">Updated</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {campaigns.map((c) => (
                <tr key={c.campaignId} className="hover:bg-gray-50 transition-colors">
                  <td className="px-4 py-3 font-medium text-gray-900">{c.name}</td>
                  <td className="px-4 py-3">
                    <Badge color={c.latestStatus === 'published' ? 'green' : 'gray'}>
                      {c.latestStatus}
                    </Badge>
                  </td>
                  <td className="px-4 py-3 text-gray-500">v{c.latestVersion}</td>
                  <td className="px-4 py-3 text-gray-500">
                    {new Date(c.updatedAt ?? c.createdAt).toLocaleDateString()}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="flex items-center justify-end gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => navigate(`/campaigns/${c.campaignId}/edit`)}
                      >
                        Edit
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => navigate(`/campaigns/${c.campaignId}/versions`)}
                      >
                        Versions
                      </Button>
                      {canDelete && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            if (confirm('Delete this campaign and all versions?')) {
                              deleteMutation.mutate(c.campaignId);
                            }
                          }}
                        >
                          Delete
                        </Button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {hasNextPage && (
        <div className="mt-4 text-center">
          <Button variant="secondary" onClick={() => fetchNextPage()} disabled={isFetchingNextPage}>
            {isFetchingNextPage ? 'Loading...' : 'Load more'}
          </Button>
        </div>
      )}

      {showCreate && (
        <CreateCampaignDialog
          onClose={() => setShowCreate(false)}
          onCreate={handleCreate}
          isLoading={createMutation.isPending}
        />
      )}
    </div>
  );
}
