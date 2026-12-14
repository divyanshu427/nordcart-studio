import { useInfiniteQuery, useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import type { CampaignConfig, CampaignVersion, CampaignSummary } from '@nordcart/shared';
import { apiRequest, httpPage } from './client';

// --- Queries ---

/**
 * The campaign list, one page at a time ("Load more"). Each page's URL comes
 * from the previous page's Link header, so the client never builds cursors
 * itself. Invalidating ['campaigns'] refetches every page already loaded.
 */
export function useCampaigns() {
  return useInfiniteQuery({
    queryKey: ['campaigns'],
    queryFn: ({ pageParam }) => httpPage<CampaignSummary>(pageParam),
    initialPageParam: '/admin/campaigns',
    getNextPageParam: (lastPage) => lastPage.next,
  });
}

export function useCampaignVersions(campaignId: string) {
  return useQuery<CampaignVersion[]>({
    queryKey: ['campaigns', campaignId, 'versions'],
    queryFn: () => apiRequest(`/campaigns/${campaignId}/versions`),
    enabled: !!campaignId,
  });
}

// --- Mutations ---

export function useCreateCampaign() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (name: string) =>
      apiRequest<{ campaignId: string }>('/campaigns', {
        method: 'POST',
        body: JSON.stringify({ name }),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['campaigns'] }),
  });
}

export function useSaveDraft(campaignId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: { name?: string; configJson: CampaignConfig }) =>
      apiRequest(`/campaigns/${campaignId}/draft`, {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['campaigns', campaignId, 'versions'] });
      qc.invalidateQueries({ queryKey: ['campaigns'] });
    },
  });
}

export function usePublishCampaign(campaignId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiRequest(`/campaigns/${campaignId}/publish`, { method: 'POST' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['campaigns', campaignId, 'versions'] });
      qc.invalidateQueries({ queryKey: ['campaigns'] });
    },
  });
}

export function useDeleteCampaign() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (campaignId: string) =>
      apiRequest(`/campaigns/${campaignId}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['campaigns'] }),
  });
}
