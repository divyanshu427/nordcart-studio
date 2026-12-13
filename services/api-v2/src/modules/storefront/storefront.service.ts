/**
 * What the public storefront shows. Reuses the campaign repository (same
 * tables) but has its own service: the storefront has different rules from the
 * admin (only published, only inside the schedule window).
 */
import type { Pool } from 'mysql2/promise';
import { NotFoundError } from '../../lib/errors.js';
import { toActiveCampaign, type ActiveCampaignResponse } from '../campaigns/campaign.mapper.js';
import { findActiveCampaign } from '../campaigns/campaign.repository.js';

export class StorefrontService {
  /** `clock` is injectable so tests can control "now". */
  constructor(
    private readonly pool: Pool,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async getActiveCampaign(): Promise<ActiveCampaignResponse> {
    const row = await findActiveCampaign(this.pool, this.clock());
    if (!row) {
      throw new NotFoundError('No active campaign', { code: 'NO_ACTIVE_CAMPAIGN' });
    }
    return toActiveCampaign(row);
  }
}
