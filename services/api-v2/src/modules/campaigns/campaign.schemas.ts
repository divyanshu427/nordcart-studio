/**
 * Zod schemas for campaign requests. Validation happens at the edge (the route),
 * so services can trust their inputs.
 */
import { z } from 'zod';

/** :campaignId in the URL is the campaign's PUBLIC id: a UUID. */
export const campaignIdParams = z.object({
  campaignId: z.string().uuid('campaignId must be a UUID'),
});
export type CampaignIdParams = z.infer<typeof campaignIdParams>;
