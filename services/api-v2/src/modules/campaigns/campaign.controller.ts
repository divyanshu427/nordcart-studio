/**
 * HTTP ↔ service. Each handler: read validated input → call the service →
 * send the response. No SQL, no business rules. Errors simply propagate:
 * Express 5 forwards them to the error handler.
 */
import type { RequestHandler } from 'express';
import { getValidated } from '../../middleware/validate.js';
import type { CampaignIdParams } from './campaign.schemas.js';
import type { CampaignService } from './campaign.service.js';

export function createCampaignController(service: CampaignService) {
  const list: RequestHandler = async (_req, res) => {
    res.json(await service.listCampaigns());
  };

  const listVersions: RequestHandler = async (_req, res) => {
    const { params } = getValidated<CampaignIdParams>(res);
    res.json(await service.listVersions(params.campaignId));
  };

  return { list, listVersions };
}
