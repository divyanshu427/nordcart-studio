import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import type { CampaignConfig, CampaignVersion, CampaignSummary } from '@nordcart/shared';
import { apiRequest } from './client';

// --- Queries ---

export function useCampaigns() {
  return useQuery<CampaignSummary[]>({
    queryKey: ['campaigns'],
    queryFn: () => apiRequest('/campaigns'),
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
