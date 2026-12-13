/**
 * Campaign business logic. Knows nothing about HTTP (no req/res): it takes plain
 * values and returns plain objects, or throws AppErrors. Phase 6 adds the
 * write operations (create, save draft, publish, delete) here, using
 * withTransaction().
 */
import type { CampaignSummary } from '@nordcart/shared';
import type { Pool } from 'mysql2/promise';
import { NotFoundError } from '../../lib/errors.js';
import { toCampaignSummary, toCampaignVersion, type CampaignVersionResponse } from './campaign.mapper.js';
import * as repository from './campaign.repository.js';

export class CampaignService {
  constructor(private readonly pool: Pool) {}

  async listCampaigns(): Promise<CampaignSummary[]> {
    const rows = await repository.listCampaigns(this.pool);
    return rows.map(toCampaignSummary);
  }

  /** 404 if the campaign doesn't exist or was deleted. A campaign always has ≥ 1 version. */
  async listVersions(publicId: string): Promise<CampaignVersionResponse[]> {
    const campaign = await repository.findCampaignByPublicId(this.pool, publicId);
    if (!campaign) {
      throw new NotFoundError('Campaign not found', { code: 'CAMPAIGN_NOT_FOUND' });
    }
    const rows = await repository.listVersions(this.pool, campaign.id);
    return rows.map((row) => toCampaignVersion(campaign, row));
  }
}
